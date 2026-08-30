# GOAL — Gatekeeper.app

把本机 AI coding agent 的 session 变成可审查的验证决策记录，做成一个轻量 macOS 应用。

回答四个问题：**这是什么项目 → 动了什么 → 该不该跑测试 → 工具拦了什么**。

> 本文档自足：所有数值、路径、字段名均本机实测，可直接据此施工。
> 未实测的结论标 `[未验证]`。四个产物均已建成，实测值已回填正文（§1 验收表）。

---

## 0. 现状

| 组件 | 状态 | 位置 |
|---|---|---|
| SessionIndex | 已建成 | `tools/lib/session-index.mjs` |
| SessionLoader | 已建成 | `tools/lib/session-loader.mjs` |
| PolicyEngine | 已建成，与真 hook 逐条等价 16/16 | `tools/lib/policy-engine.mjs` |
| CLI | 已建成 | `tools/gatekeeper-scan.mjs` |
| 等价性测试 | 5/5 通过 | `tools/test/policy-engine.test.mjs` |
| 视觉层 HTML | 已建成，契约 7/7 | `out/gatekeeper.html`（136.4 KB） |
| 渲染层 | 已建成，CLI 与 App 共用 | `tools/lib/render-view.mjs` |
| App 预渲染 | 已建成 | `tools/build-app.mjs` → `out/app-data/`（内容 1.58 MB / 292 文件） |
| App 壳 | 已建成，ad-hoc 签名 | `out/Gatekeeper.app`（2.6 MB） |
| 打印版 | 已建成 | `out/gatekeeper-print.pdf`（597 KB / A4 横向 6 页） |

数据层实测输出（`node tools/gatekeeper-scan.mjs --examples`）：

| 项目 | session | 决策 | allow | observe | deny | rewrite | 盲区 |
|---|---|---|---|---|---|---|---|
| maka-agent-fork | 1 | 239 | 219 | 2 | 18 | 0 | 0 |
| cmdaudit | 23 | 不出判定（无 package.json） | — | — | — | — | — |
| cognitive-terrain | 4 | 550 | 507 | 4 | 39 | 0 | 4 |
| llm test | 16 | 2121 | 1888 | 8 | 225 | 0 | 70 |

`maka-agent-fork` 那一行此后不可复现：仓库已从磁盘删除
（`/Users/qianyuhe/Documents/GitHub/maka-agent-fork` 不存在）。App 侧因此走
`repo_missing` 分支，与 `cmdaudit` 的 `no_package_json` 分开写 —— 两者都是
「不出判定」，但原因不同，合成一句话就没法追。

App 数据包实测（`node tools/build-app.mjs`）：26 session / 14 出判定 / 2671 决策，
扫描 198–424ms。12 个不出判定分三类：6 个无 `package.json`、6 个零 shell 调用
（各自记录数写在页面上），仓库缺失的不产生 session 行。

---

## 1. 交付物与验收

四个产物，一份验收清单。全部满足才算完成。

| # | 产物 | 验收（可机验） | 实测 |
|---|---|---|---|
| 1 | 数据层 CLI `tools/gatekeeper-scan.mjs` | 四示例决策计数打得出；等价性测试全绿；与真 hook 三元组逐条一致 | ✅ 5/5 通过（133ms）；16/16 三元组一致 |
| 2 | 视觉层 `out/gatekeeper.html` | 契约断言全过；浏览器无溢出；空闲 CPU < 0.5% | ✅ 契约 7/7 + app 出口 3/3；1440px 下 0 溢出；空闲 CPU 0.004% |
| 3 | 打印版 `out/gatekeeper-print.pdf` | `pdftotext` 读出判定枚举名；灰度下三态可分 | ✅ 枚举名 4 类共 36 次；三态填充率 0.333/0.812/1.000，最小间隔 0.188 |
| 4 | App `Gatekeeper.app` | `open` 启动；点开最大 session ≤ 100ms；空闲 RSS < 80 MB；连切 20 session 无增长 | ✅ 见下 |

产物 4 的四条逐一实测（`--bench` / `--verify` 自带测量，见 §10）：

| 验收项 | 目标 | 实测 |
|---|---|---|
| `open` 启动 | 起得来 | ✅ `~/Applications/Gatekeeper.app` 起，1 窗口；`codesign -v --deep --strict` 通过 |
| 点开延迟 | ≤ 100 ms | ✅ 6 轮 × 21 次 = 126 次切换**全部** < 100ms；p50 10.1–12.2ms，最坏 40.4–47.5ms |
| 空闲内存 | < 80 MB | ✅ **64.7–67.1 MB**（四进程 `phys_footprint` 合计，稳定） |
| 连切 20 session 无增长 | 无单调增长 | ✅ 主进程 32.0 → 32.3 MB（20 次切换，key 各不相同，app 自报） |

四个测量陷阱记在这里，免得下次又踩：
- **`ps` 的 RSS 不能用**：含共享框架页，同一时刻报 101 888 KB，而 `footprint` 的
  `phys_footprint` 报 52 MB。必须用后者。
- **子进程归属不能靠 `pgrep -f com.apple.WebKit`**：本机同时有 23 个 WebKit 进程
  （Safari 等都在），全加起来是 718 MB。WebContent/GPU/Networking 的 ppid 都是 1
  （launchd 重挂），只能按 `etime` ≤ 主进程 + 5s 过滤。另：`ps -o etimes=` 本机不支持，
  只有 `etime`，要自己解析 `dd-hh:mm:ss`。
- **压测节奏不等于稳态**：`--bench` 每 400ms 切一次，动画（末段 1.15s）会排队，
  峰值被推到 85.5 MB；`--bench-slow` 用 1.3s 间隔测出的才是稳态。
- **别在同一个采样窗口里连续起停 app**：连着 `pkill` + 重启会让上一轮的 WebKit
  子进程还在退，实测把最坏值推到 108–123ms（假阳性）。每轮之间留 2s。

补充验收：
- ✅ 四示例全通：`cognitive-terrain` 550 / `llm test` 2121 / `cmdaudit` 无
  `package.json` 降级 / `maka-agent-fork` 仓库缺失。界面渲染另用 `--verify` 回读
  DOM 证明（不只是数据对）：三个仓库 `<h1>` 正确，降级页 1 张卡，
  有拦有盲区的那条 75 个决策块 / 22 965 字符。
