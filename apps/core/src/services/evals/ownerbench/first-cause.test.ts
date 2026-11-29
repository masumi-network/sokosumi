import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  generateTextMock,
  localChatGptPlanEnabledMock,
  localChatGptPlanModelMock,
  runClaudeCodeJudgeMock,
  sokoBotJudgeRunnerMock,
} = vi.hoisted(() => ({
  generateTextMock: vi.fn(),
  localChatGptPlanEnabledMock: vi.fn(() => false),
  localChatGptPlanModelMock: vi.fn(),
  runClaudeCodeJudgeMock: vi.fn(),
  sokoBotJudgeRunnerMock: vi.fn(() => "claude-code" as const),
}));

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    generateText: generateTextMock,
  };
});

vi.mock("@/lib/local-chatgpt-plan", () => ({
  localChatGptPlanEnabled: localChatGptPlanEnabledMock,
  localChatGptPlanModel: localChatGptPlanModelMock,
  chatGptPlanEffectiveModel: (model: string) =>
    `chatgpt-plan:${model.replace(/^openai\//, "")}`,
}));

vi.mock("@/lib/soko-bot/claude-code-judge", () => ({
  runClaudeCodeJudge: runClaudeCodeJudgeMock,
}));

vi.mock("@/services/soko-bot-lab-judge.service", () => ({
  sokoBotJudgeRunner: sokoBotJudgeRunnerMock,
}));

vi.mock("@/config/env", () => ({
  getEnv: () => ({ SOKO_BOT_JUDGE_CLAUDE_CODE_MODEL: "claude-opus-5-5" }),
}));

import {
  assignTurnsToSteps,
  CHATGPT_PLAN_TRIAGE_MODEL,
  classifyEvalRunFailures,
  classifyFirstCauseWithChatGptPlan,
  classifyFirstCauseWithClaudeCode,
  evaluateFirstCauseAgreement,
  FIRST_CAUSE_CATEGORIES,
  FIRST_CAUSE_INSTRUCTIONS,
  type FirstCausePayload,
  FirstCauseValidationError,
  firstCauseErrorFromOutput,
  firstCauseFromOutput,
  formatFirstCauseAgreementMarkdown,
  formatFirstCauseCounts,
  validateFirstCauseCitations,
} from "./first-cause";

const SAMPLE_PAYLOAD: FirstCausePayload = {
  runIdPrefix: "01a21cd7",
  runModels: { sokoBotVersionId: "v39", cusoVersionId: "cmo-v26" },
  journeyStartedAt: "2026-11-27T12:00:00.000Z",
  error: null,
  allDeterministicChecksPassed: false,
  passedChecksCount: 4,
  totalChecksCount: 5,
  failedChecks: [
    { label: "1. No failed tool calls", actual: "preview_result failed" },
  ],
  judge: { verdict: "weak", rationale: "Card failed.", issues: [] },
  roomLog: [{ stepIndex: 1, from: "Owner", content: "Draft the newsletter." }],
  steps: [
    {
      stepIndex: 1,
      kind: "owner",
      label: "Draft the newsletter.",
      turns: [
        {
          id: "t1",
          parentTurnId: null,
          createdAt: "2026-11-27T12:00:05.000Z",
          createdBeforeJourney: false,
          versionId: "v39",
          source: "CHAT",
          route: "MANAGE_WORK",
          routeRationale: null,
          askedByKind: "OWNER",
          status: "COMPLETED",
          errorKind: null,
          errorDetail: null,
          userMessage: "Draft the newsletter.",
          finalAnswer: "Done.",
          toolCalls: [
            {
              callIndex: 1,
              capability: "preview_result",
              status: "FAILED",
              disposition: "FAILED",
              errorKind: "invalid_input",
              errorDetail: "no card kind",
              input: "{}",
              result: "no card kind",
            },
            {
              callIndex: 2,
              capability: "save_strategy",
              status: "COMPLETED",
              disposition: "APPLIED",
              errorKind: null,
              errorDetail: null,
              input: "{}",
              result: "ok",
            },
          ],
        },
      ],
    },
    {
      stepIndex: 2,
      kind: "owner",
      label: "Follow up.",
      turns: [
        {
          id: "t2",
          parentTurnId: null,
          createdAt: "2026-11-27T12:01:00.000Z",
          createdBeforeJourney: false,
          versionId: "v39",
          source: "CHAT",
          route: "MANAGE_WORK",
          routeRationale: null,
          askedByKind: "OWNER",
          status: "COMPLETED",
          errorKind: null,
          errorDetail: null,
          userMessage: "Follow up.",
          finalAnswer: "Done.",
          toolCalls: [
            {
              callIndex: 1,
              capability: "list_tasks",
              status: "COMPLETED",
              disposition: null,
              errorKind: null,
              errorDetail: null,
              input: "{}",
              result: "[]",
            },
          ],
        },
      ],
    },
  ],
};

