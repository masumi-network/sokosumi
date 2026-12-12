import { beforeEach, describe, expect, it, vi } from "vitest";
import { reasoningOptions } from "./reasoning-effort";

const planModel = vi.hoisted(() => vi.fn());
vi.mock("@/lib/local-chatgpt-plan", () => ({
  localChatGptPlanModelId: planModel,
}));
describe("reasoningOptions", () => {
  beforeEach(() => {
    planModel.mockReturnValue(null);
  });
  it("preserves provider defaults when the stored tier is absent", () => {
    const options = { openai: { reasoningSummary: "auto" } };
    expect(reasoningOptions("openai/gpt-6-luna", undefined, options)).toEqual(
      options,
    );
    expect(reasoningOptions("anthropic/claude-sonnet-5", undefined)).toEqual(
      {},
    );
  });
  it("merges parallel reads independently of OpenAI effort", () => {
    const options = { openai: { promptCacheKey: "v1:abc" } };
    for (const effort of [undefined, "high"] as const) {
      expect(
        reasoningOptions("openai/gpt-6-luna", effort, options, true),
      ).toStrictEqual({
        openai: {
          ...options.openai,
          parallelToolCalls: true,
          ...(effort ? { reasoningEffort: effort } : {}),
        },
      });
    }
    expect(
      reasoningOptions("deepseek/deepseek-v4.1-flash", "high", {}, true),
    ).toEqual({});
  });
  it("sets OpenAI effort only for the actual local stand-in", () => {
    planModel.mockReturnValue("openai/gpt-6-luna");
    expect(reasoningOptions("deepseek/deepseek-v4.1-flash", "low")).toEqual({
      openai: { reasoningEffort: "low" },
    });
  });
  it.each(["low", "medium", "high"] as const)(
    "maps %s without changing the prompt cache or summaries",
    (effort) => {
      const openai = {
        reasoningSummary: "auto",
        promptCacheKey: "v1:abc",
        promptCacheOptions: { ttl: "12h" },
      };
      for (const model of [
        "openai/gpt-6-luna",
        "openai/gpt-6.1-terra",
        "openai/gpt-6.2-sol",
      ]) {
        expect(reasoningOptions(model, effort, { openai })).toEqual({
          openai: { ...openai, reasoningEffort: effort },
        });
      }
      expect(openai).not.toHaveProperty("reasoningEffort");
      for (const model of [
        "anthropic/claude-opus-5.5",
        "anthropic/claude-sonnet-5",
      ]) {
        expect(reasoningOptions(model, effort)).toEqual({
          anthropic: { thinking: { type: "adaptive" }, effort },
        });
      }
      for (const model of [
        "google/gemini-3.6-flash",
        "google/gemini-3.8-flash",
        "google/gemini-4-carbon",
        "google/gemini-4-hydrogen",
      ]) {
        expect(
          reasoningOptions(model, effort, {
            google: { thinkingConfig: { includeThoughts: true } },
          }),
        ).toEqual({
          google: {
            thinkingConfig: { includeThoughts: true, thinkingLevel: effort },
          },
        });
      }
    },
  );
  it.each([
    "openai/gpt-4.1-mini",
    "openai/gpt-6-luna-unknown",
    "openai/gpt-oss-20b",
    "anthropic/claude-haiku-4.5",
    "google/gemini-2.5-flash-lite",
    "deepseek/deepseek-v4.1-flash",
    "deepseek/deepseek-v4-flash",
    "alibaba/qwen3.7-flash",
    "unknown",
  ])("leaves %s at its default", (model) => {
    expect(reasoningOptions(model, "high")).toEqual({});
  });
});
