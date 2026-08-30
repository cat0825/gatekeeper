/**
 * 把 PolicyEngine 的输出投影成视觉层需要的五段结构。
 *
 * 只做整形与分组，不新增判断：任何一个字段都能追回 evaluateSession 的某条 decision。
 * 需要「算」的地方（预算用量、盲区归类）用引擎已经给出的结果，不重算一遍规则 ——
 * 重算就是开第二个判据口子。
 *
 * 五段对应 GOAL.md §5.3 屏 2：
 *   ① head     项目 + 改动 + 命中的 glob
 *   ② verdict  该不该跑：档位 / 风险 / fallback / 各档命令
 *   ③ flow     决策流（主体）：逐条调用，多数态压成细线
 *   ④ budget   四条离散刻度
 *   ⑤ result   真跑了什么 + 诚实标注
 */

/** GOAL.md §4.2：盲区是「读不懂命令结构」，actionable；证据不足不算。 */
const BLIND_SPOT = new Set([
  "runner_structure_unrecognized",
  "multiple_runner_commands",
  "nested_runner_structure_unrecognized",
]);

/** 设计意图的 deny —— 工具正常工作，不该和盲区混排。 */
const BY_DESIGN = new Set([
  "test_execution_budget_exceeded",
  "agent_turn_budget_exceeded",
  "failed_test_turn_budget_exceeded",
  "immediate_duration_budget_exceeded",
  "repeat_after_pass_denied",
  "untargeted_full_suite_denied",
  "unscoped_test_command_denied",
  "unbounded_test_selection_denied",
  "full_suite_equivalent_selection_denied",
  "full_suite_scope_undeterminable_denied",
]);

const REASON_ZH = {
  non_test_command: "非测试命令",
  within_budget: "预算内放行",
  test_execution_observed: "测试已执行",
  test_execution_budget_exceeded: "超执行次数",
  agent_turn_budget_exceeded: "超回合数",
  failed_test_turn_budget_exceeded: "超失败回合",
  immediate_duration_budget_exceeded: "超耗时预算",
  repeat_after_pass_denied: "通过后重复跑",
  untargeted_full_suite_denied: "无依据的全量",
  unscoped_test_command_denied: "测试无范围",
  unbounded_test_selection_denied: "选择无边界",
  full_suite_equivalent_selection_denied: "等价于全量",
  full_suite_scope_undeterminable_denied: "范围不可判定",
  runner_structure_unrecognized: "命令结构读不懂",
  multiple_runner_commands: "一条命令两个 runner",
  nested_runner_structure_unrecognized: "嵌套结构读不懂",
  unparseable_shell_command: "shell 无法解析",
  missing_working_directory_evidence: "缺工作目录证据",
};

const DECLINED_ZH = {
  compound_command_not_rewritable: "复合命令不可改写：整串替换会丢掉管道里的其他步骤",
  affected_tier_not_declared: "仓库没声明更窄的一档，无从收窄",
  affected_tier_equals_full_suite: "更窄的一档跟全量是同一条命令",
  script_body_not_inspectable: "脚本体不可见，替换等于盲改",
};

const tail = (reasonCode) => reasonCode.replace(/^command_semantics_incomplete:/, "");

export function reasonLabel(reasonCode) {
  return REASON_ZH[tail(reasonCode)] ?? tail(reasonCode);
}

export function declinedLabel(declined) {
  return DECLINED_ZH[declined] ?? declined;
}

/** 命令首行 + 收窄到可读长度。决策流一行一条，不能让长 heredoc 撑破版面。 */
export function commandBrief(command, max = 96) {
  const firstLine = command.split("\n")[0].trim();
  const multi = command.includes("\n");
  const clipped = firstLine.length > max ? `${firstLine.slice(0, max)}…` : firstLine;
  return multi ? `${clipped} ⏎` : clipped;
}

/**
 * 决策流分组：把 550 条里的多数态压成「段」，deny/rewrite 单独成条。
 *
 * 为什么分段：GOAL.md §5.6 实测逐条 stagger 到第 57 条要 6.35s。分段后段内一批入场。
 * 分组规则 = 连续的 allow/observe 合成一段（记数量），非多数态各自成条。
 */