describe("B9 first-cause taxonomy & prompt hygiene", () => {
  it("contains all 10 triage causes plus abstain and zero benchmark journey names or examples", () => {
    expect(FIRST_CAUSE_CATEGORIES).toEqual([
      "world_bug",
      "tool_contract",
      "ask_policy",
      "wrong_target",
      "permission_gate",
      "gave_up",
      "stopped_on_own_bar",
      "stopped_early",
      "reply_only",
      "judge_only",
      "abstain",
    ]);
    // Anti-overfitting guard: no benchmark journey IDs, brands, fixture Coworkers,
    // or journey-specific failure examples.
    expect(FIRST_CAUSE_INSTRUCTIONS).not.toMatch(
      /CodePat|Padierfind|Cal\.com|Northwind|utxo|owner-holdout|owner-cuso|owner-codepat|\bMira\b|saving a strategy|calendar ideas|without the blocked section|in-flight media job quota/i,
    );
  });
});

describe("assignTurnsToSteps", () => {
  it("keeps explicitly owned step-2 wakes out of step 1 and places unassigned descendants in the step window where they ran", () => {
    const t1 = { id: "t1", createdAt: new Date("2026-11-27T12:00:05.000Z") };
    const tBg1 = {
      id: "t_bg1",
      createdAt: new Date("2026-11-27T12:00:20.000Z"),
    };
    const t2Wake = {
      id: "t2_wake",
      createdAt: new Date("2026-11-27T12:01:05.000Z"),
    };
    const tUnassignedLate = {
      id: "t_unassigned_late",
      createdAt: new Date("2026-11-27T12:01:15.000Z"),
    };
    const edges = new Map<string, string[]>([
      ["t1", ["t_bg1", "t2_wake", "t_unassigned_late"]],
    ]);
    const buckets = assignTurnsToSteps(
      [
        { startedAt: "2026-11-27T12:00:00.000Z", turnIds: ["t1"] },
        { startedAt: "2026-11-27T12:01:00.000Z", turnIds: ["t2_wake"] },
      ],
      [t1, tBg1, t2Wake, tUnassignedLate],
      edges,
    );
    expect(buckets[0]?.map((t) => t.id)).toEqual(["t1", "t_bg1"]);
    expect(buckets[1]?.map((t) => t.id)).toEqual([
      "t2_wake",
      "t_unassigned_late",
    ]);
  });
});

describe("validateFirstCauseCitations", () => {
  it("rejects out-of-range steps, absent tools, cross-step tool mismatches, and blank rationales", () => {
    expect(() =>
      validateFirstCauseCitations(
        {
          cause: "tool_contract",
          confidence: 0.9,
          stepIndex: 99,
          toolCall: "preview_result",
          reason: "bad step",
        },
        SAMPLE_PAYLOAD,
      ),
    ).toThrow(FirstCauseValidationError);

    expect(() =>
      validateFirstCauseCitations(
        {
          cause: "tool_contract",
          confidence: 0.9,
          stepIndex: 1,
          toolCall: "nonexistent_tool",
          reason: "bad tool",
        },
        SAMPLE_PAYLOAD,
      ),
    ).toThrow(FirstCauseValidationError);

    // list_tasks ran in step 2, not step 1.
    expect(() =>
      validateFirstCauseCitations(
        {
          cause: "tool_contract",
          confidence: 0.9,
          stepIndex: 1,
          toolCall: "list_tasks",
          reason: "wrong step for tool",
        },
        SAMPLE_PAYLOAD,
      ),
    ).toThrow(FirstCauseValidationError);

    expect(() =>
      validateFirstCauseCitations(
        {
          cause: "tool_contract",
          confidence: 0.9,
          stepIndex: 1,
          toolCall: "preview_result",
          reason: "   ",
        },
        SAMPLE_PAYLOAD,
      ),
    ).toThrow(FirstCauseValidationError);

    expect(
      validateFirstCauseCitations(
        {
          cause: "tool_contract",
          confidence: 0.9,
          stepIndex: null,
          toolCall: "list_tasks",
          reason: "Observed in step 2.",
        },
        SAMPLE_PAYLOAD,
      ),
    ).toMatchObject({ stepIndex: null, toolCall: "list_tasks" });
  });
});

