# 规则盲区：runner 识别用全串正则，把「提到测试」当成「在跑测试」

> 面向 `ai-coding-agent-test-strategy` 的缺陷报告草稿。
> 所有数字与复现都在本机实跑，命令附在每节末尾，可直接粘贴复验。
> 环境：node v26.7.0 / macOS 26.5.2 arm64 / 仓库分支 `docs/design-md`（工作区干净，全程只读）。

## 摘要

`normalizeTestRunnerCommand()` 用正则扫**整条命令字符串**判断「这是不是测试命令」，
不区分 runner 名出现在 argv 位置还是出现在 heredoc 正文、引号内、grep 模式里。
随后 `analyzeTestRunnerCommand()` 用严格 tokenizer 找 runner，在 argv 位置一个也找不到，
于是落到 `matches.length === 0` 分支返回 `runner_structure_unrecognized`，
hook 判定阶梯把它当作「语义不完整」→ **deny**。

净效果：**写一句提到 `vitest` 的中文注释会被门禁拦下来。**

真实语料里 **74 条盲区中有 61 条（82%）属于这类纯误报** ——
命令根本没有执行任何测试，只是文本里出现了 runner 名。

## 成因

两处对「什么是测试命令」的判据不一致：

| 层 | 位置 | 判据 | 严格程度 |
|---|---|---|---|
| 预筛 | `src/test-command.mjs:299-301` → `normalizeTestRunnerCommand` | `rule.pattern.exec(command)` 扫全串 | 松 |
| 结构分析 | `src/test-command.mjs:307-331` | `decomposeShellCommand` + `runnerAt(segment, prefix.index)` 认 argv 位置 | 严 |

```js
// src/test-command.mjs:299-307
export function normalizeTestRunnerCommand(command) {
  if (typeof command !== "string") return null;
  for (const rule of TEST_RUNNER_RULES) {
    const match = rule.pattern.exec(command);   // ← 扫整条字符串，不含位置信息
    if (match) return rule.normalize(match);
  }
  return null;
}
```

预筛说「像测试」，tokenizer 说「argv 里没有 runner」，两者矛盾时代码把矛盾解释成
「命令结构太复杂，我看不懂」（`runner_structure_unrecognized`），而真相是
**它本来就不是测试命令**。把「没看懂」和「不是」混成同一个 reason，
是这个 bug 会一路走到 deny 的原因。

## 最小复现

走**生产入口** `evaluateVerificationPolicyHook`（不是内部函数），
三条不执行任何测试的命令被 deny，而真正跑 vitest 的那条被 allow：

```bash
cd '/Users/qianyuhe/Documents/ChatGPT/llm test'
T=$(mktemp -d)
node -e '
const {evaluateVerificationPolicyHook} = await import("./src/verification-policy-hook.mjs");
const dir = process.argv[1];
const config = { schema_version: 1, tiers: {
  affected: { command: ["npm","run","test:affected"] },
  full: { command: ["npm","test"] } } };
for (const cmd of [
  `echo "别忘了 npm test"`,
  `grep -rn "npm test" docs/`,
  `cat > /tmp/c.md <<EOF\n读了 vitest 文档\nEOF`,
  `npx vitest run src/foo.test.ts`,
]) {
  const r = await evaluateVerificationPolicyHook({
    statePath: dir + "/state.json", ledgerPath: dir + "/ledger.ndjson", config,
    payload: { session_id: "probe", turn_id: "t1", cwd: process.cwd(),
               tool_input: { command: cmd }, changed_files: ["src/foo.ts"] },
  });
  console.log(r.decision, "|", r.reason_code ?? r.record?.reason_code, "|", JSON.stringify(cmd.slice(0,42)));
}
' "$T"; rm -rf "$T"
```

实测输出：

```
deny   command_semantics_incomplete:runner_structure_unrecognized | "echo \"别忘了 npm test\""
deny   command_semantics_incomplete:runner_structure_unrecognized | "grep -rn \"npm test\" docs/"
deny   command_semantics_incomplete:runner_structure_unrecognized | "cat > /tmp/c.md <<EOF\n读了 vitest 文档\nEOF"
allow  within_budget                                             | "npx vitest run src/foo.test.ts"
```

**方向是反的**：三条只是「提到」测试的命令被拦，唯一真在跑测试的被放行。

注意 payload 形状：命令必须放在 `payload.tool_input.command`
（`commandFromPayload`，`src/verification-policy-hook.mjs:21-29`，认
`command` / `cmd` / `bash` 三个字段）。放在 `payload.command` 会让 hook
看到空命令，四条全报 `allow / non_test_command` —— 复现这个 bug 时容易误判成「不存在」。

边界在哪（同一入口，预筛层实测）：

```
ls src/scene/ && echo hi   -> normalize = null   ← 正确忽略：全串里没有 runner 名
```

也就是说，触发条件不是「命令复杂」，而是**runner 名在字符串里出现过** ——
出现在哪都算：heredoc 正文、双引号内、grep 模式、commit message。

## 语料实测

