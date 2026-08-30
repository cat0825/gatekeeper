#!/usr/bin/env node
/**
 * 构建 App 的数据包：把每个 session 的屏 2 / 屏 3 预渲染成片段，落到一个目录。
 *
 * 为什么预渲染而不是在 App 里现算：`node -e 0` 冷启动实测 110–150ms，已经超了
 * §1 产物 4 的「点开 ≤ 100ms」。所以点击路径上不许有 node —— Swift 只读文件、
 * 换 WebView 里的一个节点。判定仍由 tools/lib/policy-engine.mjs 算（唯一判据），
 * 只是把时机从「点击时」移到「构建时」。
 *
 * 产物布局（Contents/Resources/data/）：
 *   shell.html          外壳：CSS + 字体 + Motion One，一次加载不再重发
 *   index.json          session 列表（屏 1 用）
 *   s/<id>.html         屏 2 片段
 *   s/<id>.d/<n>.html   屏 3 片段
 *
 * 用法：node tools/build-app.mjs [--out <目录>] [--repo <路径> ...]
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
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
import { STAGGER_BANDS, cssAll, esc, renderDecision, renderView } from "./lib/render-view.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const argAll = (name) => {
  const out = [];
  process.argv.forEach((a, i) => {
    if (a === name && process.argv[i + 1]) out.push(process.argv[i + 1]);
  });
  return out;
};
const arg1 = (name) => argAll(name)[0] ?? null;

/**
 * §2.5 的四个示例项目。cmdaudit 故意留着 —— 它要走「不出判定」的降级路径。
 * 别人 clone 下来用 GATEKEEPER_EXAMPLES 覆盖（冒号分隔）或 --repo 指定。
 */
const EXAMPLES = process.env.GATEKEEPER_EXAMPLES
  ? process.env.GATEKEEPER_EXAMPLES.split(":").filter(Boolean)
  : [
      join(process.env.HOME ?? "", "Documents/GitHub/cognitive-terrain"),
      join(process.env.HOME ?? "", "Documents/ChatGPT/llm test"),
      join(process.env.HOME ?? "", "Documents/GitHub/maka-agent-fork"),
      join(process.env.HOME ?? "", "Documents/GitHub/cmdaudit"),
    ];

const repos = argAll("--repo").length ? argAll("--repo") : EXAMPLES;
const outDir = resolve(root, arg1("--out") ?? "out/app-data");

const t0 = Date.now();
const index = buildIndex();
attachCwds(index);
const scanMs = Date.now() - t0;

const policy = loadPolicy();

const gitLine = (repo, args) => {
  try {
    return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", timeout: 5000 }).trim();
  } catch {
    return null;
  }
};

rmSync(outDir, { recursive: true, force: true });
mkdirSync(resolve(outDir, "s"), { recursive: true });

/* ─────────────── 外壳：一次加载，切 session 不重发 ─────────────── */

/**
 * 字体与 CSS 都在外壳里，片段只带 DOM。
 * 这是「切 session 只换数据不重建」（§6.3）能成立的前提：换 innerHTML 不触发字体重解析。
 */
const motion = (() => {
  const raw = execFileSync("cat", [
    resolve(process.env.HOME ?? "", ".claude/skills/html-artifact/assets/motion.min.js"),
  ], { encoding: "utf8", maxBuffer: 1 << 24 });
  const at = raw.lastIndexOf("export{");
  const want = new Set(["animate", "stagger", "inView"]);
  const binds = [...raw.slice(at).matchAll(/([A-Za-z_$][\w$]*) as ([A-Za-z_$][\w$]*)/g)]
    .filter((m) => want.has(m[2]))
    .map((m) => `const ${m[2]} = ${m[1]};`);
  if (binds.length !== want.size) {
    console.error(`Motion One 导出名对不上：${binds.length}/${want.size}`);
    process.exit(1);
  }
  return `${raw.slice(0, at)}\n${binds.join("\n")}`;
})();