export function groupFlow(decisions) {
  const lanes = [];
  let run = null;
  for (const d of decisions) {
    const quiet = d.decision === "allow" || d.decision === "observe";
    if (quiet) {
      if (!run) {
        run = { kind: "quiet", from: d.index, to: d.index, count: 0, observed: 0 };
        lanes.push(run);
      }
      run.to = d.index;
      run.count += 1;
      if (d.decision === "observe") run.observed += 1;
      continue;
    }
    run = null;
    lanes.push({
      kind: d.decision === "rewrite" ? "rewrite" : d.blindSpot ? "blind" : "deny",
      index: d.index,
      decision: d.decision,
      reasonCode: d.reasonCode,
      label: reasonLabel(d.reasonCode),
      tier: d.tier,
      runner: Array.isArray(d.runner) ? d.runner.join(" ") : d.runner,
      command: d.command,
      brief: commandBrief(d.command),
      rewrite: d.rewrite ?? null,
      byDesign: BY_DESIGN.has(tail(d.reasonCode)),
    });
  }
  return lanes;
}

/** 预算四刻度。上限来自引擎传入的 budget，用量取最后一条决策的快照。 */
export function budgetGauges(result, budget) {
  const state = result.finalState;
  return [
    {
      key: "executions",
      label: "测试执行",
      used: state.testExecutions,
      cap: budget.max_test_executions,
      unit: "次",
      countable: true,
    },
    {
      key: "turns",
      label: "验证回合",
      used: state.testTurns.length,
      cap: budget.max_verification_turns,
      unit: "回合",
      countable: true,
    },
    {
      key: "failed",
      label: "失败回合",
      used: state.failedTestTurns.length,
      cap: budget.max_failed_test_turns,
      unit: "回合",
      countable: true,
    },
    {
      // 耗时是连续量，没有「一格一样本」的分母，显式标 countable:false
      key: "duration",
      label: "即时耗时",
      used: state.immediateDurationMs,
      cap: budget.max_immediate_duration_ms,
      unit: "ms",
      countable: false,
    },
  ];
}

/**
 * @param {object} session SessionLoader 的输出
 * @param {object} result  evaluateSession 的输出
 * @param {object} context { repo, branch, config, budget, classification, changedFiles }
 */
export function projectSession(session, result, context) {
  const { decisions, counts } = result;
  const lanes = groupFlow(decisions);

  const blind = decisions.filter((d) => d.blindSpot);
  const declined = decisions.filter((d) => d.rewrite && d.rewrite.applied === false);
  const executed = decisions.filter((d) => d.decision === "observe");

  const declinedBy = {};
  for (const d of declined) {
    const key = d.rewrite.declinedReason;
    declinedBy[key] = (declinedBy[key] ?? 0) + 1;
  }

  return {
    head: {
      repo: context.repo,
      repoName: context.repo.split("/").pop(),
      branch: context.branch,
      sessionId: session.meta.sessionId,
      startedAt: session.meta.startedAt,
      endedAt: session.meta.endedAt,
      records: session.stats.records,
      bytes: session.stats.bytes,
      shellCalls: session.calls.length,
      turns: new Set(session.calls.map((call) => call.turnId)).size,
      changedFiles: context.changedFiles,
      matchedGlobs: context.classification.matchedGlobs ?? [],
    },
    verdict: {
      phase: context.classification.phase,
      risk: context.classification.risk,
      fallback: context.classification.fallback,
      reason: context.classification.reason,
      full: context.config.commands.full,
      affected: context.config.commands.affected,
      narrowerScript: context.config.declared?.narrowerScript ?? null,
      testFiles: context.config.full_suite_test_files.length,
    },
    flow: {
      lanes,
      counts,
      // 多数态占比是信息本身：它说明这套闸门大部分时候不挡路
      quietShare: counts.total ? (counts.allow + counts.observe) / counts.total : 0,
    },
    budget: budgetGauges(result, context.budget),
    result: {
      executed: executed.map((d) => ({
        index: d.index,
        brief: commandBrief(d.command, 72),
        targets: d.targets ?? [],
        outcome: d.outcome,
        tier: d.tier,
      })),
      blindSpots: blind.map((d) => ({
        index: d.index,
        runner: Array.isArray(d.runner) ? d.runner.join(" ") : d.runner,
        reasonCode: d.reasonCode,
        label: reasonLabel(d.reasonCode),
        brief: commandBrief(d.command, 110),
      })),
      declined: Object.entries(declinedBy).map(([key, count]) => ({
        key,
        count,
        label: declinedLabel(key),
      })),
      // GOAL.md §8：单样本，所有 delta 标 n=1；没实测耗时就不画耗时结论
      honesty: {
        sampleNote: "n=1（单 session，非统计样本）",
        durationUnmeasured: result.finalState.immediateDurationMs === 0,
        outcomeUnknown: decisions.filter((d) => d.outcome === "unknown").length,
      },
    },
  };
}

export { BLIND_SPOT, BY_DESIGN };