describe("classifyFirstCauseWithClaudeCode", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sokoBotJudgeRunnerMock.mockReturnValue("claude-code");
  });

  it("parses a valid structured Claude Code verdict and records model metadata", async () => {
    runClaudeCodeJudgeMock.mockResolvedValueOnce({
      cause: "tool_contract",
      confidence: 0.92,
      stepIndex: 1,
      toolCall: "preview_result",
      reason:
        "preview_result failed because newsletter issues have no card kind.",
    });

    const record = await classifyFirstCauseWithClaudeCode({
      payload: SAMPLE_PAYLOAD,
    });
    expect(record).toMatchObject({
      cause: "tool_contract",
      confidence: 0.92,
      stepIndex: 1,
      toolCall: "preview_result",
      model: "claude-code:claude-opus-5-5",
    });
    expect(runClaudeCodeJudgeMock).toHaveBeenCalledTimes(1);
    expect(runClaudeCodeJudgeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "claude-opus-5-5",
        instructions: FIRST_CAUSE_INSTRUCTIONS,
      }),
    );
  });

  it("fails closed when the judge runner is gateway", async () => {
    sokoBotJudgeRunnerMock.mockReturnValueOnce("gateway" as never);
    await expect(
      classifyFirstCauseWithClaudeCode({ payload: SAMPLE_PAYLOAD }),
    ).rejects.toThrow("refuses the paid AI Gateway");
    expect(runClaudeCodeJudgeMock).not.toHaveBeenCalled();
  });
});

describe("classifyFirstCauseWithChatGptPlan", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localChatGptPlanEnabledMock.mockReturnValue(true);
    localChatGptPlanModelMock.mockReturnValue({ modelId: "gpt-6.2-sol" });
  });

  it("parses structured output from the local ChatGPT plan model and stamps model metadata", async () => {
    generateTextMock.mockResolvedValueOnce({
      output: {
        cause: "wrong_target",
        confidence: 0.88,
        stepIndex: 1,
        toolCall: "save_strategy",
        reason: "Saved a strategy draft instead of updating live posts.",
      },
    });
    const record = await classifyFirstCauseWithChatGptPlan({
      payload: SAMPLE_PAYLOAD,
    });
    expect(localChatGptPlanModelMock).toHaveBeenCalledWith(
      CHATGPT_PLAN_TRIAGE_MODEL,
    );
    expect(record).toMatchObject({
      cause: "wrong_target",
      confidence: 0.88,
      stepIndex: 1,
      toolCall: "save_strategy",
      model: "chatgpt-plan:gpt-6.2-sol",
    });
  });

  it("fails closed when local ChatGPT plan mode is off", async () => {
    localChatGptPlanEnabledMock.mockReturnValueOnce(false);
    await expect(
      classifyFirstCauseWithChatGptPlan({ payload: SAMPLE_PAYLOAD }),
    ).rejects.toThrow("refuses the paid AI Gateway");
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it("rejects out-of-range steps and absent tools on both judge runners", async () => {
    runClaudeCodeJudgeMock.mockResolvedValueOnce({
      cause: "tool_contract",
      confidence: 0.9,
      stepIndex: 99,
      toolCall: "preview_result",
      reason: "bad step",
    });
    await expect(
      classifyFirstCauseWithClaudeCode({ payload: SAMPLE_PAYLOAD }),
    ).rejects.toThrow(FirstCauseValidationError);

    generateTextMock.mockResolvedValueOnce({
      output: {
        cause: "tool_contract",
        confidence: 0.9,
        stepIndex: 1,
        toolCall: "missing_tool",
        reason: "bad tool",
      },
    });
    await expect(
      classifyFirstCauseWithChatGptPlan({ payload: SAMPLE_PAYLOAD }),
    ).rejects.toThrow(FirstCauseValidationError);
  });
});

