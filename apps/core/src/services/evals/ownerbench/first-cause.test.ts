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
  CHATGPT_PLAN_TRIAGE_MODEL,
  classifyEvalRunFailures,
  classifyFirstCauseWithChatGptPlan,
  classifyFirstCauseWithClaudeCode,
  evaluateFirstCauseAgreement,
  FIRST_CAUSE_CATEGORIES,
  FIRST_CAUSE_INSTRUCTIONS,
  type FirstCausePayload,
  firstCauseFromOutput,
  formatFirstCauseAgreementMarkdown,
  formatFirstCauseCounts,
  summarizeFirstCauses,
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
      turns: [],
    },
  ],
};

describe("B9 first-cause taxonomy & prompt hygiene", () => {
  it("contains all 10 triage causes plus abstain and zero benchmark journey names", () => {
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
    // Anti-overfitting guard: no benchmark journey IDs, brands, or fixture Coworkers.
    expect(FIRST_CAUSE_INSTRUCTIONS).not.toMatch(
      /CodePat|Padierfind|Cal\.com|Northwind|utxo|owner-holdout|owner-cuso|owner-codepat|\bMira\b/i,
    );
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
    const holdoutFailed = {
      id: "res_ho_fail",
      caseId: "owner-holdout-secret",
      repeat: 2,
      status: "FAILED",
      turnId: "t3",
      checks: [{ label: "1. Done", pass: false }],
      judge: { verdict: "fail" },
      judgeModel: "claude-code:claude-opus-5-5",
      output: { score: { stepsPassed: 0, stepsTotal: 1, reached: 0 } },
      error: null,
      durationMs: 3_000,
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
        results: [devPassed, devFailed, holdoutFailed, devError],
      },
      summary: { passed: 1, scored: 4, open: 0, passRate: 0.25 },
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
          states: ["FAILED"],
          passRate: 0,
          results: [holdoutFailed],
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

    // Only the 2 FAILED results were classified; PASSED and ERROR untouched.
    expect(classifyFn).toHaveBeenCalledTimes(2);
    expect(triaged.summary).toEqual(report.summary);
    expect(triaged.cases.map((c) => c.states)).toEqual([
      ["PASSED"],
      ["FAILED"],
      ["FAILED"],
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
    // run.results stays synced with cases.
    expect(firstCauseFromOutput(triaged.run.results![1]!.output)?.cause).toBe(
      "tool_contract",
    );
    expect(firstCauseFromOutput(triaged.run.results![2]!.output)?.cause).toBe(
      "ask_policy",
    );

    // Held-out progress never leaks caseId or per-case cause.
    expect(JSON.stringify(progress)).not.toContain("owner-holdout-secret");
    expect(progress).toContainEqual(
      expect.objectContaining({
        label: "owner-beta r1",
        cause: "tool_contract",
      }),
    );
    expect(progress).toContainEqual(
      expect.objectContaining({ label: "held-out #1 r2", cause: "classified" }),
    );

    expect(triaged.firstCauseSummary).toEqual({
      totalFailed: 2,
      classified: 2,
      dev: { tool_contract: 1 },
      holdout: { ask_policy: 1 },
      total: { tool_contract: 1, ask_policy: 1 },
    });
    expect(formatFirstCauseCounts(triaged.firstCauseSummary.total)).toBe(
      "ask_policy 1, tool_contract 1",
    );
  });

  it("falls back to abstain on an individual classifier error without losing other results", async () => {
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
        ],
      },
      loadPayload: async () => SAMPLE_PAYLOAD,
      classifyFn: async () => {
        throw new Error("timed out");
      },
    });
    expect(
      firstCauseFromOutput(triaged.cases[0]!.results[0]!.output),
    ).toMatchObject({
      cause: "abstain",
      confidence: 0,
      model: "error",
    });
    expect(summarizeFirstCauses(triaged.cases[0]!.results).dev).toEqual({
      abstain: 1,
    });
  });

  it("rethrows plan usage-limit and Gateway-guard errors instead of hiding them as abstain", async () => {
    await expect(
      classifyEvalRunFailures({
        report: {
          run: { id: "run_limit" },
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
          ],
        },
        loadPayload: async () => SAMPLE_PAYLOAD,
        classifyFn: async () => {
          throw new Error(
            "The claude CLI did not return a verdict: usage_limit_reached: weekly limit",
          );
        },
      }),
    ).rejects.toThrow("usage_limit_reached");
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
