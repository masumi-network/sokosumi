import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import { isSokoBotSilentAnswer } from "@sokosumi/soko-bot";
import { z } from "zod";
import {
  type AiGatewayPurpose,
  sokoBotTurnPurpose,
} from "@/lib/ai-gateway-purpose";
import { type NetworkScope, sharedTxAsNetworkDb } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import {
  parseActionNarrative,
  parseActionNarrativeText,
} from "@/lib/soko-bot/action-response";
import {
  buildCustomSchedulePrompt,
  CUSTOM_SCHEDULE_RULES_MARKER,
  type LastDeliveredScheduleMessage,
  MAX_LAST_DELIVERED_CHARS,
  stripCustomSchedulePromptFraming,
} from "@/lib/soko-bot/custom-schedule-prompt";
import { askSmallModel } from "@/lib/soko-bot/small-model";
import {
  ACTION_CAPABILITIES,
  isExternalEffectToolCall,
} from "@/lib/soko-bot/tool-effects";

export {
  buildCustomSchedulePrompt,
  CUSTOM_SCHEDULE_RULES_MARKER,
  type LastDeliveredScheduleMessage,
  MAX_LAST_DELIVERED_CHARS,
  stripCustomSchedulePromptFraming,
};

export interface CustomScheduleNoveltyDecision {
  shouldPost: boolean;
  reason: string;
}

/**
 * Visible write / state-changing tools outside `ACTION_CAPABILITIES` (CMO
 * marketing artifacts, background run control, reply watches, competitor feeds,
 * and batch social post edits).
 */
const EXTRA_VISIBLE_WRITE_CAPABILITIES: ReadonlySet<string> = new Set([
  "save_brand_brain",
  "save_strategy",
  "report_update",
  "write_month_pieces",
  "write_strategy",
  "handle_social_comment",
  "save_seo_suggestions",
  "start_background_run",
  "stop_background_run",
  "wait_for",
  "save_competitor_feed",
  "update_social_posts",
]);

const scheduleNoveltySchema = z.object({
  shouldPost: z.boolean(),
  reason: z.string().trim().min(1).max(240),
});

const NOVELTY_SYSTEM_PROMPT = [
  "You decide whether a recurring custom scheduled assistant check should post its draft message to the user's chat, or stay silent.",
  "Return shouldPost=false when:",
  "1) The candidate message merely reports that nothing is new, nothing changed, no new updates/activity were found, or everything is still the same (in any language, such as English, German, or Spanish).",
  "2) The candidate message only repeats the same already-reported state or unanswered question from previousDelivered with no genuinely new facts, replies, metrics, deliverables, or state changes.",
  "Return shouldPost=true when:",
  "1) The candidate message reports genuinely new information, a new change, a new reply or event, a new completed result, or a new actionable item not already covered in previousDelivered.",
  "2) The schedule prompt explicitly asks for an unconditional reminder or unconditional periodic digest every run regardless of whether anything changed (for example, a fixed reminder or an unconditional daily summary).",
  "When in doubt about whether genuinely new information or action is present, return shouldPost=true.",
].join(" ");

/**
 * True when a completed tool call committed a visible workspace or external
 * write (excluding internal `update_memory` bookkeeping and reads/searches).
 */
export function isVisibleMutatingToolCall(call: {
  capability: string;
  input?: unknown;
  disposition?: string | null;
}): boolean {
  if (call.disposition === "REJECTED") return false;
  if (call.capability === "update_memory") return false;
  return (
    ACTION_CAPABILITIES.has(call.capability) ||
    EXTRA_VISIBLE_WRITE_CAPABILITIES.has(call.capability) ||
    isExternalEffectToolCall(call.capability, call.input)
  );
}

/**
 * Extracts the human-facing draft text from a turn's answer/contract for
 * novelty checks. Returns `null` when the turn is already empty/silent or a
 * bare clarification without prose.
 */
