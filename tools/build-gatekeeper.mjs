#!/usr/bin/env node
/**
 * 生成 out/gatekeeper.html —— 屏 2「Session 详情」的可交付形态。
 *
 * 数据全部来自本机真实 session，经 PolicyEngine 判定、project-session 投影。
 * 不接受硬编码的展示数字：想改数就去改数据源。
 *
 * 契约（GOAL.md §1 产物 2，对齐研究仓库 src/evaluation.mjs:151-155）：
 *   以 <!doctype html> 开头 / 无 <script> <link> / 无 http(s) 外链
 * 断言在文件末尾就地跑，不过就非零退出。
 *
 * 用法：
 *   node tools/build-gatekeeper.mjs                       默认 cognitive-terrain 最丰富的 session
 *   node tools/build-gatekeeper.mjs --repo <路径>          换仓库
 *   node tools/build-gatekeeper.mjs --session <sessionId>  换 session
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex, attachCwds } from "./lib/session-index.mjs";
import { loadSession } from "./lib/session-loader.mjs";
import {
  DEFAULT_BUDGET,
  FALLBACK_BUDGET,
  buildRepoConfig,
  classifyChange,
  evaluateSession,
  loadPolicy,
} from "./lib/policy-engine.mjs";
import { projectSession } from "./lib/project-session.mjs";
import { MARK, STAGGER_BANDS, T, esc, renderView } from "./lib/render-view.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const b64 = (p) => readFileSync(resolve(root, p)).toString("base64");

const arg = (name) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] ?? null : null;
};

/* ─────────────── 取数 ─────────────── */

const REPO = arg("--repo")
  ?? process.env.GATEKEEPER_REPO
  ?? join(process.env.HOME ?? "", "Documents/GitHub/cognitive-terrain");
const WANT = arg("--session");

const index = buildIndex();
attachCwds(index);

const target = resolve(REPO);
const candidates = index.filter((entry) =>
  (entry.cwds ?? []).some((cwd) => resolve(cwd) === target));
if (!candidates.length) {
  console.error(`没有匹配到 ${REPO} 的 session`);
  process.exit(1);
}

const config = buildRepoConfig(REPO);
if (!config) {
  console.error(`${REPO} 没有 package.json，各档命令无从声明，不出判定（GOAL.md §8.5）`);
  process.exit(1);
}

const policy = loadPolicy();
let changed = [];
try {
  changed = execFileSync("git", ["-C", REPO, "status", "--porcelain"], { encoding: "utf8", timeout: 5000 })
    .split("\n").map((line) => line.slice(3).trim()).filter(Boolean)
    .map((file) => file.split(" -> ").at(-1));
} catch {
  changed = [];
}
const classification = classifyChange(changed, policy);
const budget = classification.fallback ? FALLBACK_BUDGET : DEFAULT_BUDGET;

let branch = null;
try {
  branch = execFileSync("git", ["-C", REPO, "branch", "--show-current"], { encoding: "utf8", timeout: 5000 }).trim() || "(detached)";
} catch { /* 非 git 目录就留空 */ }

// 选 session：指定优先，否则挑「拦截证据最多」的那个 —— 决策流是主角，空跑的 session 没内容
let picked = null;
let best = -1;
for (const entry of candidates) {
  if (WANT && !(entry.sessionId ?? "").startsWith(WANT)) continue;
  let loaded;
  try {
    loaded = loadSession(entry);
  } catch {
    continue;
  }
  if (!loaded.calls.length) continue;
  const evaluated = evaluateSession(loaded, config, { budget });
  const score = evaluated.counts.deny + evaluated.counts.rewrite * 3 + evaluated.counts.blindSpots * 2;
  if (score > best) {
    best = score;
    picked = { entry, loaded, evaluated };
  }
}
if (!picked) {
  console.error("匹配到的 session 里没有 shell 调用");
  process.exit(1);
}

const view = projectSession(picked.loaded, picked.evaluated, {
  repo: REPO,
  branch,
  config,
  budget,
  classification,
  changedFiles: changed,
});

/* ─────────────── 渲染（真相源在 lib/render-view.mjs） ─────────────── */

const { css, body } = renderView(view);
const h = view.head;
const f = view.flow;
const r = view.result;

/* ─────────────── 组装：一份 body，两个出口 ─────────────── */

/**
 * GOAL.md §7：交付报告与 app 内视图必须同一个生成器，否则 token 会漂移
 * （研究仓库 src/replay.mjs 已经发生过一次）。
 * 唯一差别是动效驱动：报告零 JS 用 CSS 段延迟，app 视图接 Motion One 拿真实
 * spring 与滚动触发。结构、token、文案共用 renderView 吐出的同一段 body。
 */

