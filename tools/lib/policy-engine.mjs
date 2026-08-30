/**
 * PolicyEngine —— 对一个 session 的 shell 调用逐条判定。
 *
 * 两层不要混：
 *   planner 层（policies/maka-agent.json）  改了哪些文件 → 该跑哪一档（fast/affected/full）
 *   hook 层（verification-policy.json 形状）逐条命令 → allow / observe / deny / rewrite
 * 这两个是不同的 schema。planner 的命令是 `{id, argv}` 对象且档名叫 affectedFallback；
 * hook 要的是扁平 argv 数组且档名叫 affected。我最初把 planner 的配置直接喂给 hook 逻辑，
 * 结果 tiers.affected 永远为 null、rewrite 分支一次都不触发。
 *
 * 规则本体一律 import 研究仓库的实现，不复制：
 *   src/test-command.mjs  命令语义分析（analyzeTestRunnerCommand）
 *   src/verifier.mjs      glob 匹配（matchesAny）
 * 判定顺序与 reason_code 照抄 src/verification-policy-hook.mjs:366-436。
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

// 规则一律 import 研究仓库的实现，不重写 —— 两份实现必然漂移。
// 路径用环境变量给，默认值是我本机的 clone 位置。
const REPO = process.env.GATEKEEPER_RESEARCH_REPO
  ?? path.join(process.env.HOME ?? "", "Documents", "ChatGPT", "llm test");

if (!existsSync(path.join(REPO, "src", "test-command.mjs"))) {
  throw new Error(
    `找不到研究仓库的 src/test-command.mjs（当前解析为 ${REPO}）。\n` +
    `请 clone https://github.com/cat0825/ai-coding-agent-test-strategy 并设置：\n` +
    `  export GATEKEEPER_RESEARCH_REPO=/path/to/ai-coding-agent-test-strategy`,
  );
}

const { analyzeTestRunnerCommand, decomposeShellCommand } = await import(
  path.join(REPO, "src", "test-command.mjs")
);
const { matchesAny } = await import(path.join(REPO, "src", "verifier.mjs"));

/** src/verification-policy-hook.mjs:6-11 实测默认值 */
export const DEFAULT_BUDGET = Object.freeze({
  max_test_executions: 2,
  max_immediate_duration_ms: 90_000,
  max_verification_turns: 2,
  max_failed_test_turns: 2,
});

/** full_fallback 档实测抬到 3（test/verification-policy-hook.test.mjs:461-462） */
export const FALLBACK_BUDGET = Object.freeze({
  ...DEFAULT_BUDGET,
  max_test_executions: 3,
  max_verification_turns: 3,
});

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

// ---------------------------------------------------------------- planner 层

export function loadPolicy(file = path.join(REPO, "policies", "maka-agent.json")) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function matchedRules(changedFiles, globs = []) {
  const hits = [];
  for (const file of changedFiles) {
    const glob = (globs ?? []).find((pattern) => matchesAny(file, [pattern]));
    if (glob) hits.push({ file, glob });
  }
  return hits;
}

/**
 * 改动文件 → 该跑哪一档。reason 名与 ledger 里的 reasons 字段对齐。
 *
 * 注意一个实测到的规则行为，不是 bug 但容易误读：`**\u002a/*auth*` 匹的是**文件名**里带
 * auth 的文件（src/auth.ts 命中），不匹 auth **目录**下的文件（src/auth/login.ts 不命中）。
 * 所以「动了鉴权代码」并不一定被判 high risk。
 */
export function classifyChange(changedFiles, policy) {
  const rules = policy.rules ?? {};
  const matched = {
    docsOnly: matchedRules(changedFiles, rules.docsOnly),
    full: matchedRules(changedFiles, rules.full),
    highRisk: matchedRules(changedFiles, rules.highRisk),
  };
  if (matched.highRisk.length) {
    return { phase: "full", risk: "thorough", fallback: true, reason: "high_risk_rule", matched };
  }
  if (matched.full.length) {
    return { phase: "full", risk: "thorough", fallback: true, reason: "config_rule", matched };
  }
  if (changedFiles.length && matched.docsOnly.length === changedFiles.length) {
    return { phase: "fast", risk: "off", fallback: false, reason: "docs_only_change", matched };
  }
  if (!changedFiles.length) {
    return { phase: "affected", risk: "standard", fallback: false, reason: "no_change_evidence", matched };
  }
  return { phase: "affected", risk: "standard", fallback: false, reason: "workspace_mapping", matched };
}

