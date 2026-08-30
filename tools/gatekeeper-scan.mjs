#!/usr/bin/env node
/**
 * gatekeeper-scan —— 第 1 期数据层入口。
 *
 * 用法：
 *   node tools/gatekeeper-scan.mjs                       列出最近的 session
 *   node tools/gatekeeper-scan.mjs --repo <路径>          只看某仓库，逐 session 判定
 *   node tools/gatekeeper-scan.mjs --examples            跑 GOAL.md 里的四个示例项目
 *   node tools/gatekeeper-scan.mjs --session <路径>       单个 session 的决策明细
 *   node tools/gatekeeper-scan.mjs --json                输出 JSON（给 App 注入用）
 *
 * 不写任何文件，不碰研究仓库。
 */
import { attachCwds, buildIndex } from "./lib/session-index.mjs";
import { loadSession } from "./lib/session-loader.mjs";
import {
  DEFAULT_BUDGET,
  FALLBACK_BUDGET,
  buildRepoConfig,
  classifyChange,
  evaluateSession,
  loadPolicy,
} from "./lib/policy-engine.mjs";
import { execFileSync } from "node:child_process";
import path from "node:path";

// 我本机的四个示例仓库。别人 clone 下来用 GATEKEEPER_EXAMPLES 覆盖（冒号分隔），
// 或者直接用 --repo <path> 指定单个仓库。
const EXAMPLES = process.env.GATEKEEPER_EXAMPLES
  ? process.env.GATEKEEPER_EXAMPLES.split(":").filter(Boolean)
  : [
      path.join(process.env.HOME ?? "", "Documents/maka/maka-agent-fork"),
      path.join(process.env.HOME ?? "", "Documents/ChatGPT/cmdaudit"),
      path.join(process.env.HOME ?? "", "Documents/GitHub/cognitive-terrain"),
      path.join(process.env.HOME ?? "", "Documents/ChatGPT/llm test"),
    ];

function arg(name) {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] ?? null : null;
}
const has = (name) => process.argv.includes(name);

/** 真实改动文件。拿不到就返回空数组，让 classifyChange 走 no_change_evidence。 */
function changedFilesOf(repo) {
  try {
    const out = execFileSync("git", ["-C", repo, "status", "--porcelain"], {
      encoding: "utf8",
      timeout: 5000,
    });
    return out
      .split("\n")
      .map((line) => line.slice(3).trim())
      .filter(Boolean)
      .map((file) => file.split(" -> ").at(-1));
  } catch {
    return [];
  }
}

function gitBranch(repo) {
  try {
    return execFileSync("git", ["-C", repo, "branch", "--show-current"], {
      encoding: "utf8",
      timeout: 5000,
    }).trim() || "(detached)";
  } catch {
    return null;
  }
}

const bar = (n, width = 28) => "█".repeat(Math.min(width, n)) + (n > width ? "…" : "");

function sessionsFor(index, repo) {
  const target = path.resolve(repo);
  // 认所有 cwd，不只首个：agent 中途 cd 走是常态（抽样 60 个 session，20 个多 cwd）
  return index.filter((entry) =>
    (entry.cwds ?? (entry.cwd ? [entry.cwd] : [])).some((cwd) => path.resolve(cwd) === target));
}

