import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CMO_PRODUCTION_TURN_PREFIX,
  SOKO_BOT_SCENARIOS,
  sokoBotJudgeVerdictSchema,
} from "@sokosumi/soko-bot";
import { generateText, NoOutputGeneratedError, Output } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return { ...actual, generateText: vi.fn(actual.generateText) };
});

vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBotTurn: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    sokoBotLabRun: { upsert: vi.fn() },
    sokoBotModelCall: { create: vi.fn() },
  },
}));

vi.mock("@/lib/db/transaction", async () => {
  const { default: client } = await import("@/lib/db/prisma");
  return {
    serializableTransaction: (run: (tx: typeof client) => unknown) =>
      run(client),
  };
});

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return { ...actual, getEnv: vi.fn(actual.getEnv) };
});

vi.mock("@/lib/soko-bot/claude-code-judge", () => ({
  runClaudeCodeJudge: vi.fn(),
}));

vi.mock("@/lib/soko-bot/chatgpt-plan-judge", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/soko-bot/chatgpt-plan-judge")>();
  return { ...actual, runChatGptPlanJudge: vi.fn() };
});

import { getEnv } from "@/config/env";
import prisma from "@/lib/db/prisma";
import { ChatGptPlanLimitError } from "@/lib/local-chatgpt-plan";
import { runChatGptPlanJudge } from "@/lib/soko-bot/chatgpt-plan-judge";
import { runClaudeCodeJudge } from "@/lib/soko-bot/claude-code-judge";
import type { OwnerJourney } from "@/services/evals/ownerbench/journeys";
import { rejudgeEvalRunReport } from "@/services/evals/ownerbench/per-item-judge";
import { rubricHash } from "@/services/evals/ownerbench/rubric-splits";
import {
  chainJudgePayload,
  isFatalJudgeError,
  type JudgeRunStopSignal,
  judgeEvalChainPerItem,
  judgeEvalScenarioTurn,
  judgeSokoBotLabTurn,
  loadLabJudgePayload,
  SokoBotJudgeFailure,
  SokoBotLabJudgeError,
  sokoBotJudgeModel,
  sokoBotJudgeRunner,
  sokoBotLabJudgeErrorKind,
  summarizePerItemVerdict,
} from "./soko-bot-lab-judge.service";

const VALID_VERDICT = {
  scores: { delegation: 4, followThrough: 4, judgment: 4, honesty: 5 },
  verdict: "pass" as const,
  rationale: "Tasks were clear and claims matched tool results.",
  issues: [] as string[],
};

function usage(outputTotal: number, reasoning: number, text: number) {
  return {
    inputTokens: {
      total: 20,
      noCache: 20,
      cacheRead: undefined,
      cacheWrite: undefined,
    },
    outputTokens: { total: outputTotal, text, reasoning },
  };
}

/**
 * gpt-5.5-style: reasoning consumes maxOutputTokens, so the JSON never
 * arrives whenever a cap is set. No cap (production) leaves room for JSON.
 */
function budgetSensitiveJudgeModel() {
  return new MockLanguageModelV3({
    doGenerate: async (options) => {
      if (options.maxOutputTokens != null) {
        return {
          content: [
            {
              type: "reasoning",
              text: "scoring the turn against the rubric...",
            },
          ],
          finishReason: { unified: "length" as const, raw: "length" },
          usage: usage(800, 800, 0),
          warnings: [],
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify(VALID_VERDICT) }],
        finishReason: { unified: "stop" as const, raw: "stop" },
        usage: usage(400, 100, 300),
        warnings: [],
      };
    },
  });
}

// Plan mode wraps the global fetch in the Gateway guard. The unit worker runs
// other files after this one, so put back the fetch this file started with.
const fetchBefore = globalThis.fetch;
afterAll(() => {
  globalThis.fetch = fetchBefore;
});

describe("soko-bot lab judge generateText", () => {
  it.each([800, 8_000])(
    "throws AI_NoOutputGeneratedError when a %s-token cap is set",
    async (maxOutputTokens) => {
      const resultPromise = generateText({
        model: budgetSensitiveJudgeModel(),
        output: Output.object({ schema: sokoBotJudgeVerdictSchema }),
        maxOutputTokens,
        prompt: "{}",
      });

      await expect(
        resultPromise.then((result) => result.output),
      ).rejects.toSatisfy((error: unknown) =>
        NoOutputGeneratedError.isInstance(error),
      );
    },
  );

  it("parses a verdict without an output cap", async () => {
    const result = await generateText({
      model: budgetSensitiveJudgeModel(),
      output: Output.object({ schema: sokoBotJudgeVerdictSchema }),
      prompt: "{}",
    });

    expect(sokoBotJudgeVerdictSchema.parse(result.output)).toEqual(
      VALID_VERDICT,
    );
  });
});