// ------------------------------------------------------- hook 层的配置构造

/** 把 package.json 里的脚本体切成 argv。带 shell 元字符的复合命令不能当一档，返回 null。 */
function scriptArgv(body) {
  if (typeof body !== "string" || !body.trim()) return null;
  if (/[&|;><$`(){}*?[\]]/.test(body)) return null;
  return body.trim().split(/\s+/);
}

const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

function testFilesUnder(dir, base = dir, out = [], depth = 0) {
  if (depth > 4 || out.length > 400) return out;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) testFilesUnder(full, base, out, depth + 1);
    else if (TEST_FILE.test(entry.name)) out.push(path.relative(base, full));
  }
  return out;
}

/**
 * 从仓库自己声明的东西构造 hook 配置。不发明命令 —— 各档只能来自 package.json
 * 里真写了的脚本体，测试文件清单只能来自磁盘上真存在的文件。deriveRewrite 的注释
 * 说得很清楚：合成出来的目标在 transcript 里看着也像验证，而那正是这套策略要抓的失败。
 *
 * @param {string} repoDir
 * @returns {{allow_full_suite:boolean, commands:object, full_suite_test_files:string[],
 *            declared:object}|null} 没有 package.json 就返回 null，不伪造判定
 */
export function buildRepoConfig(repoDir) {
  const manifest = path.join(repoDir, "package.json");
  if (!existsSync(manifest)) return null;
  let scripts = {};
  try {
    scripts = JSON.parse(readFileSync(manifest, "utf8")).scripts ?? {};
  } catch {
    return null;
  }

  // full 档 = `npm test` 这个入口本身。它的身份稳定，与脚本体无关。
  const full = scripts.test ? ["npm", "test"] : null;
  // affected 档只认仓库自己声明的更窄脚本体，且必须是单条可分析命令
  const narrower = ["test:unit", "test:affected", "test:fast"]
    .map((name) => ({ name, argv: scriptArgv(scripts[name]) }))
    .find((entry) => entry.argv);

  return {
    allow_full_suite: false,
    commands: {
      fast: narrower?.argv ?? null,
      affected: narrower?.argv ?? null,
      full,
    },
    full_suite_test_files: testFilesUnder(repoDir),
    declared: {
      test: scripts.test ?? null,
      narrowerScript: narrower?.name ?? null,
      narrowerBody: narrower ? scripts[narrower.name] : null,
    },
  };
}

// ------------------------------------------------------------ hook 层的判定

/** verification-policy-hook.mjs:103-106 */
function tierIdentity(analysis) {
  if (!analysis?.command || analysis.semantics?.arguments_sha256 == null) return null;
  return JSON.stringify({
    command: analysis.command,
    arguments_sha256: analysis.semantics.arguments_sha256,
  });
}

/** verification-policy-hook.mjs:79-86 的 quoteArgv */
function quoteArgv(argv) {
  return argv
    .map((part) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(part) ? part : `'${part.replace(/'/g, "'\\''")}'`))
    .join(" ");
}

function configuredTiers(config, cwdSha256) {
  const tiers = {};
  for (const tier of ["fast", "affected", "full"]) {
    const argv = config.commands?.[tier];
    const analysis = Array.isArray(argv)
      ? analyzeTestRunnerCommand(quoteArgv(argv), { cwdSha256 })
      : null;
    tiers[tier] = analysis?.semantics.complete === true ? analysis : null;
  }
  return tiers;
}

/**
 * tier 不是从「命令看起来有没有界」推的，而是拿命令身份跟配置各档比对。
 * 我最初用 analysis.selection.bounded 当依据是错的：`npm test` 的 bounded 实测为 true，
 * 但它恰恰就是 full 档。拿 bounded 当判据会让 full 永远识别不出来。
 */
function tierForAnalysis(analysis, tiers) {
  const identity = tierIdentity(analysis);
  if (!identity) return "other";
  for (const tier of ["fast", "affected", "full"]) {
    if (tierIdentity(tiers[tier]) === identity) return tier;
  }
  return "other";
}

const relativeTarget = (target) => (target.startsWith("./") ? target.slice(2) : target);

