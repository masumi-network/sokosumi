import { generateText, Output, transcribe } from "ai";
import { z } from "zod";
import { rethrowAiGatewayFailure } from "@/lib/ai-gateway-budget";
import { aiGateway } from "@/lib/ai-gateway-purpose";
import { gatewayCallUsage, gatewayCostUsd } from "@/lib/soko-bot/gateway-cost";
import { sokoBotModelRequest } from "@/lib/soko-bot/model-policy";

/**
 * OpenAI GPT-4o Mini Transcribe through AI Gateway:
 * $0.003/min ($0.18/hour) — roughly half the cost of Whisper-1 / Scribe v2.
 */
export const OMI_TRANSCRIPTION_MODEL = "openai/gpt-4o-mini-transcribe";
export const OMI_TRANSCRIPTION_USD_PER_MINUTE = 0.003;

/**
 * OpenAI GPT-6 Luna through AI Gateway:
 * $0.10 / 1M input tokens, $0.50 / 1M output tokens — cheapest model in
 * `GLOBAL_AGENT_MODELS` (`model-policy.ts`) with zero retention / no training.
 */
export const OMI_SUMMARY_MODEL = "openai/gpt-6-luna";
export const OMI_SUMMARY_INPUT_USD_PER_MILLION = 0.1;
export const OMI_SUMMARY_OUTPUT_USD_PER_MILLION = 0.5;

const TRANSCRIBE_TIMEOUT_MS = 60_000;
const SUMMARIZE_TIMEOUT_MS = 30_000;
const MAX_TRANSCRIPT_CHARS = 24_000;

export const omiSnippetSummaryAiSchema = z.object({
  title: z.string().min(1).max(120),
  summary: z.string().min(1).max(600),
  keyPoints: z.array(z.string().min(1).max(200)).max(6),
  actionItems: z.array(z.string().min(1).max(200)).max(6),
  category: z.string().min(1).max(40),
});

export type OmiSnippetSummaryAi = z.infer<typeof omiSnippetSummaryAiSchema>;

export const omiDailySummaryAiSchema = z.object({
  headline: z.string().min(1).max(140),
  summary: z.string().min(1).max(1_500),
  highlights: z.array(z.string().min(1).max(240)).max(8),
  actionItems: z.array(z.string().min(1).max(240)).max(10),
});

export type OmiDailySummaryAi = z.infer<typeof omiDailySummaryAiSchema>;

function estimateLunaCostUsd(usage: {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}): number {
  if (usage.costUsd > 0) {
    return usage.costUsd;
  }
  const inputCost =
    (usage.inputTokens / 1_000_000) * OMI_SUMMARY_INPUT_USD_PER_MILLION;
  const outputCost =
    (usage.outputTokens / 1_000_000) * OMI_SUMMARY_OUTPUT_USD_PER_MILLION;
  return Number((inputCost + outputCost).toFixed(6));
}

export async function transcribeOmiAudio(
  wavBytes: Uint8Array,
  durationSeconds?: number | null,
): Promise<{ transcript: string; costUsd: number }> {
  const result = await transcribe({
    model: aiGateway().transcription(OMI_TRANSCRIPTION_MODEL),
    audio: wavBytes,
    abortSignal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
  }).catch((error: unknown) => rethrowAiGatewayFailure(error));

  const transcript = result.text.trim();
  const reportedCost = gatewayCostUsd(
    (result as { providerMetadata?: unknown }).providerMetadata,
  );
  const effectiveDurationSeconds =
    durationSeconds ??
    (typeof result.durationInSeconds === "number" &&
    Number.isFinite(result.durationInSeconds)
      ? Math.max(1, Math.round(result.durationInSeconds))
      : null);
  const estimatedCost =
    effectiveDurationSeconds !== null
      ? Number(
          (
            (effectiveDurationSeconds / 60) *
            OMI_TRANSCRIPTION_USD_PER_MINUTE
          ).toFixed(6),
        )
      : 0;

  return {
    transcript,
    costUsd: reportedCost > 0 ? reportedCost : estimatedCost,
  };
}