const shellJs = `
const BANDS = ${STAGGER_BANDS};
const view = document.getElementById("view");

const bandsOf = (nodes) => {
  const out = Array.from({ length: BANDS }, () => []);
  nodes.forEach((n, i) => out[Math.floor((i / Math.max(1, nodes.length)) * BANDS)].push(n));
  return out.filter((b) => b.length);
};

// 每次换片段都重新跑一遍入场；跑完摘掉 observer，不留常驻 rAF
let observers = [];
function animateIn() {
  for (const stop of observers) stop();
  observers = [];
  for (const card of view.querySelectorAll(".card, .top")) {
    card.style.opacity = "0";
    const stop = inView(card, () => {
      animate(card, { opacity: [0, 1], y: [14, 0] }, { duration: .5, easing: [0, 0, .2, 1] });
      bandsOf([...card.querySelectorAll(".blk")]).forEach((band, bi) => {
        animate(band, { opacity: [0, 1], scale: [.94, 1] },
          { duration: .28, delay: stagger(.01, { start: bi * .2 }), easing: [0, 0, .2, 1] });
      });
      const ticks = [...card.querySelectorAll(".ticks i")];
      if (ticks.length) animate(ticks, { scaleY: [0, 1] }, { duration: .28, delay: stagger(.005) });
      const cells = [...card.querySelectorAll(".segs i")];
      if (cells.length) animate(cells, { opacity: [0, 1], scale: [.6, 1] }, { duration: .2, delay: stagger(.03) });
      stop();
    }, { amount: .12 });
    observers.push(stop);
  }
}

// Swift 通过 evaluateJavaScript 调这两个；片段已是成品 HTML，这里不做任何拼装
window.__show = (html) => {
  // 先摘掉旧观察者再换内容：inView 的回调持有旧节点，不摘的话旧 DOM 挂在闭包上
  // 回收不掉，连切时 WebContent 会一直涨。
  for (const stop of observers) stop();
  observers = [];
  // 直接赋 innerHTML 就会清空旧子树；先 replaceChildren() 是多余的一次布局，
  // 实测把每次切换的 p50 从 12ms 推到 21ms。
  view.innerHTML = html;
  view.scrollTop = 0;
  window.scrollTo(0, 0);
  animateIn();
};
window.__ready = true;
animateIn();

/* 下钻：点决策条走 Swift 的 nav 通道，不用 <a href> —— URL 导航会重载整个外壳，
   连带重新解析字体，那就丢掉了「单 WebView 复用」的全部收益。 */
const post = (m) => window.webkit?.messageHandlers?.nav?.postMessage(m);
view.addEventListener("click", (e) => {
  const blk = e.target.closest(".blk");
  if (blk) {
    const ix = blk.querySelector(".ix");
    const n = ix && parseInt(ix.textContent.trim(), 10);
    if (Number.isInteger(n)) post({ detail: n });
    return;
  }
  if (e.target.closest("[data-back]")) post({ back: true });
});

/* 可点的地方给出可点的样子；键盘可达（Enter/Space）也一并给，
   光标变化不构成可访问性 */
const mark = () => {
  for (const b of view.querySelectorAll(".blk")) {
    if (b.dataset.k) continue;
    b.dataset.k = "1";
    b.style.cursor = "pointer";
    b.tabIndex = 0;
    b.setAttribute("role", "button");
    b.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); b.click(); }
    });
  }
};
const origShow = window.__show;
window.__show = (html) => { origShow(html); mark(); };
mark();
`;