- ✅ ad-hoc 签名后放 `~/Applications` 运行
- ✅ §6.3 mmap 与体积实测已回填

契约断言写进生成器并在失败时非零退出，对齐研究仓库 `src/evaluation.mjs:151-155`。

---

## 2. 数据源（实测）

### 2.1 语料

| 位置 | 实测 |
|---|---|
| `~/.claude/projects/**/*.jsonl` | 183 文件 / 174 MB / 46 560 行 / 41 081 条可解析 |
| `~/.codex/**/*.jsonl` | 279 文件 |
| 索引后 | **419 个 session**（过滤 < 2048 B 的碎片文件） |

`session_index.jsonl` / `history.jsonl` 等非 session 文件应过滤，不是解析失败。

### 2.2 记录形状

**Claude**：逐行记录，含 `sessionId` / `cwd` / `gitBranch` / `timestamp` / `uuid` / `type`。
工具调用在 `message.content[]`：`{type:"tool_use", name:"Bash", input:{command, description}}`，
结果 `{type:"tool_result", tool_use_id, content, is_error}`。

**Codex**：首行 `{type:"session_meta", payload:{session_id, cwd, timestamp}}`；
shell 调用是 `response_item.payload` 里
`{type:"function_call", name:"exec_command", arguments:"{cmd,workdir,…}", call_id}`。
实测 60 个文件里 `exec_command` 157 次，参数字段 `cmd`(157) / `workdir`(56)。

两个实测到的兜底：
- 2026-06 之前的 codex 只写 `"id"` 没有 `"session_id"`（实测 24 个文件），
  文件名 `rollout-<iso>-<uuid>.jsonl` 里带同一 uuid，作第二道兜底。
  最终 cwd 415/419、sessionId 415/419，缺的 4 个是非 session 文件。
- **只信 `is_error`**。codex 不发 exit code（研究仓库 `SESSION.md` 记录过），
  需要退出码时从输出文本找 runner 汇总行反推。实测 outcome 检测有效：
  `{passed:13, unknown:37, failed:6}`，`unknown` 都是仅「提到」runner 的命令。

### 2.3 turn 的定义（实测踩过的坑）

一次人类发话到下一次人类发话之间算 agent 的一个回合。

曾用 `record.parentUuid` 当 turnId —— 那是**逐记录唯一**的，导致每条命令都被当成新回合，
`agent_turn_budget_exceeded` 被虚高。实测同一 session 内人类发话 **10 次**、
`tool_result` 记录 **294 次**，两者差两个数量级，必须区分：
`type === "user"` 且 content 里不含 `tool_result` 才是新回合起点。

### 2.4 cwd 是逐记录的，不是 session 级的

抽样 60 个 claude session，**20 个的 cwd 不止一个值，最多 9 个** —— agent 中途 `cd`
到别的仓库是常态。只认首个 cwd 会把「在 A 仓库开场、后来去 B 仓库干活」的 session 整个漏掉。
实测 `maka-agent-fork` 和 `cognitive-terrain` 就是这样显示 0 个 session 的。

**必须用 `cwd` 字段而不是全文子串**。同一批语料，子串给 `cognitive-terrain` 报 58 个，
cwd 字段只有 4 个 —— 前者混进了 prose 里出现的路径，不是真的在那里执行过命令。

### 2.5 示例项目（实测存在 + 有真实测试命令）

| 仓库 | 分支（实测） | 选它的理由 | 匹配 session |
|---|---|---|---|
| `~/Documents/GitHub/cognitive-terrain` | `docs/design-md` | **唯一 affected 档可声明**（`test:unit`）→ rewrite 与盲区两类证据都出得来 | 4 |
| `~/Documents/ChatGPT/llm test` | `docs/design-md` | 策略本体所在仓库，决策量最大 | 16 |
| `~/Documents/maka/maka-agent-fork` | `feat/bot-default-project` | 10 workspace / 57 script，affected 档未声明 → 验证 fail-closed | 1 |
| `~/Documents/ChatGPT/cmdaudit` | `fix/issue-29-agent-fixtures` | **无 package.json** → 验证不伪造判定 | 23 |

实测各仓库声明的脚本：
```
cognitive-terrain  test=vitest run   test:unit=vitest run tests/unit tests/integration
                   typecheck=tsc -b --pretty false   lint=oxlint
llm test           test=node --test test/*.test.mjs   check=bash scripts/syntax-gate.sh && npm test
maka-agent-fork    test=npm run build:test && node scripts/run-workspace-tests-parallel.mjs …
cmdaudit           无 package.json（pyproject.toml + uv.lock）
```

**视觉层的首选数据源是 `cognitive-terrain`**，不是决策量最大的 `llm test`：
它是四个里唯一能同时显影 rewrite（有更窄的档可换）与规则盲区（真实过阻 4 条）的仓库。

---

## 3. 判定权威：两层不要混（实测最严重的一个错）

研究仓库 `~/Documents/ChatGPT/llm test`，分支 `docs/design-md`。**规则一律 import，不复制。**

### 3.1 planner 层 ≠ hook 层

这是两套不同的 schema，混用会静默失效：

| | planner 层 | hook 层 |
|---|---|---|
| 配置 | `policies/maka-agent.json` | `verification-policy.json` 形状 |
| 回答 | 改了哪些文件 → 该跑哪一档 | 逐条命令 → allow/observe/deny/rewrite |
| 命令形状 | `{id, argv}` 对象 | 扁平 argv 数组 |
| 中间档名 | `affectedFallback` | `affected` |

把 planner 配置直接喂给 hook 逻辑的后果：`tiers.affected` **恒为 null**、
rewrite 分支**一次都不触发**。实测踩过，现已分开。

### 3.2 planner 层规则（`policies/maka-agent.json`）

实测 `rules.docsOnly`(3 glob) / `rules.full`(8) / `rules.highRisk`(7，含
`**/migrations/**`、`**/*auth*`、`**/*billing*`、`packages/storage/**`)，
`workspace.includeDependents: true`。

判定顺序：highRisk → full → 全部命中 docsOnly → 无改动 → 其余 affected。

glob 匹配**用仓库自己的 `src/verifier.mjs:17` `globToRegExp` / `:43` `matchesAny`**。
手写过一版，`**/*auth*` 对 `src/auth/login.ts` 漏判 —— 仓库版把 `**/` 译成 `(?:.*/)?` 才对。

