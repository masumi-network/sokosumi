import { SOKO_BOT_PRODUCT_VERSIONS } from "@sokosumi/soko-bot";
import {
  generateText,
  simulateReadableStream,
  tool,
  wrapLanguageModel,
} from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  assertSokoBotInferenceRegion,
  assertSokoBotModelPolicy,
  sokoBotInferenceEvidence,
  sokoBotLabGlobalModels,
  sokoBotModelRequest,
  sokoBotRegionMiddleware,
} from "./model-policy";
import { streamModelCall } from "./stream-model-call";

describe("Soko Bot EU model policy", () => {
  it("rejects explicit regional mismatch before the SDK executes a returned tool call", async () => {
    const execute = vi.fn();
    const model = wrapLanguageModel({
      model: new MockLanguageModelV3({
        doGenerate: {
          content: [
            {
              type: "tool-call",
              toolCallId: "call-one",
              toolName: "mutate",
              input: "{}",
            },
          ],
          finishReason: { unified: "tool-calls", raw: "tool-calls" },
          usage: {
            inputTokens: {
              total: 1,
              noCache: 1,
              cacheRead: undefined,
              cacheWrite: undefined,
            },
            outputTokens: { total: 1, text: 1, reasoning: undefined },
          },
          warnings: [],
          providerMetadata: {
            gateway: {
              routing: {
                modelAttempts: [
                  {
                    providerAttempts: [
                      {
                        provider: "vertex",
                        inferenceEndpoint: { geoRegion: "us" },
                      },
                    ],
                  },
                ],
              },
            },
          },
        },
      }),
      middleware: sokoBotRegionMiddleware({
        model: "google/gemini-3.6-flash",
        role: "agent",
      }),
    });
    await expect(
      generateText({
        model,
        prompt: "Synthetic task",
        maxRetries: 0,
        tools: { mutate: tool({ inputSchema: z.object({}), execute }) },
      }),
    ).rejects.toThrow("not approved");
    expect(execute).not.toHaveBeenCalled();
  });
  it("holds a streamed tool call back until the stream's routing is checked", async () => {
    const execute = vi.fn();
    const routedTo = (geoRegion: string) =>
      wrapLanguageModel({
        model: new MockLanguageModelV3({
          doStream: async () => ({
            stream: simulateReadableStream({
              chunks: [
                {
                  type: "tool-call" as const,
                  toolCallId: "call-one",
                  toolName: "mutate",
                  input: "{}",
                },
                {
                  type: "finish" as const,
                  finishReason: {
                    unified: "tool-calls" as const,
                    raw: "tool-calls",
                  },
                  usage: {
                    inputTokens: {
                      total: 1,
                      noCache: 1,
                      cacheRead: undefined,
                      cacheWrite: undefined,
                    },
                    outputTokens: { total: 1, text: 1, reasoning: undefined },
                  },
                  providerMetadata: {
                    gateway: {
                      routing: {
                        modelAttempts: [
                          {
                            providerAttempts: [
                              {
                                provider: "vertex",
                                inferenceEndpoint: { geoRegion },
                              },
                            ],
                          },
                        ],
                      },
                    },
                  },
                },
              ],
            }),
          }),
        }),
        middleware: sokoBotRegionMiddleware({
          model: "google/gemini-3.6-flash",
          role: "agent",
        }),
      });
    const call = (geoRegion: string) =>
      streamModelCall({
        model: routedTo(geoRegion),
        prompt: "Synthetic task",
        maxRetries: 0,
        tools: { mutate: tool({ inputSchema: z.object({}), execute }) },
      });

    await expect(call("us")).rejects.toThrow("not approved");
    expect(execute).not.toHaveBeenCalled();
    await call("eu");
    expect(execute).toHaveBeenCalledOnce();
  });
  it.each([
    { role: "agent", model: "google/gemini-3.6-flash", only: ["vertex"] },
    { role: "judge", model: "google/gemini-3.6-flash", only: ["vertex"] },
    {
      role: "judge",
      model: "anthropic/claude-haiku-4.5",
      only: ["vertex", "bedrock"],
    },
  ] as const)("pins $role requests for $model with no SDK retries", (row) => {
    expect(sokoBotModelRequest({ role: row.role, model: row.model })).toEqual({
      model: expect.objectContaining({
        modelId: row.model,
        specificationVersion: "v4",
      }),
      maxRetries: 0,
      providerOptions: {
        gateway: {
          inferenceRegion: { scope: "zone", geoRegion: "eu" },
          only: row.only,
        },
      },
    });
  });
  it.each([
    "typesafe-ai/jev",
    "mistral/mistral-small",
    "virtual/customer-model",
    "toString",
  ])("rejects unsupported model %s", (model) => {
    expect(() => sokoBotModelRequest({ role: "agent", model })).toThrow(
      "not approved",
    );
    expect(() => sokoBotModelRequest({ role: "judge", model })).toThrow(
      "not approved",
    );
  });
  it("rejects a region override, and judges on Opus in the EU", () => {
    expect(() =>
      sokoBotModelRequest({
        role: "agent",
        model: "google/gemini-3.6-flash",
        inferenceRegion: "us",
      }),
    ).toThrow();
    // The lab judge: its EU route returned a structured verdict on all 68
    // calls of the judge comparison (2026-09-30).
    expect(
      sokoBotModelRequest({ role: "judge", model: "anthropic/claude-opus-5.5" })
        .providerOptions.gateway,
    ).toMatchObject({ inferenceRegion: { geoRegion: "eu" } });
  });
  it("records absent metadata as unknown, not proof of EU inference", () => {
    expect(sokoBotInferenceEvidence(undefined).regionStatus).toBe("UNKNOWN");
  });
  it("retains bounded routing evidence and detects regional mismatch", () => {
    const evidence = sokoBotInferenceEvidence({
      gateway: {
        prompt: "private",
        routing: {
          finalProvider: "vertex",
          modelAttempts: [
            {
              providerAttempts: [
                { provider: "vertex" },
                { provider: "vertex", inferenceEndpoint: { geoRegion: "us" } },
              ],
            },
          ],
        },
      },
    });
    expect(evidence.regionStatus).toBe("MISMATCH");
    expect(JSON.stringify(evidence)).not.toContain("private");
  });
});

