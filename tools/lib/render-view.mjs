/**
 * 渲染层：token + 组件 + CSS + 五段结构。
 *
 * 唯一真相源。CLI（build-gatekeeper.mjs）与 App 构建器（build-app.mjs）都 import 这里，
 * 谁都不许自己再画一套 —— 研究仓库 src/replay.mjs 就是靠「再画一套」漂掉的
 * （`--paper #f7f7f4` 那批与 DESIGN.md 不一致）。GOAL.md §7「渲染真相源唯一」。
 *
 * 导出 renderView(view)：吃 project-session.mjs 的投影结果，吐 { css, body, sections }。
 * 不碰 process.argv、不写文件、不决定输出形态 —— 那是调用方的事。
 */
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { declinedLabel } from "./project-session.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const b64 = (p) => readFileSync(resolve(root, p)).toString("base64");

/* ─────────────── 资产：字体子集 + 图标，全部内联 ─────────────── */

const need = ["out/subset/inter.woff2", "out/subset/jb.woff2"];
if (need.some((p) => !existsSync(resolve(root, p)))) {
  execFileSync("python3", [resolve(root, "tools/subset-fonts.py")], { stdio: "inherit" });
}
const INTER = b64("out/subset/inter.woff2");
const JB = b64("out/subset/jb.woff2");

/**
 * lucide-static 1.35.0，vendored 在 vendor/icons/（ISC）。
 * 取出 <path> 等内容内联进自己的 <svg>，比整文件嵌入省掉重复的根标签属性。
 */
function icon(name, cls = "ic") {
  const raw = readFileSync(resolve(root, `vendor/icons/${name}.svg`), "utf8");
  const inner = raw.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "").trim();
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
}

/* ─────────────── BoardUI token（实测值，见 src/boardui.ts） ─────────────── */

const T = {
  page: "#121212",
  card: "#171717",
  inset: "#262626",
  fg: "#fafafa",
  fg2: "#a1a1a1",
  fg3: "#737373",
  fgDim: "#525252",
  line: "#262626",
  lineShell: "#27272a",
  lineStrong: "#404040",
  ok: "#7ccf00",
  okBg: "#162309",
  warn: "#f0b100",
  warnBg: "#2f1a0a",
  err: "#ff2056",
  errBg: "#360916",
  cyan: "#00d3f2",
  cyanBg: "#0a2630",
  c1: "#00d5be",
  c4: "#00bcff",
  c8: "#fdc700",
};

const MARK = { ok: "✓", warn: "!", err: "✕" };

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);

const num = (n) => n.toLocaleString("en-US");


/* ─────────────── 组件 ─────────────── */

/**
 * 状态点 —— 三通道之一（形状）。ok=圆 / warn=方 / err=斜杠。
 * 必要性实测：#146c43 与 #b42318 的 ITU-601 亮度差 0.1，灰度下纯色完全并态。
 */
const dot = (v) => `<span class="dot dot-${v}"><i class="dot-i dot-i-${v}"></i></span>`;

/** Badge —— 三通道之二三（符号 + 枚举名）。枚举名必须是原文，pdftotext 要读得出。 */
const badge = (v, text) =>
  `<span class="badge badge-${v}"><b class="badge-m">${MARK[v]}</b>${esc(text)}</span>`;

/**
 * 分段刻度。一格 = 一个样本，不做比例压缩 —— 条带长度自己编码分母。
 * 已踩过的坑：`.segs i` 权重 (0,1,1) 会压过 `.seg-on` (0,1,0)，必须写 `.segs i.seg-on`。
 */
const CELL = 10;
const CELL_GAP = 2;
const segments = (used, cap, v) => {
  const cells = [];
  for (let i = 0; i < cap; i += 1) {
    cells.push(`<i class="${i < used ? `seg-on seg-${v}` : ""}"></i>`);
  }
  return `<span class="segs" style="width:${cap * CELL + (cap - 1) * CELL_GAP}px">${cells.join("")}</span>`;
};

/** 连续量用 bullet graph，不用分段刻度：没有「一格一样本」的分母。 */
const bullet = (used, cap, v) => {
  const pct = cap ? Math.min(100, (used / cap) * 100) : 0;
  return `<span class="bul"><i class="bul-f bul-${v}" style="width:${pct.toFixed(2)}%"></i><i class="bul-t"></i></span>`;
};

/* ─────────────── CSS ─────────────── */

