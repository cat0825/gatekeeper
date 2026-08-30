/**
 * PolicyEngine 与研究仓库真 hook 的等价性测试。
 *
 * 这个引擎唯一的价值就是「跟 hook 判得一样」。它不是新规则，是同一套规则的离线复算。
 * 所以这里断言的不是我自己想要的输出，而是逐条命令跟 evaluateVerificationPolicyHook
 * 的 decision / reason_code / tier 三元组完全相同。三个字段都进断言：曾经出现过
 * decision 对但 tier 错的情况（用 selection.bounded 当 tier 依据，full 档永远认不出来）。
 *
 * 跑：node --test tools/test/policy-engine.test.mjs
 */
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO = process.env.GATEKEEPER_RESEARCH_REPO
  ?? path.join(process.env.HOME ?? "", "Documents", "ChatGPT", "llm test");
const { evaluateVerificationPolicyHook } = await import(
  path.join(REPO, "src", "verification-policy-hook.mjs")
);
const { evaluateSession, classifyChange, buildRepoConfig, loadPolicy } = await import(
  "../lib/policy-engine.mjs"
);

const CONFIG = {
  schema_version: 1,
  policy: { name: "equivalence", version: "1" },
  mode: "test_decision",
  allow_full_suite: false,
  commands: {
    fast: ["node", "--test", "test/a.test.mjs"],
    affected: ["node", "--test", "test/a.test.mjs", "test/b.test.mjs"],
    full: ["npm", "test"],
  },
  full_suite_test_files: ["test/a.test.mjs", "test/b.test.mjs", "test/c.test.mjs"],
  budget: {
    max_test_executions: 2,
    max_immediate_duration_ms: 90_000,
    max_verification_turns: 2,
    max_failed_test_turns: 2,
  },
};

/** 每条命令覆盖判定阶梯上的一个分支，别删条目——删了就是把那条分支的回归保护摘掉 */
const CASES = [
  "npm test",                                              // full 档 → 收窄
  "node --test test/a.test.mjs test/b.test.mjs",            // 正好是 affected 档 → 放行
  "npm run check",                                          // 脚本体不可见 → 拒而不改写
  "node --test test/*.test.mjs",                            // glob 无界
  "node --test test/a.test.mjs test/b.test.mjs test/c.test.mjs", // 逐个点名等于全量
  "pytest tests/",                                          // 非 node 系 runner 也认得
  "ls tests/",                                              // 压根不是测试命令
  "npm test && npm run check",                              // 复合命令
  "cd sub && npm test",                                     // cd 改变 cwd 证据
  "FOO=1 node --test test/a.test.mjs test/b.test.mjs",      // 环境变量前缀
  "yarn test",                                              // 无目标
  "node --test",                                            // runner 自己挑目标
  "vitest run",
  "npm run test:unit",
  "cd . && npm test",
  "bun test",
];

const CWD = "/repo";

async function hookDecision(dir, index, command) {
  const result = await evaluateVerificationPolicyHook({
    config: CONFIG,
    statePath: path.join(dir, `state-${index}.json`),
    ledgerPath: path.join(dir, `ledger-${index}.ndjson`),
    payload: {
      hook_event_name: "PreToolUse",
      session_id: `session-${index}`,
      turn_id: "turn-1",
      tool_use_id: `use-${index}`,
      cwd: CWD,
      tool_name: "Bash",
      tool_input: { command },
    },
  });
  return {
    decision: result.record.decision,
    reason: result.record.reason_code,
    tier: result.record.tier,
  };
}

function engineDecision(command) {
  const config = {
    allow_full_suite: CONFIG.allow_full_suite,
    commands: CONFIG.commands,
    full_suite_test_files: CONFIG.full_suite_test_files,
    declared: {},
  };
  const result = evaluateSession(
    { meta: {}, calls: [{ index: 0, command, cwd: CWD, hasResult: false, outcome: "unknown", turnId: "turn-1" }] },
    config,
    { budget: CONFIG.budget },
  );
  const decision = result.decisions[0];
  return { decision: decision.decision, reason: decision.reasonCode, tier: decision.tier };
}