export function extractCustomScheduleCandidateText(
  finalAnswer: string | null | undefined,
  responseContract?: unknown,
): string | null {
  const contractNarrative =
    responseContract &&
    typeof responseContract === "object" &&
    !Array.isArray(responseContract) &&
    "narrative" in responseContract
      ? parseActionNarrative(
          (responseContract as { narrative?: unknown }).narrative,
        )
      : null;
  const parsed =
    contractNarrative ??
    (typeof finalAnswer === "string"
      ? parseActionNarrativeText(finalAnswer)
      : null);
  if (parsed) {
    if (parsed.kind === "SILENT") return null;
    const message = parsed.message?.trim() ?? "";
    if (!message || isSokoBotSilentAnswer(message)) return null;
    return message;
  }
  const trimmed = finalAnswer?.trim() ?? "";
  if (!trimmed || isSokoBotSilentAnswer(trimmed)) return null;
  return trimmed;
}

/**
 * Reads the most recent chat message actually published by this schedule.
 * Suppressed runs are ignored so recurring checks always compare against what
 * the user actually received. On today's layout, routes through `sharedDb` via
 * `sharedTxAsNetworkDb` (never naming `soko_bot_schedule_run` in raw SQL or
 * touching `networkDb`) and selects `turnId` first so Prisma does not emit a
 * wasted `WHERE id IN (NULL)` second query when no prior delivery exists. On
 * split layout, runs one schema-qualified SQL query via `scope.sharedDb`.
 */
export async function readLastDeliveredScheduleMessage(
  scope: NetworkScope,
  scheduleId: string,
  excludeTurnId?: string,
): Promise<LastDeliveredScheduleMessage | null> {
  const net = sharedTxAsNetworkDb(scope, scope.sharedDb);
  if (net) {
    const row = await net.sokoBotScheduleRun.findFirst({
      where: {
        scheduleId,
        turnId: excludeTurnId
          ? { not: null, notIn: [excludeTurnId] }
          : { not: null },
        turn: {
          deliveries: {
            some: {
              status: "PUBLISHED",
              purpose: "FINAL",
              OR: [{ reason: null }, { reason: { not: "SILENT" } }],
            },
          },
        },
      },
      orderBy: { scheduledFor: "desc" },
      select: {
        scheduledFor: true,
        turnId: true,
      },
    });
    if (!row?.turnId) return null;
    const turn = await scope.sharedDb.sokoBotTurn.findUnique({
      where: { id: row.turnId },
      select: { finalAnswer: true },
    });
    const text = turn?.finalAnswer?.trim() ?? "";
    if (!text) return null;
    return { scheduledFor: row.scheduledFor, text };
  }
  const [row] = await scope.sharedDb.$queryRaw<
    { scheduledFor: Date; finalAnswer: string | null }[]
  >`
    SELECT r."scheduledFor", t."finalAnswer"
    FROM ${scope.networkTable("soko_bot_schedule_run")} r
    JOIN ${sharedTable("soko_bot_turn")} t ON t."id" = r."turnId"
    WHERE r."scheduleId" = ${scheduleId}::uuid
      AND r."turnId" IS NOT NULL
      AND (${excludeTurnId ?? null}::uuid IS NULL OR r."turnId" <> ${excludeTurnId ?? null}::uuid)
      AND EXISTS (
        SELECT 1
        FROM ${sharedTable("soko_bot_delivery")} d
        WHERE d."turnId" = t."id"
          AND d."status" = 'PUBLISHED'::${sharedType("SokoBotDeliveryStatus")}
          AND d."purpose" = 'FINAL'
          AND (d."reason" IS NULL OR d."reason" <> 'SILENT')
      )
    ORDER BY r."scheduledFor" DESC
    LIMIT 1
  `;
  const text = row?.finalAnswer?.trim() ?? "";
  if (!row || !text) return null;
  return { scheduledFor: row.scheduledFor, text };
}