### 3.3 hook 层配置从仓库自己声明的东西构造

不发明命令。各档只能来自 `package.json` 里真写了的脚本体：

- **full 档** = `["npm","test"]`（入口本身，身份稳定，与脚本体无关）
- **affected 档** = `test:unit` / `test:affected` / `test:fast` 里第一个存在且**单条可分析**的脚本体
  （带 shell 元字符的复合命令不能当一档）
- **full_suite_test_files** = 磁盘上真实存在的 `*.test.*` / `*.spec.*`（实测
  cognitive-terrain 65 个 / llm test 19 个 / maka-agent-fork 414 个）

依据是 `deriveRewrite` 的注释原文：合成出来的目标在 transcript 里看着也像验证，
而那正是这套策略要抓的失败。**声明不出来就不出判定**，见 §9.5。

### 3.4 预算（`src/verification-policy-hook.mjs:6-11` 实测）

```
max_test_executions        2
max_immediate_duration_ms  90000
max_verification_turns     2
max_failed_test_turns      2
```

`full_fallback` 档实测抬到 `max_test_executions=3` / `max_verification_turns=3`
（`test/verification-policy-hook.test.mjs:461-462`）。

判定顺序 `budgetReason()` `:293-300`，**顺序本身是契约**：
failed_turns → agent_turns → executions → duration → `repeat_after_pass_denied`。

session 隔离键 `:306` = `sha256(session_id).slice(0,16)`，无盐。

### 3.5 tier 是身份比对，不是「看起来有没有界」

`tierForAnalysis`（`:103-115`）把命令身份（runner + `arguments_sha256`）跟配置各档逐一比对。

用 `analysis.selection.bounded` 当 tier 依据是错的：`npm test` 的 bounded 实测为 **true**
（它有明确的目标解析），但它恰恰就是 full 档。拿 bounded 当判据会让 full 永远识别不出来。

### 3.6 判定阶梯（`:370-405`，分支顺序不能动）

```
1  semantics.complete !== true          → command_semantics_incomplete:<reason>
2  full 且未开 allow_full_suite 且 affected 档存在且不同  → untargeted_full_suite_denied
3  full 且未开 allow_full_suite 且 affected 档不存在      → full_suite_scope_undeterminable_denied
4  other 且 selection.bounded === false → unbounded_test_selection_denied
5  other 且 targets 为空                → unscoped_test_command_denied
6  other 且 coversFullSuite             → full_suite_equivalent_selection_denied
7  以上都不是                            → budgetReason(...)
```

**只有「瞄得太宽」配改写，花得太多不配**（`WIDE_SCOPE_REASONS`，`:250-255`）：
上面 2/4/5/6 四条走 `deriveRewrite`，改写后的命令还要再过一遍预算才算数。
改写被拒的四种原因实测可枚举：`affected_tier_not_declared` /
`affected_tier_equals_full_suite` / `script_body_not_inspectable` / `compound_command_not_rewritable`。

### 3.7 等价性是硬约束

引擎不是新规则，是同一套规则的离线复算。所以 `tools/test/policy-engine.test.mjs`
逐条比对 `evaluateVerificationPolicyHook` 的 **decision / reason_code / tier 三元组**，
16 条命令实测全等。三个字段都进断言：曾出现 decision 对但 tier 错的情况。

hook 入参是 `config` 对象（不是 `policyPath`），`schema_version` 必须为 1。

覆盖的分支（删任一条就是摘掉那条分支的回归保护）：
```
npm test                                      rewrite untargeted_full_suite_rewritten      full
node --test test/a.test.mjs test/b.test.mjs   allow   within_budget                        affected
npm run check                                 deny    unscoped_test_command_denied         other
node --test test/*.test.mjs                   rewrite unbounded_test_selection_rewritten   other
node --test a b c（等于全量）                  rewrite full_suite_equivalent_…_rewritten    other
pytest tests/                                 allow   within_budget                        other
ls tests/                                     allow   non_test_command                     non_test
npm test && npm run check                     deny    …:multiple_runner_commands           other
cd sub && npm test                            deny    untargeted_full_suite_denied         full
FOO=1 node --test a b                         allow   within_budget                        affected
yarn test / node --test                       rewrite unscoped_test_command_rewritten      other
```

---

## 4. 可视化什么

### 4.1 决策态的真实分布（本机实测，不是 fixture）

fixture `run-report.json` 的 140 条闸门事件里 132 是 allow/observe。
本机语料同构：`cognitive-terrain` 550 条里 511 是 allow/observe，`llm test` 2121 条里 1896。

**多数态必须最轻，否则信号被淹。**

本机实测到的完整 reason_code 分布（`cognitive-terrain` / `llm test`）：
```
allow:non_test_command                                507 / 1888
deny:test_execution_budget_exceeded                    20 /   36
deny:untargeted_full_suite_denied                       8 /    0
deny:unscoped_test_command_denied                       7 /   82
deny:command_semantics_incomplete:runner_structure_…    4 /   57   ← 盲区
observe:test_execution_observed                         4 /    8
deny:agent_turn_budget_exceeded                         0 /   22
deny:command_semantics_incomplete:multiple_runner_…     0 /   11   ← 盲区
deny:command_semantics_incomplete:unparseable_shell_…   0 /    7
deny:full_suite_scope_undeterminable_denied             0 /    7
deny:command_semantics_incomplete:nested_runner_…       0 /    2   ← 盲区
deny:unbounded_test_selection_denied                    0 /    1
```

### 4.2 三类 deny 分区，不是分色

| 类 | reason_code | 语义 | 界面处理 |
|---|---|---|---|
| 设计意图 | `*_budget_exceeded`、`untargeted_full_suite_denied`、`unscoped_test_command_denied`、`full_suite_scope_undeterminable_denied` | 工具正常工作 | 主决策流内 |
| **规则盲区** | `runner_structure_unrecognized`、`multiple_runner_commands`、`nested_runner_structure_unrecognized` | 读不懂命令结构，**actionable** | **抽到独立卡片**，标 runner 名 |
| 证据不足 | `missing_working_directory_evidence` | 设计意图，非盲区 | 主决策流内 |

只差色相会被读成同类，所以盲区必须分区。

