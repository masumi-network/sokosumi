import { createHash, timingSafeEqual } from "node:crypto";
import { isOmiBetaUserEmail, OMI_BETA_ALLOWED_EMAIL } from "@sokosumi/utils";
import { getEnv } from "@/config/env";
import {
  badRequest,
  forbidden,
  notFound,
  serviceUnavailable,
} from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { recordCoreError, recordCoreWarning } from "@/lib/evlog";
import {
  summarizeOmiDay,
  summarizeOmiSnippet,
  transcribeOmiAudio,
} from "@/lib/omi/ai";
import {
  isValidOmiDate,
  mergeOmiTranscript,
  OMI_DEFAULT_TIMEZONE,
  type OmiSnippetSource,
  type OmiSnippetStatus,
  type ParsedOmiMemory,
  parseOmiDevConversationsResponse,
  toOmiLocalDate,
} from "@/lib/omi/payloads";
import {
  DEFAULT_OMI_SAMPLE_RATE,
  estimatePcm16DurationSeconds,
  wrapPcm16ToWav,
} from "@/lib/omi/wav";

export const OMI_WEBHOOK_PATH = "/v1/webhooks/omi";
export const OMI_DEV_API_CONVERSATIONS_URL =
  "https://api.omi.me/v1/dev/user/conversations?include_transcript=true&limit=25";

const OMI_API_TIMEOUT_MS = 20_000;
const OMI_MAX_OVERVIEW_SNIPPETS = 500;
const OMI_MAX_DAYS_LISTED = 30;
const OMI_MIN_TRANSCRIPT_FOR_SUMMARY = 12;

function syncMetadataKey(userId: string): string {
  return `omi:user:${userId}`;
}

function sha256Digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/** Constant-time check of the shared Omi webhook secret (`?secret=` or `x-omi-secret`). */
export function verifyOmiWebhookSecret(
  provided: string | null | undefined,
  expected: string | null | undefined,
): boolean {
  const cleanProvided = provided?.trim();
  const cleanExpected = expected?.trim();
  if (!cleanProvided || !cleanExpected) {
    return false;
  }
  return timingSafeEqual(
    sha256Digest(cleanProvided),
    sha256Digest(cleanExpected),
  );
}

/** Enforces the Patrick-only beta gate on every `/v1/omi/*` route. */
export async function requireOmiBetaUser(userId: string): Promise<{
  id: string;
  email: string;
}> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true },
  });
  if (!user || !isOmiBetaUserEmail(user.email)) {
    throw forbidden("Omi beta is restricted to authorized beta users");
  }
  return user;
}

/** Resolves the Patrick owner user for inbound Omi webhooks. */
export async function resolveOmiOwnerUser(): Promise<{
  id: string;
  email: string;
}> {
  const user = await prisma.user.findFirst({
    where: {
      email: {
        equals: OMI_BETA_ALLOWED_EMAIL,
        mode: "insensitive",
      },
    },
    select: { id: true, email: true },
  });
  if (!user) {
    throw notFound("Omi beta owner account not found");
  }
  return user;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function asSnippetSource(value: string): OmiSnippetSource {
  switch (value) {
    case "audio_webhook":
    case "transcript_webhook":
    case "memory_webhook":
    case "api_sync":
      return value;
    default:
      return "memory_webhook";
  }
}

function asSnippetStatus(value: string): OmiSnippetStatus {
  switch (value) {
    case "pending":
    case "transcribed":
    case "summarized":
    case "failed":
      return value;
    default:
      return "pending";
  }
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message.slice(0, 500);
  }
  return String(error).slice(0, 500);
}

