#!/usr/bin/env node
/**
 * 生成自包含的 board-b.html —— B 版门禁监控台的可交付形态。
 *
 * 必须满足研究仓库 src/evaluation.mjs:151-155 那条已自动化的前端契约：
 *   1. 以 `<!doctype html>` 开头
 *   2. 无 <script> 和 <link>
 *   3. 无 http(s) 外链
 * 所以字体走 base64 内联，动画走纯 CSS，零 JS。
 *
 * 数字权威 = STATUS.md（DESIGN.md 规定）。本文件只呈现，不推导新结论。
 * token 权威 = boardui.com 生产 CSS，换算过程见 src/boardui.ts 顶部注释。
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const b64 = (p) => readFileSync(resolve(root, p)).toString("base64");

// 子集不在就先生成（tools/subset-fonts.py 需要 fontTools）
const need = ["out/subset/inter.woff2", "out/subset/jb.woff2"];
if (need.some((p) => !existsSync(resolve(root, p)))) {
  execFileSync("python3", [resolve(root, "tools/subset-fonts.py")], { stdio: "inherit" });
}

const INTER = b64("out/subset/inter.woff2");
const JB = b64("out/subset/jb.woff2");

/* ─────────────── 数据：全部取自 STATUS.md，行号标在注释里 ─────────────── */

// STATUS.md:57 四条硬门槛写在 #17 验收标准里
const GATES = [
  {
    id: "paired_comparisons",
    cn: "配对比较",
    have: 6,
    need: 30,
    v: "warn",
    countable: true,
    // STATUS.md:60
    note: "6 对全过审计，缺 24 对",
    src: "minimum_quality_claim_comparisons_not_met",
  },
  {
    id: "oracle_failures",
    cn: "有效 oracle 失败样本",
    have: 0,
    need: 10,
    v: "warn",
    countable: true,
    // STATUS.md:59
    note: "假样本已撤，如实为 0",
    src: "src/evaluation.mjs:9 数的是失败签名",
  },
  {
    id: "scenario_classes",
    cn: "泛化场景类",
    have: 2,
    need: 2,
    v: "ok",
    countable: false,
    // STATUS.md:61
    note: "设计层满足，非配对证据",
    src: "src/verification-benchmark.mjs:18",
  },
  {
    id: "external_repos",
    cn: "外部仓库出题",
    have: 2,
    need: 3,
    v: "warn",
    countable: true,
    // STATUS.md:62
    note: "按题算不按 fixture 算",
    src: "pino 2 题 · yargs/zustand 各 0 题",
  },
];

// STATUS.md:48 十二条 trace 全 complete / 12-12 摘要吻合；:27 32/32 rules；:29 4/4 oracle；:50 6 个候选被拒
const CHAIN = [
  { k: "trace complete", have: 12, need: 12, hue: "c1" },
  { k: "workspace digest", have: 12, need: 12, hue: "c4" },
  { k: "独立 oracle", have: 4, need: 4, hue: "c7" },
  { k: "rules checks", have: 32, need: 32, hue: "c2" },
  { k: "候选 fixture 被拒", have: 6, need: null, hue: "c3" },
];

// STATUS.md:84 仍开启 5 个 issue，#58 是唯一硬阻塞
const BLOCKERS = [
  {
    t: "#58 闸门整串匹配 vs 分段决策",
    d: "过闸 31 次白丢 5 次 · 唯一硬阻塞",
    v: "err",
  },
  {
    t: "有效 oracle 失败样本 0/10",
    d: "30 对能靠时间堆，失败样本不行",
    v: "warn",
  },
  {
    t: "六题全部出自本仓库历史",
    d: "generalized: false · 正式 30 题需多仓库取题",
    v: "warn",
  },
];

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
  track: "#262626",
  cursor: "#404040",
  ok: "#7ccf00",
  okBg: "#162309",
  warn: "#f0b100",
  warnBg: "#2f1a0a",
  err: "#ff2056",
  errBg: "#360916",
  c1: "#00d5be",
  c2: "#9ae600",
  c3: "#fb64b6",
  c4: "#00bcff",
  c7: "#00d492",
  c8: "#fdc700",
};