### 4.3 盲区成因：松正则与严 tokenizer 不一致

`src/test-command.mjs:7-54` 的 `TEST_RUNNER_RULES` 实测覆盖 pytest / `python -m pytest` /
`uv run pytest` / npm|pnpm|yarn|bun test|check / vitest|jest|mocha|ava / node --test /
deno|go|cargo|dotnet test / mvnw|gradlew。**pytest 和 vitest 都认得** ——
盲区不是「只认 node 系 runner」。

真正成因在 `:329-330`：正则在整串上匹到了 runner 名，但逐段 tokenize 后一个都没落地
→ `matches.length === 0` → `runner_structure_unrecognized`。

| 命令 | 实测 |
|---|---|
| `pytest tests/` / `vitest run` / `cd sub && pytest` / `FOO=1 pytest -q` | complete |
| `echo "run pytest later"` | INCOMPLETE:`runner_structure_unrecognized` |
| `if true; then pytest; fi` | INCOMPLETE:`runner_structure_unrecognized` |
| `npm test && npm run check` | INCOMPLETE:`multiple_runner_commands` |

即 runner 名出现在**引号字符串内**或 **shell 控制结构**里时误报。

**本机实测到的真实过阻**（`cognitive-terrain`，必须上界面）：
```
ls src/scene/ && echo "=== tests ===" && ls tests/ 2>/dev/null && … && ls vitest.config.*
→ runner=vitest, runner_structure_unrecognized
```
整条命令只是在看文件，却因为出现 `vitest` 字样被拦。另两条是 `cat > /tmp/x.md <<'EOF'`
的 heredoc 正文里提到了 `vitest`。

这是 fail-closed 设计（读不懂就拦），但对用户是「我明明没跑测试却被拦」，
所以要显示命中的 runner 名 + 触发的 reason，让人能判断是真盲区还是该改写命令。

### 4.4 planner 层也有一条反直觉事实

`**/*auth*` 匹的是**文件名**带 auth 的文件（`src/auth.ts` 命中），
**不匹 auth 目录下的文件**（`src/auth/login.ts` 不命中）。

实测：
```
src/auth.ts         → high_risk_rule
src/authService.ts  → high_risk_rule
src/auth/login.ts   → workspace_mapping   ← 动了鉴权代码却不算高风险
auth/x.ts           → workspace_mapping
```

这是规则的真实行为，不是 bug，但值得显影 —— 「命中了哪条 glob」要能看见，
「没命中但看起来该命中」同样是信息。

### 4.5 rewrite 画 before→after

同一次调用有前后两态，省下的量是真的。实测一条完整的：
agent 要 `npm test`(tier=full) → hook 改写成 `node --test`(tier=affected) → 实跑 3365ms。

`cognitive-terrain` 是本机唯一能产出 rewrite 的示例（affected 档 = `vitest run tests/unit tests/integration`）。
改写被拒时显示 `declinedReason`，四种取值见 §3.6。

### 4.6 Session 时序骨架（实测 `vp_unknown_impact_full_fallback-candidate`，64 事件）

| 事件 | 实测载荷 | 界面段 |
|---|---|---|
| `diff` | `changed_files:[package.json, src/test-command.mjs]`、`change_kinds:[code,config]`、commit `e9bd5350` | ① 项目 + 改动 |
| `risk` | `risk_level:standard`、`fallback:true`、`reasons:[baseline_unmanaged_agent]` | ② 该不该跑 |
| `test_selection` | 3 条候选命令 | ③ 选了什么 |
| `policy_decision` ×57 | `decision`/`reason_code`/`tier`/`budget` | ④ 逐次拦截（主体）|
| `test_result` ×3 | 实跑命令 + `command_semantics.complete` | ⑤ 真跑了什么 |
| `stop` | `observed_turn_completed` | 终止 |

### 4.7 不画什么

- **不画效率大字号** — `run-report.json:515` 原文
  `observed_reduction must not be read as an efficiency result while this is true`。
  codex 并行批次里一条被 deny 会连带丢兄弟调用，实测丢 3 次。
  `approved_not_executed > 0` 时降级显示。
- **不画趋势线** — 每 task 单样本，12 session 不成序列。所有 delta 标 `n=1`。
- **不画饼图** — 单样本无统计意义。
- **不画进度条** — 判定离散，用「一格一样本」刻度。原契约：门槛是判定不是进度。

---

## 5. 怎么可视化

### 5.1 Token：BoardUI 深色（全部从生产 CSS 的 `lab()` 换算实测）

```
背景  --page #121212  --card #171717  --inset/track #262626
文字  #fafafa / #a1a1a1 / #737373 / #525252
边框  #262626 / #27272a / #404040   focus #2b7fff
图表  #00d5be #9ae600 #fb64b6 #00bcff #c27aff #3392ff #00d492 #fdc700
状态  lime #7ccf00/#162309   yellow #f0b100/#2f1a0a   rose #ff2056/#360916   cyan #00d3f2/#0a2630
圆角  卡片 20px，内嵌区 12px（比外壳小一档）
阴影  --shadow-card 0 1px 1px 0 #00000024
缓动  --ease-out cubic-bezier(0,0,.2,1)   --ease-in-out cubic-bezier(.4,0,.2,1)
排版  caption-2 11/15/+.2  caption-1 12/16/+.15  body-2 13/18/0  body 14/20/0
```

卡片构造照抄 BoardUI：外壳 border 颜色 = 背景色，padding 只有左右和上（10px）。

字体：BoardUI 自托管 Inter + JetBrains Mono，已子集化实测
**Inter 35 752 B / JetBrains 25 036 B**，variable 轴保留（一份覆盖 400–700），base64 内联。
中文交给 PingFang SC 兜底（内联中文会涨到 MB 级）。

### 5.2 三通道状态编码（硬要求）

`#146c43`(ok) 与 `#b42318`(err) 的 ITU-601 亮度实测 **77.0 vs 77.1，差 0.1** ——
灰度下纯色**完全不可分**。所以每个状态同时用三通道：

| 通道 | ok | warn | err |
|---|---|---|---|
| 色 | lime | yellow | rose |
| 形 | 圆 `border-radius:999px` | 方 `border-radius:1px` | 斜杠 `height:2px` + `rotate(-45deg)` |
| 文字 | `✓` + 枚举名 | `!` + 枚举名 | `✕` + 枚举名 |