/** Creates a pending snippet for an audio webhook so the route can return 200 immediately. */
export async function createPendingOmiAudioSnippet(input: {
  userId: string;
  audioBytes: Uint8Array;
  sampleRate?: number;
  sessionId?: string | null;
  externalId?: string | null;
  recordedAt?: Date;
}) {
  const sampleRate = input.sampleRate ?? DEFAULT_OMI_SAMPLE_RATE;
  const durationSeconds = estimatePcm16DurationSeconds(
    input.audioBytes.byteLength,
    sampleRate,
  );
  const recordedAt = input.recordedAt ?? new Date();

  const snippet = await prisma.omiSnippet.create({
    data: {
      userId: input.userId,
      externalId: input.externalId ?? null,
      sessionId: input.sessionId ?? null,
      source: "audio_webhook",
      recordedAt,
      durationSeconds,
      transcript: "",
      status: "pending",
    },
  });

  return {
    snippet,
    sampleRate,
    durationSeconds,
  };
}

/** Transcribes raw audio bytes, summarizes the snippet with GPT-6 Luna, and refreshes the day's summary. */
export async function processOmiAudioSnippet(input: {
  snippetId: string;
  userId: string;
  audioBytes: Uint8Array;
  sampleRate?: number;
  durationSeconds?: number | null;
  recordedAt: Date;
}): Promise<void> {
  const wavBytes = wrapPcm16ToWav(
    input.audioBytes,
    input.sampleRate ?? DEFAULT_OMI_SAMPLE_RATE,
  );

  try {
    const transcription = await transcribeOmiAudio(
      wavBytes,
      input.durationSeconds,
    );

    if (!transcription.transcript) {
      await prisma.omiSnippet.update({
        where: { id: input.snippetId },
        data: {
          transcript: "",
          status: "transcribed",
          costUsd: transcription.costUsd,
          error: null,
        },
      });
      return;
    }

    await prisma.omiSnippet.update({
      where: { id: input.snippetId },
      data: {
        transcript: transcription.transcript,
        status: "transcribed",
        costUsd: transcription.costUsd,
        error: null,
      },
    });

    await summarizeSnippetAndRefreshDay({
      snippetId: input.snippetId,
      userId: input.userId,
      transcript: transcription.transcript,
      recordedAt: input.recordedAt,
      baseCostUsd: transcription.costUsd,
    });
  } catch (error) {
    recordCoreError(
      {
        operation: "omi.process_audio_snippet",
        snippetId: input.snippetId,
        userId: input.userId,
      },
      {
        message: "Failed to transcribe or summarize Omi audio snippet",
        why: formatErrorMessage(error),
      },
    );
    await prisma.omiSnippet
      .update({
        where: { id: input.snippetId },
        data: {
          status: "failed",
          error: formatErrorMessage(error),
        },
      })
      .catch(() => undefined);
  }
}

/** Appends real-time transcript segments to the active session snippet (or creates a new one). */
export async function upsertOmiTranscriptSnippet(input: {
  userId: string;
  sessionId: string | null;
  transcript: string;
  durationSeconds: number | null;
  recordedAt?: Date;
}) {
  const now = input.recordedAt ?? new Date();

  if (input.sessionId) {
    const existing = await prisma.omiSnippet.findFirst({
      where: {
        userId: input.userId,
        sessionId: input.sessionId,
        source: "transcript_webhook",
      },
      orderBy: { recordedAt: "desc" },
    });

    if (existing) {
      const mergedTranscript = mergeOmiTranscript(
        existing.transcript,
        input.transcript,
      );
      const nextDuration =
        input.durationSeconds !== null
          ? Math.max(existing.durationSeconds ?? 0, input.durationSeconds)
          : existing.durationSeconds;

      return await prisma.omiSnippet.update({
        where: { id: existing.id },
        data: {
          transcript: mergedTranscript,
          durationSeconds: nextDuration,
          status: "transcribed",
          error: null,
        },
      });
    }
  }

  return await prisma.omiSnippet.create({
    data: {
      userId: input.userId,
      sessionId: input.sessionId,
      source: "transcript_webhook",
      recordedAt: now,
      durationSeconds: input.durationSeconds,
      transcript: input.transcript,
      status: "transcribed",
    },
  });
}