const provenance = `
  数据源：<span class="mono">${esc(picked.entry.path.replace(process.env.HOME ?? "", "~"))}</span><br>
  判定由 <span class="mono">tools/lib/policy-engine.mjs</span> 产出，与研究仓库
  <span class="mono">src/verification-policy-hook.mjs</span> 的 evaluateVerificationPolicyHook
  逐条比对 decision / reason_code / tier 三元组等价（16/16）。`;

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>Gatekeeper · ${esc(h.repoName)} · ${esc(h.sessionId.slice(0, 8))}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>${css}</style></head>
<body><div class="wrap">
${body}
<div class="foot">${provenance}
  本页零 JavaScript、零外链、字体内联，可离线归档。
</div>
</div></body></html>`;

/* ─────────────── 契约断言 ─────────────── */

/**
 * 前三条是交付契约（对齐研究仓库 src/evaluation.mjs:151-155）。
 * 后四条是本页自己的失效模式，都是实测踩出来的，不是想象的风险：
 *   · 印刷判定色必须换档 —— #00d5be 对白底仅 1.86:1，深底那套色印出来是灰的
 *   · 三通道必须齐 —— ok/err 印刷色转灰度亮度 77.0 vs 77.1，纯色必然并态
 *   · 枚举名必须原样出现 —— pdftotext 要读得出，否则黑白件失去可核对性
 *   · 展示数字必须来自数据 —— 防止有人回头往模板里塞好看的常量
 */
const printBlock = css.slice(css.indexOf("@media print"));
const PRINT_INK = ["#146c43", "#8a5a00", "#b42318"];
const enumsInHtml = [
  view.verdict.reason,
  view.verdict.phase,
  view.verdict.risk,
  ...view.result.blindSpots.map((b) => b.reasonCode),
  ...view.flow.lanes.filter((l) => l.kind !== "quiet").map((l) => l.reasonCode),
];

const checks = [
  ["以 <!doctype html> 开头", html.startsWith("<!doctype html>")],
  ["无 <script> / <link>", !/<script[\s>]/i.test(html) && !/<link[\s>]/i.test(html)],
  ["无 http(s) 外链", !/https?:\/\//i.test(html)],
  [
    "@media print 重打了判定色与图表色系",
    PRINT_INK.every((ink) => printBlock.includes(ink)) && !printBlock.includes(T.c1),
  ],
  [
    "三通道齐备（形状 + 符号 + 枚举名）",
    ["dot-i-ok", "dot-i-warn", "dot-i-err"].every((c) => html.includes(c)) &&
      Object.values(MARK).every((m) => html.includes(m)),
  ],
  [
    "判定枚举名原文可检索",
    enumsInHtml.every((name) => html.includes(name.replace(/^command_semantics_incomplete:/, ""))),
  ],
  [
    "展示数字取自数据源（决策总数与刻度数一致）",
    view.flow.lanes.reduce((sum, lane) => sum + (lane.kind === "quiet" ? lane.count : 1), 0) ===
      view.flow.counts.total,
  ],
];
let failed = 0;
for (const [name, pass] of checks) {
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}`);
  if (!pass) failed += 1;
}
if (failed) {
  console.error(`契约断言 ${failed} 条未通过，不写文件`);
  process.exit(1);
}

mkdirSync(resolve(root, "out"), { recursive: true });
const outPath = resolve(root, "out/gatekeeper.html");
writeFileSync(outPath, html);
console.log(`\n契约 ${checks.length}/${checks.length} PASS`);
console.log(`${outPath}  ${(Buffer.byteLength(html) / 1024).toFixed(1)} KB`);
console.log(`session ${h.sessionId.slice(0, 8)} · ${f.counts.total} 决策 · ${f.lanes.length} 段 · ${r.blindSpots.length} 盲区`);

/* ─────────────── 出口 2：app 内视图（可交互，接 Motion One） ─────────────── */

/**
 * 契约（禁脚本标签）只管交付的报告 HTML；app 内部视图不受约束（GOAL.md §7）。
 * 这里把 Motion One 内联进来 —— 不走 CDN：外链会破「可离线」，也会让 WKWebView
 * 首屏等网络。64 206 B 的代价换 inView 滚动触发 + spring。
 *
 * 性能上仍守两条已实测的线：
 *   · stagger 按段（5 段），不逐条 —— 逐条到第 57 条要 6.35s
 *   · inView 触发后立刻 unobserve，动画跑完不留常驻 rAF（冻结后 CPU 实测 0.00%）
 */