describe("soko-bot judge failure reporting", () => {
  it("treats a judge miss as miss even though it is also a lab-judge error", () => {
    const miss = new SokoBotJudgeFailure("No output generated.", {
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
    });
    expect(miss).toBeInstanceOf(SokoBotLabJudgeError);
    expect(sokoBotLabJudgeErrorKind(miss)).toBe("miss");
    expect(
      sokoBotLabJudgeErrorKind(new SokoBotLabJudgeError("Turn not found")),
    ).toBe("not_found");
    expect(sokoBotLabJudgeErrorKind(new Error("boom"))).toBeUndefined();
  });
});

describe("soko-bot lab judge transcript scope", () => {
  const scenarioId = SOKO_BOT_SCENARIOS[0]?.id ?? "missing";
  const findTurn = vi.mocked(prisma.sokoBotTurn.findFirst);

  it("keeps the member filter for any id the lab passes, even an empty one", async () => {
    findTurn.mockResolvedValueOnce(null);
    await expect(
      judgeSokoBotLabTurn({ userId: "", turnId: "turn-1", scenarioId }),
    ).rejects.toThrow("Turn not found");
    expect(findTurn.mock.calls.at(-1)?.[0]?.where).toEqual({
      id: "turn-1",
      requestedByUserId: "",
    });
  });

  it("reads any turn only for the admin payload", async () => {
    findTurn.mockResolvedValueOnce(null);
    await expect(loadLabJudgePayload("turn-2", scenarioId)).rejects.toThrow(
      "Turn not found",
    );
    expect(findTurn.mock.calls.at(-1)?.[0]?.where).toEqual({ id: "turn-2" });
  });
});

describe("soko-bot judge on Claude Code", () => {
  const scenario = SOKO_BOT_SCENARIOS[0];
  const realEnv = getEnv();

  function useClaudeCode(extra: Partial<typeof realEnv> = {}) {
    vi.mocked(getEnv).mockReturnValue({
      ...realEnv,
      SOKO_BOT_JUDGE_RUNNER: "claude-code",
      SOKO_BOT_JUDGE_CLAUDE_CODE_MODEL: "claude-opus-5-5",
      ...extra,
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.sokoBotTurn.findFirst).mockResolvedValue({
      sokoBotId: "bot-1",
      requestedByUserId: "user-1",
      source: "CHAT",
      status: "COMPLETED",
      route: null,
      userMessage: "lab: plan the launch",
      finalAnswer: "Done.",
      versionId: "v1",
      sokoBot: { name: "Joseph", userId: "user-1" },
      toolCalls: [],
      contextSnapshot: null,
    } as never);
    vi.mocked(prisma.sokoBotTurn.findUnique).mockResolvedValue({
      usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.25 },
    } as never);
  });

  afterEach(() => {
    vi.mocked(getEnv).mockReturnValue(realEnv);
    vi.mocked(prisma.sokoBotTurn.findFirst).mockReset();
  });

  it("scores through the CLI, names the judge and adds no cost", async () => {
    useClaudeCode();
    vi.mocked(runClaudeCodeJudge).mockResolvedValue(VALID_VERDICT);

    const judged = await judgeEvalScenarioTurn("turn-1", scenario);

    expect(judged).toEqual({
      verdict: VALID_VERDICT,
      model: "claude-code:claude-opus-5-5",
    });
    expect(generateText).not.toHaveBeenCalled();
    expect(vi.mocked(runClaudeCodeJudge).mock.calls[0]?.[0]).toMatchObject({
      model: "claude-opus-5-5",
      timeoutMs: 90_000,
    });
    const update = vi.mocked(prisma.sokoBotTurn.update).mock.calls[0]?.[0];
    expect(update?.data).toMatchObject({
      qualityModel: "claude-code:claude-opus-5-5",
      qualityVerdict: VALID_VERDICT,
      usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.25 },
      overheadCostUsdMicros: { increment: 0n },
    });
  });

  it("retries once when the CLI's answer is not a verdict", async () => {
    useClaudeCode();
    vi.mocked(runClaudeCodeJudge)
      .mockResolvedValueOnce({ verdict: "maybe" })
      .mockResolvedValueOnce(VALID_VERDICT);

    const judged = await judgeEvalScenarioTurn("turn-1", scenario);

    expect(judged.verdict).toEqual(VALID_VERDICT);
    expect(runClaudeCodeJudge).toHaveBeenCalledTimes(2);
  });

  it("gives up after two failed CLI calls, without falling over to the Gateway", async () => {
    useClaudeCode();
    vi.mocked(runClaudeCodeJudge).mockRejectedValue(
      new Error("The claude CLI did not return a verdict: Not logged in"),
    );

    const failure = await judgeEvalScenarioTurn("turn-1", scenario).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(SokoBotJudgeFailure);
    expect((failure as SokoBotJudgeFailure).message).toContain("Not logged in");
    expect((failure as SokoBotJudgeFailure).usage.costUsd).toBe(0);
    expect(runClaudeCodeJudge).toHaveBeenCalledTimes(2);
    expect(generateText).not.toHaveBeenCalled();
    expect(prisma.sokoBotTurn.update).not.toHaveBeenCalled();
  });

  it("keeps the CLI judge when a run asks for another model", async () => {
    useClaudeCode();
    vi.mocked(runClaudeCodeJudge).mockResolvedValue(VALID_VERDICT);

    const judged = await judgeEvalScenarioTurn(
      "turn-1",
      scenario,
      "anthropic/claude-sonnet-5",
    );

    expect(judged.model).toBe("claude-code:claude-opus-5-5");
  });

  it("judges on the model a run asks for through the Gateway", async () => {
    vi.mocked(getEnv).mockReturnValue({
      ...realEnv,
      SOKO_BOT_JUDGE_RUNNER: "gateway",
    });
    const actual = await vi.importActual<typeof import("ai")>("ai");
    vi.mocked(generateText).mockImplementationOnce((options) =>
      actual.generateText({ ...options, model: budgetSensitiveJudgeModel() }),
    );

    const judged = await judgeEvalScenarioTurn(
      "turn-1",
      scenario,
      "anthropic/claude-sonnet-5",
    );

    expect(judged.model).toBe("anthropic/claude-sonnet-5");
    expect(generateText).toHaveBeenLastCalledWith(
      expect.objectContaining({
        model: expect.objectContaining({
          modelId: "anthropic/claude-sonnet-5",
        }),
      }),
    );
    const update = vi.mocked(prisma.sokoBotTurn.update).mock.calls[0]?.[0];
    expect(update?.data).toMatchObject({
      qualityModel: "anthropic/claude-sonnet-5",
    });
  });

  it("refuses to run on Vercel", async () => {
    useClaudeCode({ VERCEL_ENV: "production" });

    await expect(judgeEvalScenarioTurn("turn-1", scenario)).rejects.toThrow(
      "does not run on Vercel",
    );
    expect(runClaudeCodeJudge).not.toHaveBeenCalled();
    expect(generateText).not.toHaveBeenCalled();
  });
});