const css = `
@font-face{font-family:Inter;src:url(data:font/woff2;base64,${INTER}) format('woff2');font-weight:400 700;font-display:block}
@font-face{font-family:JB;src:url(data:font/woff2;base64,${JB}) format('woff2');font-weight:400 700;font-display:block}

*{margin:0;padding:0;box-sizing:border-box}
:root{
  --page:${T.page};--card:${T.card};--inset:${T.inset};
  --fg:${T.fg};--fg2:${T.fg2};--fg3:${T.fg3};--fgDim:${T.fgDim};
  --line:${T.line};--lineShell:${T.lineShell};--lineStrong:${T.lineStrong};
  --ok:${T.ok};--okBg:${T.okBg};--warn:${T.warn};--warnBg:${T.warnBg};
  --err:${T.err};--errBg:${T.errBg};--cyan:${T.cyan};--cyanBg:${T.cyanBg};
  --ease-out:cubic-bezier(0,0,.2,1);
}
html{background:var(--page)}
body{
  font-family:Inter,'PingFang SC','Hiragino Sans GB',system-ui,sans-serif;
  background:var(--page);color:var(--fg);
  font-size:13px;line-height:18px;
  -webkit-font-smoothing:antialiased;
  font-variant-numeric:tabular-nums;
}
/* 灰阶 fbm 纹理：只画一帧，画完即停。canvas 由生成器写死为 data URI 前的占位，
   实际纹理是纯 CSS 多层 radial-gradient —— 零 JS、零 WebGL，空闲 CPU 恒为 0。 */
body::before{
  content:"";position:fixed;inset:0;z-index:0;pointer-events:none;
  background:
    radial-gradient(60% 44% at 18% 8%,#17171799 0,#12121200 62%),
    radial-gradient(48% 38% at 82% 4%,#1a1a1a80 0,#12121200 58%),
    radial-gradient(70% 50% at 50% 100%,#16161699 0,#12121200 66%);
}
.wrap{position:relative;z-index:1;max-width:1180px;margin:0 auto;padding:26px 22px 40px}

.mono{font-family:JB,ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-ligatures:none}
.c2{font-size:12px;line-height:16px;letter-spacing:.15px}
.c3{font-size:11px;line-height:15px;letter-spacing:.2px}
.dim{color:var(--fg3)}.dim2{color:var(--fgDim)}.sec{color:var(--fg2)}

/* 卡片构造照 BoardUI：外壳 border 颜色 = 背景色，padding 只有左右和上 */
.card{background:var(--card);border:1px solid var(--card);border-radius:20px;padding:10px 10px 0;
  box-shadow:0 1px 1px 0 #00000024;margin-bottom:10px}
.card.pb{padding-bottom:10px}
.inset{background:var(--page);border:1px solid var(--line);border-radius:12px;padding:10px 12px}
.hd{display:flex;align-items:center;gap:8px;padding:4px 4px 10px}
.hd h2{font-size:13px;line-height:18px;font-weight:600}
.hd .n{margin-left:auto;color:var(--fgDim)}
.ic{width:14px;height:14px;flex:none;color:var(--fg3)}

/* 三通道：形状 */
.dot{display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;flex:none}
.dot-i{display:block;width:8px;height:8px}
.dot-i-ok{border-radius:999px;background:var(--ok)}
.dot-i-warn{border-radius:1px;background:var(--warn)}
.dot-i-err{height:2px;width:11px;background:var(--err);transform:rotate(-45deg)}
.mk{flex:none;width:11px;text-align:center;font-size:11px;line-height:15px;font-weight:700}
.mk-ok{color:var(--ok)}.mk-warn{color:var(--warn)}.mk-err{color:var(--err)}
.badge{display:inline-flex;align-items:center;gap:5px;padding:2px 7px;border-radius:6px;
  font-size:11px;line-height:15px;letter-spacing:.2px;font-weight:500;white-space:nowrap}
.badge-m{font-weight:700}
.badge-ok{background:var(--okBg);color:var(--ok)}
.badge-warn{background:var(--warnBg);color:var(--warn)}
.badge-err{background:var(--errBg);color:var(--err)}

/* 分段刻度：余量语义。权重必须够高，见上方注释 */
.segs{display:inline-flex;gap:${CELL_GAP}px;flex:none}
.segs i{display:block;width:${CELL}px;height:${CELL}px;border-radius:2px;background:var(--inset)}
.segs i.seg-on{background:var(--fg3)}
.segs i.seg-on.seg-ok{background:var(--ok)}
.segs i.seg-on.seg-warn{background:var(--warn)}
.segs i.seg-on.seg-err{background:var(--err)}
.bul{position:relative;display:block;height:${CELL}px;border-radius:2px;background:var(--inset);overflow:hidden}
.bul-f{position:absolute;inset:0 auto 0 0;display:block;border-radius:2px}
.bul-ok{background:var(--ok)}.bul-warn{background:var(--warn)}.bul-err{background:var(--err)}
.bul-t{position:absolute;top:0;bottom:0;left:0;width:0}

/* ── ① 项目头 ── */
.top{display:flex;align-items:flex-start;gap:14px;padding:4px 4px 12px;flex-wrap:wrap}
.top h1{font-size:19px;line-height:24px;font-weight:600;letter-spacing:-.2px}
.top .meta{display:flex;flex-direction:column;gap:3px}
.chips{display:flex;gap:6px;flex-wrap:wrap;margin-left:auto;align-items:center}
.chip{display:inline-flex;align-items:center;gap:5px;background:var(--page);border:1px solid var(--line);
  border-radius:8px;padding:3px 8px;font-size:11px;line-height:15px;color:var(--fg2)}
.chip b{color:var(--fg);font-weight:600}
.kv{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:1px;background:var(--line);
  border:1px solid var(--line);border-radius:12px;overflow:hidden}
.kv>div{background:var(--card);padding:8px 11px}
.kv dt{font-size:11px;line-height:15px;letter-spacing:.2px;color:var(--fgDim);margin-bottom:2px}
.kv dd{font-size:13px;line-height:18px;color:var(--fg);font-weight:500}

/* ── ② 判定条 ── */
.verdict{display:flex;align-items:stretch;gap:1px;background:var(--line);border:1px solid var(--line);
  border-radius:12px;overflow:hidden;flex-wrap:wrap}
.vcell{background:var(--card);padding:9px 12px;flex:1 1 168px;min-width:0}
.vcell .t{font-size:11px;line-height:15px;letter-spacing:.2px;color:var(--fgDim);margin-bottom:3px}
.vcell .v{display:flex;align-items:center;gap:6px;font-weight:600}
.cmds{display:flex;flex-direction:column;gap:6px;margin-top:8px}
.cmdrow{display:flex;align-items:center;gap:8px;min-width:0}
.tier{flex:none;width:64px;font-size:11px;letter-spacing:.2px;color:var(--fgDim);text-transform:uppercase}
.cmd{flex:1 1 auto;min-width:0;background:var(--page);border:1px solid var(--line);border-radius:8px;
  padding:5px 9px;font-size:12px;line-height:16px;color:var(--fg2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cmd.on{color:var(--fg);border-color:var(--lineStrong)}
.cmd.off{color:var(--fgDim);border-style:dashed}

/* ── ③ 决策流：多数态压成细线，非多数态成块 ── */
.flow{display:flex;flex-direction:column;gap:3px}
.lane{display:flex;align-items:center;gap:9px;min-width:0}
.quiet{display:flex;align-items:center;gap:9px;padding:3px 0}
.ticks{display:flex;gap:2px;flex:none;align-items:center;height:16px}
.ticks i{display:block;width:2px;height:11px;background:var(--inset);border-radius:1px}
.ticks i.tk-obs{height:16px;background:var(--lineStrong)}
.blk{display:flex;align-items:center;gap:9px;border-radius:10px;padding:7px 10px;min-width:0;
  border:1px solid var(--line);background:var(--page)}
.blk-deny{border-color:#3a1520}
.blk-blind{border-color:#3a2a10;background:#17150f}
.blk-rewrite{border-color:#123038;background:#101d21}
.blk .ix{flex:none;width:38px;font-size:11px;line-height:15px;color:var(--fgDim);text-align:right}
.blk .why{flex:none;display:flex;align-items:center;gap:6px;width:186px;min-width:0}
.blk .why span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:16px}
.blk .cm{flex:1 1 auto;min-width:0;font-size:12px;line-height:16px;color:var(--fg3);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.blk .rc{flex:none;font-size:11px;line-height:15px;color:var(--fgDim);letter-spacing:.2px}
.rw{display:flex;flex-direction:column;gap:4px;margin-top:6px;padding-left:47px}
.rwrow{display:flex;align-items:center;gap:8px;min-width:0;font-size:12px;line-height:16px}
.rwrow .ar{flex:none;color:var(--cyan);width:14px;height:14px}
.legend{display:flex;gap:14px;flex-wrap:wrap;padding:0 4px 10px;color:var(--fgDim);font-size:11px;line-height:15px}
.legend b{display:inline-flex;align-items:center;gap:5px;color:var(--fg3);font-weight:400}
.lg{display:block;width:10px;height:10px;border-radius:2px;flex:none}

/* ── ④ 预算 ── */
.gauges{display:grid;grid-template-columns:repeat(auto-fit,minmax(232px,1fr));gap:1px;
  background:var(--line);border:1px solid var(--line);border-radius:12px;overflow:hidden}
.g{background:var(--card);padding:10px 12px}
.g .gt{display:flex;align-items:baseline;gap:6px;margin-bottom:7px}
.g .gt .l{font-size:12px;line-height:16px;color:var(--fg2)}
.g .gt .r{margin-left:auto;font-weight:600}
.g .gt .r .cap{color:var(--fgDim);font-weight:400}
.g .note{margin-top:6px;font-size:11px;line-height:15px;color:var(--fgDim)}

/* ── ⑤ 结果 ── */
.two{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.rows{display:flex;flex-direction:column;gap:1px;background:var(--line);border:1px solid var(--line);
  border-radius:12px;overflow:hidden}
.row{background:var(--card);padding:8px 11px;display:flex;align-items:center;gap:9px;min-width:0}
.row .g1{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bs{display:flex;flex-direction:column;gap:6px}
.bsi{border:1px solid #3a2a10;background:#17150f;border-radius:10px;padding:8px 11px}
.bsi .h{display:flex;align-items:center;gap:7px;margin-bottom:5px;flex-wrap:wrap}
.bsi .cmdx{font-size:11px;line-height:16px;color:var(--fg3);word-break:break-all}
.honest{display:flex;flex-direction:column;gap:5px;color:var(--fg3);font-size:11px;line-height:16px}
.honest b{color:var(--warn);font-weight:600}
.foot{padding:14px 4px 0;color:var(--fgDim);font-size:11px;line-height:16px;
  border-top:1px solid var(--line);margin-top:14px}

/* ── 动效 ──
   契约禁脚本标签，所以 Motion One 用不了：这是交付的报告 HTML，不是 app 内视图。
   GOAL.md §5.6 的「按段 stagger」照搬成纯 CSS animation-delay —— 段数与节奏一致
   （5 段，末段 1.15s），逐条 stagger 到 6.35s 的坑同样避开。
   App 内视图再接 Motion One，两个出口同一生成器（GOAL.md §7）。 */
@keyframes rise{from{opacity:0;transform:translateY(16px)}to{opacity:1;transform:none}}
@keyframes growY{from{transform:scaleY(0)}to{transform:scaleY(1)}}
@keyframes pop{from{opacity:0;transform:scale(.9)}to{opacity:1;transform:none}}
@keyframes numfade{from{opacity:.35}to{opacity:1}}
@keyframes cellpop{from{opacity:0;transform:scale(.6)}to{opacity:1;transform:none}}

.sec-anim{animation:rise .75s var(--ease-out) both}
.blk{animation:pop .3s var(--ease-out) both}
.ticks i{transform-origin:center;animation:growY .3s var(--ease-out) both}
.segs i{animation:cellpop .18s var(--ease-out) both}
.g .gt .r{animation:numfade .3s var(--ease-out) both}

@media (prefers-reduced-motion:reduce){
  .sec-anim,.blk,.ticks i,.segs i,.g .gt .r{animation:none!important}
}

/* ── 打印：灰度降级 ──
   两件事一起做，只重打判定色是不够的：BoardUI chart 色是为深底调的 *-400 档，
   #00d5be 对白底仅 1.86:1。换 *-700/800 档实测 4.92–7.89:1。 */
@media print{
  @page{size:A4 landscape;margin:9mm}
  html,body{background:#fff!important;color:#111!important}
  body::before{display:none!important}
  .wrap{max-width:none;padding:0}
  .sec-anim,.blk,.ticks i,.segs i,.g .gt .r{animation:none!important}
  :root{
    --page:#fff;--card:#fff;--inset:#e6e6e6;
    --fg:#111;--fg2:#333;--fg3:#444;--fgDim:#555;
    --line:#c8c8c8;--lineShell:#c8c8c8;--lineStrong:#888;
    --ok:#146c43;--okBg:#eaf3ee;--warn:#8a5a00;--warnBg:#f6efe2;
    --err:#b42318;--errBg:#f7ebea;--cyan:#0e6a7d;--cyanBg:#e8f1f4;
  }
  .card{box-shadow:none;border-color:#c8c8c8;break-inside:avoid}
  .blk,.bsi,.inset,.cmd{background:#fff!important}
  .blk-blind,.bsi{background:#faf6ec!important;border-color:#8a5a00!important}
  .blk-rewrite{background:#eef5f7!important;border-color:#0e6a7d!important}
  .blk-deny{border-color:#b42318!important}
  .segs i{border:.5px solid #b9b9b9}
  .segs i.seg-on{background:#444}
  .segs i.seg-on.seg-ok{background:#146c43}
  .segs i.seg-on.seg-warn{background:#8a5a00}
  .segs i.seg-on.seg-err{background:#b42318}
  .ticks i{background:#c0c0c0}
  .ticks i.tk-obs{background:#555}
  .two{grid-template-columns:1fr 1fr}
}
`;

