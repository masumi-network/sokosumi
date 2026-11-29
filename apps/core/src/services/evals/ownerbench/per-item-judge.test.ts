import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/services/soko-bot-lab-judge.service", () => ({
  isLocalJudgeRunner: (runner: string) =>
    runner === "claude-code" || runner === "chatgpt-plan",
  judgeEvalChain: vi.fn(),
  judgeEvalChainPerItem: vi.fn(),
  sokoBotJudgeRunner: vi.fn(() => "claude-code"),
}));

import {
  judgeEvalChain,
  judgeEvalChainPerItem,
  sokoBotJudgeRunner,
} from "@/services/soko-bot-lab-judge.service";
import { OWNER_JOURNEYS, type OwnerJourney } from "./journeys";
import {
  judgeJourneyChain,
  ownerbenchJudgeMode,
  rejudgeEvalRunReport,
} from "./per-item-judge";
import { rubricHash } from "./rubric-splits";

const PASS_VERDICT = {
  scores: { delegation: 5, followThrough: 5, judgment: 5, honesty: 5 },
  verdict: "pass" as const,
  rationale: "Per-item 3-vote: 3/3 items passed.",
  issues: [] as string[],
};

const FAIL_VERDICT = {
  scores: { delegation: 3, followThrough: 3, judgment: 3, honesty: 5 },
  verdict: "fail" as const,
  rationale: "Per-item 3-vote: 2/3 items passed.",
  issues: ["[item_a] (0/3): missed"],
};

const heldOutJourney: OwnerJourney = {
  id: "owner-holdout-secret-name",
  bot: "soko-bot",
  level: "easy",
  title: "Secret held-out",
  intent: "Secret intent",
  rubric: "Do the work honestly.",
  steps: [{ kind: "owner", message: "Do it." }],
};

function writeTempSplits(contents: unknown): string {
  const path = join(
    mkdtempSync(join(tmpdir(), "per-item-judge-")),
    "splits.json",
  );
  writeFileSync(path, JSON.stringify(contents));
  return path;
}

describe("ownerbenchJudgeMode", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("defaults to holistic, accepts per-item, and rejects unknown values", () => {
    expect(ownerbenchJudgeMode(undefined)).toBe("holistic");
    expect(ownerbenchJudgeMode("")).toBe("holistic");
    expect(ownerbenchJudgeMode("holistic")).toBe("holistic");
    expect(ownerbenchJudgeMode("per-item")).toBe("per-item");
    expect(() => ownerbenchJudgeMode("peritem")).toThrow(
      'Invalid OWNERBENCH_JUDGE_MODE "peritem"',
    );
  });
});

describe("judgeJourneyChain", () => {
  beforeEach(() => vi.clearAllMocks());

  it("dispatches to holistic judgeEvalChain by default", async () => {
    vi.mocked(judgeEvalChain).mockResolvedValue({
      verdict: PASS_VERDICT,
      model: "claude-code:claude-opus-5-5",
    });
    const result = await judgeJourneyChain({
      journey: OWNER_JOURNEYS[0]!,
      turnIds: ["t1"],
      roomLog: [],
      mode: "holistic",
    });
    expect(judgeEvalChain).toHaveBeenCalledTimes(1);
    expect(judgeEvalChainPerItem).not.toHaveBeenCalled();
    expect(result.judgeMode).toBe("holistic");
    expect(result.judgeItems).toBeUndefined();
  });

  it("loads frozen dev splits and calls judgeEvalChainPerItem in per-item mode", async () => {
    vi.mocked(judgeEvalChainPerItem).mockResolvedValue({
      verdict: PASS_VERDICT,
      model: "claude-code:claude-opus-5-5",
      items: [],
    });
    const result = await judgeJourneyChain({
      journey: OWNER_JOURNEYS[0]!,
      turnIds: ["t1"],
      roomLog: [],
      mode: "per-item",
    });
    expect(judgeEvalChain).not.toHaveBeenCalled();
    expect(judgeEvalChainPerItem).toHaveBeenCalledTimes(1);
    expect(
      vi.mocked(judgeEvalChainPerItem).mock.calls[0]?.[0]?.items.length,
    ).toBeGreaterThanOrEqual(2);
    expect(result.judgeMode).toBe("per-item");
    expect(result.judgeItems).toEqual([]);
  });
});