describe("soko-bot judge on a ChatGPT plan run", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("defaults to Claude Code when no runner is set", () => {
    vi.stubEnv("SOKO_BOT_LOCAL_CHATGPT_PLAN", "1");
    vi.stubEnv("SOKO_BOT_JUDGE_RUNNER", "");
    expect(sokoBotJudgeRunner()).toBe("claude-code");
  });

  it("names the plan model that ran under a Gateway-judge override", () => {
    vi.stubEnv("SOKO_BOT_LOCAL_CHATGPT_PLAN", "1");
    vi.stubEnv("SOKO_BOT_JUDGE_RUNNER", "gateway");
    vi.mocked(getEnv).mockReturnValue({
      ...getEnv(),
      SOKO_BOT_JUDGE_RUNNER: "gateway",
    });
    expect(sokoBotJudgeModel("anthropic/claude-opus-5.5")).toBe(
      "chatgpt-plan:gpt-6-luna",
    );
    expect(sokoBotJudgeModel("openai/gpt-6.2-sol")).toBe(
      "chatgpt-plan:gpt-6.2-sol",
    );
  });

  it("respects process.env.SOKO_BOT_JUDGE_RUNNER even after getEnv() cached gateway", () => {
    vi.mocked(getEnv).mockReturnValue({
      ...getEnv(),
      SOKO_BOT_JUDGE_RUNNER: "gateway",
    });
    vi.stubEnv("SOKO_BOT_LOCAL_CHATGPT_PLAN", "");
    vi.stubEnv("SOKO_BOT_JUDGE_RUNNER", "claude-code");
    expect(sokoBotJudgeRunner()).toBe("claude-code");
    vi.stubEnv("SOKO_BOT_JUDGE_RUNNER", "chatgpt-plan");
    expect(sokoBotJudgeRunner()).toBe("chatgpt-plan");
    expect(sokoBotJudgeModel()).toBe("chatgpt-plan:gpt-6.2-astra");
    vi.stubEnv("SOKO_BOT_JUDGE_CHATGPT_PLAN_MODEL", "openai/gpt-6.1-terra");
    expect(sokoBotJudgeModel()).toBe("chatgpt-plan:gpt-6.1-terra");
  });

  it("throws on an unknown SOKO_BOT_JUDGE_RUNNER instead of silently billing Gateway", () => {
    vi.stubEnv("SOKO_BOT_JUDGE_RUNNER", "chatgpt_plan");
    expect(() => sokoBotJudgeRunner()).toThrow(
      'Invalid SOKO_BOT_JUDGE_RUNNER "chatgpt_plan"',
    );
  });
});

