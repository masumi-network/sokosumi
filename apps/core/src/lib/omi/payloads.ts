export const OMI_DEFAULT_TIMEZONE = "Europe/Berlin";

export const OMI_SNIPPET_SOURCES = [
  "audio_webhook",
  "transcript_webhook",
  "memory_webhook",
  "api_sync",
] as const;

export type OmiSnippetSource = (typeof OMI_SNIPPET_SOURCES)[number];

export const OMI_SNIPPET_STATUSES = [
  "pending",
  "transcribed",
  "summarized",
  "failed",
] as const;

export type OmiSnippetStatus = (typeof OMI_SNIPPET_STATUSES)[number];

export interface OmiTranscriptSegment {
  text: string;
  speaker: string | null;
  isUser: boolean;
  start: number | null;
  end: number | null;
}

export interface ParsedOmiMemory {
  externalId: string;
  recordedAt: Date;
  durationSeconds: number | null;
  transcript: string;
  title: string | null;
  overview: string | null;
  actionItems: string[];
  category: string | null;
}

export type ParsedOmiWebhookJson =
  | {
      kind: "memory";
      memory: ParsedOmiMemory;
    }
  | {
      kind: "transcript";
      segments: OmiTranscriptSegment[];
      transcript: string;
      durationSeconds: number | null;
    }
  | {
      kind: "unknown";
    };