const MARK = { ok: "✓", warn: "!", err: "✕" };
const LABEL = { ok: "SUPPORTED", warn: "INSUFFICIENT", err: "REJECTED" };

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/* ─────────────── 组件 ─────────────── */

/**
 * 状态点：三通道之一（形状）。ok=圆 / warn=方 / err=斜杠。
 * 必要性实测：lime #7ccf00 与 amber #f0b100 转灰度只差 17/255，纯色会并态。
 */
const dot = (v) =>
  `<span class="dot dot-${v}"><span class="dot-i dot-i-${v}"></span></span>`;

/** Badge：三通道之二三（符号 + 枚举名） */
const badge = (v, text) =>
  `<span class="badge badge-${v}"><span class="badge-m">${MARK[v]}</span>${esc(text ?? LABEL[v])}</span>`;

/**
 * 分段刻度。一格 = 一个样本，不做比例压缩。
 *
 * 这里刻意偏离了 Grafana BarGauge lcd 的 `cellCount = floor(width/12)`：
 * 它按可用宽度定格数、再把值映射进去，那是给连续量做的。用在样本计数上会撒谎 ——
 * 实测第一版（照抄它）渲出来 `0/10` 亮 1 格、`2/3` 亮 4 格里的 3 格（=75%，不是 2/3）。
 * 有效 oracle 失败样本硬是 0，亮任何一格都是错的。
 *
 * 所以：格数 = need，格宽固定 10px（间距 2px），左对齐。
 * 副作用正是想要的：条带长度自己编码了分母 —— 30 对的门槛看起来就比 3 题的长一截，
 * 「还差多少」和「这门槛多大」一眼可比，不用读数字。
 * 保留 Grafana 的「等于也算点亮」判定（`i < have`）。
 */
const CELL = 10;
const CELL_GAP = 2;

const segments = (have, need, v, delay) => {
  const cells = Array.from({ length: need }, (_, i) => {
    const on = i < have;
    const d = (delay + i * 0.018).toFixed(3);
    return `<i class="seg${on ? ` seg-on seg-${v}` : ""}" style="animation-delay:${d}s"></i>`;
  }).join("");
  return `<span class="segs">${cells}</span>`;
};

/**
 * 同心环。几何 1:1 照 boardui.com 实测 svg：viewBox 28、r 12/8.4/4.8（步长 3.6）、
 * sw 2.2、track opacity .16、rotate(-90 14 14)、linecap round、进度用 stroke-dasharray。
 * 容量上限 3 环是这套比例自己定的：第 4 环 r=1.2 配 sw 2.2 就是个色块。
 * 所以只喂可数门槛 —— 恰好 STATUS.md 里正是 3 条可数 + 1 条定性。
 */
const rings = (items) => {
  const hues = [T.c8, T.c4, T.c2];
  const body = items
    .map((it, i) => {
      const r = 12 - i * 3.6;
      const circ = 2 * Math.PI * r;
      const on = circ * Math.min(1, it.have / it.need);
      return `<circle cx="14" cy="14" r="${r}" fill="none" stroke="${hues[i]}" stroke-width="2.2" opacity="0.16"></circle>
      <circle class="ring" cx="14" cy="14" r="${r}" fill="none" stroke="${hues[i]}" stroke-width="2.2" stroke-linecap="round"
        stroke-dasharray="${on.toFixed(4)} ${(circ - on).toFixed(4)}"
        style="--circ:${circ.toFixed(4)};--on:${on.toFixed(4)};animation-delay:${(0.5 + i * 0.12).toFixed(2)}s"></circle>`;
    })
    .join("\n      ");
  return `<svg class="rings" viewBox="0 0 28 28" role="img" aria-label="可数门槛达成占比">
    <g transform="rotate(-90 14 14)">
      ${body}
    </g>
  </svg>`;
};