/** Upserts a completed Omi memory / conversation by `(userId, externalId)`. */
export async function upsertOmiMemorySnippet(input: {
  userId: string;
  memory: ParsedOmiMemory;
  source: "memory_webhook" | "api_sync";
}) {
  const { memory } = input;
  const existing = await prisma.omiSnippet.findUnique({
    where: {
      userId_externalId: {
        userId: input.userId,
        externalId: memory.externalId,
      },
    },
  });

  if (existing) {
    const transcriptChanged =
      memory.transcript.length > existing.transcript.length;
    if (!transcriptChanged && existing.status === "summarized") {
      return { snippet: existing, needsSummary: false, created: false };
    }

    const updated = await prisma.omiSnippet.update({
      where: { id: existing.id },
      data: {
        transcript: transcriptChanged ? memory.transcript : existing.transcript,
        durationSeconds: memory.durationSeconds ?? existing.durationSeconds,
        title: existing.title ?? memory.title,
        summary: existing.summary ?? memory.overview,
        category: existing.category ?? memory.category,
        actionItems:
          asStringArray(existing.actionItems).length > 0
            ? asStringArray(existing.actionItems)
            : memory.actionItems,
        status:
          transcriptChanged || existing.status !== "summarized"
            ? "transcribed"
            : existing.status,
      },
    });
    return {
      snippet: updated,
      needsSummary: transcriptChanged || updated.status !== "summarized",
      created: false,
    };
  }

  const created = await prisma.omiSnippet.create({
    data: {
      userId: input.userId,
      externalId: memory.externalId,
      source: input.source,
      recordedAt: memory.recordedAt,
      durationSeconds: memory.durationSeconds,
      transcript: memory.transcript,
      title: memory.title,
      summary: memory.overview,
      actionItems: memory.actionItems,
      category: memory.category,
      status: "transcribed",
    },
  });

  return { snippet: created, needsSummary: true, created: true };
}

/** Summarizes a snippet via GPT-6 Luna and refreshes that day's OmiDailySummary. */
export async function summarizeSnippetAndRefreshDay(input: {
  snippetId: string;
  userId: string;
  transcript: string;
  recordedAt: Date;
  existingTitle?: string | null;
  baseCostUsd?: number;
  refreshDailySummary?: boolean;
}): Promise<{ summarized: boolean; localDate: string }> {
  const localDate = toOmiLocalDate(input.recordedAt, OMI_DEFAULT_TIMEZONE);
  const trimmed = input.transcript.trim();

  if (trimmed.length < OMI_MIN_TRANSCRIPT_FOR_SUMMARY) {
    return { summarized: false, localDate };
  }

  try {
    const result = await summarizeOmiSnippet({
      transcript: trimmed,
      recordedAt: input.recordedAt,
      existingTitle: input.existingTitle,
    });

    const totalCostUsd = Number(
      ((input.baseCostUsd ?? 0) + result.costUsd).toFixed(6),
    );

    await prisma.omiSnippet.update({
      where: { id: input.snippetId },
      data: {
        title: result.title,
        summary: result.summary,
        keyPoints: result.keyPoints,
        actionItems: result.actionItems,
        category: result.category,
        status: "summarized",
        error: null,
        costUsd: totalCostUsd,
      },
    });

    if (input.refreshDailySummary !== false) {
      await generateOmiDailySummary(input.userId, localDate);
    }

    return { summarized: true, localDate };
  } catch (error) {
    recordCoreError(
      {
        operation: "omi.summarize_snippet",
        snippetId: input.snippetId,
        userId: input.userId,
      },
      {
        message: "Failed to summarize Omi snippet",
        why: formatErrorMessage(error),
      },
    );
    await prisma.omiSnippet
      .update({
        where: { id: input.snippetId },
        data: {
          status: "failed",
          error: formatErrorMessage(error),
        },
      })
      .catch(() => undefined);
    return { summarized: false, localDate };
  }
}