scipy 连通域实测填充率 0.55–0.85(圆) / ≥0.86(方) / ≤0.54(斜杠)，三类可分。
`pdftotext` 实测能读出 `✓ SUPPORTED` / `! INSUFFICIENT`。

形状+文字冗余是**必需不是装饰** —— 亮度差 0.1 已证明纯色不可分。

### 5.3 三屏

```
屏1 Session 列表 ──▶ 屏2 Session 详情（主屏）──▶ 屏3 决策详情
  项目/分支/时间       ① 项目头 + diff            命中的规则行
  决策计数徽标         ② 判定条 risk/fallback      before→after
  盲区告警             ③ 决策流（主体）            budget 快照
                       ④ 预算刻度 ×4              原始命令定位
                       ⑤ 结果 + 诚实标注
```

先做屏 2：信息最全，返工成本最低。

### 5.4 决策流：泳道 + 高亮

多数态是 allow/observe，等权列出就是噪音：

| 态 | 表现 |
|---|---|
| allow / observe | 2px 细竖线，`#262626` |
| rewrite | cyan `#00d3f2` 块 + 描线箭头 + 文字标记 |
| deny（设计意图） | rose `#ff2056` 块 + 斜杠形 |
| deny（规则盲区） | 抽到「规则盲区」卡片，标 runner 名 |

横轴 = 调用序号（`decision.index`，已有序）。

### 5.5 预算四条离散刻度

`test_executions` / `immediate_duration_ms` / `agent_turns` / `failed_test_turns`
对上 §3.4 的实测上限（2 / 90000ms / 2 / 2，fallback 档 3 / – / 3 / –）。

**一格 = 一个样本**（不用 Grafana 的 `cellCount = floor(width/12)`）：
格数 = 上限、`CELL=10px`、`CELL_GAP=2px`、左对齐、判定 `i < used`。
副作用是想要的：条带长度自己编码分母。**余量语义，非进度语义。**

同心环只喂**可数**门槛，`countable` 字段显式标记；超 `RING_CAPACITY=3` 直接 throw，
不静默退化。环几何实测：`viewBox 0 0 28 28`、`rotate(-90 14 14)`、r 12/8.4/4.8、
`stroke-width 2.2`、track opacity 0.16、`stroke-linecap round`。

### 5.6 动效：Motion One（本地实测在位）

`~/.claude/skills/html-artifact/assets/motion.min.js` 实测 **64 206 B**，本地文件，零 CDN。
用法（`template.html` 已验证）：
`animate(els,{opacity:[0,1],y:[16,0]},{duration:.75,delay:stagger(.1),easing:[.22,1,.36,1]})`
配 `[data-anim]` + `body.motion-ready` 机制。

**必须改一处**：逐条 stagger 实测 `stagger(.1)` 下 8→1.45s / 14→2.05s / 20→2.65s /
30→3.65s / **57→6.35s**，用户会以为卡了。改**按段 stagger**（5 段），末段 1.15s。

| 元素 | 动效 | 时长 |
|---|---|---|
| 5 段容器 | opacity + y 16→0，stagger .1 | 末段 1.15s |
| 决策流细线 | scaleY 0→1，整批 stagger .004 | 首尾差 .23s |
| deny/rewrite 块 | scale .9→1 + opacity | .3s |
| 预算刻度格 | 逐格点亮 stagger .02 | ≤ .2s |
| rewrite 箭头 | stroke-dashoffset 描线 | .4s |
| 数字 | BoardUI `number-fade` keyframe | .3s |

`prefers-reduced-motion` 全部降级直显（`board-b.html` 已实现该分支）。

### 5.7 背景纹理：借 fbm 场，换配色 + 只画一帧

`template.html` 的 WebGL 流体质感值得用，但原样搬踩两坑，都已量化：

**坑 1 · 配色是 slop 指纹。** 原 shader 实测 `vec3(0.78,0.62,0.92)` + `vec3(0.55,0.72,0.95)`
= indigo→violet，kill-ai-slop 头号条目。改 BoardUI 底色区间内纯灰阶：
`g = 0.0706 + f*0.028`（`#121212`→`#171717`）。实测 2304 点采样 **maxChroma = 1/255**。

**坑 2 · 常驻 rAF 白烧 CPU。** 实测原版持续 `requestAnimationFrame` = **2.6% 单核**
（5s 内 0.131s task）。冻结后 **0.00%**。纹理是静态质感，没理由每帧重算。
改 `preserveDrawingBuffer:true` + 画一帧即停。

原型实测：
```
首帧渲染  258ms @ 2000×1125（一次性）
空闲 CPU  0.03%      ← 原版 2.6%，87× 更省
JS heap   9.5 MB
色相偏移  maxChroma 1/255
```

**质感没损失**：纹理带 20–24 换算 CIE L\* = **6.32→8.25，ΔL\* 1.93**，
大面积平场 JND ≈ 1.0，肉眼可见颗粒。对照 BoardUI 自己的卡片色阶 `#121212`→`#171717`
实测 ΔL\* = 2.28 —— 同一量级，属同一套视觉语言。

### 5.8 图标：Lucide 内联（已落盘）

Lucide 在 template 里是 `lucide@latest` **CDN 引用**，会破无外链契约。
已 `npm pack lucide-static@1.35.0` vendored 到 `vendor/icons/`（ISC，8 个 SVG 共
**3499 B** + LICENSE 3208 B；`du` 报 36 KB 是磁盘块占用，不是内容大小）：

```
shield-check 498 B   eye 434 B       replace 546 B   ban 359 B
git-branch 394 B     file-diff 484 B gauge 354 B     triangle-alert 430 B
```

均为纯 `<path>` + `stroke="currentColor"`，随 token 变色，构建时内联 → 零外链。

### 5.9 刻意避开的 AI slop（反向使用 kill-ai-slop taxonomy）

不做卡面渐变 + 顶部氛围光（#06）、indigo→violet（#01）、大面积 `backdrop-blur`（#19）、
断角（#22）。Apple HIG 原文 "Don't use Liquid Glass in the content layer" —— 内容层全实心。

HTML Artifact skill 的杂志美学（衬线标题 / 5 套主题色 / 浅纸底）与 BoardUI 深色仪表盘有张力：
**只借它的机器**（Motion One / Lucide / fbm 场），不照搬配色与字体分工。