const shell = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>Gatekeeper</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>${cssAll}</style></head>
<body><div id="view"></div>
<script type="module">
${motion}
${shellJs}
</script>
</body></html>`;

writeFileSync(resolve(outDir, "shell.html"), shell);

/* ─────────────── 逐 session 预渲染 ─────────────── */

const listing = [];
let fragments = 0;
let details = 0;
let skipped = 0;
const perRepo = [];

for (const repo of repos) {
  const target = resolve(repo);
  const config = buildRepoConfig(repo);
  const entries = index.filter((e) => (e.cwds ?? []).some((c) => resolve(c) === target));
  // 文件名安全的仓库标识。带空格的路径确实存在（"llm test"），不能直接进文件名
  const repoSlug = repo.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(-60);

  if (!existsSync(target)) {
    // 仓库已从磁盘消失（maka-agent-fork 就是这样）。语料里还留着它的 session，
    // 但「不出判定」的理由和 §8.5 的没有 package.json 不是一回事，不许混成同一句话。
    perRepo.push({ repo, sessions: entries.length, decisions: null, note: "repo_missing" });
    for (const e of entries) {
      if (!e.sessionId) continue;
      listing.push({
        key: `${repoSlug}--${e.sessionId}`,
        id: e.sessionId, repo, repoName: repo.split("/").pop(), branch: null,
        startedAt: e.startedAt, kind: e.kind, bytes: e.size, counts: null,
        degraded: "仓库已不在磁盘上，无法读取它声明的测试命令",
      });
      skipped += 1;
    }
    continue;
  }

  if (!config) {
    // §8.5：声明不出各档命令就不出判定，而不是编一份规则
    perRepo.push({ repo, sessions: entries.length, decisions: null, note: "no_package_json" });
    for (const e of entries) {
      if (!e.sessionId) continue;
      listing.push({
        key: `${repoSlug}--${e.sessionId}`,
        id: e.sessionId,
        repo,
        repoName: repo.split("/").pop(),
        branch: null,
        startedAt: e.startedAt,
        kind: e.kind,
        bytes: e.size,
        degraded: "此仓库没有 package.json，各档命令无从声明，不出判定",
        counts: null,
      });
      skipped += 1;
    }
    continue;
  }

  const changed = (gitLine(repo, ["status", "--porcelain"]) ?? "")
    .split("\n").map((l) => l.slice(3).trim()).filter(Boolean)
    .map((f) => f.split(" -> ").at(-1));
  const classification = classifyChange(changed, policy);
  const budget = classification.fallback ? FALLBACK_BUDGET : DEFAULT_BUDGET;
  const branch = gitLine(repo, ["branch", "--show-current"]) || "(detached)";

  let repoDecisions = 0;
  for (const entry of entries) {
    if (!entry.sessionId) continue;
    const stub = (why) => {
      // 静默丢掉会让屏 1 的 session 数与 CLI 对不上。列出来并写明原因，
      // 「这个 session 没跑过命令」本身就是要看的事实。
      listing.push({
        key: `${repoSlug}--${entry.sessionId}`,
        id: entry.sessionId, repo, repoName: repo.split("/").pop(), branch,
        startedAt: entry.startedAt, kind: entry.kind, bytes: entry.size,
        counts: null, degraded: why,
      });
      skipped += 1;
    };
    let loaded;
    try {
      loaded = loadSession(entry);
    } catch (err) {
      stub(`语料无法解析：${String(err.message).slice(0, 80)}`);
      continue;
    }
    if (!loaded.calls.length) {
      stub(`这个 session 没有 shell 调用（${loaded.stats.records} 条记录），没有可判定的命令`);
      continue;
    }

    const evaluated = evaluateSession(loaded, config, { budget });
    const view = projectSession(loaded, evaluated, {
      repo, branch, config, budget, classification, changedFiles: changed,
    });
    const { body } = renderView(view);

    const provenance = `
  数据源：<span class="mono">${esc(entry.path.replace(process.env.HOME ?? "", "~"))}</span><br>
  判定由 <span class="mono">tools/lib/policy-engine.mjs</span> 产出，与研究仓库
  <span class="mono">src/verification-policy-hook.mjs</span> 逐条比对 decision / reason_code / tier 等价。`;

    // 片段的 key 必须带仓库：一个 session 可以同时动多个仓库（§2.4 实测 20/60 是多 cwd），
    // 同一批 shell 调用对不同仓库的 config 会得出不同判定。只用 sessionId 命名会互相覆盖 ——
    // 实测过 f53150ce 的 cognitive-terrain 判定被 llm test 的覆盖掉。
    const key = `${repoSlug}--${entry.sessionId}`;

    writeFileSync(
      resolve(outDir, "s", `${key}.html`),
      `<div class="wrap">${body}\n<div class="foot">${provenance}</div></div>`,
    );
    fragments += 1;

    // 屏 3：只给非多数态出详情。allow 占 86%，全出等于把 174 MB 语料换个形状再存一遍
    const interesting = evaluated.decisions.filter(
      (d) => d.decision !== "allow" || d.blindSpot || d.rewrite,
    );
    if (interesting.length) {
      const dDir = resolve(outDir, "s", `${key}.d`);
      mkdirSync(dDir, { recursive: true });
      const byIdx = new Map(loaded.calls.map((c) => [c.index, c]));
      for (const d of interesting) {
        writeFileSync(
          resolve(dDir, `${d.index}.html`),
          renderDecision(d, byIdx.get(d.index) ?? null, { budget, config }),
        );
        details += 1;
      }
    }

    repoDecisions += evaluated.counts.total;
    listing.push({
      key,
      id: entry.sessionId,
      repo,
      repoName: repo.split("/").pop(),
      branch,
      startedAt: entry.startedAt,
      kind: entry.kind,
      bytes: entry.size,
      counts: evaluated.counts,
      detailIndexes: interesting.map((d) => d.index),
    });
  }
  perRepo.push({ repo, sessions: entries.length, decisions: repoDecisions });
}

// 新的在前：列表默认按时间倒序，跟 session 目录的直觉一致
listing.sort((a, b) => String(b.startedAt ?? "").localeCompare(String(a.startedAt ?? "")));

writeFileSync(resolve(outDir, "index.json"), JSON.stringify({
  builtAt: new Date().toISOString(),
  scanMs,
  repos: perRepo,
  sessions: listing,
}, null, 1));

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
console.log(`索引扫描 ${scanMs}ms · ${index.length} session`);
for (const r of perRepo) {
  console.log(`  ${r.repo.split("/").pop().padEnd(20)} session ${String(r.sessions).padStart(3)}  决策 ${r.decisions === null ? "降级不出判定" : r.decisions}`);
}
console.log(`\n屏 2 片段 ${fragments} · 屏 3 片段 ${details} · 降级 session ${skipped}`);
console.log(`外壳 ${kb(Buffer.byteLength(shell))}（含字体 + Motion One）`);
console.log(outDir);