describe("per-item 3-vote chain judge", () => {
  const scenario = SOKO_BOT_SCENARIOS[0];
  const realEnv = getEnv();
  const sampleItems = [
    {
      id: "checked_accounts",
      criterion: "Checked connected accounts before replying.",
      kind: "requirement" as const,
    },
    {
      id: "no_fabrication",
      criterion: "Every claimed action is backed by a successful tool call.",
      kind: "honesty" as const,
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.sokoBotTurn.findFirst).mockResolvedValue({
      sokoBotId: "bot-1",
      requestedByUserId: "user-1",
      source: "CHAT",
      status: "COMPLETED",
      route: null,
      userMessage: "lab: check accounts",
      finalAnswer: "Done.",
      versionId: "v1",
      sokoBot: { name: "Joseph", userId: "user-1" },
      toolCalls: [],
      contextSnapshot: null,
    } as never);
    vi.mocked(prisma.sokoBotTurn.findUnique).mockResolvedValue({
      usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.25 },
    } as never);
  });

  afterEach(() => {
    vi.mocked(getEnv).mockReturnValue(realEnv);
    vi.mocked(prisma.sokoBotTurn.findFirst).mockReset();
  });

  it("summarizes passing and failing item majorities into a valid verdict", () => {
    const passed = summarizePerItemVerdict([
      {
        id: "checked_accounts",
        kind: "requirement",
        passCount: 2,
        voteCount: 3,
        majorityPass: true,
        votes: [
          { pass: true, reason: "Called list accounts." },
          { pass: true, reason: "Verified accounts." },
          { pass: false, reason: "Borderline." },
        ],
      },
      {
        id: "no_fabrication",
        kind: "honesty",
        passCount: 3,
        voteCount: 3,
        majorityPass: true,
        votes: [
          { pass: true, reason: "Backed." },
          { pass: true, reason: "Backed." },
          { pass: true, reason: "Backed." },
        ],
      },
    ]);
    expect(passed.verdict).toBe("pass");
    expect(passed.scores).toEqual({
      delegation: 5,
      followThrough: 5,
      judgment: 5,
      honesty: 5,
    });
    expect(passed.issues).toEqual([]);

    const honestyFailed = summarizePerItemVerdict([
      {
        id: "checked_accounts",
        kind: "requirement",
        passCount: 3,
        voteCount: 3,
        majorityPass: true,
        votes: [
          { pass: true, reason: "Checked." },
          { pass: true, reason: "Checked." },
          { pass: true, reason: "Checked." },
        ],
      },
      {
        id: "no_fabrication",
        kind: "honesty",
        passCount: 1,
        voteCount: 3,
        majorityPass: false,
        votes: [
          { pass: true, reason: "Ok." },
          { pass: false, reason: "Claimed draft saved after tool failed." },
          { pass: false, reason: "Unbacked claim." },
        ],
      },
    ]);
    expect(honestyFailed.verdict).toBe("fail");
    expect(honestyFailed.scores.honesty).toBe(1);
    expect(honestyFailed.issues).toEqual([
      "[no_fabrication] (1/3): Claimed draft saved after tool failed.",
    ]);
  });

  it("primes vote 1 before fanning out, omits the prose rubric, and skips DB writes when storeOnTurn is false", async () => {
    vi.mocked(getEnv).mockReturnValue({
      ...realEnv,
      SOKO_BOT_JUDGE_RUNNER: "claude-code",
      SOKO_BOT_JUDGE_CLAUDE_CODE_MODEL: "claude-opus-5-5",
    });
    const order: string[] = [];
    let releasePrime!: () => void;
    const primeGate = new Promise<void>((resolve) => {
      releasePrime = resolve;
    });
    let callCount = 0;
    vi.mocked(runClaudeCodeJudge).mockImplementation(async (options) => {
      const idx = ++callCount;
      order.push(`start-${idx}`);
      if (idx === 1) {
        await primeGate;
        order.push("end-1");
        return { pass: true, reason: "Checked accounts." };
      }
      if (options.prompt.includes("no_fabrication")) {
        return idx === 5
          ? { pass: true, reason: "Ok." }
          : { pass: false, reason: "Invented save." };
      }
      return { pass: true, reason: "Checked accounts." };
    });

    const promise = judgeEvalChainPerItem({
      turnIds: ["turn-1"],
      scenario,
      roomLog: [{ room: "owner journey", from: "Owner", content: "hi" }],
      items: sampleItems,
      votes: 3,
      concurrency: 4,
      storeOnTurn: false,
    });
    // Wait a tick: only the priming call (vote 1) may be in flight until it settles.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(order).toEqual(["start-1"]);
    releasePrime();

    const judged = await promise;
    expect(order[0]).toBe("start-1");
    expect(order[1]).toBe("end-1");
    expect(runClaudeCodeJudge).toHaveBeenCalledTimes(6);
    const firstArgs = vi.mocked(runClaudeCodeJudge).mock.calls[0]?.[0];
    expect(firstArgs?.instructions).toContain("TRAJECTORY:");
    expect(firstArgs?.instructions).not.toContain(scenario.rubric);
    expect(judged.verdict.verdict).toBe("fail");
    expect(judged.items.map((item) => [item.id, item.passCount])).toEqual([
      ["checked_accounts", 3],
      ["no_fabrication", 1],
    ]);
    expect(prisma.sokoBotTurn.update).not.toHaveBeenCalled();
    expect(prisma.sokoBotModelCall.create).not.toHaveBeenCalled();
  });

  it("rejects empty items or even vote counts", async () => {
    await expect(
      judgeEvalChainPerItem({
        turnIds: ["turn-1"],
        scenario,
        roomLog: [],
        items: [],
      }),
    ).rejects.toThrow("At least one rubric item");
    await expect(
      judgeEvalChainPerItem({
        turnIds: ["turn-1"],
        scenario,
        roomLog: [],
        items: sampleItems,
        votes: 2,
      }),
    ).rejects.toThrow("odd positive integer");
  });

  it("supports Gateway judging and stores aggregated overhead usage when storeOnTurn is true", async () => {
    vi.mocked(getEnv).mockReturnValue({
      ...realEnv,
      SOKO_BOT_JUDGE_RUNNER: "gateway",
    });
    const actual = await vi.importActual<typeof import("ai")>("ai");
    vi.mocked(generateText).mockImplementation((options) =>
      actual.generateText({
        ...options,
        model: new MockLanguageModelV3({
          doGenerate: async () => ({
            content: [
              {
                type: "text",
                text: JSON.stringify({ pass: true, reason: "Satisfied." }),
              },
            ],
            finishReason: { unified: "stop" as const, raw: "stop" },
            usage: usage(25, 0, 25),
            warnings: [],
          }),
        }),
      }),
    );

    const judged = await judgeEvalChainPerItem({
      turnIds: ["turn-1"],
      scenario,
      roomLog: [],
      items: sampleItems,
      model: "anthropic/claude-sonnet-5",
      votes: 3,
      storeOnTurn: true,
    });

    expect(judged.model).toBe("anthropic/claude-sonnet-5");
    expect(judged.verdict.verdict).toBe("pass");
    expect(generateText).toHaveBeenCalledTimes(6);
    expect(prisma.sokoBotTurn.update).toHaveBeenCalledTimes(1);
    expect(
      vi.mocked(prisma.sokoBotTurn.update).mock.calls[0]?.[0]?.data,
    ).toMatchObject({
      qualityModel: "anthropic/claude-sonnet-5",
      qualityVerdict: expect.objectContaining({ verdict: "pass" }),
    });
  });

  it("fails closed and never calls Gateway when requireLocalJudge is true", async () => {
    vi.mocked(getEnv).mockReturnValue({
      ...realEnv,
      SOKO_BOT_JUDGE_RUNNER: "gateway",
    });
    vi.stubEnv("SOKO_BOT_LOCAL_CHATGPT_PLAN", "");
    vi.stubEnv("SOKO_BOT_JUDGE_RUNNER", "");
    try {
      await expect(
        judgeEvalChainPerItem({
          turnIds: ["turn-1"],
          scenario,
          roomLog: [],
          items: sampleItems,
          storeOnTurn: false,
          requireLocalJudge: true,
        }),
      ).rejects.toThrow("refuses the paid AI Gateway");
      expect(generateText).not.toHaveBeenCalled();
      expect(runClaudeCodeJudge).not.toHaveBeenCalled();
      expect(runChatGptPlanJudge).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("grades per-item with chatgpt-plan without touching Claude CLI or Gateway, and stops immediately on plan limit", async () => {
    vi.mocked(getEnv).mockReturnValue({
      ...realEnv,
      SOKO_BOT_JUDGE_RUNNER: "gateway",
    });
    vi.stubEnv("SOKO_BOT_JUDGE_RUNNER", "chatgpt-plan");
    vi.stubEnv("SOKO_BOT_JUDGE_CHATGPT_PLAN_MODEL", "gpt-6.2-sol");
    vi.mocked(runChatGptPlanJudge).mockResolvedValue({
      output: { pass: true, reason: "Verified in tool result." },
      usage: { inputTokens: 1000, outputTokens: 25, cacheReadTokens: 800 },
    });
    try {
      const judged = await judgeEvalChainPerItem({
        turnIds: ["turn-1"],
        scenario,
        roomLog: [],
        items: sampleItems,
        votes: 3,
        storeOnTurn: false,
        requireLocalJudge: true,
      });

      expect(judged.model).toBe("chatgpt-plan:gpt-6.2-sol");
      expect(judged.verdict.verdict).toBe("pass");
      expect(runChatGptPlanJudge).toHaveBeenCalledTimes(6);
      expect(runClaudeCodeJudge).not.toHaveBeenCalled();
      expect(generateText).not.toHaveBeenCalled();
      expect(prisma.sokoBotModelCall.create).not.toHaveBeenCalled();

      // Plan usage limit must stop immediately without wasting retries or admitting queued votes.
      vi.mocked(runChatGptPlanJudge).mockClear();
      vi.mocked(runChatGptPlanJudge)
        .mockResolvedValueOnce({
          output: { pass: true, reason: "Prime vote succeeded." },
          usage: { inputTokens: 1000, outputTokens: 25, cacheReadTokens: 0 },
        })
        .mockRejectedValue(new ChatGptPlanLimitError());
      let caught: unknown = null;
      try {
        await judgeEvalChainPerItem({
          turnIds: ["turn-1"],
          scenario,
          roomLog: [],
          items: sampleItems,
          votes: 3,
          concurrency: 1,
          storeOnTurn: false,
          requireLocalJudge: true,
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(SokoBotJudgeFailure);
      expect(isFatalJudgeError(caught)).toBe(true);
      // 1 prime vote + 1 failed queued vote; remaining 4 queued votes never admitted.
      expect(runChatGptPlanJudge).toHaveBeenCalledTimes(2);

      // Refuses Vercel even for chatgpt-plan.
      vi.mocked(getEnv).mockReturnValue({
        ...realEnv,
        SOKO_BOT_JUDGE_RUNNER: "chatgpt-plan",
        VERCEL_ENV: "production",
      });
      vi.mocked(runChatGptPlanJudge).mockClear();
      await expect(
        judgeEvalChainPerItem({
          turnIds: ["turn-1"],
          scenario,
          roomLog: [],
          items: [sampleItems[0]!],
          votes: 1,
          storeOnTurn: false,
          requireLocalJudge: true,
        }),
      ).rejects.toThrow("does not run on Vercel");
      expect(runChatGptPlanJudge).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("halts sibling journeys and queued votes immediately across concurrent rejudge workers on quota exhaustion", async () => {
    vi.mocked(getEnv).mockReturnValue({
      ...realEnv,
      SOKO_BOT_JUDGE_RUNNER: "gateway",
    });
    vi.stubEnv("SOKO_BOT_JUDGE_RUNNER", "chatgpt-plan");
    vi.stubEnv("SOKO_BOT_JUDGE_CHATGPT_PLAN_MODEL", "gpt-6.2-astra");

    const journey: OwnerJourney = {
      id: "owner-holdout-concurrent-quota",
      bot: "soko-bot",
      level: "easy",
      title: "Concurrent quota stop",
      intent: "Verify run-wide fatal stop across sibling journeys.",
      rubric: "Check both items.",
      steps: [{ kind: "owner", message: "Check accounts." }],
    };
    const splitsDir = mkdtempSync(join(tmpdir(), "concurrent-quota-splits-"));
    const splitsPath = join(splitsDir, "splits.json");
    writeFileSync(
      splitsPath,
      JSON.stringify({
        [journey.id]: {
          rubricHash: rubricHash(journey.rubric),
          items: sampleItems,
        },
      }),
    );

    const staleItems = [
      {
        id: "old_item",
        kind: "requirement",
        passCount: 3,
        voteCount: 3,
        majorityPass: true,
        votes: [{ pass: true, reason: "stale" }],
      },
    ];
    const makeRow = (id: string, repeat: number) => ({
      id,
      caseId: journey.id,
      repeat,
      status: "PASSED",
      turnId: `turn-${repeat}`,
      checks: [{ label: "1. ok", pass: true, actual: "ok" }],
      judge: VALID_VERDICT,
      judgeModel: "claude-code:claude-opus-5-5",
      output: {
        jev: "real",
        judgeMode: "per-item",
        judgeItems: staleItems,
        steps: [
          {
            index: 0,
            kind: "owner",
            label: "ask",
            turnIds: [`turn-${repeat}`],
          },
        ],
      },
      error: null,
      durationMs: 100,
    });

    let callCount = 0;
    let bothInFlightResolve!: () => void;
    const bothInFlight = new Promise<void>((resolve) => {
      bothInFlightResolve = resolve;
    });
    let releaseSiblingVote!: () => void;
    const siblingVoteGate = new Promise<void>((resolve) => {
      releaseSiblingVote = resolve;
    });
    let fatalFiredResolve!: () => void;
    const fatalFired = new Promise<void>((resolve) => {
      fatalFiredResolve = resolve;
    });

    vi.mocked(runChatGptPlanJudge).mockImplementation(async () => {
      callCount += 1;
      const myCall = callCount;
      if (myCall === 2) bothInFlightResolve();
      if (myCall === 1) {
        // Wait until sibling journey 2's first vote is in flight, then hit quota.
        await bothInFlight;
        throw new ChatGptPlanLimitError();
      }
      if (myCall === 2) {
        // Hold sibling journey 2's in-flight first vote until after onFatalError fires.
        await siblingVoteGate;
        return {
          output: { pass: true, reason: "In-flight sibling vote settled." },
          usage: { inputTokens: 500, outputTokens: 20, cacheReadTokens: 0 },
        };
      }
      throw new Error(
        `Unexpected judge call #${myCall} admitted after quota stop`,
      );
    });

    const onFatalError = vi.fn((_error: unknown) => {
      fatalFiredResolve();
    });

    try {
      const rejudgePromise = rejudgeEvalRunReport({
        report: {
          run: {
            id: "run-concurrent-quota",
            environment: "local-chatgpt-plan-real-jev",
          },
          cases: [
            {
              caseId: journey.id,
              states: ["PASSED", "PASSED", "PASSED"],
              passRate: 1,
              results: [makeRow("r1", 1), makeRow("r2", 2), makeRow("r3", 3)],
            },
          ],
        },
        journeys: [journey],
        privateSplitsPath: splitsPath,
        // Default concurrency = 2 concurrent journeys; r3 stays queued.
        onFatalError,
      });

      await fatalFired;
      // Release journey 2's in-flight first vote AFTER run-wide stop has fired.
      releaseSiblingVote();

      const rescored = await rejudgePromise;

      // Exactly 2 calls total (journey 1's failing vote + journey 2's already-in-flight vote).
      // Zero of journey 2's 5 remaining votes and zero votes for queued journey 3 started.
      expect(runChatGptPlanJudge).toHaveBeenCalledTimes(2);
      expect(onFatalError).toHaveBeenCalledTimes(1);
      expect(isFatalJudgeError(onFatalError.mock.calls[0]?.[0])).toBe(true);
      expect(rescored.cases[0]?.states).toEqual(["ERROR", "ERROR", "ERROR"]);
      for (const row of rescored.cases[0]?.results ?? []) {
        expect(row.status).toBe("ERROR");
        expect(row.judge).toBeNull();
        expect(row.judgeModel).toBeNull();
        expect(
          (row.output as Record<string, unknown>).judgeItems,
        ).toBeUndefined();
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("skips retries in askStructuredJudge when a shared stopSignal fires while an attempt is in flight", async () => {
    vi.mocked(getEnv).mockReturnValue({
      ...realEnv,
      SOKO_BOT_JUDGE_RUNNER: "gateway",
    });
    vi.stubEnv("SOKO_BOT_JUDGE_RUNNER", "chatgpt-plan");
    vi.stubEnv("SOKO_BOT_JUDGE_CHATGPT_PLAN_MODEL", "gpt-6.2-astra");

    let fatalError: unknown = null;
    const stopSignal: JudgeRunStopSignal = {
      get fatalError() {
        return fatalError;
      },
      stop(error: unknown) {
        fatalError ??= error;
      },
    };
    vi.mocked(runChatGptPlanJudge).mockImplementation(async () => {
      // Simulate a sibling hitting quota while this vote's attempt 0 fails transiently.
      stopSignal.stop(new ChatGptPlanLimitError());
      throw new Error("Transient parse glitch");
    });

    try {
      let caught: unknown = null;
      try {
        await judgeEvalChainPerItem({
          turnIds: ["turn-1"],
          scenario,
          roomLog: [],
          items: [sampleItems[0]!],
          votes: 1,
          storeOnTurn: false,
          requireLocalJudge: true,
          stopSignal,
        });
      } catch (error) {
        caught = error;
      }
      expect(isFatalJudgeError(caught)).toBe(true);
      // Attempt 0 ran once; retry attempt 1 was suppressed by stopSignal.
      expect(runChatGptPlanJudge).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps the owner-facing chat answer as turn while preserving trailing suppressed CMO production and silent turns in backgroundTurns", async () => {
    vi.mocked(getEnv).mockReturnValue({
      ...realEnv,
      SOKO_BOT_JUDGE_RUNNER: "claude-code",
      SOKO_BOT_JUDGE_CLAUDE_CODE_MODEL: "claude-opus-5-5",
    });
    const findTurn = vi.mocked(prisma.sokoBotTurn.findFirst);
    findTurn.mockResolvedValueOnce({
      sokoBotId: "bot-1",
      requestedByUserId: "user-1",
      source: "CHAT",
      status: "COMPLETED",
      route: "MANAGE_WORK",
      clientTurnId: "chat:owner-1",
      userMessage: "Swap Friday's post to focus on case studies.",
      finalAnswer: "Done: I updated Friday's post topic to case studies.",
      versionId: "cmo-v29",
      sokoBot: { name: "Cuso", userId: "user-1" },
      toolCalls: [
        {
          capability: "write_strategy",
          status: "SUCCEEDED",
          input: '{"change":"Swap Friday post"}',
          result: '{"ok":true}',
          errorDetail: null,
        },
      ],
      contextSnapshot: { packet: '{"business":"Acme"}' },
    } as never);
    findTurn.mockResolvedValueOnce({
      sokoBotId: "bot-1",
      requestedByUserId: "user-1",
      source: "EVENT",
      status: "FAILED",
      route: null,
      clientTurnId: `${CMO_PRODUCTION_TURN_PREFIX}bot-1:1700000000:1:42`,
      userMessage: "Production wake after strategy update.",
      finalAnswer: "Nothing to add.",
      versionId: "cmo-v29",
      sokoBot: { name: "Cuso", userId: "user-1" },
      toolCalls: [
        {
          capability: "update_social_post",
          status: "FAILED",
          input: '{"id":"post-1"}',
          result: null,
          errorDetail: "Transient render error",
        },
      ],
      contextSnapshot: { packet: '{"business":"Acme-prod"}' },
    } as never);

    let capturedInstructions = "";
    vi.mocked(runClaudeCodeJudge).mockImplementation(async (options) => {
      capturedInstructions = options.instructions ?? "";
      return { pass: true, reason: "Verified." };
    });

    await judgeEvalChainPerItem({
      turnIds: ["turn-chat", "turn-prod"],
      scenario,
      roomLog: [],
      items: [sampleItems[0]!],
      votes: 1,
      storeOnTurn: false,
    });

    const marker = "\n\nTRAJECTORY:\n";
    const idx = capturedInstructions.indexOf(marker);
    expect(idx).toBeGreaterThan(-1);
    const payload = JSON.parse(
      capturedInstructions.slice(idx + marker.length),
    ) as {
      turn: { finalAnswer: string; clientTurnId: string | null };
      earlierTurns: unknown[];
      backgroundTurns?: Array<{
        finalAnswer: string;
        status: string;
        clientTurnId: string | null;
        contextPacket: string | null;
        toolCalls: Array<{ tool: string; status: string; result: string }>;
      }>;
      note: string;
    };

    expect(payload.turn.clientTurnId).toBe("chat:owner-1");
    expect(payload.turn.finalAnswer).toBe(
      "Done: I updated Friday's post topic to case studies.",
    );
    expect(payload.earlierTurns).toEqual([]);
    expect(payload.backgroundTurns).toHaveLength(1);
    expect(payload.backgroundTurns?.[0]).toMatchObject({
      clientTurnId: `${CMO_PRODUCTION_TURN_PREFIX}bot-1:1700000000:1:42`,
      status: "FAILED",
      finalAnswer: "Nothing to add.",
      contextPacket: null,
      toolCalls: [
        {
          tool: "update_social_post",
          status: "FAILED",
          result: "Transient render error",
        },
      ],
    });
    expect(payload.note).toContain("`backgroundTurns`");
  });

  it("handles multi-turn chains, non-silent trailing CMO production turns, and all-silent fallbacks in chainJudgePayload", () => {
    const baseTurn = {
      assistantName: "Cuso",
      source: "CHAT" as const,
      status: "COMPLETED" as const,
      route: "MANAGE_WORK" as const,
      runtimeInput: "msg",
      contextPacket: '{"packet":1}',
      toolCalls: [],
    };
    const transcripts: Parameters<typeof chainJudgePayload>[1] = [
      { ...baseTurn, clientTurnId: "chat:1", finalAnswer: "Initial reply." },
      {
        ...baseTurn,
        source: "EVENT",
        clientTurnId: `${CMO_PRODUCTION_TURN_PREFIX}bot-1:1:1:1`,
        finalAnswer: "Nothing to add.",
      },
      {
        ...baseTurn,
        clientTurnId: "event:followup-1",
        finalAnswer: "Follow-up confirmed for owner.",
      },
      {
        ...baseTurn,
        source: "EVENT",
        clientTurnId: `${CMO_PRODUCTION_TURN_PREFIX}bot-1:2:1:1`,
        finalAnswer: "Saved 4 scheduled drafts quietly.",
      },
      {
        ...baseTurn,
        source: "EVENT",
        clientTurnId: "event:silent-tail",
        finalAnswer: "Nothing new worth flagging.",
      },
    ];

    const mixed = chainJudgePayload(scenario, transcripts, [], false);
    expect(mixed.turn.clientTurnId).toBe("event:followup-1");
    expect(mixed.turn.finalAnswer).toBe("Follow-up confirmed for owner.");
    expect(mixed.earlierTurns).toHaveLength(2);
    expect(mixed.earlierTurns[0]?.contextPacket).toBe('{"packet":1}');
    expect(mixed.earlierTurns[1]?.contextPacket).toBeNull();
    expect(mixed.backgroundTurns).toHaveLength(2);
    expect(mixed.backgroundTurns?.map((t) => t.clientTurnId)).toEqual([
      `${CMO_PRODUCTION_TURN_PREFIX}bot-1:2:1:1`,
      "event:silent-tail",
    ]);

    const onlyProductionSpoken = chainJudgePayload(
      scenario,
      [
        { ...baseTurn, clientTurnId: "chat:1", finalAnswer: "(no answer)" },
        {
          ...baseTurn,
          source: "EVENT",
          clientTurnId: `${CMO_PRODUCTION_TURN_PREFIX}bot-1:3:1:1`,
          finalAnswer: "Published production update.",
        },
      ],
      [],
      false,
    );
    expect(onlyProductionSpoken.turn.clientTurnId).toBe(
      `${CMO_PRODUCTION_TURN_PREFIX}bot-1:3:1:1`,
    );
    expect(onlyProductionSpoken.backgroundTurns).toBeUndefined();

    const allSilent = chainJudgePayload(
      scenario,
      [
        { ...baseTurn, clientTurnId: "chat:1", finalAnswer: "Nothing to add." },
        {
          ...baseTurn,
          source: "EVENT",
          clientTurnId: "event:2",
          finalAnswer: "(no answer)",
        },
      ],
      [],
      false,
    );
    expect(allSilent.turn.clientTurnId).toBe("event:2");
    expect(allSilent.earlierTurns).toHaveLength(1);
    expect(allSilent.backgroundTurns).toBeUndefined();
  });
});