### 5.10 一个已踩过的 CSS 陷阱

`.segs i`(0,1,1) 权重压过 `.seg-ok`(0,1,0)，点亮格与未点亮格同为 `#262626`。
必须写成 `.segs i.seg-ok`(0,2,1)。Remotion 版没暴露是因为走内联样式，HTML 版更容易犯。

`@media print` **必须同时重打图表色系**（不只判定色）：BoardUI chart 色是为深底调的
`*-400` 档，`#00d5be` 对白底仅 1.86:1；换 `*-700/800` 档后实测 4.92–7.89:1。

---

## 6. 性能预算（全部实测，这是「轻量高效」的依据）

### 6.1 已否决的方案（记下来避免重做）

| 方案 | 实测 | 结论 |
|---|---|---|
| 字符串预筛（先 `indexOf` 关键字段再决定是否 parse） | **1045ms**，全量 parse 574ms | 慢 1.8 倍，放弃。`lastIndexOf` 逐关键字成本高于 V8 优化过的 `JSON.parse` |
| 统一 64 KB 头窗口 | 418ms（claude 101 / codex 251） | codex 首行塞 `base_instructions`，p50 36 KB / p95 43 KB，整行 parse 得不偿失 |
| 全文子串匹配 cwd | 1895ms / 读入 456.9 MB / RSS 436.5 MB | 又慢又不准（prose 里的路径也算命中），放弃 |
| 整篇 `readFileSync` 扫 cwd | 650ms / **RSS 475.8 MB** | 分块读更快更省，放弃 |

### 6.2 采纳方案（实测有效）

**头扫按格式分窗口**，codex 侧不 parse 整行而用正则抓字段：
```
HEAD_BYTES = { claude: 4096, codex: 2048 }
```
实测偏移依据：claude 拿到 cwd 需 p50 905 B / p95 1035 B / max 1189 B。

| 策略 | 实测 |
|---|---|
| 头扫建索引 | **36–45ms** / 419 session / 索引 **130.2 KB**（补 cwds 后 151.7 KB）/ RSS 56 MB |
| cwd 全量索引（分块 1 MB + 512 B 重叠） | 冷 **503ms** / RSS 199.8 MB；缓存 ≈ 84 KB；**热 1ms** |
| 缓存失效 | 按 `(size, mtimeMs)`，只重扫变过的文件 |
| 单 session 按需解析 + 判定 | 最坏 **99.3ms**（28.2 MB / 4651 记录 / 16 shell）；判定本身 2–10ms |
| 决策流虚拟化 | 单 session 实测 57 条决策，**> 200 才启用** |

`fs.openSync` + 固定 Buffer + `readSync`，不读整文件。

**cwd 全扫只在按仓库过滤时才付钱**，列表屏走头扫就够。

单 session 最坏 99.3ms 贴着 100ms 感知阈、**没有余量**。若 App 实测破线，
优先做「只解析 shell 段」而不是流式解析 —— 实测 4651 条记录里只有 16 条是 shell 调用。

### 6.3 App 层

- **WKWebView 单实例复用**，切 session 只换数据不重建
- **数据在 Swift 侧读**：`Data(contentsOf:options:.mappedIfSafe)` 内存映射
- **不常驻 node 进程**：点击路径上完全没有 node
- **非持久化 `websiteDataStore`**：内容全是本地片段，没有 cookie/localStorage 要留
- 目标：空闲 RSS < 80 MB，切换 20 个 session 无增长 —— **均已达成**（§1 表）

**mmap 收益（回填）**：实测规模下不是瓶颈，`.mappedIfSafe` 的价值在于封顶而非提速。
App 读的是构建期预渲染的片段，不是 174 MB 原始语料：`index.json` 18 811 B、
屏 2 片段合计 512 070 B（最大 99 946 B）、屏 3 片段 276 个。最大单文件不到 100 KB，
这个量级 mmap 与 `readFile` 差别在噪声内。留着它是因为**读法要与语料侧一致**——
以后若把大文件塞进来，不必回头改读法。

**点开延迟的真实成因（回填）**：首次注入 127–176ms，之后同一片段 23–35ms，
差值是首帧合成 + 两套字体首次上栅格 + 首次大批量布局，**与片段字节数无关**——
实测最慢的一次反而是 11.7 KB 的最小片段，「第几次」才是变量。
解法是外壳 ready 后先跑一次预热，把这笔钱在用户点击前付掉（实测 52–59ms）。

预热样本的大小是个真实的取舍，两头都撞过墙：

| 预热样本 | 结果 |
|---|---|
| 最大真片段（97 KB / 550 决策） | 首次注入降到 34.8ms，但峰值被推到 **86.3 MB**，破 80 MB |
| 十几个节点的合成样本 | 内存回到 64 MB，但首个大片段仍要 **100.1ms**，破 100ms |
| JS 循环现造 220 个决策块 + 200 刻度 | 两条都过：最坏 40–47ms / 空闲 64.7–67.1 MB |

结论：样本要在**结构与数量级**上贴近真实屏 2，但不必是真数据 ——
字符串在 JS 里生成、用完即弃，不进常驻内存。

**另外两个实测出来的性能 bug，都是自己写出来的**：

1. **预热与首批切换抢主线程**。预热和第一次注入在同一 turn 发出时，
   预热反过来堵住切换，实测把第 2 次切换推到 **206.4ms**。
   改成预热带完成回调、注入挂在回调里（再等两帧确保离屏节点已摘），降到 43ms。
2. **`view.replaceChildren()` 紧接着 `view.innerHTML = html` 是多余的一次布局**。
   赋 `innerHTML` 本身就会清空旧子树。这行让每次切换的 p50 从 **12ms 涨到 21ms**，
   而且是全局的（不只首次）。删掉即回落。需要保留的是 `inView` 观察者的解绑 ——
   那个不摘会让旧 DOM 挂在闭包上回收不掉。

### 6.4 体积

实测 `swiftc -parse-as-library -O` + 手写 Info.plist + `codesign --force --sign -` 出的
可启动 AppKit+WebKit bundle 空壳 = **92 KB**，全程零 Xcode（本机只有 CommandLineTools，
`swiftc 6.3.3` 实测可编译，`codesign -dv` 报
`Format=app bundle with Mach-O thin (arm64)` / `flags=0x2(adhoc)`）。

