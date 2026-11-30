import { generateText, Output } from "ai";
import type { z } from "zod";
import {
  assertLocalChatGptPlanAllowed,
  chatGptPlanAccessToken,
  createChatGptPlanLanguageModel,
} from "@/lib/local-chatgpt-plan";
import { wellFormed } from "@/lib/soko-bot/well-formed";

/** Normalizes `openai/<slug>` or `<slug>` to the bare ChatGPT plan model slug. */
export function normalizeChatGptPlanJudgeModel(model: string): string {
  const trimmed = model.trim();
  const slug = trimmed.startsWith("openai/")
    ? trimmed.slice("openai/".length).trim()
    : trimmed;
  if (!slug) {
    throw new Error("SOKO_BOT_JUDGE_CHATGPT_PLAN_MODEL must not be empty.");
  }
  return slug;
}

export interface ChatGptPlanJudgeResult<T> {
  output: T;
  usage: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
  };
}

/**
 * One judge call directly through the developer's local ChatGPT plan session
 * (`~/.sokosumi/chatgpt-plan.json`): zero AI Gateway spend and zero Claude CLI
 * usage. Refuses to run on Vercel or in production.
 */
export async function runChatGptPlanJudge<T>(options: {
  model: string;
  instructions: string;
  prompt: string;
  schema: z.ZodType<T>;
  timeoutMs: number;
  reasoningEffort?: "low" | "medium" | "high";
}): Promise<ChatGptPlanJudgeResult<T>> {
  assertLocalChatGptPlanAllowed(
    process.env,
    "SOKO_BOT_JUDGE_RUNNER=chatgpt-plan",
  );
  const slug = normalizeChatGptPlanJudgeModel(options.model);
  const model = createChatGptPlanLanguageModel(slug, {
    reasoningEffort: options.reasoningEffort ?? "medium",
    setting: "SOKO_BOT_JUDGE_RUNNER=chatgpt-plan",
  });
  const result = await generateText({
    model,
    output: Output.object({ schema: options.schema }),
    instructions: wellFormed(options.instructions),
    prompt: wellFormed(options.prompt),
    maxRetries: 0,
    abortSignal: AbortSignal.timeout(options.timeoutMs),
    telemetry: { isEnabled: false },
  });
  return {
    output: result.output,
    usage: {
      inputTokens: result.usage?.inputTokens ?? 0,
      outputTokens: result.usage?.outputTokens ?? 0,
      cacheReadTokens: result.usage?.inputTokenDetails?.cacheReadTokens ?? 0,
    },
  };
}

/** Fails closed when the local ChatGPT plan session is missing or unusable. */
export async function assertChatGptPlanJudgeAvailable(): Promise<void> {
  assertLocalChatGptPlanAllowed(
    process.env,
    "SOKO_BOT_JUDGE_RUNNER=chatgpt-plan",
  );
  try {
    await chatGptPlanAccessToken();
  } catch (error) {
    throw new Error(
      `Local ChatGPT plan judge is unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