/**
 * 同一批打印规则再出一份，作用域换成 `html.print-media`。
 *
 * 为什么要这份：App 的 ⌘E 走 `WKPDFConfiguration`，它不套 `@media print`，
 * 直接拍屏幕媒介 —— 暗底会整片印出来，判定色也还是给深底调的那套。
 * WebKit 又没有「强制媒介」的 API（headless Chromium 的
 * `Emulation.setEmulatedMedia` 在这里没有对应物），所以只能靠类名重放。
 *
 * 从同一个字符串机械改写，不手抄第二份：手抄必然漂。
 * `@page` / `break-inside` 这类只在真打印下生效的规则留着无害。
 */
const printBlock = css.slice(css.indexOf("@media print{"));
const printAsClass = printBlock
  .replace(/^@media print\{/, "")
  .replace(/\}\s*$/, "")
  // @page 只在真打印下有意义，也不能套选择器前缀，直接丢掉
  .replace(/(^|\n)\s*@page\{[^}]*\}/g, "")
  // `:root` 的变量要挂到带类的根元素上才盖得住原值
  .replace(/(^|\n)\s*:root\{/, "$1html.print-media{")
  .replace(/(^|\n)\s{2}(?![@}])([^\n{]+)\{/g, (_m, nl, sel) => {
    const parts = sel.trim().split(/\s*,\s*/).map((one) =>
      // `html.print-media html` 选不中任何东西（html 里没有 html）。
      // 根元素自己要写成 `html.print-media`，body 保持后代选择器。
      one === "html" ? "html.print-media" : `html.print-media ${one}`);
    return `${nl}${parts.join(", ")}{`;
  });

const cssAll = css + `\n/* ── ⌘E 用：把上面那批打印规则挂到类上 ── */\n${printAsClass}\n`;

/**
 * stagger 预算：段数固定 5，末段 1.15s（GOAL.md §5.6 实测 —— 逐条到第 57 条要 6.35s）。
 * 延迟按「第几段」算而不是「第几条」，所以 lane 数变化不影响总时长。
 * App 侧的 Motion One 代码复用同一个 BANDS，两边节奏不许各写一份。
 */
export const STAGGER_BANDS = 5;
const BAND_MS = 230;
const bandDelay = (i, n) => Math.floor((i / Math.max(1, n)) * STAGGER_BANDS) * BAND_MS + 220;

/* ─────────────── 五段结构 ─────────────── */

/**
 * @param {object} view project-session.mjs 的投影结果
 * @returns {{css:string, body:string, sections:{sec1:string,sec2:string,sec3:string,sec4:string,sec5:string}}}
 */
export function renderView(view) {
  /* ─────────────── ① 项目头 + 改动 ─────────────── */

  const h = view.head;
  const started = new Date(h.startedAt);
  const ended = new Date(h.endedAt);
  const spanMin = Math.round((ended - started) / 60000);
  const fmt = (d) => d.toISOString().slice(0, 16).replace("T", " ");

  const sec1 = `
  <div class="top sec-anim" style="animation-delay:0ms">
    <div class="meta">
      <h1>${esc(h.repoName)}</h1>
      <div class="c2 dim mono">${esc(h.repo)}</div>
    </div>
    <div class="chips">
      <span class="chip">${icon("git-branch")}<b>${esc(h.branch ?? "—")}</b></span>
      <span class="chip">session <b class="mono">${esc(h.sessionId.slice(0, 8))}</b></span>
      <span class="chip">${fmt(started)} → ${fmt(ended)} · <b>${spanMin} 分钟</b></span>
    </div>
  </div>
  <div class="card pb sec-anim" style="animation-delay:60ms">
    <div class="hd">${icon("file-diff")}<h2>这是什么 session</h2>
      <span class="n c3 mono">${num(h.records)} 条记录 / ${(h.bytes / 1048576).toFixed(1)} MB</span></div>
    <dl class="kv">
      <div><dt>SHELL 调用</dt><dd>${num(h.shellCalls)}</dd></div>
      <div><dt>人类发话回合</dt><dd>${h.turns}</dd></div>
      <div><dt>工作区改动</dt><dd>${h.changedFiles.length ? `${h.changedFiles.length} 个文件` : "无未提交改动"}</dd></div>
      <div><dt>命中的 high-risk glob</dt><dd>${h.matchedGlobs.length ? esc(h.matchedGlobs.join(" ")) : "—"}</dd></div>
    </dl>
  </div>`;

  /* ─────────────── ② 该不该跑测试 ─────────────── */

  const v = view.verdict;
  // 判定条的三态取自 classification 本身，不另立标准：
  // fallback=true 说明证据不足退到保守档；risk=high_risk 说明改到了敏感路径。
  const verdictTone = v.fallback ? "warn" : v.risk === "high_risk" ? "err" : "ok";
  const verdictWord = v.fallback ? "INSUFFICIENT" : v.risk === "high_risk" ? "HIGH_RISK" : "SUPPORTED";

  const sec2 = `
  <div class="card pb sec-anim" style="animation-delay:140ms">
    <div class="hd">${icon("shield-check")}<h2>该跑哪一档</h2>
      <span class="n c3 mono">${esc(v.reason)}</span></div>
    <div class="verdict">
      <div class="vcell"><div class="t">判定</div>
        <div class="v">${badge(verdictTone, verdictWord)}</div></div>
      <div class="vcell"><div class="t">档位 PHASE</div>
        <div class="v mono">${esc(v.phase)}</div></div>
      <div class="vcell"><div class="t">风险 RISK</div>
        <div class="v">${dot(v.risk === "high_risk" ? "err" : "ok")}<span class="mono">${esc(v.risk)}</span></div></div>
      <div class="vcell"><div class="t">保守回退 FALLBACK</div>
        <div class="v">${dot(v.fallback ? "warn" : "ok")}<span class="mono">${v.fallback}</span></div></div>
      <div class="vcell"><div class="t">全量测试文件</div>
        <div class="v mono">${v.testFiles}</div></div>
    </div>
    <div class="cmds">
      <div class="cmdrow"><span class="tier">full</span>
        <span class="cmd mono on">${esc(v.full.join(" "))}</span></div>
      <div class="cmdrow"><span class="tier">affected</span>
        ${v.affected
          ? `<span class="cmd mono on">${esc(v.affected.join(" "))}</span>
             <span class="c3 dim2" style="flex:none">← package.json <b class="mono">${esc(v.narrowerScript)}</b></span>`
          : `<span class="cmd mono off">仓库未声明更窄的一档</span>`}</div>
    </div>
    <div class="c3 dim2" style="padding:9px 4px 0">
      各档命令只从仓库自己的 package.json 读，不合成命令：合成出来的目标在 transcript 里看着也像验证，
      而那正是这套策略要抓的失败。
    </div>
  </div>`;

  /* ─────────────── ③ 决策流 ─────────────── */

  const f = view.flow;


  const laneHtml = f.lanes.map((lane, i) => {
    const delay = bandDelay(i, f.lanes.length);
    if (lane.kind === "quiet") {
      // 多数态：一条刻度线代表 count 条放行。observe 的刻度画高一档 —— 它真的跑了测试
      const ticks = [];
      for (let k = 0; k < lane.count; k += 1) {
        const obs = k < lane.observed;
        ticks.push(`<i class="${obs ? "tk-obs" : ""}" style="animation-delay:${delay + k * 6}ms"></i>`);
      }
      return `<div class="quiet">
        <span class="ix c3 dim2" style="flex:none;width:38px;text-align:right">${lane.from}–${lane.to}</span>
        <span class="ticks">${ticks.join("")}</span>
        <span class="c3 dim2">放行 ${lane.count} 条${lane.observed ? ` · 其中 ${lane.observed} 条真跑了测试` : ""}</span>
      </div>`;
    }
    const tone = lane.kind === "blind" ? "warn" : lane.kind === "rewrite" ? "ok" : "err";
    const rewriteRow = lane.rewrite && lane.rewrite.applied === false
      ? `<div class="rw"><div class="rwrow">
           ${icon("replace", "ar")}
           <span class="dim2">未改写 · ${esc(declinedLabel(lane.rewrite.declinedReason))}</span>
         </div></div>`
      : "";
    // 三通道在一行里凑齐：形状(dot) + 符号(mk) + 枚举名(rc)。
    // 少了符号这一路，黑白件上 deny 与 rewrite 只剩形状可分，冗余度不够。
    return `<div class="lane"><div class="blk blk-${lane.kind}" style="animation-delay:${delay}ms;flex:1 1 auto">
        <span class="ix mono">${lane.index}</span>
        <span class="why">${dot(tone)}<b class="mk mk-${tone}">${MARK[tone]}</b><span>${esc(lane.label)}</span></span>
        <span class="cm mono">${esc(lane.brief)}</span>
        <span class="rc mono">${esc(lane.reasonCode.replace(/^command_semantics_incomplete:/, "…:"))}</span>
      </div></div>${rewriteRow}`;
  }).join("\n");

  const sec3 = `
  <div class="card pb sec-anim" style="animation-delay:200ms">
    <div class="hd">${icon("eye")}<h2>工具拦了什么</h2>
      <span class="n c3 mono">${num(f.counts.total)} 条决策 · 放行 ${(f.quietShare * 100).toFixed(1)}%</span></div>
    <div class="legend">
      <b><i class="lg" style="background:var(--lineStrong)"></i>放行刻度（高=真跑了测试）</b>
      <b><i class="lg" style="background:var(--errBg);border:1px solid #3a1520"></i>拦下（设计意图）</b>
      <b><i class="lg" style="background:#17150f;border:1px solid #3a2a10"></i>盲区（读不懂命令）</b>
      <b>共 ${f.lanes.length} 段 · 一条刻度 = 一次调用</b>
    </div>
    <div class="flow">${laneHtml}</div>
  </div>`;

  /* ─────────────── ④ 预算刻度 ─────────────── */

  const gaugeHtml = view.budget.map((g, i) => {
    const ratio = g.cap ? g.used / g.cap : 0;
    // 门槛是判定不是进度：满了就是满了，画 err；未满不按比例渐变
    const tone = ratio >= 1 ? "err" : ratio >= 0.5 ? "warn" : "ok";
    const meter = g.countable ? segments(g.used, g.cap, tone) : bullet(g.used, g.cap, tone);
    return `<div class="g">
      <div class="gt">
        <span class="l">${esc(g.label)}</span>
        <span class="r" style="animation-delay:${520 + i * 70}ms">${num(g.used)}<span class="cap"> / ${num(g.cap)} ${esc(g.unit)}</span></span>
      </div>
      ${meter}
      ${ratio >= 1 ? `<div class="note">已到上限，后续同类命令一律拦下</div>`
        : g.countable ? `<div class="note">还剩 ${g.cap - g.used} ${esc(g.unit)}</div>`
        : `<div class="note">连续量，未实测耗时则恒为 0</div>`}
    </div>`;
  }).join("\n");

  const sec4 = `
  <div class="card pb sec-anim" style="animation-delay:430ms">
    <div class="hd">${icon("gauge")}<h2>预算余量</h2>
      <span class="n c3 mono">${view.verdict.fallback ? "FALLBACK_BUDGET" : "DEFAULT_BUDGET"}</span></div>
    <div class="gauges">${gaugeHtml}</div>
    <div class="c3 dim2" style="padding:9px 4px 0">一格 = 一次样本，条带长度就是上限本身；不是进度条，满格代表判定翻转而非任务完成。</div>
  </div>`;

  /* ─────────────── ⑤ 真跑了什么 + 诚实标注 ─────────────── */

  const r = view.result;

  const execHtml = r.executed.length
    ? r.executed.map((x) => `<div class="row">
        ${dot(x.outcome === "failed" ? "err" : "ok")}
        <span class="g1 mono c2">${esc(x.brief)}</span>
        <span class="c3 dim2 mono" style="flex:none">${esc(x.outcome)}</span>
      </div>`).join("")
    : `<div class="row"><span class="g1 dim c2">这个 session 没有一次测试真正执行</span></div>`;

  const blindHtml = r.blindSpots.length
    ? r.blindSpots.map((b) => `<div class="bsi">
        <div class="h">${badge("warn", b.reasonCode.replace(/^command_semantics_incomplete:/, ""))}
          <span class="c2 sec">${esc(b.label)}</span>
          <span class="c3 dim2 mono" style="margin-left:auto">#${b.index}</span></div>
        <div class="cmdx mono">${esc(b.brief)}</div>
      </div>`).join("")
    : `<div class="row"><span class="g1 dim c2">无盲区</span></div>`;

  const declinedHtml = r.declined.map((d) => `<div class="row">
      ${dot("warn")}
      <span class="g1 c2">${esc(d.label)}</span>
      <span class="mono" style="flex:none;font-weight:600">${d.count} 次</span>
    </div>`).join("");

  const sec5 = `
  <div class="two sec-anim" style="animation-delay:500ms">
    <div class="card pb">
      <div class="hd">${icon("shield-check")}<h2>真正执行了什么</h2>
        <span class="n c3 mono">${r.executed.length} / ${num(f.counts.total)}</span></div>
      <div class="rows">${execHtml}</div>
      ${r.declined.length ? `<div class="hd" style="padding-top:12px">${icon("replace")}<h2>该改写却没改写</h2></div>
        <div class="rows">${declinedHtml}</div>` : ""}
    </div>
    <div class="card pb">
      <div class="hd">${icon("triangle-alert")}<h2>盲区：工具自己读不懂的命令</h2>
        <span class="n c3 mono">${r.blindSpots.length} 条</span></div>
      <div class="bs">${blindHtml}</div>
    </div>
  </div>
  <div class="card pb sec-anim" style="animation-delay:560ms">
    <div class="hd">${icon("ban")}<h2>这张图不能证明什么</h2></div>
    <div class="inset honest">
      <div><b>${esc(r.honesty.sampleNote)}</b> —— 单个 session 的计数不能外推成策略有效性，任何 delta 都没有对照组。</div>
      ${r.honesty.durationUnmeasured ? `<div><b>耗时未实测</b> —— 即时耗时预算读到 0，因为本机语料没有记录测试真实墙钟时间；所以这里不画任何效率结论。</div>` : ""}
      <div><b>${num(r.honesty.outcomeUnknown)} 条结果未知</b> —— 命令退出码在 transcript 里不可得，"放行"只代表没被拦，不代表跑过且通过。</div>
      <div>盲区一栏是<b>工具自己的缺陷</b>，不是 agent 的违规：命令只是提到了 runner 名字就被结构解析器拒了。</div>
    </div>
  </div>`;


  const body = `${sec1}
${sec2}
${sec3}
${sec4}
${sec5}`;

  return { css, body, sections: { sec1, sec2, sec3, sec4, sec5 } };
}

/**
 * 屏 3：单条决策的详情（GOAL.md §5.3）。
 *
 * 存在的理由是「让人有本钱反驳结论」：光说"这条被拦了"没法核对，
 * 得能看到完整原始命令、判定当时的预算快照、以及 agent 自己声明的意图。
 * 前两屏都是聚合视图，这里是唯一能落到单次调用的地方。
 *
 * @param {object} d  evaluateSession 的单条 decision
 * @param {object} call session.calls 里对应的原始调用（可能为 null）
 * @param {object} ctx { budget, config }
 */
export function renderDecision(d, call, ctx) {
  const tail = (code) => code.replace(/^command_semantics_incomplete:/, "");
  const tone = d.blindSpot ? "warn" : d.decision === "deny" ? "err" : d.decision === "rewrite" ? "ok" : "ok";
  const runner = Array.isArray(d.runner) ? d.runner.join(" ") : d.runner;

  // 预算快照是「判定当时」的，不是 session 结束时的 —— 这是它能解释判定的前提
  const snap = d.budget ?? {};
  const rows = [
    ["测试执行", `${snap.testExecutions ?? 0} / ${ctx.budget.max_test_executions}`],
    ["验证回合", `${(snap.testTurns ?? []).length} / ${ctx.budget.max_verification_turns}`],
    ["失败回合", `${(snap.failedTestTurns ?? []).length} / ${ctx.budget.max_failed_test_turns}`],
    ["即时耗时", `${snap.immediateDurationMs ?? 0} / ${ctx.budget.max_immediate_duration_ms} ms`],
  ];

  const rewriteBlock = d.rewrite
    ? `<div class="card pb">
        <div class="hd">${icon("replace")}<h2>改写</h2></div>
        ${d.rewrite.applied
          ? `<div class="rows">
               <div class="row"><span class="tier">before</span><span class="g1 mono c2">${esc(d.command)}</span></div>
               <div class="row"><span class="tier">after</span><span class="g1 mono c2">${esc((d.rewrite.to ?? []).join(" "))}</span></div>
               <div class="row"><span class="tier">到档</span><span class="g1 mono c2">${esc(d.rewrite.toTier ?? "—")}</span></div>
             </div>`
          : `<div class="inset honest">
               <div>${dot("warn")}<b>未改写</b> —— ${esc(declinedLabel(d.rewrite.declinedReason))}</div>
               <div class="dim2">原判定 <span class="mono">${esc(tail(d.rewrite.fromReasonCode ?? ""))}</span> 保持不变。</div>
             </div>`}
      </div>`
    : "";

  return `<div class="wrap">
  <div class="top">
    <div class="meta">
      <h1>决策 #${d.index}</h1>
      <div class="c2 dim mono">${esc(tail(d.reasonCode))}</div>
    </div>
    <div class="chips">
      <span class="chip">${dot(tone)}<b>${esc(d.decision)}</b></span>
      <span class="chip">tier <b class="mono">${esc(d.tier)}</b></span>
      ${runner ? `<span class="chip">runner <b class="mono">${esc(runner)}</b></span>` : ""}
      ${call?.turnId ? `<span class="chip">${esc(call.turnId)}</span>` : ""}
    </div>
  </div>
  <div class="card pb">
    <div class="hd">${icon("eye")}<h2>原始命令</h2>
      ${call?.timestamp ? `<span class="n c3 mono">${esc(call.timestamp.slice(0, 19).replace("T", " "))}</span>` : ""}</div>
    <div class="inset"><div class="cmdx mono" style="white-space:pre-wrap">${esc(d.command)}</div></div>
    ${call?.description ? `<div class="c3 dim2" style="padding:9px 4px 0">agent 自己声明的意图：${esc(call.description)}</div>` : ""}
    ${call?.cwd ? `<div class="c3 dim2" style="padding:4px 4px 0">工作目录 <span class="mono">${esc(call.cwd)}</span></div>` : ""}
  </div>
  ${rewriteBlock}
  <div class="card pb">
    <div class="hd">${icon("gauge")}<h2>判定当时的预算快照</h2></div>
    <div class="rows">
      ${rows.map(([k, v]) => `<div class="row"><span class="tier">${esc(k)}</span><span class="g1 mono c2">${esc(v)}</span></div>`).join("")}
    </div>
  </div>
  ${d.blindSpot
    ? `<div class="card pb">
         <div class="hd">${icon("triangle-alert")}<h2>为什么这条算工具的缺陷</h2></div>
         <div class="inset honest">
           <div>命令里出现了 <b class="mono">${esc(runner)}</b> 字样，松正则据此认为它是测试命令，
             但严格 tokenizer 无法把它解析成单一 runner 调用，于是判 <span class="mono">${esc(tail(d.reasonCode))}</span>。</div>
           <div class="dim2">两者不一致才是成因；命令本身可能根本没在跑测试。</div>
         </div>
       </div>`
    : ""}
</div>`;
}

/** CSS 不依赖 view，App 构建器要单独取用（外壳一次注入，切 session 不重发） */
// `css` 是交付报告用的原样（契约锁的是这份）；`cssAll` 多挂一份 .print-media
// 类规则，只给 App 外壳用 —— ⌘E 靠它把打印配色套上。
export { css, cssAll, T, MARK, esc, icon, num };