test("逐条命令与真 hook 的 decision/reason_code/tier 完全一致", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "gk-equiv-"));
  try {
    for (const [index, command] of CASES.entries()) {
      const expected = await hookDecision(dir, index, command);
      assert.deepEqual(engineDecision(command), expected, `命令不一致: ${command}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("预算沿 session 累计，第三次执行被拦", () => {
  const config = {
    allow_full_suite: CONFIG.allow_full_suite,
    commands: CONFIG.commands,
    full_suite_test_files: CONFIG.full_suite_test_files,
    declared: {},
  };
  const affected = "node --test test/a.test.mjs test/b.test.mjs";
  const calls = ["t1", "t2", "t3"].map((turnId, index) => ({
    index,
    command: affected,
    cwd: CWD,
    hasResult: true,
    // 每次都 passed 会先撞 repeat_after_pass_denied，用 unknown 才测得到回合预算
    outcome: "unknown",
    turnId,
  }));
  const result = evaluateSession({ meta: {}, calls }, config, { budget: CONFIG.budget });
  assert.equal(result.decisions[0].decision, "observe");
  assert.equal(result.decisions[1].decision, "observe");
  assert.equal(result.decisions[2].decision, "deny");
  assert.equal(result.decisions[2].reasonCode, "agent_turn_budget_exceeded");
});

test("同一命令通过后重复跑会被拦", () => {
  const config = {
    allow_full_suite: CONFIG.allow_full_suite,
    commands: CONFIG.commands,
    full_suite_test_files: CONFIG.full_suite_test_files,
    declared: {},
  };
  const affected = "node --test test/a.test.mjs test/b.test.mjs";
  const result = evaluateSession({
    meta: {},
    calls: [
      { index: 0, command: affected, cwd: CWD, hasResult: true, outcome: "passed", turnId: "t1" },
      { index: 1, command: affected, cwd: CWD, hasResult: true, outcome: "passed", turnId: "t1" },
    ],
  }, config, { budget: CONFIG.budget });
  assert.equal(result.decisions[1].reasonCode, "repeat_after_pass_denied");
});

test("planner 层：docs-only 走 fast，high risk 走 full", () => {
  const policy = loadPolicy();
  assert.equal(classifyChange(["README.md", "docs/a.md"], policy).phase, "fast");
  assert.equal(classifyChange(["packages/storage/src/migrations/x.ts"], policy).reason, "high_risk_rule");
  assert.equal(classifyChange([], policy).reason, "no_change_evidence");
});

test("没有 package.json 的仓库不出判定，而不是编一份规则", () => {
  // 用临时目录而不是本机某个仓库：断言要测的是「无 package.json → null」这条契约，
  // 不是我磁盘上恰好有什么。
  const bare = mkdtempSync(path.join(os.tmpdir(), "gk-bare-"));
  try {
    assert.equal(buildRepoConfig(bare), null);
  } finally {
    rmSync(bare, { recursive: true, force: true });
  }
});

test("hook 配置只从仓库自己声明的脚本构造，不发明命令", () => {
  const repo = mkdtempSync(path.join(os.tmpdir(), "gk-repo-"));
  try {
    writeFileSync(path.join(repo, "package.json"), JSON.stringify({
      scripts: {
        test: "vitest run",
        "test:unit": "vitest run tests/unit tests/integration",
      },
    }));
    const config = buildRepoConfig(repo);
    assert.deepEqual(config.commands.full, ["npm", "test"]);
    // affected 档必须来自仓库真声明的脚本，不是合成的
    assert.equal(config.declared.narrowerScript, "test:unit");
    assert.deepEqual(config.commands.affected, ["vitest", "run", "tests/unit", "tests/integration"]);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