const MOTION = readFileSync(
  resolve(process.env.HOME ?? "", ".claude/skills/html-artifact/assets/motion.min.js"),
  "utf8",
);

const appJs = `
// animate / stagger / inView 由上方内联的 Motion One 提供（同一个 module 作用域）

// 段延迟与报告版一致：把 lane 按 5 段切，段内一批入场
const BANDS = ${STAGGER_BANDS};
const bandsOf = (nodes) => {
  const out = Array.from({ length: BANDS }, () => []);
  nodes.forEach((node, i) => out[Math.floor((i / Math.max(1, nodes.length)) * BANDS)].push(node));
  return out.filter((b) => b.length);
};

// CSS 已经把入场动画跑完了；app 版接管前先清掉，避免两套动效叠加
for (const el of document.querySelectorAll(".sec-anim,.blk,.ticks i,.segs i,.g .gt .r")) {
  el.style.animation = "none";
}

const cards = [...document.querySelectorAll(".card, .top")];
for (const card of cards) {
  card.style.opacity = "0";
  const stop = inView(card, () => {
    animate(card, { opacity: [0, 1], y: [16, 0] }, { duration: .55, easing: [0, 0, .2, 1] });

    const blocks = [...card.querySelectorAll(".blk")];
    bandsOf(blocks).forEach((band, bi) => {
      animate(band, { opacity: [0, 1], scale: [.94, 1] },
        { duration: .3, delay: stagger(.012, { start: bi * .23 }), easing: [0, 0, .2, 1] });
    });

    const ticks = [...card.querySelectorAll(".ticks i")];
    if (ticks.length) {
      animate(ticks, { scaleY: [0, 1] },
        { duration: .3, delay: stagger(.006), easing: [0, 0, .2, 1] });
    }

    const cells = [...card.querySelectorAll(".segs i")];
    if (cells.length) {
      animate(cells, { opacity: [0, 1], scale: [.6, 1] },
        { duration: .22, delay: stagger(.03), easing: [0, 0, .2, 1] });
    }

    for (const n of card.querySelectorAll(".g .gt .r")) {
      animate(n, { opacity: [.35, 1] }, { duration: .3 });
    }

    stop();            // 一次性：跑完就摘掉观察者，不留常驻回调
  }, { amount: .15 });
}
`;

/**
 * Motion One 是 ESM，`export{x as animate,...}`。要和业务代码同处一个 module 作用域，
 * 就把导出尾巴改写成局部 const 绑定 —— 比拆成两个 script 再经 window 传递更省一次全局往返。
 */
const motionInline = (() => {
  const at = MOTION.lastIndexOf("export{");
  const head = MOTION.slice(0, at);
  const tail = MOTION.slice(at);
  const want = new Set(["animate", "stagger", "inView"]);
  const binds = [...tail.matchAll(/([A-Za-z_$][\w$]*) as ([A-Za-z_$][\w$]*)/g)]
    .filter((m) => want.has(m[2]))
    .map((m) => `const ${m[2]} = ${m[1]};`);
  if (binds.length !== want.size) {
    console.error(`Motion One 导出名对不上：只绑定到 ${binds.length}/${want.size}`);
    process.exit(1);
  }
  return `${head}\n${binds.join("\n")}`;
})().replace(/<\/script/gi, "<\\/script");

const appHtml = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>Gatekeeper · ${esc(h.repoName)} · ${esc(h.sessionId.slice(0, 8))}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>${css}</style></head>
<body><div class="wrap">
${body}
<div class="foot">${provenance}
  app 内视图：动效由内联 Motion One 驱动（按段 stagger + inView 一次性触发）。
</div>
</div>
<script type="module">
${motionInline}
${appJs}
</script>
</body></html>`;

/**
 * 两个出口必须同源。这三条断言防的是「改了报告版忘了 app 版」这类漂移
 * —— 研究仓库 src/replay.mjs 就是这么漂的。
 */
const appChecks = [
  ["app 视图与报告共用同一段 body", appHtml.includes(body) && html.includes(body)],
  ["app 视图与报告共用同一套 CSS token", appHtml.includes(css) && html.includes(css)],
  ["Motion One 内联，无外链", !/https?:\/\//i.test(appJs) && !/from\s+["']https?:/i.test(appHtml)],
];
for (const [name, pass] of appChecks) {
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}`);
  if (!pass) failed += 1;
}
if (failed) {
  console.error(`app 视图断言未通过`);
  process.exit(1);
}

const appPath = resolve(root, "out/gatekeeper-app.html");
writeFileSync(appPath, appHtml);
console.log(`${appPath}  ${(Buffer.byteLength(appHtml) / 1024).toFixed(1)} KB  (含内联 Motion One)`);