function reportRepo(repo, index, policy, json) {
  const sessions = sessionsFor(index, repo);
  const changed = changedFilesOf(repo);
  const classification = classifyChange(changed, policy);
  const budget = classification.fallback ? FALLBACK_BUDGET : DEFAULT_BUDGET;
  const config = buildRepoConfig(repo);

  const rows = [];
  const totals = { total: 0, allow: 0, observe: 0, deny: 0, rewrite: 0, blindSpots: 0 };
  const byDecision = {};

  for (const entry of config ? sessions : []) {
    let loaded;
    try {
      loaded = loadSession(entry);
    } catch {
      continue;
    }
    if (!loaded.calls.length) continue;
    const result = evaluateSession(loaded, config, { budget });
    for (const key of Object.keys(totals)) totals[key] += result.counts[key];
    for (const [key, count] of Object.entries(result.counts.byDecision)) {
      byDecision[key] = (byDecision[key] ?? 0) + count;
    }
    rows.push({
      sessionId: entry.sessionId,
      kind: entry.kind,
      startedAt: loaded.meta.startedAt,
      shellCalls: loaded.stats.shellCalls,
      counts: result.counts,
      blindSpotSamples: result.decisions
        .filter((d) => d.blindSpot)
        .slice(0, 3)
        .map((d) => ({ reasonCode: d.reasonCode, runner: d.runner, command: d.command })),
      rewrites: result.decisions
        .filter((d) => d.decision === "rewrite")
        .slice(0, 3)
        .map((d) => ({ from: d.command, to: d.rewrite.command })),
    });
  }

  const payload = {
    repo,
    branch: gitBranch(repo),
    hookConfig: config && {
      full: config.commands.full,
      affected: config.commands.affected,
      narrowerScript: config.declared.narrowerScript,
      testFiles: config.full_suite_test_files.length,
    },
    changedFiles: changed.slice(0, 20),
    classification: {
      phase: classification.phase,
      risk: classification.risk,
      fallback: classification.fallback,
      reason: classification.reason,
      matchedGlobs: [
        ...classification.matched.highRisk,
        ...classification.matched.full,
        ...classification.matched.docsOnly,
      ].slice(0, 8),
    },
    budget,
    sessionsFound: sessions.length,
    sessions: rows,
    totals,
    byDecision,
  };

  if (json) return payload;

  console.log(`\n\x1b[1m${path.basename(repo)}\x1b[0m  ${repo}`);
  console.log(`  分支 ${payload.branch ?? "-"}   匹配到 ${sessions.length} 个 session`);
  console.log(`  改动 ${changed.length} 个文件 → ${classification.phase} / ${classification.risk} / fallback=${classification.fallback} (${classification.reason})`);
  for (const hit of payload.classification.matchedGlobs) {
    console.log(`      ${hit.file}  ←  ${hit.glob}`);
  }

  if (!config) {
    console.log("  hook 配置：无 —— 该仓库没有 package.json，各档命令无从声明。");
    console.log("  不对它出判定：伪造一份规则就等于伪造证据，这正是这套策略要抓的失败。");
    return payload;
  }
  console.log(`  full 档 ${JSON.stringify(config.commands.full)}   affected 档 ${config.commands.affected ? JSON.stringify(config.commands.affected) + ` (来自 ${config.declared.narrowerScript})` : "未声明 → 无法收窄，只能 fail closed"}`);
  console.log(`  预算 executions=${budget.max_test_executions} turns=${budget.max_verification_turns} duration=${budget.max_immediate_duration_ms}ms failed=${budget.max_failed_test_turns}`);

  if (!rows.length) {
    console.log("  （匹配到的 session 里没有 shell 调用）");
    return payload;
  }
  console.log(`  决策 ${totals.total}：allow ${totals.allow} · observe ${totals.observe} · deny ${totals.deny} · rewrite ${totals.rewrite}   盲区 ${totals.blindSpots}`);
  for (const [key, count] of Object.entries(byDecision).sort((a, b) => b[1] - a[1])) {
    console.log(`      ${String(count).padStart(5)}  ${key}`);
  }
  const withRewrite = rows.find((row) => row.rewrites.length);
  if (withRewrite) {
    console.log("  改写样本：");
    for (const item of withRewrite.rewrites) {
      console.log(`      ${JSON.stringify(item.from)}\n        → ${JSON.stringify(item.to)}`);
    }
  }
  const withBlind = rows.find((row) => row.blindSpotSamples.length);
  if (withBlind) {
    console.log(`  规则盲区样本（共 ${totals.blindSpots} 条）：`);
    for (const sample of withBlind.blindSpotSamples) {
      console.log(`      ${sample.reasonCode}  runner=${sample.runner}`);
      console.log(`        ${JSON.stringify(sample.command.slice(0, 150))}`);
    }
  }
  return payload;
}