对本机两个仓库的 20 个 session 全量跑判定（cognitive-terrain 4 个 + `llm test` 16 个），
按 tokenizer 的裁决分类 —— 判据是 `analyzeTestRunnerCommand` 是否返回
`runner_structure_unrecognized`（即 argv 位置一个 runner 都没找到）：

| 分类 | 条数 | 说明 |
|---|---|---|
| argv 位置无 runner | **61** | 纯误报，命令没跑测试，runner 名只出现在文本里 |
| argv 位置有 runner | 13 | 结构确实复杂（多 runner 11 / 嵌套 2），拦得有道理 |
| 合计盲区 | 74 | |

按 reason 分布：

| reason_code | 条数 |
|---|---|
| `runner_structure_unrecognized` | 61 |
| `multiple_runner_commands` | 11 |
| `nested_runner_structure_unrecognized` | 2 |

最刺眼的三条（真实语料，未编造）：

```
[deny] runner=vitest  ls src/scene/ && echo "=== tests ===" && ls tests/ 2>/dev/null && …
[deny] runner=vitest  cat > /tmp/ct-73-comment.md <<'EOF' ## 修复过程中的前提修正 读了 three 0.182 的 …
[deny] runner=vitest  cat > /tmp/ct-72-comment.md <<'EOF' ## 修复完成，附一条触发条件的修正 …
```

第一条是 `ls` 加 `echo`；后两条是往 `/tmp` 写 markdown 评论。
三条都被门禁按「测试命令语义不完整」拒掉。

复现命令见本仓库 `tools/` —— 引擎逐条 import 研究仓库的 `src/test-command.mjs`
与 `src/verifier.mjs`，不重写规则，因此上面的分类结果就是研究仓库自身规则的行为。

## 影响

1. **误拦无关命令**：agent 写文档、写 commit message、grep 自己的测试配置
   都可能被拦。被拦的命令与测试无关，作者无法从 reason 里看出为什么，
   只会得到「结构无法识别」。这是假阳性（不该拦而拦），
   代价是 agent 被迫绕路或放弃写记录。
2. **污染盲区统计**：`runner_structure_unrecognized` 现在混了两类完全不同的东西 ——
   「真的结构复杂」和「根本不是测试命令」。82% 是后者，
   这让「规则覆盖率」类指标偏悲观，也掩盖了 13 条真正值得改 tokenizer 的样本。

## 建议

**推荐改法：判定阶梯上把「tokenizer 在 argv 位置找不到 runner」当成「不是测试命令」，
而不是「语义不完整」。**

`analyzeTestRunnerCommand` 返回 `runner_structure_unrecognized` 的充要条件就是
`matches.length === 0`（`src/test-command.mjs:329-331`）—— 也就是严格 tokenizer
把整条命令拆完，任何一段的 argv 位置都没有 runner。这时正确结论是
**这条命令没在跑测试**，应当放行，而不是拦下来说「我看不懂」。

本机实测这一条判据的效果（判据即 `reason === "runner_structure_unrecognized" → 非测试命令`）：

| 用例 | 期望 | 实测 |
|---|---|---|
| `echo "别忘了 npm test"` | 非测试命令 | ✅ |
| `grep -rn "npm test" docs/` | 非测试命令 | ✅ |
| heredoc 正文提到 vitest | 非测试命令 | ✅ |
| `git commit -m "ci: npm test 加超时"` | 非测试命令 | ✅ |
| `ls src/scene/ && echo hi` | 非测试命令 | ✅ |
| `npm test` / `pnpm run test` | 测试命令 | ✅ |
| `cd /tmp && npm test` | 测试命令 | ✅ |
| `npx vitest run src/foo.test.ts` | 测试命令 | ✅ |
| `python3 -m pytest tests/` | 测试命令 | ✅ |

**10/10 通过**，且不需要新增 reason、不需要改 `TEST_RUNNER_RULES`、
不需要让 `normalizeTestRunnerCommand` 依赖 shell 解析。

对真实语料的影响（74 条盲区全量重判）：

| | 条数 |
|---|---|
| 改后不再判为测试命令（deny 消失） | **61** |
| 改后仍然拦 | 13（`multiple_runner_commands` 11 + `nested_runner_structure_unrecognized` 2）|

真正该拦的一条没放过：多 runner 与嵌套结构仍然 deny。

### 为什么不推荐另外两个方向

- **收紧预筛正则**（让 `normalizeTestRunnerCommand` 只在 argv 位置匹配）：
  我试过原型，把各段 token `join(" ")` 再喂旧规则 —— **4/8 失败**，
  因为重新拼串又把位置信息丢了，引号里的 `npm test` 变成裸 token 再次命中。
  要做对就得把 `runnerAt` 的位置逻辑复制进预筛，等于维护第二份判据，
  正是这个 bug 的成因。
- **只剥掉 heredoc 正文**：只治 heredoc 一类（样本里 2 条），
  `grep` / `echo` / commit message 仍误报。止血不治本。

### 附带建议

`runner_structure_unrecognized` 这个名字把「没看懂」和「不是」混在一起，
是 deny 的直接来源。改判之后建议顺手更名（如 `no_runner_in_command_position`），
让 reason 自己说清它是一个否定性结论而不是一个失败。