describe("classifyEvalRunFailures", () => {
  it("classifies ONLY FAILED owner results, preserves grades/summary untouched, syncs run.results, and anonymizes held-out progress", async () => {
    const devPassed = {
      id: "res_pass",
      caseId: "owner-alpha",
      repeat: 1,
      status: "PASSED",
      turnId: "t1",
      checks: [{ label: "1. Ok", pass: true }],
      judge: { verdict: "pass" },
      judgeModel: "claude-code:claude-opus-5-5",
      output: { score: { stepsPassed: 1, stepsTotal: 1, reached: 1 } },
      error: null,
      durationMs: 1_000,
    };
    const devFailed = {
      id: "res_dev_fail",
      caseId: "owner-beta",
      repeat: 1,
      status: "FAILED",
      turnId: "t2",
      checks: [{ label: "1. No failed tool calls", pass: false }],
      judge: { verdict: "weak" },
      judgeModel: "claude-code:claude-opus-5-5",
      output: { score: { stepsPassed: 0, stepsTotal: 1, reached: 0 } },
      error: null,
      durationMs: 2_000,
    };
    const holdoutFailedR1 = {
      id: "res_ho_fail_1",
      caseId: "owner-holdout-secret",
      repeat: 1,
      status: "FAILED",
      turnId: "t3",
      checks: [{ label: "1. Done", pass: false }],
      judge: { verdict: "fail" },
      judgeModel: "claude-code:claude-opus-5-5",
      output: { score: { stepsPassed: 0, stepsTotal: 1, reached: 0 } },
      error: null,
      durationMs: 3_000,
    };
    const holdoutFailedR2 = {
      ...holdoutFailedR1,
      id: "res_ho_fail_2",
      repeat: 2,
    };
    const devError = {
      id: "res_err",
      caseId: "owner-gamma",
      repeat: 1,
      status: "ERROR",
      turnId: null,
      checks: null,
      judge: null,
      judgeModel: null,
      output: null,
      error: "routing unavailable",
      durationMs: 500,
    };

    const progress: Array<{
      completed: number;
      total: number;
      label: string;
      cause: string;
    }> = [];
    const loadPayload = vi.fn(async () => SAMPLE_PAYLOAD);
    const classifyFn = vi.fn(async ({ resultId }: { resultId: string }) => ({
      cause:
        resultId === "res_dev_fail"
          ? ("tool_contract" as const)
          : ("ask_policy" as const),
      confidence: 0.9,
      stepIndex: 1,
      toolCall: resultId === "res_dev_fail" ? "preview_result" : null,
      reason: "concrete reason",
      model: "claude-code:claude-opus-5-5",
      classifiedAt: "2026-11-28T21:00:00.000Z",
    }));

    const report = {
      run: {
        id: "run_1",
        status: "COMPLETED",
        results: [
          devPassed,
          devFailed,
          holdoutFailedR1,
          holdoutFailedR2,
          devError,
        ],
      },
      summary: { passed: 1, scored: 5, open: 0, passRate: 0.2 },
      cases: [
        {
          caseId: "owner-alpha",
          states: ["PASSED"],
          passRate: 1,
          results: [devPassed],
        },
        {
          caseId: "owner-beta",
          states: ["FAILED"],
          passRate: 0,
          results: [devFailed],
        },
        {
          caseId: "owner-holdout-secret",
          states: ["FAILED", "FAILED"],
          passRate: 0,
          results: [holdoutFailedR1, holdoutFailedR2],
        },
        {
          caseId: "owner-gamma",
          states: ["ERROR"],
          passRate: null,
          results: [devError],
        },
      ],
    };

    const triaged = await classifyEvalRunFailures({
      report,
      loadPayload,
      classifyFn,
      concurrency: 2,
      onProgress: (event) => progress.push(event),
    });

    // Only the 3 FAILED results were classified; PASSED and ERROR untouched.
    expect(classifyFn).toHaveBeenCalledTimes(3);
    expect(triaged.summary).toEqual(report.summary);
    expect(triaged.cases.map((c) => c.states)).toEqual([
      ["PASSED"],
      ["FAILED"],
      ["FAILED", "FAILED"],
      ["ERROR"],
    ]);
    expect(
      firstCauseFromOutput(triaged.cases[0]!.results[0]!.output),
    ).toBeNull();
    expect(
      firstCauseFromOutput(triaged.cases[1]!.results[0]!.output)?.cause,
    ).toBe("tool_contract");
    expect(
      firstCauseFromOutput(triaged.cases[2]!.results[0]!.output)?.cause,
    ).toBe("ask_policy");
    expect(
      firstCauseFromOutput(triaged.cases[2]!.results[1]!.output)?.cause,
    ).toBe("ask_policy");
    // run.results stays synced with cases.
    expect(firstCauseFromOutput(triaged.run.results![1]!.output)?.cause).toBe(
      "tool_contract",
    );
    expect(firstCauseFromOutput(triaged.run.results![2]!.output)?.cause).toBe(
      "ask_policy",
    );
    expect(firstCauseFromOutput(triaged.run.results![3]!.output)?.cause).toBe(
      "ask_policy",
    );

    // Held-out progress emits only opaque global labels — never caseId, ordinal
    // (#1), repeat number (r1/r2), or per-case cause.
    const heldProgress = progress.filter((p) => p.label === "held-out");
    expect(heldProgress).toHaveLength(2);
    expect(JSON.stringify(heldProgress)).not.toMatch(
      /owner-holdout-secret|#\d|r\d|ask_policy/,
    );
    expect(progress).toContainEqual(
      expect.objectContaining({
        label: "owner-beta r1",
        cause: "tool_contract",
      }),
    );

    expect(triaged.firstCauseSummary).toEqual({
      totalFailed: 3,
      classified: 3,
      errored: 0,
      devErrored: 0,
      holdoutErrored: 0,
      complete: true,
      dev: { tool_contract: 1 },
      holdout: { ask_policy: 2 },
      total: { tool_contract: 1, ask_policy: 2 },
    });
    expect(formatFirstCauseCounts(triaged.firstCauseSummary.total)).toBe(
      "ask_policy 2, tool_contract 1",
    );
  });

  it("records individual classifier/citation errors separately as incomplete instead of counting them as abstain", async () => {
    const triaged = await classifyEvalRunFailures({
      report: {
        run: { id: "run_err" },
        cases: [
          {
            caseId: "owner-one",
            states: ["FAILED"],
            passRate: 0,
            results: [
              {
                id: "r1",
                caseId: "owner-one",
                repeat: 1,
                status: "FAILED",
                turnId: "t1",
                checks: [],
                judge: null,
                judgeModel: null,
                output: {},
                error: null,
                durationMs: 100,
              },
            ],
          },
          {
            caseId: "owner-two",
            states: ["FAILED"],
            passRate: 0,
            results: [
              {
                id: "r2",
                caseId: "owner-two",
                repeat: 1,
                status: "FAILED",
                turnId: "t2",
                checks: [],
                judge: null,
                judgeModel: null,
                output: {},
                error: null,
                durationMs: 100,
              },
            ],
          },
        ],
      },
      loadPayload: async () => SAMPLE_PAYLOAD,
      classifyFn: async ({ resultId }) => {
        if (resultId === "r1") throw new Error("timed out");
        return {
          cause: "abstain",
          confidence: 0.4,
          stepIndex: null,
          toolCall: null,
          reason: "Evidence genuinely tied.",
          model: "chatgpt-plan:gpt-6.2-sol",
          classifiedAt: "2026-11-28T21:00:00.000Z",
        };
      },
    });
    expect(
      firstCauseFromOutput(triaged.cases[0]!.results[0]!.output),
    ).toBeNull();
    expect(
      firstCauseErrorFromOutput(triaged.cases[0]!.results[0]!.output),
    ).toMatchObject({ message: "timed out" });
    expect(
      firstCauseFromOutput(triaged.cases[1]!.results[0]!.output)?.cause,
    ).toBe("abstain");
    expect(triaged.firstCauseSummary).toEqual({
      totalFailed: 2,
      classified: 1,
      errored: 1,
      devErrored: 1,
      holdoutErrored: 0,
      complete: false,
      dev: { abstain: 1 },
      holdout: {},
      total: { abstain: 1 },
    });
  });

  it("stops admitting queued classifier calls immediately when a worker hits quota or Gateway guard", async () => {
    const classifyFn = vi.fn(async () => {
      throw new Error(
        "The claude CLI did not return a verdict: usage_limit_reached: weekly limit",
      );
    });
    const makeResult = (idx: number) => ({
      id: `r${idx}`,
      caseId: `owner-case-${idx}`,
      repeat: 1,
      status: "FAILED",
      turnId: `t${idx}`,
      checks: [],
      judge: null,
      judgeModel: null,
      output: {},
      error: null,
      durationMs: 100,
    });
    await expect(
      classifyEvalRunFailures({
        report: {
          run: { id: "run_limit" },
          cases: [1, 2, 3, 4].map((idx) => ({
            caseId: `owner-case-${idx}`,
            states: ["FAILED"],
            passRate: 0,
            results: [makeResult(idx)],
          })),
        },
        concurrency: 1,
        loadPayload: async () => SAMPLE_PAYLOAD,
        classifyFn,
      }),
    ).rejects.toThrow("usage_limit_reached");
    expect(classifyFn).toHaveBeenCalledTimes(1);
  });
});

