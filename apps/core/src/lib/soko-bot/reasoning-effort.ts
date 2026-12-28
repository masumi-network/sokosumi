import type { streamText } from "ai";
import { z } from "zod";
import { localChatGptPlanModelId } from "@/lib/local-chatgpt-plan";

export const reasoningEffortSchema = z.enum(["low", "medium", "high"]);
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;
export type ModelProviderOptions = NonNullable<
  Parameters<typeof streamText>[0]["providerOptions"]
>;

/** Merge only into Core-owned options. The sandbox proxy sanitizes runner hints first. */
export function reasoningOptions(
  model: string,
  effort: ReasoningEffort | undefined,
  options: ModelProviderOptions = {},
  parallelReads = false,
): ModelProviderOptions {
  const effectiveModel = localChatGptPlanModelId(model) ?? model;
  const base =
    parallelReads && model.startsWith("openai/")
      ? {
          ...options,
          openai: { ...options.openai, parallelToolCalls: true },
        }
      : options;
  if (!effort) return base;
  switch (effectiveModel) {
    case "openai/gpt-6-luna":
    case "openai/gpt-6.1-terra":
    case "openai/gpt-6.2-sol":
    case "openai/gpt-6.3-astra":
      return { ...base, openai: { ...base.openai, reasoningEffort: effort } };
    case "anthropic/claude-sonnet-5":
    case "anthropic/claude-opus-5.5":
      return {
        ...base,
        anthropic: {
          ...base.anthropic,
          thinking: { type: "adaptive" },
          effort,
        },
      };
    case "google/gemini-3.6-flash":
    case "google/gemini-3.8-flash":
    case "google/gemini-4-carbon":
    case "google/gemini-4-hydrogen": {
      const thinking = base.google?.thinkingConfig;
      return {
        ...base,
        google: {
          ...base.google,
          thinkingConfig: {
            ...(thinking &&
            typeof thinking === "object" &&
            !Array.isArray(thinking)
              ? thinking
              : {}),
            thinkingLevel: effort,
          },
        },
      };
    }
    default:
      return base;
  }
}