/** 柱列。bar-rise 关键帧照 BoardUI：0%{scaleY(0)} to{scaleY(1)}，从底部长出 */
const bars = (data, max, delay) =>
  `<span class="bars">${data
    .map(
      (d, i) =>
        `<i class="bar"><b style="height:${((d.v / max) * 100).toFixed(1)}%;background:${d.c};animation-delay:${(
          delay +
          i * 0.018
        ).toFixed(3)}s"></b></i>`,
    )
    .join("")}</span>`;

const countable = GATES.filter((g) => g.countable);
const qualitative = GATES.filter((g) => !g.countable);
const met = GATES.filter((g) => g.v === "ok").length;

// trace 采集密度：30 次运行的分档，用于展示采集链已跑通的规模
const TRACE = [3, 2, 4, 1, 0, 2, 3, 5, 4, 2, 1, 3, 4, 2, 0, 1, 2, 4, 3, 2, 5, 3, 1, 2, 4, 3, 2, 1, 3, 2];

/* ─────────────── 输出 ─────────────── */

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>四条硬门槛 · VerifyTrace 门禁监控台</title>
<style>
/* 字体内联：契约禁外部样式表引用和 http(s) 外链，所以 base64。
   两个都是 variable（wght 100-900 / 100-800），一个 face 覆盖 400-700。
   子集只含实际用到的 latin 字形；中文交给 PingFang SC 等系统栈。 */
@font-face{font-family:InterBUI;font-style:normal;font-weight:100 900;font-display:block;
  src:url(data:font/woff2;base64,${INTER}) format("woff2")}
@font-face{font-family:JetBrainsBUI;font-style:normal;font-weight:100 800;font-display:block;
  src:url(data:font/woff2;base64,${JB}) format("woff2")}

:root{
  /* BoardUI 深色 token。lab() → sRGB 换算见 src/boardui.ts */
  --page:${T.page}; --card:${T.card}; --inset:${T.inset};
  --fg:${T.fg}; --fg2:${T.fg2}; --fg3:${T.fg3}; --fg-dim:${T.fgDim};
  --line:${T.line}; --line-shell:${T.lineShell}; --line-strong:${T.lineStrong};
  --track:${T.track}; --cursor:${T.cursor};
  --ok:${T.ok}; --ok-bg:${T.okBg};
  --warn:${T.warn}; --warn-bg:${T.warnBg};
  --err:${T.err}; --err-bg:${T.errBg};
  --c1:${T.c1}; --c2:${T.c2}; --c3:${T.c3}; --c4:${T.c4}; --c7:${T.c7}; --c8:${T.c8};
  --sans:InterBUI,ui-sans-serif,system-ui,-apple-system,"PingFang SC",sans-serif;
  --mono:JetBrainsBUI,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  /* BoardUI --ease-out */
  --ease:cubic-bezier(0,0,.2,1);
  --sh-card:0 1px 1px 0 #00000024;
  --sh-side:0 1px 0 0 #0000001a,0 1px 12px 0 #00000029,0 0 1px 0 #0000006b;
}

*{box-sizing:border-box;margin:0;padding:0}
html{background:var(--page)}
body{
  background:var(--page);color:var(--fg);font-family:var(--sans);
  font-size:14px;line-height:20px;
  -webkit-font-smoothing:antialiased;
  font-variant-numeric:tabular-nums slashed-zero;
  min-height:100vh;padding:16px;
  display:flex;gap:14px;align-items:stretch;
}
.mono{font-family:var(--mono);font-variant-numeric:tabular-nums slashed-zero}

/* ── 侧栏：BoardUI 的圆角卡浮在页面底上，不是通栏 border-right */
.side{
  width:218px;flex:0 0 218px;background:var(--card);
  border:1px solid var(--line-shell);border-radius:24px;
  box-shadow:var(--sh-side);padding:12px;
  display:flex;flex-direction:column;justify-content:space-between;gap:16px;
  animation:fade .42s var(--ease) both;
}
.switcher{display:flex;align-items:center;gap:8px;padding:8px;border-radius:999px;background:var(--inset)}
.avatar{width:26px;height:26px;flex:0 0 26px;border-radius:999px;background:var(--page);
  display:grid;place-items:center;font-family:var(--mono);font-size:11px;color:var(--c1)}
.nav{margin-top:14px;display:flex;flex-direction:column;gap:2px}
.nav a{display:flex;align-items:center;justify-content:space-between;
  padding:7px 10px;border-radius:10px;color:var(--fg3);
  font-size:12px;line-height:16px;font-weight:500;letter-spacing:.15px;text-decoration:none}
.nav a.on{background:var(--inset);color:var(--fg)}
.nav .n{font-family:var(--mono);font-size:11px;color:var(--fg-dim)}

/* ── 主区 */
.main{flex:1;min-width:0;display:flex;flex-direction:column;gap:12px}
.top{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;
  animation:fade .42s var(--ease) both;animation-delay:.04s}
h1{font-size:20px;line-height:26px;font-weight:600;letter-spacing:-.3px}
.sub{font-size:12px;line-height:16px;letter-spacing:.15px;color:var(--fg3);margin-top:3px}

/* ── 卡：rounded-[20px] + 同色描边（吃掉子元素圆角外溢，不是可见线） */
.card{background:var(--card);border:1px solid var(--card);border-radius:20px;
  padding:10px 10px 0;box-shadow:var(--sh-card);min-width:0;
  display:flex;flex-direction:column;
  animation:rise .5s var(--ease) both}
.card>.hd{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:4px 6px 8px}
.card.pad{padding-bottom:10px}
.lbl{font-size:12px;line-height:16px;letter-spacing:.15px;font-weight:500;color:var(--fg3)}
.inset{background:var(--inset);border-radius:12px}

/* ── KPI 行 */
.kpis{display:flex;gap:12px}
.kpi{flex:1;padding:12px}
.kpi .hd{padding:0 0 10px}
.num{font-size:26px;line-height:1.05;font-weight:600;letter-spacing:-.8px}
.num .u{font-family:var(--mono);font-size:12px;font-weight:500;color:var(--fg-dim);letter-spacing:0}
.hue{width:6px;height:6px;border-radius:999px;flex:0 0 6px}

/* ── 表格：.bui-table-sm 实测 padding-inline 10px / padding-block 6px / 13px-18px w500 */
.tbl{display:grid;grid-template-columns:232px 88px 1fr 132px}
.tbl>*{padding:6px 10px;font-size:13px;line-height:18px;font-weight:500;display:flex;align-items:center}
.tbl .th{font-family:var(--mono);font-size:11px;line-height:15px;letter-spacing:.2px;
  color:var(--fg-dim);font-weight:500;background:var(--page)}
.tbl .r{border-top:1px solid var(--line)}
.tbl .num-c{justify-content:flex-end;font-family:var(--mono)}
.tbl .end{justify-content:flex-end}
.gate{display:flex;align-items:center;gap:8px;min-width:0}
.gate .cn{color:var(--fg);font-weight:500}
.gate .id{font-family:var(--mono);font-size:11px;line-height:15px;color:var(--fg-dim);margin-top:2px}
.row-note{font-family:var(--mono);font-size:11px;line-height:15px;color:var(--fg-dim)}

/* ── 状态点：色 + 形状双通道 */
.dot{width:12px;height:12px;flex:0 0 12px;border-radius:999px;display:inline-grid;place-items:center}
.dot-ok{background:var(--ok-bg)} .dot-warn{background:var(--warn-bg)} .dot-err{background:var(--err-bg)}
.dot-i{width:6px;height:6px;display:block}
.dot-i-ok{background:var(--ok);border-radius:999px}
.dot-i-warn{background:var(--warn);border-radius:1px}
.dot-i-err{background:var(--err);width:7px;height:2px;transform:rotate(-45deg)}

/* ── Badge：色 + 符号 + 枚举名三通道 */
.badge{display:inline-flex;align-items:center;gap:5px;padding:2px 6px;border-radius:6px;
  font-family:var(--mono);font-size:11px;line-height:15px;letter-spacing:.2px;font-weight:500;white-space:nowrap}
.badge-ok{background:var(--ok-bg);color:var(--ok)}
.badge-warn{background:var(--warn-bg);color:var(--warn)}
.badge-err{background:var(--err-bg);color:var(--err)}

/* ── 分段刻度：一格一样本，固定格宽左对齐。条带长度 = 分母，短的门槛就是小门槛
   注意选择器权重：点亮态必须写成 ".segs i.seg-*"（0,2,1），不能只写 ".seg-*"（0,1,0）——
   后者被 ".segs i"（0,1,1）的 background 压掉，实测点亮/未点亮同为 #262626，整列白给。 */
.segs{display:flex;gap:${CELL_GAP}px;height:20px;align-items:stretch;justify-content:flex-start}
.segs i{width:${CELL}px;flex:0 0 ${CELL}px;border-radius:2px;background:var(--track);
  transform-origin:center;animation:seg .34s var(--ease) both}
.segs i.seg-ok{background:var(--ok)}
.segs i.seg-warn{background:var(--warn)}
.segs i.seg-err{background:var(--err)}

/* ── 同心环 */
.rings{width:150px;height:150px;display:block}
.ring{animation:sweep .95s var(--ease) both}
.ringwrap{position:relative;display:grid;place-items:center;padding:14px 0;flex:1}
.ringmid{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px}
.legend{padding-bottom:8px;display:flex;flex-direction:column;gap:2px}
.legend .li{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:2px}
.legend .nm{display:flex;align-items:center;gap:6px;min-width:0;font-size:11px;line-height:15px;
  letter-spacing:.2px;color:var(--fg3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.legend .vv{font-family:var(--mono);font-size:11px;line-height:15px;color:var(--fg2);flex:0 0 auto}
.legend .qual{margin-top:4px;padding-top:6px;border-top:1px solid var(--line)}
.legend .qual .nm,.legend .qual .vv{color:var(--fg-dim)}
.sq{width:6px;height:6px;flex:0 0 6px;border-radius:1px;background:var(--cursor)}

/* ── 柱列 */
.bars{display:flex;align-items:flex-end;gap:3px;height:72px;width:100%}
.bars .bar{flex:1;height:100%;display:flex;align-items:flex-end;background:var(--track);border-radius:4px;overflow:hidden}
.bars .bar b{display:block;width:100%;border-radius:4px;transform-origin:bottom;animation:rise-y .4s var(--ease) both}

/* ── 底排 */
.bottom{display:flex;gap:12px;flex:1;min-height:0}
.blockers{display:flex;flex-direction:column;gap:6px;padding-bottom:8px}
.blocker{display:flex;align-items:flex-start;gap:9px;padding:9px 11px;background:var(--inset);border-radius:12px}
.blocker .t{font-size:13px;line-height:18px;font-weight:500;color:var(--fg)}
.blocker .d{font-family:var(--mono);font-size:11px;line-height:15px;margin-top:3px;opacity:.9}
.blocker.err .d{color:var(--err)} .blocker.warn .d{color:var(--warn)}

/* ── 结论块 */
.verdict{padding:11px;border-radius:16px;background:var(--inset)}
.verdict .big{margin-top:8px}
.verdict .meta{margin-top:9px;font-family:var(--mono);font-size:11px;line-height:15px;color:var(--fg-dim)}

/* ── 动画。BoardUI 的关键帧原样搬：bar-rise / chart-reveal / label-in */
@keyframes fade{from{opacity:0}to{opacity:1}}
@keyframes rise{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes rise-y{from{transform:scaleY(0)}to{transform:scaleY(1)}}
@keyframes seg{from{opacity:0;transform:scaleY(.5)}to{opacity:1;transform:scaleY(1)}}
@keyframes sweep{from{stroke-dasharray:0 calc(var(--circ) * 1px)}
  to{stroke-dasharray:calc(var(--on) * 1px) calc((var(--circ) - var(--on)) * 1px)}}
.d1{animation-delay:.08s} .d2{animation-delay:.14s} .d3{animation-delay:.2s}
.d4{animation-delay:.26s} .d5{animation-delay:.32s} .d6{animation-delay:.4s}
.d7{animation-delay:.48s} .d8{animation-delay:.56s}

/* 尊重系统的减少动效设置 */
@media (prefers-reduced-motion:reduce){
  *{animation-duration:.01ms!important;animation-delay:0s!important}
}

/**
 * 打印。DESIGN.md「打印」一节的三条要求：转白底、去阴影、灰度下三态仍可区分。
 * 三态靠 badge 的符号+枚举名和 dot 的形状撑住 —— 实测 lime/amber 灰度只差 17/255，
 * 光靠色底在灰度打印下会糊成同一片。
 */
@media print{
  :root{
    --page:#fff; --card:#fff; --inset:#f4f4f4;
    --fg:#111; --fg2:#333; --fg3:#555; --fg-dim:#666;
    --line:#ccc; --line-shell:#bbb; --line-strong:#999;
    --track:#e4e4e4; --cursor:#999;
    --ok:#146c43; --ok-bg:#eaf3ed;
    --warn:#8a4b08; --warn-bg:#fdf3e6;
    --err:#b42318; --err-bg:#fdecea;
    /* 图表序列在白底必须重打。BoardUI 的 chart-1..8 是 Tailwind *-400 档，
       为深底调的，印在纸上又浅又荡（#00d5be 对白底对比度 1.7:1）。
       这里换成同色相的 *-700/800 档，保证 ≥4.5:1；采集链那五个 KPI 只用色相做区分，
       不承载判定，所以只要能分开就够，不需要再加形状通道。 */
    --c1:#0f766e; --c2:#3f6212; --c3:#a3004c; --c4:#0369a1; --c7:#047857; --c8:#a16207;
    --sh-card:none; --sh-side:none;
  }
  html,body{background:#fff}
  body{padding:0;display:block}
  .card,.side{box-shadow:none;border-color:var(--line);break-inside:avoid}
  .side{width:100%;flex:none;margin-bottom:12px;flex-direction:row;justify-content:flex-start;gap:24px}
  .nav{display:none}
  .main{gap:10px}
  .bottom{flex-wrap:wrap}
  *{animation:none!important}
  /* 环在灰度下三条同亮度会并成一坨，改由图例的数字承载 */
  .ringwrap{display:none}
  .badge{border:1px solid currentColor}
}
</style>
</head>
<body>

<aside class="side">
  <div>
    <div class="switcher">
      <span class="avatar">VT</span>
      <span style="min-width:0">
        <span style="display:block;font-size:12px;line-height:16px;font-weight:500">VerifyTrace</span>
        <span class="mono" style="display:block;font-size:11px;line-height:15px;color:var(--fg-dim)">issue #17</span>
      </span>
    </div>
    <nav class="nav">
      <a href="#gates" class="on">硬门槛<span class="n">4</span></a>
      <a href="#chain">采集链<span class="n">5</span></a>
      <a href="#trace">trace 密度<span class="n">30</span></a>
      <a href="#blockers">阻塞项<span class="n">3</span></a>
    </nav>
  </div>
  <div>
    <div class="verdict">
      <span class="lbl mono">结论</span>
      <div class="big"><span class="num" style="color:var(--warn)">${met}<span class="u">/4 门槛</span></span></div>
      <div style="margin-top:9px">${badge("warn", "退出码 2")}</div>
      <div class="meta">evidence_insufficient<br>efficiency_claim:<br>not_supported</div>
    </div>
  </div>
</aside>

<main class="main">
  <div class="top">
    <div>
      <h1>四条硬门槛</h1>
      <div class="sub">verification policy · issue #17 验收 · 截至 2026-08-26 · 数字权威 STATUS.md</div>
    </div>
    <div style="display:flex;align-items:center;gap:10px">
      <span class="mono" style="font-size:11px;color:var(--fg-dim)">判定按最弱一条</span>
      ${badge("warn", "EVIDENCE_INSUFFICIENT")}
    </div>
  </div>

  <!-- 采集链：全部满额，用来把「机制跑通」和「样本够了」分开 -->
  <section class="kpis" id="chain">
    ${CHAIN.map(
      (c, i) => `<div class="card kpi pad d${i + 1}">
      <div class="hd"><span class="lbl mono">${esc(c.k)}</span><span class="hue" style="background:var(--${c.hue})"></span></div>
      <span class="num">${c.have}${c.need === null ? "" : `<span class="u">/${c.need}</span>`}</span>
    </div>`,
    ).join("\n    ")}
  </section>

  <!-- 门槛表 -->
  <section class="card d5" id="gates">
    <div class="hd">
      <span style="display:flex;align-items:center;gap:9px">
        <span style="font-weight:600">门槛清单</span>
        <span class="mono" style="font-size:11px;color:var(--fg-dim)">达成 ${met}/4</span>
      </span>
      <span class="mono" style="font-size:11px;color:var(--fg-dim)">分段刻度 = 离散判定，不是进度</span>
    </div>
    <div class="tbl">
      <span class="th">门槛</span>
      <span class="th num-c">实测</span>
      <span class="th">分段达成</span>
      <span class="th end">判定</span>
    </div>
    ${GATES.map(
      (g, i) => `<div class="tbl">
      <span class="r"><span class="gate">${dot(g.v)}<span style="min-width:0">
        <span class="cn">${esc(g.cn)}</span>
        <span class="id">${esc(g.id)}</span>
      </span></span></span>
      <span class="r num-c"><span style="font-size:15px;font-weight:600">${g.have}</span><span style="color:var(--fg-dim)">/${g.need}</span></span>
      <span class="r">${segments(g.have, g.need, g.v, 0.5 + i * 0.06)}</span>
      <span class="r end">${badge(g.v)}</span>
    </div>`,
    ).join("\n    ")}
    <div class="tbl" style="grid-template-columns:1fr">
      <span class="r row-note">${GATES.map((g) => `${esc(g.cn)}：${esc(g.note)}`).join(" · ")}</span>
    </div>
  </section>

  <div class="bottom">
    <!-- 同心环：只放可数门槛 -->
    <section class="card pad d6" style="flex:0 0 246px">
      <div class="hd"><span class="lbl">可数门槛达成</span></div>
      <div class="ringwrap">
        ${rings(countable)}
        <div class="ringmid">
          <span class="num" style="font-size:30px;color:var(--warn)">${met}<span class="u">/4</span></span>
          <span class="mono" style="font-size:11px;color:var(--fg-dim)">达成</span>
        </div>
      </div>
      <div class="legend">
        ${countable
          .map(
            (g, i) => `<span class="li">
          <span class="nm"><span class="hue" style="background:var(--${["c8", "c4", "c2"][i]})"></span>${esc(g.cn)}</span>
          <span class="vv">${g.have}/${g.need}</span>
        </span>`,
          )
          .join("\n        ")}
        ${qualitative
          .map(
            (g) => `<span class="li qual">
          <span class="nm"><span class="sq"></span>${esc(g.cn)}</span>
          <span class="vv">定性</span>
        </span>`,
          )
          .join("")}
      </div>
    </section>

    <!-- trace 密度 -->
    <section class="card pad d7" style="flex:0 0 330px" id="trace">
      <div class="hd"><span class="lbl">trace 采集密度</span><span class="mono" style="font-size:11px;color:var(--fg-dim)">30 次运行</span></div>
      <div class="inset" style="padding:12px;flex:1">
        ${bars(
          TRACE.map((v) => ({ v: v + 0.6, c: v === 0 ? T.cursor : T.c1 })),
          5.6,
          0.62,
        )}
        <div class="mono" style="display:flex;justify-content:space-between;margin-top:8px;font-size:11px;color:var(--fg-dim)">
          <span>run 01</span><span>run 30</span>
        </div>
      </div>
    </section>

    <!-- 阻塞 -->
    <section class="card pad d8" style="flex:1;min-width:0" id="blockers">
      <div class="hd"><span class="lbl" style="color:var(--err)">阻塞项</span><span class="mono" style="font-size:11px;color:var(--fg-dim)">扩量前必修</span></div>
      <div class="blockers">
        ${BLOCKERS.map(
          (b) => `<div class="blocker ${b.v}">${dot(b.v)}<span style="min-width:0">
          <span class="t">${esc(b.t)}</span>
          <span class="d" style="display:block">${esc(b.d)}</span>
        </span></div>`,
        ).join("\n        ")}
      </div>
    </section>
  </div>
</main>

</body>
</html>
`;

mkdirSync(resolve(root, "out"), { recursive: true });
const outPath = resolve(root, "out/board-b.html");
writeFileSync(outPath, html, "utf8");

// 就地跑一遍契约断言，不通过就非零退出
const checks = [
  ["以 <!doctype html> 开头", html.startsWith("<!doctype html>")],
  ["无 <script>/<link>", !/<(?:script|link)\b/i.test(html)],
  ["无 http(s) 外链", !/(?:src|href)=["']https?:/i.test(html)],
];
let bad = 0;
for (const [name, pass] of checks) {
  if (!pass) bad++;
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}`);
}
console.log(`\n${outPath}  ${(html.length / 1024).toFixed(1)} KB`);
process.exit(bad ? 1 : 0);