const LOCAL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Formats a Date as YYYY-MM-DD in the configured Omi timezone (default Europe/Berlin). */
export function toOmiLocalDate(
  date: Date,
  timeZone = OMI_DEFAULT_TIMEZONE,
): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/** Validates a YYYY-MM-DD local calendar date string. */
export function isValidOmiDate(value: string): boolean {
  if (!LOCAL_DATE_PATTERN.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asTrimmedString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function parseDateValue(value: unknown): Date | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value * 1000;
    const parsed = new Date(ms);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return null;
}

function parseSegment(raw: unknown): OmiTranscriptSegment | null {
  const record = asRecord(raw);
  if (!record) return null;
  const text = asTrimmedString(record.text);
  if (!text) return null;

  const isUser = record.is_user === true || record.isUser === true;
  const speakerRaw =
    asTrimmedString(record.speaker) ??
    (typeof record.speaker_id === "number"
      ? `Speaker ${record.speaker_id}`
      : typeof record.speakerId === "number"
        ? `Speaker ${record.speakerId}`
        : null);

  return {
    text,
    speaker: speakerRaw,
    isUser,
    start: asFiniteNumber(record.start),
    end: asFiniteNumber(record.end),
  };
}

export function parseOmiSegments(raw: unknown): OmiTranscriptSegment[] {
  if (!Array.isArray(raw)) return [];
  const segments: OmiTranscriptSegment[] = [];
  for (const entry of raw) {
    const parsed = parseSegment(entry);
    if (parsed) {
      segments.push(parsed);
    }
  }
  return segments;
}

/** Formats transcript segments into readable speaker-attributed lines. */
export function formatOmiSegments(
  segments: readonly OmiTranscriptSegment[],
): string {
  const lines: { label: string | null; parts: string[] }[] = [];

  for (const segment of segments) {
    const label = segment.isUser ? "You" : segment.speaker;
    const previous = lines.at(-1);
    if (previous && previous.label === label) {
      previous.parts.push(segment.text);
    } else {
      lines.push({ label, parts: [segment.text] });
    }
  }

  return lines
    .map((line) =>
      line.label
        ? `${line.label}: ${line.parts.join(" ")}`
        : line.parts.join(" "),
    )
    .join("\n")
    .trim();
}

export function estimateSegmentsDurationSeconds(
  segments: readonly OmiTranscriptSegment[],
): number | null {
  let minStart: number | null = null;
  let maxEnd: number | null = null;
  for (const segment of segments) {
    if (segment.start !== null) {
      minStart =
        minStart === null ? segment.start : Math.min(minStart, segment.start);
    }
    if (segment.end !== null) {
      maxEnd = maxEnd === null ? segment.end : Math.max(maxEnd, segment.end);
    }
  }
  if (minStart !== null && maxEnd !== null && maxEnd > minStart) {
    return Math.max(1, Math.round(maxEnd - minStart));
  }
  return null;
}

/** Appends a real-time transcript chunk while avoiding exact duplicate lines. */
export function mergeOmiTranscript(existing: string, incoming: string): string {
  const base = existing.trim();
  const next = incoming.trim();
  if (!base) return next;
  if (!next) return base;
  if (base.endsWith(next)) return base;
  if (next.startsWith(base)) return next;
  return `${base}\n${next}`;
}

function extractActionItemStrings(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const items: string[] = [];
  for (const entry of raw) {
    if (typeof entry === "string") {
      const trimmed = entry.trim();
      if (trimmed) items.push(trimmed);
      continue;
    }
    const record = asRecord(entry);
    if (!record) continue;
    const description =
      asTrimmedString(record.description) ??
      asTrimmedString(record.title) ??
      asTrimmedString(record.text);
    if (description) {
      items.push(description);
    }
  }
  return items;
}

export function parseOmiMemoryRecord(
  raw: unknown,
  fallbackNow = new Date(),
): ParsedOmiMemory | null {
  const record = asRecord(raw);
  if (!record) return null;

  const structured = asRecord(record.structured);
  const rawSegments =
    record.transcript_segments ?? record.transcriptSegments ?? [];
  const segments = parseOmiSegments(rawSegments);
  const transcriptFromSegments = formatOmiSegments(segments);
  const directTranscript = asTrimmedString(record.transcript);
  const overview = asTrimmedString(structured?.overview);
  const title = asTrimmedString(structured?.title);
  const category = asTrimmedString(structured?.category);
  const actionItems = extractActionItemStrings(structured?.action_items);

  const hasMemoryShape =
    Boolean(structured) ||
    Array.isArray(record.transcript_segments) ||
    Array.isArray(record.transcriptSegments) ||
    typeof record.created_at === "string" ||
    typeof record.started_at === "string";

  if (!hasMemoryShape) {
    return null;
  }

  const transcript =
    transcriptFromSegments || directTranscript || overview || title || "";
  if (!transcript) {
    return null;
  }

  const startedAt = parseDateValue(record.started_at);
  const finishedAt = parseDateValue(record.finished_at);
  const createdAt = parseDateValue(record.created_at);
  const recordedAt = startedAt ?? createdAt ?? finishedAt ?? fallbackNow;

  let durationSeconds = estimateSegmentsDurationSeconds(segments);
  if (
    durationSeconds === null &&
    startedAt &&
    finishedAt &&
    finishedAt.getTime() > startedAt.getTime()
  ) {
    durationSeconds = Math.max(
      1,
      Math.round((finishedAt.getTime() - startedAt.getTime()) / 1000),
    );
  }

  const externalId =
    asTrimmedString(record.id) ??
    `omi-${recordedAt.toISOString()}-${transcript.slice(0, 24)}`;

  return {
    externalId,
    recordedAt,
    durationSeconds,
    transcript,
    title,
    overview,
    actionItems,
    category,
  };
}

/**
 * Classifies an inbound JSON webhook payload from Omi Developer Mode as either:
 * 1. Real-time transcript segments (`[{ text, speaker, ... }]` or `{ segments: [...] }`)
 * 2. Completed memory / conversation (`{ id, structured, transcript_segments, ... }`)
 */
export function parseOmiWebhookJson(
  body: unknown,
  now = new Date(),
): ParsedOmiWebhookJson {
  if (Array.isArray(body)) {
    const segments = parseOmiSegments(body);
    if (segments.length === 0) {
      return { kind: "unknown" };
    }
    return {
      kind: "transcript",
      segments,
      transcript: formatOmiSegments(segments),
      durationSeconds: estimateSegmentsDurationSeconds(segments),
    };
  }

  const record = asRecord(body);
  if (!record) {
    return { kind: "unknown" };
  }

  // Real-time transcript object wrapper `{ segments: [...] }` without completed memory fields.
  if (
    Array.isArray(record.segments) &&
    !record.structured &&
    !Array.isArray(record.transcript_segments)
  ) {
    const segments = parseOmiSegments(record.segments);
    if (segments.length > 0) {
      return {
        kind: "transcript",
        segments,
        transcript: formatOmiSegments(segments),
        durationSeconds: estimateSegmentsDurationSeconds(segments),
      };
    }
  }

  const memory = parseOmiMemoryRecord(record, now);
  if (memory) {
    return { kind: "memory", memory };
  }

  return { kind: "unknown" };
}

/** Extracts normalized conversation entries from the Omi Developer API response. */
export function parseOmiDevConversationsResponse(
  body: unknown,
  now = new Date(),
): ParsedOmiMemory[] {
  const list = Array.isArray(body)
    ? body
    : (() => {
        const record = asRecord(body);
        if (!record) return [];
        if (Array.isArray(record.conversations)) return record.conversations;
        if (Array.isArray(record.memories)) return record.memories;
        if (Array.isArray(record.data)) return record.data;
        return [];
      })();

  const memories: ParsedOmiMemory[] = [];
  for (const item of list) {
    const parsed = parseOmiMemoryRecord(item, now);
    if (parsed) {
      memories.push(parsed);
    }
  }
  return memories;
}