export async function summarizeOmiSnippet(input: {
  transcript: string;
  recordedAt: Date;
  existingTitle?: string | null;
}): Promise<OmiSnippetSummaryAi & { costUsd: number }> {
  const clippedTranscript = input.transcript.slice(0, MAX_TRANSCRIPT_CHARS);
  const request = sokoBotModelRequest({
    role: "agent",
    model: OMI_SUMMARY_MODEL,
  });

  const promptLines = [
    `Recorded at: ${input.recordedAt.toISOString()}`,
    input.existingTitle ? `Hint title: ${input.existingTitle}` : null,
    "Transcript:",
    clippedTranscript,
  ].filter(Boolean);

  const result = await generateText({
    ...request,
    telemetry: { functionId: "omi-snippet-summary" },
    output: Output.object({ schema: omiSnippetSummaryAiSchema }),
    system:
      "You summarize personal wearable voice snippets captured by Omi. Write crisp, accurate, sentence-case titles, concise 1-3 sentence summaries, concrete key points, and only genuine action items mentioned by the speakers. Keep category short (for example: work, meeting, personal, idea, errand, call). Never fabricate details.",
    prompt: promptLines.join("\n\n"),
    maxOutputTokens: 600,
    abortSignal: AbortSignal.timeout(SUMMARIZE_TIMEOUT_MS),
  }).catch((error: unknown) => rethrowAiGatewayFailure(error));

  const usage = gatewayCallUsage(result);
  return {
    ...result.output,
    costUsd: estimateLunaCostUsd(usage),
  };
}

export async function summarizeOmiDay(input: {
  date: string;
  snippets: readonly {
    recordedAt: Date;
    title: string | null;
    summary: string | null;
    transcript: string;
    keyPoints: string[];
    actionItems: string[];
  }[];
}): Promise<OmiDailySummaryAi & { costUsd: number }> {
  const request = sokoBotModelRequest({
    role: "agent",
    model: OMI_SUMMARY_MODEL,
  });

  const blocks = input.snippets.map((snippet, index) => {
    const lines = [
      `Snippet ${index + 1} (${snippet.recordedAt.toISOString()}):`,
      snippet.title ? `Title: ${snippet.title}` : null,
      snippet.summary
        ? `Summary: ${snippet.summary}`
        : `Transcript: ${snippet.transcript.slice(0, 1_500)}`,
      snippet.keyPoints.length > 0
        ? `Key points: ${snippet.keyPoints.join("; ")}`
        : null,
      snippet.actionItems.length > 0
        ? `Action items: ${snippet.actionItems.join("; ")}`
        : null,
    ].filter(Boolean);
    return lines.join("\n");
  });

  const result = await generateText({
    ...request,
    telemetry: { functionId: "omi-daily-summary" },
    output: Output.object({ schema: omiDailySummaryAiSchema }),
    system:
      "You write a clear, scannable daily brief ('Summary of the day') from a user's Omi wearable voice captures. Produce a concise sentence-case headline, a tight narrative summary covering the day's themes and decisions, bullet highlights, and a deduplicated list of actionable follow-ups. Stick strictly to what was actually recorded.",
    prompt:
      `Date: ${input.date}\nTotal snippets: ${input.snippets.length}\n\n${blocks.join("\n\n")}`.slice(
        0,
        MAX_TRANSCRIPT_CHARS,
      ),
    maxOutputTokens: 900,
    abortSignal: AbortSignal.timeout(SUMMARIZE_TIMEOUT_MS),
  }).catch((error: unknown) => rethrowAiGatewayFailure(error));

  const usage = gatewayCallUsage(result);
  return {
    ...result.output,
    costUsd: estimateLunaCostUsd(usage),
  };
}
