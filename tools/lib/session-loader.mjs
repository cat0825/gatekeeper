/**
 * SessionLoader —— 按需解析单个 session，抽成统一事件流。
 *
 * 只在用户点开某个 session 时调用。实测最坏情况（24.5 MB / 1278 记录）73.6ms，
 * 在 100ms 感知阈内，所以不需要后台线程。
 *
 * 两种格式归一到同一形状：
 *   claude  message.content[] 里 {type:"tool_use", name:"Bash", input:{command}}
 *           结果 {type:"tool_result", tool_use_id, content, is_error}
 *   codex   response_item.payload {type:"function_call", name:"exec_command",
 *           arguments:"{\"cmd\":...,\"workdir\":...}", call_id}
 *
 * 成败只信 is_error（claude）/ 输出里的 runner 汇总行。研究仓库 SESSION.md 记过：
 * codex 把 tool_response 当字符串发，没有 exit code，硬读 status 会让 outcome 恒为 unknown。
 */
import { readFileSync } from "node:fs";

/** 与研究仓库 verification-policy-hook.mjs:47-50 同源：只认 runner 自己打的汇总行。 */
const RUNNER_FAILURE_TOTALS = [
  /^\s*(?:ℹ\s*)?fail(?:ed|ures)?[\s:]+(\d+)\s*$/im,
  /^\s*Tests:.*?(\d+) failed/im,
];

function outcomeFromOutput(text) {
  if (typeof text !== "string" || !text) return "unknown";
  for (const pattern of RUNNER_FAILURE_TOTALS) {
    const match = pattern.exec(text);
    if (match) return Number(match[1]) === 0 ? "passed" : "failed";
  }
  return "unknown";
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === "string" ? part : part?.text ?? "")).join("\n");
  }
  return "";
}

/**
 * turn 的定义：一次人类发话到下一次人类发话之间，算 agent 的一个回合。
 * 曾用 record.parentUuid 当 turnId —— 那是逐记录唯一的，导致每条命令都被当成
 * 新回合，agent_turn_budget_exceeded 被虚高。实测同一 session 内人类发话 10 次、
 * tool_result 记录 294 次，两者差两个数量级，必须区分。
 */
function loadClaude(lines) {
  const calls = [];
  const results = new Map();
  const meta = { sessionId: null, cwd: null, cwds: [], gitBranch: null, startedAt: null, endedAt: null };
  const cwdSeen = new Set();
  let index = 0;
  let turn = 0;

  for (const line of lines) {
    if (line.length < 2) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    meta.sessionId ??= record.sessionId ?? null;
    meta.cwd ??= record.cwd ?? null;
    meta.gitBranch ??= record.gitBranch ?? null;
    if (record.cwd && !cwdSeen.has(record.cwd)) {
      cwdSeen.add(record.cwd);
      meta.cwds.push(record.cwd);
    }
    if (record.timestamp) {
      meta.startedAt ??= record.timestamp;
      meta.endedAt = record.timestamp;
    }
    const content = record.message?.content;
    // 人类发话（user 记录且不含 tool_result）= 新回合起点
    if (record.type === "user") {
      const isToolResult = Array.isArray(content)
        && content.some((block) => block?.type === "tool_result");
      if (!isToolResult) turn += 1;
    }
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type === "tool_use" && block.name === "Bash") {
        const command = block.input?.command;
        if (typeof command !== "string" || !command.trim()) continue;
        calls.push({
          index: index++,
          id: block.id ?? record.uuid ?? `call-${index}`,
          command,
          description: block.input?.description ?? null,
          cwd: record.cwd ?? meta.cwd ?? null,
          timestamp: record.timestamp ?? null,
          turnId: `turn-${turn}`,
        });
      } else if (block?.type === "tool_result" && block.tool_use_id) {
        results.set(block.tool_use_id, {
          isError: block.is_error === true,
          output: textOf(block.content),
        });
      }
    }
  }
  return { meta, calls, results };
}

function loadCodex(lines) {
  const calls = [];
  const results = new Map();
  const meta = { sessionId: null, cwd: null, cwds: [], gitBranch: null, startedAt: null, endedAt: null };
  let index = 0;

  for (const line of lines) {
    if (line.length < 2) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (record.timestamp) {
      meta.startedAt ??= record.timestamp;
      meta.endedAt = record.timestamp;
    }
    if (record.type === "session_meta") {
      const payload = record.payload ?? {};
      meta.sessionId ??= payload.session_id ?? payload.id ?? null;
      meta.cwd ??= payload.cwd ?? null;
      if (payload.cwd && !meta.cwds.includes(payload.cwd)) meta.cwds.push(payload.cwd);
      continue;
    }
    if (record.type !== "response_item") continue;
    const payload = record.payload ?? {};

    if (payload.type === "function_call" && /^(exec_command|shell|bash)$/.test(payload.name ?? "")) {
      let args = {};
      try {
        args = JSON.parse(payload.arguments ?? "{}");
      } catch {
        // arguments 不是合法 JSON 就当没有参数，命令留空会被下游跳过
      }
      const command = args.cmd ?? args.command ?? args.bash;
      if (typeof command !== "string" || !command.trim()) continue;
      calls.push({
        index: index++,
        id: payload.call_id ?? payload.id ?? `call-${index}`,
        command,
        description: args.justification ?? null,
        cwd: args.workdir ?? meta.cwd ?? null,
        timestamp: record.timestamp ?? null,
        turnId: payload.internal_chat_message_metadata_passthrough?.turn_id ?? null,
      });
    } else if (payload.type === "function_call_output" && payload.call_id) {
      const output = typeof payload.output === "string" ? payload.output : textOf(payload.output);
      results.set(payload.call_id, {
        // codex 不发 exit code（SESSION.md 记录过），只能从 runner 汇总行反推
        isError: /\bexit(?:\s|_)code[:=]?\s*[1-9]/i.test(output),
        output,
      });
    }
  }
  return { meta, calls, results };
}

/**
 * @param {{path:string, kind:string}} entry 来自 SessionIndex 的条目
 * @returns {{meta:object, calls:object[], stats:object}}
 */
export function loadSession(entry) {
  const text = readFileSync(entry.path, "utf8");
  const lines = text.split("\n");
  const { meta, calls, results } = entry.kind === "codex" ? loadCodex(lines) : loadClaude(lines);

  for (const call of calls) {
    const result = results.get(call.id) ?? null;
    call.outcome = result
      ? (result.isError ? "failed" : outcomeFromOutput(result.output))
      : "unknown";
    call.hasResult = result !== null;
  }

  return {
    meta,
    calls,
    stats: {
      records: lines.length,
      shellCalls: calls.length,
      withResult: calls.filter((call) => call.hasResult).length,
      bytes: text.length,
    },
  };
}