/** verification-policy-hook.mjs:240-246 */
function coversFullSuite(config, analysis) {
  const declared = config.full_suite_test_files;
  if (!Array.isArray(declared) || declared.length === 0) return false;
  const selected = new Set((analysis.selection?.targets ?? []).map(relativeTarget));
  if (selected.size === 0) return false;
  return declared.every((file) => selected.has(relativeTarget(file)));
}

/** verification-policy-hook.mjs:259-262 */
function isNamedPackageScript(analysis) {
  const argv = analysis?.command;
  return Array.isArray(argv) && argv.length === 3 && argv[1] === "run"
    && ["npm", "pnpm", "yarn", "bun"].includes(argv[0]);
}

/** verification-policy-hook.mjs:250-255。只有「瞄得太宽」才配改写，花得太多不配。 */
const WIDE_SCOPE_REASONS = new Set([
  "untargeted_full_suite_denied",
  "unbounded_test_selection_denied",
  "full_suite_equivalent_selection_denied",
  "unscoped_test_command_denied",
]);

/** verification-policy-hook.mjs:268-289 */
function deriveRewrite({ config, tiers, command, analysis }) {
  if (!tiers.affected) return { command: null, declined: "affected_tier_not_declared" };
  if (tierIdentity(tiers.affected) === tierIdentity(tiers.full)) {
    return { command: null, declined: "affected_tier_equals_full_suite" };
  }
  if (isNamedPackageScript(analysis)) return { command: null, declined: "script_body_not_inspectable" };
  const argv = config.commands?.affected;
  if (!Array.isArray(argv) || argv.length === 0) {
    return { command: null, declined: "affected_tier_not_declared" };
  }
  const segments = decomposeShellCommand(command);
  if (!Array.isArray(segments)) return { command: null, declined: "shell_structure_unrecognized" };
  if (segments.length !== 1) return { command: null, declined: "compound_command_not_rewritable" };
  return { command: quoteArgv(argv), declined: null, analysis: tiers.affected };
}

function newSessionState() {
  return {
    testExecutions: 0,
    immediateDurationMs: 0,
    testTurns: [],
    failedTestTurns: [],
    completed: [],
  };
}

/** 判定顺序照抄 verification-policy-hook.mjs:293-300。顺序本身是契约。 */
function budgetReason(state, budget, isNewTurn, canonicalId) {
  if (state.failedTestTurns.length >= budget.max_failed_test_turns) return "failed_test_turn_budget_exceeded";
  if (isNewTurn && state.testTurns.length >= budget.max_verification_turns) return "agent_turn_budget_exceeded";
  if (state.testExecutions >= budget.max_test_executions) return "test_execution_budget_exceeded";
  if (state.immediateDurationMs >= budget.max_immediate_duration_ms) return "immediate_duration_budget_exceeded";
  const previous = [...state.completed].reverse().find((entry) => entry.canonicalId === canonicalId);
  return previous?.outcome === "passed" ? "repeat_after_pass_denied" : null;
}

/**
 * 盲区 = 规则读不懂命令结构，actionable，该改规则。
 * missing_working_directory_evidence 不算：那是证据不足，是设计意图。
 */
const BLIND_SPOT_REASONS = new Set([
  "runner_structure_unrecognized",
  "multiple_runner_commands",
  "nested_runner_structure_unrecognized",
]);

/**
 * @param {{calls:object[], meta:object}} session 来自 SessionLoader
 * @param {object} config 来自 buildRepoConfig
 * @param {{budget?:object}} options
 */