**成品实测 2.6 MB**（`du -sh`，含目录块开销；内容字节合计约 2.0 MB）。
预计 < 1 MB 偏小，差值主要是 290 个预渲染片段：

| 组成 | 实测 |
|---|---|
| 二进制 | 284 688 B |
| `Resources/data` | 292 文件 / 1 659 295 B（1.58 MB） |
| ├ `shell.html`（外壳 CSS + 字体 + Motion One） | 161 279 B |
| ├ `index.json`（26 session 的清单） | 18 811 B |
| └ 屏 2 片段 14 个 + 屏 3 片段 276 个 | 屏 2 合计 512 070 B |
| `Resources/tools`（⌘R 重扫用的数据层） | `lib/` + `build-app.mjs` |
| `Resources/out/subset` + `vendor/icons` | 60 788 B + 6 707 B |

`Resources/out/subset` 与 `vendor/icons` 是必须的：`render-view.mjs` 在 import 期就要读
这两处，不带的话 ⌘R 会去调 `tools/subset-fonts.py` 重新生成子集，而 bundle 里既没有
源字体也没有 fontTools —— 实测就是这条路把 ⌘R 打挂的（`status 2`）。带成品 woff2
比带 python 依赖链便宜得多。

---

## 7. 架构

```
Swift 侧（读 + 壳）                      Web 侧（渲染）
SessionIndex   头扫 → 151.7 KB 索引
SessionLoader  按需 parse 单文件   ──▶   归一化 JSON（小）
PolicyEngine   import 仓库规则               │
               算 decision/tier/reason       ▼
FSEvents       目录变化 → 增量刷新        WKWebView
ExportService  PDF / PNG                  BoardUI token + Motion One
```

**判定在 Swift 侧算**：规则是数据（glob + 预算数），判定是纯函数。
只把结果注入 WebView，避免把 174 MB 语料或完整状态机搬进 JS 运行时。

数据层现在是 node 实现（`tools/lib/*.mjs`），它同时是**参考实现与等价性基准**：
Swift 侧移植后，用同一批 session 比对两边的 decision/reason/tier 三元组，
差异即 bug。移植前 CLI 就是数据层的唯一出口。

**渲染真相源唯一**：视觉层复用 `tools/build-board-b.mjs` 的 token 与组件，
不在 Swift 里另画一套。研究仓库 `src/replay.mjs` 已真实发生过 token 漂移
（`--paper #f7f7f4` 那批与 DESIGN.md 不一致），不再开第二个漂移口子。

**两个出口，同一生成器**：交付的报告 HTML 零 JS（受 §1 契约约束），
App 内部视图可带交互（不受契约约束）。

---

## 8. 诚实性约束（写进实现，不是文档修辞）

1. `approved_not_executed > 0` → 效率数字降级 + 附 `run-report.json:515` 原文警告
2. `completeness = partial` 的 session 不与 `complete` 并列展示
3. 所有 delta 标 `n=1`
4. 规则盲区（§4.2 三个 reason）单独成区，不与设计意图的 deny 混排
5. **无 `package.json` 的项目不出判定**。`cmdaudit` 匹配到 23 个 session，
   但各档命令无从声明 → 显示「规则不适用」并说明原因。
   伪造一份规则就等于伪造证据，这正是这套策略要抓的失败。
6. 数字取自 STATUS.md（DESIGN.md 规定数字权威 = STATUS.md）；
   本机 session 的数字取自 CLI 实跑，两者不混。
7. 引擎与 hook 出现分歧时，**hook 是对的** —— 改引擎，不改测试。

可视化的价值是「让人有本钱反驳结论」，不是「让人知道结论」。
四个数字的记分板信息量最低（表格就够）；该显影的是「为什么不足」的结构差异
（6/30 可补 vs 0/10 不可补）与证据链的依赖方向。

---

## 9. 已定的技术选择

| 项 | 选择 | 依据 |
|---|---|---|
| Session 边界 | `sessionId` | 实测已存在，hook 预算本就按它隔离（`:306`）|
| turn 边界 | 人类发话 | `parentUuid` 逐记录唯一，实测会让回合预算虚高 |
| 仓库归属 | 全部 cwd 字段 | 实测 20/60 session 有多个 cwd；子串会误匹 prose |
| 规则来源 | import 研究仓库 | 判据同源，不留第二份实现 |
| 两层配置 | planner / hook 分开 | 混用会让 rewrite 分支永不触发 |
| tier 依据 | 命令身份比对 | `bounded` 对 `npm test` 为 true，用它 full 永远认不出 |
| 壳 | AppKit + WKWebView | 实测零 Xcode 可编（空壳 92 KB / 成品 2.6 MB）；SwiftUI 也能编，但列表 + 单 WebView 用 AppKit 更直接 |
| 排除 | Electron / Tauri | 为跨平台付成本，而这是读本地文件的单机工具 |
| 排除 | 原生 Swift Charts | 会开第二个 token 漂移口子 |
| 列表加载 | 按格式分窗口头扫 | 实测 36–45ms vs 574ms |
| cwd 索引 | 分块读 + 落盘缓存 | 冷 503ms / RSS 199.8 MB；热 1ms |
| 预筛优化 | **不做** | 实测 1045ms，反而更慢 |
| 虚拟滚动 | 决策数 > 200 才启用 | 实测单 session 57 条，小数据不值得 |
| 首屏 | 屏 2 详情 | 信息最全，返工成本最低 |
| 两臂 | 单臂为主 + 切换 | 并排会挤扁决策流，而它是主角 |
| 动效 | Motion One 本地 64 206 B | 实测在位，零 CDN |
| stagger | 按段（5 段） | 逐条实测末条 6.35s，太慢 |
| 背景 | fbm 场 + 灰阶 + 只画一帧 | 实测空闲 0.03% vs 2.6%；ΔL\* 1.93 仍可见 |
| 图标 | lucide-static 1.35.0 vendored | 已落盘 `vendor/icons/` 3499 B ISC，零外链 |
| 视觉层数据源 | `cognitive-terrain` | 唯一同时产出 rewrite 与盲区的示例 |

---

## 10. 命令