describe("local lab global models", () => {
  it("ignores the flag on any Vercel deployment", () => {
    vi.stubEnv("SOKO_BOT_LAB_GLOBAL_MODELS", "true");
    vi.stubEnv("VERCEL", "1");
    expect(sokoBotLabGlobalModels()).toBe(false);
    expect(() =>
      sokoBotModelRequest({ role: "agent", model: "openai/gpt-6-sol" }),
    ).toThrow();
    vi.unstubAllEnvs();
  });

  it("runs any agent model unpinned locally, but never the judge", () => {
    vi.stubEnv("SOKO_BOT_LAB_GLOBAL_MODELS", "true");
    vi.stubEnv("VERCEL", "");
    const request = sokoBotModelRequest({
      role: "agent",
      model: "openai/gpt-6-sol",
    });
    expect(request.providerOptions.gateway).toEqual({
      zeroDataRetention: true,
      disallowPromptTraining: true,
    });
    expect(() =>
      sokoBotModelRequest({ role: "judge", model: "openai/gpt-6-sol" }),
    ).toThrow();
    vi.unstubAllEnvs();
  });
});

describe("owner-approved global agent models", () => {
  it("runs GPT-6 Luna as the agent without EU pinning", () => {
    vi.stubEnv("VERCEL", "1");
    const request = sokoBotModelRequest({
      role: "agent",
      model: "openai/gpt-6-luna",
    });
    expect(request.providerOptions.gateway).toEqual({
      zeroDataRetention: true,
      disallowPromptTraining: true,
    });
    vi.unstubAllEnvs();
  });

  it("runs DeepSeek V4.1 Flash as the agent with zero retention and no training, never as the judge", () => {
    vi.stubEnv("VERCEL", "1");
    const request = sokoBotModelRequest({
      role: "agent",
      model: "deepseek/deepseek-v4.1-flash",
    });
    expect(request.providerOptions.gateway).toEqual({
      zeroDataRetention: true,
      disallowPromptTraining: true,
    });
    expect(() =>
      sokoBotModelRequest({
        role: "judge",
        model: "deepseek/deepseek-v4.1-flash",
      }),
    ).toThrow("not approved");
    vi.unstubAllEnvs();
  });

  it("runs every Cuso model trial as an agent, never as the judge", () => {
    vi.stubEnv("VERCEL", "1");
    const trials = SOKO_BOT_PRODUCT_VERSIONS.filter(
      (version) => version.model !== "openai/gpt-6-luna",
    );
    expect(trials.length).toBeGreaterThan(0);
    for (const version of trials) {
      expect(
        sokoBotModelRequest({ role: "agent", model: version.model })
          .providerOptions.gateway,
      ).toEqual({ zeroDataRetention: true, disallowPromptTraining: true });
      expect(() =>
        sokoBotModelRequest({ role: "judge", model: version.model }),
      ).toThrow("not approved");
    }
    vi.unstubAllEnvs();
  });

  it("never lets it judge, and never pins it to another region", () => {
    expect(() =>
      sokoBotModelRequest({ role: "judge", model: "openai/gpt-6-luna" }),
    ).toThrow("not approved");
    expect(() =>
      assertSokoBotModelPolicy({
        role: "agent",
        model: "openai/gpt-6-luna",
        inferenceRegion: "us",
      }),
    ).toThrow("not approved");
  });

  it("accepts its non-EU routing but still rejects it for EU models", () => {
    const usRouting = {
      gateway: {
        routing: {
          modelAttempts: [
            {
              providerAttempts: [
                { provider: "openai", inferenceEndpoint: { geoRegion: "us" } },
              ],
            },
          ],
        },
      },
    };
    expect(() =>
      assertSokoBotInferenceRegion(usRouting, {
        model: "openai/gpt-6-luna",
        role: "agent",
      }),
    ).not.toThrow();
    expect(() =>
      assertSokoBotInferenceRegion(usRouting, {
        model: "google/gemini-3.8-flash",
        role: "agent",
      }),
    ).toThrow("not approved");
  });
});

describe("lab region bypass", () => {
  it("still checks the judge's routing with the lab flag on", () => {
    vi.stubEnv("SOKO_BOT_LAB_GLOBAL_MODELS", "true");
    vi.stubEnv("VERCEL", "");
    const usRouting = {
      gateway: {
        routing: {
          modelAttempts: [
            {
              providerAttempts: [
                { provider: "vertex", inferenceEndpoint: { geoRegion: "us" } },
              ],
            },
          ],
        },
      },
    };
    expect(() =>
      assertSokoBotInferenceRegion(usRouting, {
        model: "anthropic/claude-haiku-4.5",
        role: "judge",
      }),
    ).toThrow("not approved");
    vi.unstubAllEnvs();
  });
});
