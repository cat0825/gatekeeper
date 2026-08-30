# Gatekeeper

以 `session_id` 为边界，把 AI coding agent 的一次会话可视化成四个问题的答案：
**这是什么项目、动了什么、该不该跑测试、工具拦了什么。**

判定规则不重写 —— 逐条 `import`
[ai-coding-agent-test-strategy](https://github.com/cat0825/ai-coding-agent-test-strategy)
的 `src/test-command.mjs` 与 `src/verifier.mjs`，避免两份实现漂移。

## 它做什么

从本机 agent 语料（`~/.claude/projects/`、`~/.codex/`）读 session，
按仓库归属重放门禁判定，输出三屏：

1. **屏 1 会话列表** —— 每行一个 (仓库, session)，带决策计数与降级标记
2. **屏 2 会话视角** —— 五段结构：项目、改动、判定分布、刻度、盲区
3. **屏 3 单条决策** —— 原始命令、agent 自述意图、cwd、预算快照、
   rewrite before→after 或未改写理由、盲区成因

两个出口共用同一个渲染器（`tools/lib/render-view.mjs`）：
自包含 HTML 报告，以及 macOS app。

## 快速开始

```bash
node tools/gatekeeper-scan.mjs --examples   # CLI：扫本机语料出判定计数
node tools/build-gatekeeper.mjs             # 出自包含 HTML 报告 + 打印版
node tools/build-app.mjs                    # 预渲染 app 数据包到 out/app-data/
./app/package.sh                            # 编译并 ad-hoc 签名出 Gatekeeper.app
node --test tools/test/policy-engine.test.mjs
```

需要 node 22+ 与（仅 app 路径）`swiftc`。**不需要 Xcode**，
本机只有 CommandLineTools 也能编译出可启动 bundle。

### 配置

判定规则从研究仓库 `import`，所以要先告诉它 clone 在哪：

```bash
git clone https://github.com/cat0825/ai-coding-agent-test-strategy
export GATEKEEPER_RESEARCH_REPO=$PWD/ai-coding-agent-test-strategy
```

没设且默认位置也不存在时会直接报错并给出这两行命令，不会静默降级。

| 环境变量 | 作用 | 默认 |
|---|---|---|
| `GATEKEEPER_RESEARCH_REPO` | 研究仓库位置（规则来源） | `~/Documents/ChatGPT/llm test` |
| `GATEKEEPER_EXAMPLES` | `--examples` 扫哪些仓库，冒号分隔 | 我本机的四个 |
| `GATEKEEPER_REPO` | 报告默认仓库 | `~/Documents/GitHub/cognitive-terrain` |

也可以不用环境变量，直接 `--repo <path>`（可重复）。

`out/app-data/` 与 `out/*.html` 不入库 —— 里面是本机真实命令原文。
clone 下来跑一次 `build-app.mjs` 会用你自己的语料生成。

## 设计约束

完整规格见 [GOAL.md](GOAL.md)。几条影响架构的：

- **点击路径上不许有 node。** `node -e '0'` 冷启动实测 110–150ms，
  已超「点开 ≤100ms」预算。判定在构建期算完、片段预渲染，
  node 只在显式 ⌘R 重扫时起一次。
- **不把规则移植到 Swift。** 会重开判据漂移的口子。
- **禁进度条。** 门槛是判定不是进度，改用离散刻度 / arc / bullet / 同心环。
- **片段身份是 (仓库, session) 而非 session。** 一个 session 中途 `cd` 走是常态
  （抽样 60 个 session，20 个有多个 cwd），对不同仓库会得出不同判定。

## 实测数字

App（`--bench` / `--bench-slow` 自带测量）：

| 项 | 目标 | 实测 |
|---|---|---|
| 点开延迟 | ≤100ms | 6 轮 × 21 次 = 126 次切换全部 <100ms，p50 10.1–12.2ms，最坏 40.4–47.5ms |
| 空闲内存 | <80MB | 64.7–67.1 MB（四进程 `phys_footprint` 合计）|
| 连切 20 session | 无增长 | 主进程 32.0 → 32.3 MB |
| 成品体积 | — | 2.6 MB（含字体子集、图标、数据包）|

内存必须用 `footprint` 的 `phys_footprint`，不能用 `ps` 的 RSS
（含共享框架页，同一时刻报 101 888 KB vs 52 MB）。
子进程归属要按 `etime` 过滤，不能按 `pgrep -f com.apple.WebKit`
—— 本机同时有 23 个 WebKit 进程，全加起来是 718 MB。

## 顺带发现的上游缺陷

[FINDINGS.md](FINDINGS.md)：runner 识别用全串正则，
把「提到测试」当成「在跑测试」。

`echo "别忘了 npm test"` 被 **deny**，`npx vitest run src/foo.test.ts` 被 **allow** ——
方向是反的。真实语料 74 条盲区里 61 条（82%）是这类纯误报。
报告含走生产入口的最小复现、成因定位、以及一个 10/10 通过的修法验证。

尚未提交为 issue。

## 结构

```
tools/lib/session-index.mjs    语料索引（头扫 36–45ms / 419 session）
tools/lib/session-loader.mjs   claude/codex 格式归一
tools/lib/policy-engine.mjs    判定引擎（planner 层与 hook 层分开）
tools/lib/project-session.mjs  判定结果 → 五段结构投影
tools/lib/render-view.mjs      渲染唯一真相源
tools/build-gatekeeper.mjs     HTML 报告生成器（含 10 条契约断言）
tools/build-app.mjs            app 数据包预渲染
tools/gatekeeper-scan.mjs      CLI
app/Gatekeeper.swift           AppKit + WKWebView 单实例壳
app/package.sh                 编译 + 组 bundle + ad-hoc 签名
```

`planner 层` 与 `hook 层` 的配置必须分开，两者判据不同 ——
混起来是我在这个项目里犯过的最严重的架构错误。

## 许可

`vendor/icons/` 是 [lucide-static](https://lucide.dev) 1.35.0 的 8 个图标，
ISC，许可证随文件保留。