```bash
cd ~/tmp/design-reel

# 数据层
node tools/gatekeeper-scan.mjs                      # 按 cwd 聚合，看哪些项目有 session
node tools/gatekeeper-scan.mjs --examples            # 四示例决策计数
node tools/gatekeeper-scan.mjs --repo <路径>         # 单仓库
node tools/gatekeeper-scan.mjs --session <jsonl>     # 单 session 逐条决策
node tools/gatekeeper-scan.mjs --examples --json     # 给视觉层/App 的注入数据

# 视觉层：交付报告 + app 视图，一份 body 两个出口，10 条断言全过才写盘
node tools/build-gatekeeper.mjs

# App：预渲染数据包 → 编译 + 组 bundle + ad-hoc 签名
node tools/build-app.mjs
./app/package.sh                                     # 出 out/Gatekeeper.app

# 等价性回归（改引擎后必跑）
node --test tools/test/policy-engine.test.mjs
```

`node --test tools/test/` 传裸目录会把目录本身当测试文件而报 1 fail，
要指到文件。这是工具用法问题，不是真失败。

App 自带的三条验收路径（都会跑完自杀，可直接进脚本）：

```bash
cd out
./Gatekeeper.app/Contents/MacOS/Gatekeeper --bench       # 连切 20 次，报每次耗时 + p50/最坏
./Gatekeeper.app/Contents/MacOS/Gatekeeper --bench-slow  # 1.3s 间隔，测稳态内存（app 自报 footprint）
./Gatekeeper.app/Contents/MacOS/Gatekeeper --verify      # 每仓库取一个 session，回读 DOM 证明画出来了
```

缓存在 `~/.cache/gatekeeper/cwds.json`（≈ 84 KB，随语料增长），删掉即冷启动重扫。

依赖已就位：`node_modules` 软链 → `~/Documents/GitHub/remotion-starter/node_modules`
（remotion 4.0.490 实测可解析）；字体 `public/fonts/`（Inter 73016 B / JetBrains 40480 B，
子集在 `out/subset/`）；图标 `vendor/icons/`；Motion One 从 skill 目录拷。

环境：Node v26.7.0 / npm 11.19.0 / bun 1.3.14 / swiftc 6.3.3（target arm64-apple-macosx26.0）/
cargo 1.92.0 / macOS 26.5.2 (25F84) arm64。**无 Xcode，仅 CommandLineTools。**

研究仓库 `/Users/qianyuhe/Documents/ChatGPT/llm test` 路径含空格，
bash 里必须整体加引号（`cd ~/Documents/ChatGPT/llm\ test` 形式会失败）。全程只读，不改动。

---

## 11. 完成情况

三项主线全部建成，§1 的验收清单逐条实测通过。

1. ✅ **视觉层 HTML** — 屏 2 五段结构，数据取 `cognitive-terrain` session `227e1824`
   （233 决策 / 49 段 / 4 盲区）。决策流泳道 + 预算刻度 + 盲区卡 + Motion One 按段
   stagger + 灰阶纹理 + `@media print` 灰度降级。契约 7/7 + app 出口 3/3。
2. ✅ **App 壳** — AppKit + WKWebView 单实例（非 SwiftUI），`swiftc` 直编。
   屏 1 列表 + 屏 2 详情 + 屏 3 决策下钻，FSEvents 增量，⌘R 重扫 / ⌘E 导出 / ⌘[ 返回。
   **数据层没有移植到 Swift**：走 §7 自己留的过渡路径（CLI 是数据层唯一出口），
   判定在构建期由 node 算完、片段预渲染，点击路径上没有 node。理由是实测
   `node -e '0'` 冷启动 110–150ms 就已超「点开 ≤ 100ms」，而移植规则会重开
   token/判据漂移的口子 —— 研究仓库 `src/replay.mjs` 已经这样漂过一次。
3. ✅ **收尾** — 四示例全通（含 `cmdaudit` 降级与 `maka-agent-fork` 仓库缺失两条不同路径）、
   ad-hoc 签名放 `~/Applications` 实跑、§6.3/§6.4 实测已回填。

### 11.1 ⌘R / ⌘E 的两个实测坑

**⌘R**（唯一起 node 的路径，显式触发）一开始在 bundle 里直接挂掉，状态栏只显示
「构建器未跑通」。成因是 `render-view.mjs` 在 import 期就要读字体子集，缺了就去调
`tools/subset-fonts.py`，而 bundle 里既没源字体也没 fontTools。两处修：把成品 woff2
和图标打进 bundle；`runBuilder` 不再把 stderr 丢进 `nullDevice` —— 丢了就等于把
根因藏起来。修后实测 26 session / 14 出判定 / 2671 决策 / 198ms，与 CLI 基准一致。

**⌘E** 用 `WKPDFConfiguration`，它三件事都不管，全得自己做：

| 问题 | 实测症状 | 解法 |
|---|---|---|
| 不套 `@media print` | 暗底整片印出来 | 从同一段 print 规则机械改写出 `html.print-media` 类（`cssAll`），不手抄第二份 |
| 不分页 | 单页 373 × 7182 pt 长条 | 导出期把 WebView 宽度顶到 A4 横向宽（`rect` 单位是 CSS px，页面尺寸 = rect 尺寸，事后缩放没用），再按页高逐段截，PDFKit 合并 |
| 只栅格化视口附近 | 16 页里只有 969 字符，75 条决策全丢 | 每段先 `scrollTo` 再截 |
| 内联子集被按 WinAnsi 重编码 | `pdftotext` 读出 `cognitive)terrain` / `docs/design*md`、数字变标点 | 导出时换系统字体（`--pdf-inline-font` 可保留内联字形）。打印件的价值是能搜能核对，字形一致是次要的 |

修后实测：A4 横向 16 页 / 16 104 字符 / 7 类判定枚举名全部可检索 / 符号通道
`✕` 44 次。CLI 的 `gatekeeper-print.pdf` 走 headless Chromium，出 Type 3 + 正确
ToUnicode，不受这些影响 —— 两条路径的产物都可核对，但成因不同，别混着调。

可选（不影响验收）：
- 把 §4.3 的 4 条真实过阻整理成 issue 提回研究仓库
- 把「三态灰度可分」做成研究仓库 `npm run check` 的断言
- 改写 DESIGN.md 为暗色主契约 + 打印降级（代价：`output/pdf/` 打印路径需两套 token）