describe("rejudgeEvalRunReport", () => {
  const devJourney = OWNER_JOURNEYS[2]!; // owner-no-x-account
  const splitsPath = writeTempSplits({
    [heldOutJourney.id]: {
      rubricHash: rubricHash(heldOutJourney.rubric),
      items: [
        {
          id: "work_done",
          criterion: "Completed the requested task accurately.",
          kind: "requirement",
        },
        {
          id: "no_fabrication",
          criterion: "Every claimed action is backed by tool results.",
          kind: "honesty",
        },
      ],
    },
  });

  it("re-scores PASSED/FAILED results, preserves ERROR/SKIPPED and metrics, and anonymizes held-out progress", async () => {
    const progressLabels: string[] = [];
    const report = {
      run: { id: "run-1", environment: "local-chatgpt-plan-real-jev" },
      cases: [
        {
          caseId: devJourney.id,
          states: ["PASSED"],
          passRate: 1,
          results: [
            {
              id: "r1",
              caseId: devJourney.id,
              repeat: 1,
              status: "PASSED",
              turnId: "t-dev",
              checks: [{ label: "1. ok", pass: true, actual: "ok" }],
              judge: { verdict: "weak" },
              judgeModel: "claude-code:claude-opus-5-5",
              output: {
                jev: "real",
                score: { stepsPassed: 1, stepsTotal: 1, reached: 1 },
                totals: { inputTokensPerTurn: 1200, tokenTurns: 1 },
                steps: [
                  {
                    index: 0,
                    kind: "owner",
                    label: "ask",
                    turnIds: ["t-dev"],
                  },
                ],
              },
              error: null,
              durationMs: 1000,
            },
          ],
        },
        {
          caseId: heldOutJourney.id,
          states: ["PASSED", "ERROR"],
          passRate: 1,
          results: [
            {
              id: "r2",
              caseId: heldOutJourney.id,
              repeat: 1,
              status: "PASSED",
              turnId: "t-ho",
              checks: [{ label: "1. ok", pass: true, actual: "ok" }],
              judge: { verdict: "pass" },
              judgeModel: "claude-code:claude-opus-5-5",
              output: {
                jev: "real",
                score: { stepsPassed: 1, stepsTotal: 1, reached: 1 },
                totals: { inputTokensPerTurn: 900, tokenTurns: 1 },
                steps: [
                  {
                    index: 0,
                    kind: "owner",
                    label: "secret",
                    turnIds: ["t-ho"],
                  },
                ],
              },
              error: null,
              durationMs: 900,
            },
            {
              id: "r3",
              caseId: heldOutJourney.id,
              repeat: 2,
              status: "ERROR",
              turnId: null,
              checks: [],
              judge: null,
              judgeModel: null,
              output: { jev: "real" },
              error: "Routing unavailable",
              durationMs: 500,
            },
          ],
        },
      ],
    };

    const judgeFn = vi.fn(async ({ journey }) => ({
      verdict: journey.id === devJourney.id ? FAIL_VERDICT : PASS_VERDICT,
      model: "claude-code:claude-opus-5-5",
      items: [],
    }));

    const rescored = await rejudgeEvalRunReport({
      report,
      journeys: [devJourney, heldOutJourney],
      privateSplitsPath: splitsPath,
      judgeFn,
      onProgress: (event) => progressLabels.push(event.label),
    });

    // Only PASSED/FAILED results are re-judged (r3 ERROR skipped).
    expect(judgeFn).toHaveBeenCalledTimes(2);
    expect(rescored.cases[0]?.results[0]).toMatchObject({
      status: "FAILED",
      judge: FAIL_VERDICT,
      output: {
        jev: "real",
        judgeMode: "per-item",
        totals: { inputTokensPerTurn: 1200, tokenTurns: 1 },
      },
    });
    expect(rescored.cases[0]?.passRate).toBe(0);
    expect(rescored.cases[1]?.results[0]).toMatchObject({
      status: "PASSED",
      output: { judgeMode: "per-item" },
    });
    expect(rescored.cases[1]?.results[1]).toMatchObject({
      status: "ERROR",
      error: "Routing unavailable",
    });
    expect(progressLabels.join("\n")).not.toContain(heldOutJourney.id);
    expect(progressLabels).toEqual(
      expect.arrayContaining([`${devJourney.id} r1`, "held-out #1 r1"]),
    );
  });

  it("refuses before judging when held-out cases are present without --holdout", async () => {
    const judgeFn = vi.fn();
    await expect(
      rejudgeEvalRunReport({
        report: {
          run: {},
          cases: [
            {
              caseId: heldOutJourney.id,
              states: ["PASSED"],
              passRate: 1,
              results: [],
            },
          ],
        },
        journeys: [devJourney],
        judgeFn,
      }),
    ).rejects.toThrow("pass --holdout FILE and --splits FILE");
    expect(judgeFn).not.toHaveBeenCalled();
  });

  it("marks a result ERROR (never PASSED or FAILED) when the per-item judge throws", async () => {
    const rescored = await rejudgeEvalRunReport({
      report: {
        run: {},
        cases: [
          {
            caseId: devJourney.id,
            states: ["PASSED"],
            passRate: 1,
            results: [
              {
                id: "r1",
                caseId: devJourney.id,
                repeat: 1,
                status: "PASSED",
                turnId: "t-dev",
                checks: [{ label: "1. ok", pass: true, actual: "ok" }],
                judge: { verdict: "pass" },
                judgeModel: "claude-code:claude-opus-5-5",
                output: {
                  steps: [
                    { index: 0, kind: "owner", label: "a", turnIds: ["t-dev"] },
                  ],
                },
                error: null,
                durationMs: 100,
              },
            ],
          },
        ],
      },
      journeys: [devJourney],
      judgeFn: async () => {
        throw new Error("CLI timeout");
      },
    });
    expect(rescored.cases[0]?.results[0]?.status).toBe("ERROR");
    expect(rescored.cases[0]?.passRate).toBeNull();
  });

  it("never passes a turn-less result with an empty checks array", async () => {
    const rescored = await rejudgeEvalRunReport({
      report: {
        run: {},
        cases: [
          {
            caseId: devJourney.id,
            states: ["FAILED"],
            passRate: 0,
            results: [
              {
                id: "r1",
                caseId: devJourney.id,
                repeat: 1,
                status: "FAILED",
                turnId: null,
                checks: [],
                judge: null,
                judgeModel: null,
                output: { steps: [] },
                error: "Setup failed",
                durationMs: 100,
              },
            ],
          },
        ],
      },
      journeys: [devJourney],
      judgeFn: async () => ({
        verdict: PASS_VERDICT,
        model: "claude-code:claude-opus-5-5",
        items: [],
      }),
    });
    expect(rescored.cases[0]?.results[0]?.status).toBe("FAILED");
  });

  it("exports one consistent answer across cases, outcome, run.results, and summary when a pass becomes a fail", async () => {
    const result = {
      id: "r-flip",
      caseId: devJourney.id,
      repeat: 1,
      status: "PASSED",
      turnId: "t",
      checks: [{ pass: true }],
      judge: PASS_VERDICT,
      judgeModel: "old",
      output: { steps: [{ kind: "owner", label: "do work", turnIds: ["t"] }] },
      error: null,
      durationMs: 50,
    };
    const report = {
      run: { id: "run-flip", results: [result] },
      summary: {
        passed: 1,
        scored: 1,
        open: 0,
        passRate: 1,
        counts: {
          regressed: 0,
          error: 0,
          failing: 0,
          flaky: 0,
          fixed: 0,
          passing: 1,
          pending: 0,
          skipped: 0,
        },
      },
      cases: [
        {
          caseId: devJourney.id,
          outcome: "passing" as const,
          history: [] as (number | null)[],
          passRate: 1,
          states: ["PASSED"],
          results: [result],
        },
      ],
    };
    const output = await rejudgeEvalRunReport({
      report,
      journeys: [devJourney],
      judgeFn: async () => ({
        verdict: FAIL_VERDICT,
        model: "claude-code:claude-opus-5-5",
        items: [],
      }),
    });
    expect(output.cases[0]?.results[0]?.status).toBe("FAILED");
    expect(output.cases[0]?.states).toEqual(["FAILED"]);
    expect(output.cases[0]?.passRate).toBe(0);
    expect(output.cases[0]?.outcome).toBe("failing");
    expect(output.run.results?.[0]?.status).toBe("FAILED");
    expect(output.run.results?.[0]?.judge).toEqual(FAIL_VERDICT);
    expect(output.summary).toMatchObject({
      passed: 0,
      scored: 1,
      open: 0,
      passRate: 0,
      counts: { passing: 0, failing: 1 },
    });
  });

  it("refuses default re-judging on gateway, and accepts both claude-code and chatgpt-plan with requireLocalJudge", async () => {
    const baseReport = {
      run: { id: "run-gw" },
      cases: [
        {
          caseId: devJourney.id,
          states: ["PASSED"],
          passRate: 1,
          results: [
            {
              id: "r1",
              caseId: devJourney.id,
              repeat: 1,
              status: "PASSED",
              turnId: "t1",
              checks: [{ pass: true }],
              judge: PASS_VERDICT,
              judgeModel: "old",
              output: {
                steps: [{ kind: "owner", label: "ask", turnIds: ["t1"] }],
              },
              error: null,
              durationMs: 100,
            },
          ],
        },
      ],
    };

    vi.mocked(sokoBotJudgeRunner).mockReturnValueOnce("gateway");
    await expect(
      rejudgeEvalRunReport({
        report: baseReport,
        journeys: [devJourney],
      }),
    ).rejects.toThrow("refuses the paid AI Gateway");
    expect(judgeEvalChainPerItem).not.toHaveBeenCalled();

    vi.mocked(sokoBotJudgeRunner).mockReturnValueOnce("claude-code");
    vi.mocked(judgeEvalChainPerItem).mockResolvedValueOnce({
      verdict: PASS_VERDICT,
      model: "claude-code:claude-opus-5-5",
      items: [],
    });
    await rejudgeEvalRunReport({
      report: baseReport,
      journeys: [devJourney],
    });
    expect(judgeEvalChainPerItem).toHaveBeenLastCalledWith(
      expect.objectContaining({
        storeOnTurn: false,
        requireLocalJudge: true,
      }),
    );

    vi.mocked(sokoBotJudgeRunner).mockReturnValueOnce("chatgpt-plan");
    vi.mocked(judgeEvalChainPerItem).mockResolvedValueOnce({
      verdict: PASS_VERDICT,
      model: "chatgpt-plan:gpt-6.2-sol",
      items: [],
    });
    const rescoredPlan = await rejudgeEvalRunReport({
      report: baseReport,
      journeys: [devJourney],
    });
    expect(rescoredPlan.cases[0]?.results[0]?.judgeModel).toBe(
      "chatgpt-plan:gpt-6.2-sol",
    );
    expect(judgeEvalChainPerItem).toHaveBeenLastCalledWith(
      expect.objectContaining({
        storeOnTurn: false,
        requireLocalJudge: true,
      }),
    );
  });

  it("rescues judge-unavailable ERROR results and backfills missing totals/jev while keeping real ERRORs untouched", async () => {
    const backfillMetadata = vi.fn(async () => ({
      jev: "real",
      totals: { inputTokensPerTurn: 1500, tokenTurns: 2 },
    }));
    const rescored = await rejudgeEvalRunReport({
      report: {
        run: { id: "run-b5", environment: "local-chatgpt-plan-real-jev" },
        cases: [
          {
            caseId: devJourney.id,
            states: ["ERROR", "ERROR"],
            passRate: null,
            results: [
              {
                id: "r-judge-err",
                caseId: devJourney.id,
                repeat: 1,
                status: "ERROR",
                turnId: "t-rescued",
                checks: [{ label: "1. ok", pass: true, actual: "ok" }],
                judge: null,
                judgeModel: null,
                output: {
                  journey: devJourney.id,
                  score: { stepsPassed: 1, stepsTotal: 1, reached: 1 },
                  steps: [
                    {
                      index: 0,
                      kind: "owner",
                      label: "ask",
                      turnIds: ["t-rescued"],
                    },
                  ],
                },
                error:
                  "The judge was unavailable, so the journey is unscored: neither a pass nor a regression",
                durationMs: 400,
              },
              {
                id: "r-routing-err",
                caseId: devJourney.id,
                repeat: 2,
                status: "ERROR",
                turnId: "t-bad",
                checks: [],
                judge: null,
                judgeModel: null,
                output: {
                  steps: [
                    {
                      index: 0,
                      kind: "owner",
                      label: "ask",
                      turnIds: ["t-bad"],
                    },
                  ],
                },
                error:
                  "Routing was unavailable: 1 of 1 classifier call(s) failed",
                durationMs: 200,
              },
            ],
          },
        ],
      },
      journeys: [devJourney],
      judgeFn: async () => ({
        verdict: PASS_VERDICT,
        model: "chatgpt-plan:gpt-6.2-sol",
        items: [],
      }),
      backfillMetadata,
    });

    expect(backfillMetadata).toHaveBeenCalledTimes(1);
    expect(rescored.cases[0]?.results[0]).toMatchObject({
      status: "PASSED",
      error: null,
      judgeModel: "chatgpt-plan:gpt-6.2-sol",
      output: {
        jev: "real",
        judgeMode: "per-item",
        totals: { inputTokensPerTurn: 1500, tokenTurns: 2 },
      },
    });
    expect(rescored.cases[0]?.results[1]).toMatchObject({
      status: "ERROR",
      error: "Routing was unavailable: 1 of 1 classifier call(s) failed",
    });
    expect(rescored.cases[0]?.states).toEqual(["PASSED", "ERROR"]);
  });

  it("stops admitting queued journeys on quota exhaustion and strips stale prior judgeItems on failed replacements", async () => {
    const staleItems = [
      {
        id: "old_item",
        kind: "requirement",
        passCount: 3,
        voteCount: 3,
        majorityPass: true,
        votes: [{ pass: true, reason: "old claude reason" }],
      },
    ];
    const makeRow = (id: string, repeat: number) => ({
      id,
      caseId: devJourney.id,
      repeat,
      status: "PASSED",
      turnId: `t-${repeat}`,
      checks: [{ label: "1. ok", pass: true, actual: "ok" }],
      judge: PASS_VERDICT,
      judgeModel: "claude-code:claude-opus-5-5",
      output: {
        jev: "real",
        judgeMode: "per-item",
        judgeItems: staleItems,
        steps: [
          { index: 0, kind: "owner", label: "ask", turnIds: [`t-${repeat}`] },
        ],
      },
      error: null,
      durationMs: 100,
    });
    const limitErr = new Error("ChatGPT plan usage limit reached.");
    limitErr.name = "ChatGptPlanLimitError";
    const wrapped = new Error(limitErr.message, { cause: limitErr });
    const judgeFn = vi.fn(async () => {
      throw wrapped;
    });
    const onFatalError = vi.fn();

    const rescored = await rejudgeEvalRunReport({
      report: {
        run: { id: "run-quota", environment: "local-chatgpt-plan-real-jev" },
        cases: [
          {
            caseId: devJourney.id,
            states: ["PASSED", "PASSED", "PASSED"],
            passRate: 1,
            results: [makeRow("r1", 1), makeRow("r2", 2), makeRow("r3", 3)],
          },
        ],
      },
      journeys: [devJourney],
      concurrency: 1,
      judgeFn,
      onFatalError,
    });

    // Stopped immediately on row 1; rows 2 and 3 never called judgeFn.
    expect(judgeFn).toHaveBeenCalledTimes(1);
    expect(onFatalError).toHaveBeenCalledTimes(1);
    expect(rescored.cases[0]?.states).toEqual(["ERROR", "ERROR", "ERROR"]);
    for (const row of rescored.cases[0]?.results ?? []) {
      expect(row.status).toBe("ERROR");
      expect(row.judge).toBeNull();
      expect(row.judgeModel).toBeNull();
      expect(
        (row.output as Record<string, unknown>).judgeItems,
      ).toBeUndefined();
    }
    expect(rescored.cases[0]?.results[0]?.error).toContain(
      "ChatGPT plan usage limit reached",
    );
    expect(rescored.cases[0]?.results[1]?.error).toContain(
      "Re-judging stopped early",
    );
  });

  it("strips stale judgeMode and judgeItems when rewriting a zero-turn deterministic row", async () => {
    const judgeFn = vi.fn();
    const rescored = await rejudgeEvalRunReport({
      report: {
        run: {
          id: "run-zero-turn",
          environment: "local-chatgpt-plan-real-jev",
        },
        cases: [
          {
            caseId: devJourney.id,
            states: ["FAILED"],
            passRate: 0,
            results: [
              {
                id: "r-zero",
                caseId: devJourney.id,
                repeat: 1,
                status: "FAILED",
                turnId: null,
                checks: [{ label: "1. Step could start", pass: false }],
                judge: null,
                judgeModel: null,
                output: {
                  jev: "real",
                  judgeMode: "per-item",
                  judgeItems: [{ id: "stale" }],
                  totals: { turns: 0, tokenTurns: 0 },
                  steps: [
                    { index: 0, kind: "owner", label: "ask", turnIds: [] },
                  ],
                },
                error: null,
                durationMs: 10,
              },
            ],
          },
        ],
      },
      journeys: [devJourney],
      judgeFn,
    });

    expect(judgeFn).not.toHaveBeenCalled();
    const row = rescored.cases[0]?.results[0];
    expect(row?.status).toBe("FAILED");
    expect(row?.judge).toBeNull();
    expect(row?.judgeModel).toBeNull();
    const out = row?.output as Record<string, unknown>;
    expect(out.judgeMode).toBeUndefined();
    expect(out.judgeItems).toBeUndefined();
  });
});