/** Generates (or refreshes) the "Summary of the day" for a given YYYY-MM-DD local date. */
export async function generateOmiDailySummary(userId: string, date: string) {
  if (!isValidOmiDate(date)) {
    throw badRequest("Invalid date. Expected YYYY-MM-DD.");
  }

  // Broad 48-hour UTC window around the local calendar date, then exact Europe/Berlin filter.
  const targetMidnightUtc = new Date(`${date}T00:00:00.000Z`);
  const windowStart = new Date(
    targetMidnightUtc.getTime() - 24 * 60 * 60 * 1000,
  );
  const windowEnd = new Date(targetMidnightUtc.getTime() + 48 * 60 * 60 * 1000);

  const candidateSnippets = await prisma.omiSnippet.findMany({
    where: {
      userId,
      recordedAt: {
        gte: windowStart,
        lte: windowEnd,
      },
    },
    orderBy: [{ recordedAt: "asc" }, { id: "asc" }],
  });

  const daySnippets = candidateSnippets.filter(
    (snippet) =>
      toOmiLocalDate(snippet.recordedAt, OMI_DEFAULT_TIMEZONE) === date &&
      (snippet.transcript.trim().length > 0 ||
        (snippet.summary?.trim().length ?? 0) > 0),
  );

  if (daySnippets.length === 0) {
    return null;
  }

  const aiResult = await summarizeOmiDay({
    date,
    snippets: daySnippets.map((snippet) => ({
      recordedAt: snippet.recordedAt,
      title: snippet.title,
      summary: snippet.summary,
      transcript: snippet.transcript,
      keyPoints: asStringArray(snippet.keyPoints),
      actionItems: asStringArray(snippet.actionItems),
    })),
  });

  const lastSnippetAt = daySnippets.at(-1)?.recordedAt ?? null;

  const saved = await prisma.omiDailySummary.upsert({
    where: {
      userId_date: {
        userId,
        date,
      },
    },
    create: {
      userId,
      date,
      headline: aiResult.headline,
      summary: aiResult.summary,
      highlights: aiResult.highlights,
      actionItems: aiResult.actionItems,
      snippetCount: daySnippets.length,
      lastSnippetAt,
      costUsd: aiResult.costUsd,
    },
    update: {
      headline: aiResult.headline,
      summary: aiResult.summary,
      highlights: aiResult.highlights,
      actionItems: aiResult.actionItems,
      snippetCount: daySnippets.length,
      lastSnippetAt,
      costUsd: aiResult.costUsd,
    },
  });

  return mapDailySummaryDto(saved);
}