function main() {
  const t0 = Date.now();
  const index = buildIndex();
  const scanMs = Date.now() - t0;
  const json = has("--json");
  const policy = loadPolicy();

  const repo = arg("--repo");
  const session = arg("--session");
  const needsCwds = Boolean(repo) || has("--examples");

  // 只有要按仓库过滤时才付全文扫的钱。列表屏走头扫就够。
  let cwdMs = 0;
  let cwdScanned = 0;
  if (needsCwds) {
    const t1 = Date.now();
    ({ scanned: cwdScanned } = attachCwds(index));
    cwdMs = Date.now() - t1;
  }

  if (!json) {
    console.log(`索引 ${index.length} 个 session · 冷扫 ${scanMs}ms · ${(JSON.stringify(index).length / 1024).toFixed(1)} KB · RSS ${(process.memoryUsage().rss / 1048576).toFixed(1)} MB`);
    if (needsCwds) {
      console.log(`cwd 索引 ${cwdMs}ms（重扫 ${cwdScanned} / ${index.length} 个文件，其余命中缓存）`);
    }
  }

  if (session) {
    const entry = index.find((item) => item.path === session)
      ?? { path: session, kind: session.includes("/.codex/") ? "codex" : "claude" };
    const loaded = loadSession(entry);
    // 单 session 视图：hook 配置取自该 session 自己的 cwd 所在仓库
    const config = buildRepoConfig(loaded.meta.cwd ?? ".");
    if (!config) {
      console.log(`该 session 的 cwd (${loaded.meta.cwd}) 下没有 package.json，各档命令无从声明，不出判定。`);
      return;
    }
    const result = evaluateSession(loaded, config);
    if (json) {
      console.log(JSON.stringify({ meta: loaded.meta, stats: loaded.stats, ...result }, null, 2));
      return;
    }
    console.log(`\nsession ${loaded.meta.sessionId} · ${loaded.meta.cwd}`);
    console.log(`${loaded.stats.records} 记录 · ${loaded.stats.shellCalls} shell 调用`);
    for (const decision of result.decisions) {
      const tag = decision.decision.padEnd(8);
      const mark = decision.blindSpot ? " ← 盲区" : decision.decision === "rewrite" ? " ← 改写" : "";
      console.log(`  [${String(decision.index).padStart(3)}] ${tag}${decision.reasonCode}${mark}`);
    }
    console.log("\ncounts:", JSON.stringify(result.counts.byDecision, null, 1));
    return;
  }

  const repos = has("--examples") ? EXAMPLES : repo ? [repo] : null;

  if (repos) {
    const payloads = repos.map((item) => reportRepo(item, index, policy, json));
    if (json) console.log(JSON.stringify({ scanMs, sessions: index.length, repos: payloads }, null, 2));
    return;
  }

  // 默认：按仓库聚合，显示哪些项目有 session
  const byRepo = new Map();
  for (const entry of index) {
    if (!entry.cwd) continue;
    const list = byRepo.get(entry.cwd) ?? [];
    list.push(entry);
    byRepo.set(entry.cwd, list);
  }
  const ranked = [...byRepo.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 18);
  if (json) {
    console.log(JSON.stringify({ scanMs, sessions: index.length, repos: ranked.map(([cwd, list]) => ({ cwd, sessions: list.length })) }, null, 2));
    return;
  }
  console.log("\n按 cwd 聚合（前 18）：");
  for (const [cwd, list] of ranked) {
    console.log(`  ${String(list.length).padStart(4)} ${bar(list.length)}  ${cwd}`);
  }
  console.log("\n跑示例：node tools/gatekeeper-scan.mjs --examples");
}

main();