describe("evaluateFirstCauseAgreement", () => {
  it("passes the R9-B adoption bar when overall >= 70% and every cause >= 50%", () => {
    const report = evaluateFirstCauseAgreement([
      { id: "1", gold: "world_bug", predicted: "world_bug" },
      { id: "2", gold: "world_bug", predicted: "world_bug" },
      { id: "3", gold: "ask_policy", predicted: "ask_policy" },
      { id: "4", gold: "ask_policy", predicted: "stopped_early" },
      { id: "5", gold: "tool_contract", predicted: "tool_contract" },
      { id: "6", gold: "wrong_target", predicted: "wrong_target" },
      { id: "7", gold: "judge_only", predicted: "judge_only" },
    ]);
    expect(report.exactMatches).toBe(6);
    expect(report.overallAgreement).toBeCloseTo(6 / 7);
    expect(report.meetsAdoptionBar).toBe(true);
    expect(report.barFailures).toEqual([]);
    const md = formatFirstCauseAgreementMarkdown(report);
    expect(md).toContain("PASS");
    expect(md).toContain("Confusions / Mismatches (1)");
  });

  it("fails the R9-B adoption bar when overall >= 70% but any cause falls below 50%", () => {
    const report = evaluateFirstCauseAgreement([
      { id: "1", gold: "world_bug", predicted: "world_bug" },
      { id: "2", gold: "world_bug", predicted: "world_bug" },
      { id: "3", gold: "world_bug", predicted: "world_bug" },
      { id: "4", gold: "world_bug", predicted: "world_bug" },
      { id: "5", gold: "world_bug", predicted: "world_bug" },
      { id: "6", gold: "ask_policy", predicted: "ask_policy" },
      { id: "7", gold: "ask_policy", predicted: "ask_policy" },
      { id: "8", gold: "ask_policy", predicted: "ask_policy" },
      { id: "9", gold: "gave_up", predicted: "stopped_early" },
    ]);
    expect(report.overallAgreement).toBeGreaterThan(0.7);
    expect(report.meetsAdoptionBar).toBe(false);
    expect(report.barFailures).toEqual([
      'cause "gave_up" recall 0.0% (0/1) < 50%',
    ]);
  });
});