async function readScheduleRunForTurn(
  scope: NetworkScope,
  turnId: string,
): Promise<{
  scheduleId: string;
  schedule: { name: string; prompt: string; systemKey: string | null };
} | null> {
  const net = sharedTxAsNetworkDb(scope, scope.sharedDb);
  if (net) {
    const row = await net.sokoBotScheduleRun.findUnique({
      where: { turnId },
      select: {
        scheduleId: true,
        schedule: { select: { name: true, prompt: true, systemKey: true } },
      },
    });
    return row?.schedule
      ? { scheduleId: row.scheduleId, schedule: row.schedule }
      : null;
  }
  const [row] = await scope.sharedDb.$queryRaw<
    {
      scheduleId: string;
      name: string;
      prompt: string;
      systemKey: string | null;
    }[]
  >`
    SELECT r."scheduleId", s."name", s."prompt", s."systemKey"
    FROM ${scope.networkTable("soko_bot_schedule_run")} r
    JOIN ${scope.networkTable("soko_bot_schedule")} s ON s."id" = r."scheduleId"
    WHERE r."turnId" = ${turnId}::uuid
    LIMIT 1
  `;
  if (!row) return null;
  return {
    scheduleId: row.scheduleId,
    schedule: {
      name: row.name,
      prompt: row.prompt,
      systemKey: row.systemKey,
    },
  };
}

/**
 * Classifies whether a custom scheduled check's draft message brings genuinely
 * new/actionable info compared to the last delivered report. Always fails open
 * (`shouldPost: true`) on classifier error so real updates are never swallowed.
 */
export async function evaluateCustomScheduleNovelty(input: {
  scheduleName: string;
  schedulePrompt: string;
  candidateMessage: string;
  previousDelivered: LastDeliveredScheduleMessage | null;
  purpose?: AiGatewayPurpose;
}): Promise<CustomScheduleNoveltyDecision> {
  const candidate = input.candidateMessage.trim();
  if (!candidate || isSokoBotSilentAnswer(candidate)) {
    return { shouldPost: true, reason: "already_silent" };
  }
  try {
    const { output } = await askSmallModel({
      label: "custom-schedule-novelty",
      purpose: input.purpose ?? "soko-bot",
      system: NOVELTY_SYSTEM_PROMPT,
      prompt: JSON.stringify({
        scheduleName: input.scheduleName,
        schedulePrompt: stripCustomSchedulePromptFraming(
          input.schedulePrompt,
        ).slice(0, 2_000),
        candidateMessage: candidate.slice(0, 4_000),
        previousDelivered: input.previousDelivered
          ? {
              sentAt: input.previousDelivered.scheduledFor.toISOString(),
              text: input.previousDelivered.text.slice(0, 2_000),
            }
          : null,
      }),
      schema: scheduleNoveltySchema,
    });
    return output;
  } catch {
    return { shouldPost: true, reason: "classifier_error" };
  }
}

/**
 * Server-side novelty gate evaluated OUTSIDE any Prisma transaction right
 * before settling a completed custom `SCHEDULE` turn.
 */
export async function evaluateCustomScheduleTurnNovelty(input: {
  scope: NetworkScope;
  turnId: string;
  source: string;
  parentTurnId: string | null;
  finalAnswer: string | null | undefined;
  responseContract?: unknown;
  clientTurnId?: string | null;
  versionId?: string | null;
}): Promise<CustomScheduleNoveltyDecision> {
  if (input.source !== "SCHEDULE" || input.parentTurnId) {
    return { shouldPost: true, reason: "not_custom_schedule" };
  }
  const candidateMessage = extractCustomScheduleCandidateText(
    input.finalAnswer,
    input.responseContract,
  );
  if (!candidateMessage) {
    return { shouldPost: true, reason: "already_silent" };
  }
  const scheduleRun = await readScheduleRunForTurn(input.scope, input.turnId);
  if (!scheduleRun || scheduleRun.schedule.systemKey !== null) {
    return { shouldPost: true, reason: "system_schedule" };
  }
  const completedToolCalls = await prisma.sokoBotToolCall.findMany({
    where: { turnId: input.turnId, status: "COMPLETED" },
    select: { capability: true, input: true, disposition: true },
  });
  if (completedToolCalls.some(isVisibleMutatingToolCall)) {
    return { shouldPost: true, reason: "committed_write" };
  }
  const previousDelivered = await readLastDeliveredScheduleMessage(
    input.scope,
    scheduleRun.scheduleId,
    input.turnId,
  );
  return evaluateCustomScheduleNovelty({
    scheduleName: scheduleRun.schedule.name,
    schedulePrompt: scheduleRun.schedule.prompt,
    candidateMessage,
    previousDelivered,
    purpose: sokoBotTurnPurpose({
      clientTurnId: input.clientTurnId,
      versionId: input.versionId,
    }),
  });
}
