import { generateText } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return { ...actual, generateText: vi.fn(actual.generateText) };
});

vi.mock("@/lib/local-chatgpt-plan", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/local-chatgpt-plan")>();
  return {
    ...actual,
    chatGptPlanAccessToken: vi.fn(),
    createChatGptPlanLanguageModel: vi.fn(),
  };
});

import {
  chatGptPlanAccessToken,
  createChatGptPlanLanguageModel,
} from "@/lib/local-chatgpt-plan";
import {
  assertChatGptPlanJudgeAvailable,
  normalizeChatGptPlanJudgeModel,
  runChatGptPlanJudge,
} from "./chatgpt-plan-judge";

const voteSchema = z.object({
  pass: z.boolean(),
  reason: z.string().max(300),
});

describe("normalizeChatGptPlanJudgeModel", () => {
  it("strips an optional openai/ prefix and rejects empty values", () => {
    expect(normalizeChatGptPlanJudgeModel("gpt-6.2-sol")).toBe("gpt-6.2-sol");
    expect(normalizeChatGptPlanJudgeModel("openai/gpt-6.2-sol")).toBe(
      "gpt-6.2-sol",
    );
    expect(() => normalizeChatGptPlanJudgeModel("   ")).toThrow(
      "must not be empty",
    );
    expect(() => normalizeChatGptPlanJudgeModel("openai/  ")).toThrow(
      "must not be empty",
    );
  });
});

describe("runChatGptPlanJudge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("NODE_ENV", "test");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("calls generateText on the local ChatGPT plan model with telemetry off and sanitizes lone surrogates", async () => {
    const mockModel = new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [
          {
            type: "text",
            text: JSON.stringify({
              pass: true,
              reason: "Backed by tool call.",
            }),
          },
        ],
        finishReason: { unified: "stop" as const, raw: "stop" },
        usage: {
          inputTokens: {
            total: 1200,
            noCache: 200,
            cacheRead: 1000,
            cacheWrite: 0,
          },
          outputTokens: { total: 40, text: 20, reasoning: 20 },
        },
        warnings: [],
      }),
    });
    vi.mocked(createChatGptPlanLanguageModel).mockReturnValue(
      mockModel as never,
    );

    const result = await runChatGptPlanJudge({
      model: "openai/gpt-6.2-sol",
      instructions: "Trajectory with broken emoji \ud83d end",
      prompt: "Grade item \ud800",
      schema: voteSchema,
      timeoutMs: 30_000,
    });

    expect(createChatGptPlanLanguageModel).toHaveBeenCalledWith("gpt-6.2-sol", {
      reasoningEffort: "medium",
      setting: "SOKO_BOT_JUDGE_RUNNER=chatgpt-plan",
    });
    expect(generateText).toHaveBeenCalledWith(
      expect.objectContaining({
        model: mockModel,
        instructions: "Trajectory with broken emoji \ufffd end",
        prompt: "Grade item \ufffd",
        maxRetries: 0,
        telemetry: { isEnabled: false },
      }),
    );
    expect(result).toEqual({
      output: { pass: true, reason: "Backed by tool call." },
      usage: { inputTokens: 1200, outputTokens: 40, cacheReadTokens: 1000 },
    });
  });

  it("refuses to run on Vercel or in production", async () => {
    vi.stubEnv("VERCEL", "1");
    await expect(
      runChatGptPlanJudge({
        model: "gpt-6.2-sol",
        instructions: "rubric",
        prompt: "grade",
        schema: voteSchema,
        timeoutMs: 10_000,
      }),
    ).rejects.toThrow(/local only/);
    expect(createChatGptPlanLanguageModel).not.toHaveBeenCalled();
    expect(generateText).not.toHaveBeenCalled();
  });
});

describe("assertChatGptPlanJudgeAvailable", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("NODE_ENV", "test");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("resolves when a ChatGPT plan session token is available", async () => {
    vi.mocked(chatGptPlanAccessToken).mockResolvedValue("token");
    await expect(assertChatGptPlanJudgeAvailable()).resolves.toBeUndefined();
  });

  it("fails closed when not signed in or on Vercel", async () => {
    vi.mocked(chatGptPlanAccessToken).mockRejectedValueOnce(
      new Error("Not signed in to a ChatGPT plan on this machine."),
    );
    await expect(assertChatGptPlanJudgeAvailable()).rejects.toThrow(
      "Local ChatGPT plan judge is unavailable",
    );

    vi.stubEnv("VERCEL_ENV", "preview");
    await expect(assertChatGptPlanJudgeAvailable()).rejects.toThrow(
      /local only/,
    );
  });
});