/** Pulls recent conversations from the Omi Developer API, summarizes new ones, and refreshes affected days. */
export async function syncOmiConversations(userId: string) {
  const env = getEnv();
  const apiKey = env.OMI_API_KEY;
  const now = new Date();

  if (!apiKey) {
    throw serviceUnavailable("OMI_API_KEY is not configured");
  }

  let response: Response;
  try {
    response = await fetch(OMI_DEV_API_CONVERSATIONS_URL, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(OMI_API_TIMEOUT_MS),
    });
  } catch (error) {
    const message = formatErrorMessage(error);
    recordCoreWarning(
      { operation: "omi.sync_conversations", userId },
      {
        message: "Failed to reach Omi Developer API",
        why: message,
      },
    );
    await recordOmiSyncTimestamp(userId, now);
    return {
      fetched: 0,
      imported: 0,
      summarized: 0,
      refreshedDates: [],
      lastSyncedAt: now,
      warning: `Could not reach Omi API: ${message}`,
    };
  }

  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 200);
    recordCoreWarning(
      {
        operation: "omi.sync_conversations",
        userId,
        status: response.status,
      },
      {
        message: "Omi Developer API returned non-OK status",
        why: detail || `HTTP ${response.status}`,
      },
    );
    await recordOmiSyncTimestamp(userId, now);
    return {
      fetched: 0,
      imported: 0,
      summarized: 0,
      refreshedDates: [],
      lastSyncedAt: now,
      warning: `Omi API returned HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
    };
  }

  let jsonBody: unknown;
  try {
    jsonBody = await response.json();
  } catch {
    await recordOmiSyncTimestamp(userId, now);
    return {
      fetched: 0,
      imported: 0,
      summarized: 0,
      refreshedDates: [],
      lastSyncedAt: now,
      warning: "Omi API returned a non-JSON response",
    };
  }

  const memories = parseOmiDevConversationsResponse(jsonBody, now);
  let imported = 0;
  let summarized = 0;
  const affectedDates = new Set<string>();

  for (const memory of memories) {
    const { snippet, needsSummary, created } = await upsertOmiMemorySnippet({
      userId,
      memory,
      source: "api_sync",
    });
    if (created) {
      imported += 1;
    }
    if (needsSummary) {
      const outcome = await summarizeSnippetAndRefreshDay({
        snippetId: snippet.id,
        userId,
        transcript: snippet.transcript,
        recordedAt: snippet.recordedAt,
        existingTitle: snippet.title,
        baseCostUsd: snippet.costUsd ?? 0,
        refreshDailySummary: false,
      });
      if (outcome.summarized) {
        summarized += 1;
        affectedDates.add(outcome.localDate);
      }
    }
  }

  const refreshedDates: string[] = [];
  for (const date of affectedDates) {
    try {
      const daily = await generateOmiDailySummary(userId, date);
      if (daily) {
        refreshedDates.push(date);
      }
    } catch (error) {
      recordCoreWarning(
        { operation: "omi.sync_daily_summary", userId, date },
        {
          message: "Failed to refresh Omi daily summary during sync",
          why: formatErrorMessage(error),
        },
      );
    }
  }

  await recordOmiSyncTimestamp(userId, now);

  return {
    fetched: memories.length,
    imported,
    summarized,
    refreshedDates: refreshedDates.sort().reverse(),
    lastSyncedAt: now,
    warning: null,
  };
}

async function recordOmiSyncTimestamp(userId: string, now: Date) {
  await prisma.syncMetadata.upsert({
    where: { key: syncMetadataKey(userId) },
    create: {
      key: syncMetadataKey(userId),
      lastSyncedAt: now,
    },
    update: {
      lastSyncedAt: now,
    },
  });
}

function mapSnippetDto(snippet: {
  id: string;
  externalId: string | null;
  sessionId: string | null;
  source: string;
  recordedAt: Date;
  durationSeconds: number | null;
  audioBlobUrl: string | null;
  transcript: string;
  title: string | null;
  summary: string | null;
  keyPoints: unknown;
  actionItems: unknown;
  category: string | null;
  status: string;
  error: string | null;
  costUsd: number | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: snippet.id,
    externalId: snippet.externalId,
    sessionId: snippet.sessionId,
    source: asSnippetSource(snippet.source),
    recordedAt: snippet.recordedAt,
    durationSeconds: snippet.durationSeconds,
    audioBlobUrl: snippet.audioBlobUrl,
    transcript: snippet.transcript,
    title: snippet.title,
    summary: snippet.summary,
    keyPoints: asStringArray(snippet.keyPoints),
    actionItems: asStringArray(snippet.actionItems),
    category: snippet.category,
    status: asSnippetStatus(snippet.status),
    error: snippet.error,
    costUsd: snippet.costUsd,
    createdAt: snippet.createdAt,
    updatedAt: snippet.updatedAt,
  };
}

function mapDailySummaryDto(summary: {
  id: string;
  date: string;
  headline: string;
  summary: string;
  highlights: unknown;
  actionItems: unknown;
  snippetCount: number;
  lastSnippetAt: Date | null;
  costUsd: number;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: summary.id,
    date: summary.date,
    headline: summary.headline,
    summary: summary.summary,
    highlights: asStringArray(summary.highlights),
    actionItems: asStringArray(summary.actionItems),
    snippetCount: summary.snippetCount,
    lastSnippetAt: summary.lastSnippetAt,
    costUsd: summary.costUsd,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
  };
}

/** Pure read returning the selected date's daily summary, snippets, available days, and stats. */
export async function getOmiOverview(userId: string, dateParam?: string) {
  const env = getEnv();
  const today = toOmiLocalDate(new Date(), OMI_DEFAULT_TIMEZONE);
  const selectedDate = dateParam ?? today;

  if (!isValidOmiDate(selectedDate)) {
    throw badRequest("Invalid date query parameter. Expected YYYY-MM-DD.");
  }

  const [allSnippets, dailySummaries, syncMeta] = await Promise.all([
    prisma.omiSnippet.findMany({
      where: { userId },
      orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
      take: OMI_MAX_OVERVIEW_SNIPPETS,
    }),
    prisma.omiDailySummary.findMany({
      where: { userId },
      orderBy: [{ date: "desc" }],
      take: OMI_MAX_DAYS_LISTED,
    }),
    prisma.syncMetadata.findUnique({
      where: { key: syncMetadataKey(userId) },
      select: { lastSyncedAt: true },
    }),
  ]);

  const summaryByDate = new Map(
    dailySummaries.map((summary) => [summary.date, summary]),
  );

  const dayCounts = new Map<string, number>();
  dayCounts.set(today, 0);
  if (selectedDate !== today) {
    dayCounts.set(selectedDate, 0);
  }

  let totalCostUsd = 0;
  for (const snippet of allSnippets) {
    const localDate = toOmiLocalDate(snippet.recordedAt, OMI_DEFAULT_TIMEZONE);
    dayCounts.set(localDate, (dayCounts.get(localDate) ?? 0) + 1);
    totalCostUsd += snippet.costUsd ?? 0;
  }
  for (const summary of dailySummaries) {
    if (!dayCounts.has(summary.date)) {
      dayCounts.set(summary.date, summary.snippetCount);
    }
    totalCostUsd += summary.costUsd;
  }

  const days = [...dayCounts.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .slice(0, OMI_MAX_DAYS_LISTED)
    .map(([date, snippetCount]) => ({
      date,
      snippetCount,
      headline: summaryByDate.get(date)?.headline ?? null,
    }));

  const daySnippets = allSnippets
    .filter(
      (snippet) =>
        toOmiLocalDate(snippet.recordedAt, OMI_DEFAULT_TIMEZONE) ===
        selectedDate,
    )
    .map(mapSnippetDto);

  const selectedDailySummary = summaryByDate.get(selectedDate) ?? null;

  const dayDurationSeconds = daySnippets.reduce(
    (sum, snippet) => sum + (snippet.durationSeconds ?? 0),
    0,
  );
  const dayCostUsd = Number(
    (
      daySnippets.reduce((sum, snippet) => sum + (snippet.costUsd ?? 0), 0) +
      (selectedDailySummary?.costUsd ?? 0)
    ).toFixed(6),
  );

  return {
    enabled: true as const,
    webhookPath: OMI_WEBHOOK_PATH,
    timezone: OMI_DEFAULT_TIMEZONE,
    apiSyncConfigured: Boolean(env.OMI_API_KEY),
    webhookConfigured: Boolean(env.OMI_WEBHOOK_SECRET),
    selectedDate,
    days,
    dailySummary: selectedDailySummary
      ? mapDailySummaryDto(selectedDailySummary)
      : null,
    snippets: daySnippets,
    stats: {
      totalSnippets: allSnippets.length,
      daySnippets: daySnippets.length,
      dayDurationSeconds,
      dayCostUsd,
      totalCostUsd: Number(totalCostUsd.toFixed(6)),
    },
    lastSyncedAt: syncMeta?.lastSyncedAt ?? null,
  };
}