export function evaluateSession(session, config, { budget = DEFAULT_BUDGET } = {}) {
  const state = newSessionState();
  const decisions = [];
  const seenTurns = new Set();
  const tierCache = new Map();
  const fullSuiteAllowed = config.allow_full_suite === true;

  for (const call of session.calls) {
    const cwdSha256 = call.cwd ? sha256(call.cwd) : null;
    const analysis = analyzeTestRunnerCommand(call.command, { cwdSha256 });

    // 非测试命令：放行。仍然记一笔，因为界面要显示「这条没被干预」——
    // 多数态占比本身是信息（实测 run-report 里 132/140 都是 allow/observe）。
    if (!analysis) {
      decisions.push({
        index: call.index,
        command: call.command,
        decision: "allow",
        reasonCode: "non_test_command",
        tier: "non_test",
        outcome: call.outcome,
        budget: { ...state },
      });
      continue;
    }

    let tiers = tierCache.get(cwdSha256 ?? "");
    if (!tiers) {
      tiers = configuredTiers(config, cwdSha256);
      tierCache.set(cwdSha256 ?? "", tiers);
    }

    const tier = tierForAnalysis(analysis, tiers);
    const turnId = call.turnId ?? `turn-${call.index}`;
    const isNewTurn = !seenTurns.has(turnId);
    const canonicalId = analysis.canonicalId;

    // 判定阶梯照抄 hook:370-405，分支顺序不能动
    let reasonCode = null;
    if (analysis.semantics.complete !== true) {
      reasonCode = `command_semantics_incomplete:${analysis.semantics.reason}`;
    } else if (tier === "full" && !fullSuiteAllowed
      && tiers.affected && tierIdentity(tiers.affected) !== tierIdentity(tiers.full)) {
      reasonCode = "untargeted_full_suite_denied";
    } else if (tier === "full" && !fullSuiteAllowed && !tiers.affected) {
      reasonCode = "full_suite_scope_undeterminable_denied";
    } else if (tier === "other" && !fullSuiteAllowed && analysis.selection?.bounded === false) {
      reasonCode = "unbounded_test_selection_denied";
    } else if (tier === "other" && !fullSuiteAllowed && (analysis.selection?.targets?.length ?? 0) === 0) {
      reasonCode = "unscoped_test_command_denied";
    } else if (tier === "other" && !fullSuiteAllowed && coversFullSuite(config, analysis)) {
      reasonCode = "full_suite_equivalent_selection_denied";
    } else {
      reasonCode = budgetReason(state, budget, isNewTurn, canonicalId);
    }

    const base = {
      index: call.index,
      command: call.command,
      tier,
      runner: analysis.command,
      outcome: call.outcome,
      budget: { ...state },
    };

    // hook:410-436。瞄太宽的调用改写成声明过的 affected 档，而不是丢掉这一轮验证。
    if (reasonCode && WIDE_SCOPE_REASONS.has(reasonCode)) {
      const candidate = deriveRewrite({ config, tiers, command: call.command, analysis });
      if (candidate.command) {
        const blocked = budgetReason(state, budget, isNewTurn, candidate.analysis.canonicalId);
        if (!blocked) {
          decisions.push({
            ...base,
            decision: "rewrite",
            reasonCode: reasonCode.replace(/_denied$/, "_rewritten"),
            rewrite: { applied: true, toTier: "affected", command: candidate.command, fromReasonCode: reasonCode },
          });
          state.testExecutions += 1;
          seenTurns.add(turnId);
          if (isNewTurn) state.testTurns.push(turnId);
          state.completed.push({ canonicalId: candidate.analysis.canonicalId, outcome: call.outcome });
          continue;
        }
      }
      decisions.push({
        ...base,
        decision: "deny",
        reasonCode,
        rewrite: { applied: false, declinedReason: candidate.declined, fromReasonCode: reasonCode },
      });
      continue;
    }

    if (reasonCode) {
      decisions.push({
        ...base,
        decision: "deny",
        reasonCode,
        blindSpot: BLIND_SPOT_REASONS.has(analysis.semantics.reason),
      });
      continue;
    }

    decisions.push({
      ...base,
      decision: call.hasResult ? "observe" : "allow",
      reasonCode: call.hasResult ? "test_execution_observed" : "within_budget",
      targets: analysis.selection?.targets ?? [],
    });

    state.testExecutions += 1;
    seenTurns.add(turnId);
    if (isNewTurn) state.testTurns.push(turnId);
    state.completed.push({ canonicalId, outcome: call.outcome });
    if (call.outcome === "failed" && !state.failedTestTurns.includes(turnId)) {
      state.failedTestTurns.push(turnId);
    }
  }

  const byDecision = {};
  for (const decision of decisions) {
    const key = `${decision.decision}:${decision.reasonCode}`;
    byDecision[key] = (byDecision[key] ?? 0) + 1;
  }

  return {
    decisions,
    finalState: state,
    counts: {
      total: decisions.length,
      allow: decisions.filter((d) => d.decision === "allow").length,
      observe: decisions.filter((d) => d.decision === "observe").length,
      deny: decisions.filter((d) => d.decision === "deny").length,
      rewrite: decisions.filter((d) => d.decision === "rewrite").length,
      blindSpots: decisions.filter((d) => d.blindSpot).length,
      byDecision,
    },
  };
}
