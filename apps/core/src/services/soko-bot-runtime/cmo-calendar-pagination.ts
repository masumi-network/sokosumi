import { createHash } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { z } from "zod";
import { TOOL_RESULT_MAX_BYTES } from "@/lib/soko-bot/persisted-value";
import { SokoBotRuntimeValidationError } from "../soko-bot-runtime.service";

/** What one read hands back at most; the rest is counted, never cut silently. */
export const CMO_READ_CAP_BYTES = 24 * 1_024;
/**
 * Whole-response UTF-8 byte cap for `read_calendar`. Kept strictly under both
 * `CMO_READ_CAP_BYTES` (24 KiB) and `TOOL_RESULT_MAX_BYTES` (16 KiB) so the
 * full page, `remainingIds`, and `nextOffset` persist intact and survive
 * completed-call replays without falling back to a truncated preview.
 */
export const CMO_CALENDAR_RESPONSE_CAP_BYTES = Math.min(
  CMO_READ_CAP_BYTES,
  TOOL_RESULT_MAX_BYTES - 884,
);
/** Max encoded cursor length (comfortably under schema max 6,144). */
const CALENDAR_CURSOR_MAX_CHARS = 5_800;
/** Max `[start, count]` index ranges permitted in an exact-ID cursor. */
const CALENDAR_CURSOR_MAX_RANGES = 2_048;
/** Switch to raw-deflate `v2.` encoding once plain `v1.` would exceed this length. */
const CALENDAR_CURSOR_COMPRESS_THRESHOLD = 1_500;
/** Hard cap on inflated `v2.` cursor JSON bytes (guards against zip bombs). */
const CALENDAR_CURSOR_MAX_DECOMPRESSED_BYTES = 65_536;
const CALENDAR_CURSOR_PREFIX = "v1.";
const CALENDAR_CURSOR_V2_PREFIX = "v2.";

const rangeCursorPayloadSchema = z
  .object({
    v: z.literal(1),
    versionId: z.string().uuid(),
    approvedAtMs: z.number().int().nullable(),
    idsDigest: z.string().min(16).max(64),
    afterId: z.string().min(1).max(64),
    afterOccurrence: z.number().int().nonnegative().default(0),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    network: z.string().trim().min(1).max(40).optional(),
    pillar: z.string().trim().min(1).max(80).optional(),
    status: z.string().trim().min(1).max(40).optional(),
    fields: z.array(z.string().trim().min(1).max(40)).min(1).max(20).optional(),
  })
  .strict();

const calendarIndexRangeSchema = z.tuple([
  z.number().int().nonnegative(),
  z.number().int().positive(),
]);

const calendarIndexRangesSchema = z
  .array(calendarIndexRangeSchema)
  .min(1)
  .max(CALENDAR_CURSOR_MAX_RANGES);

const chunkCursorPayloadSchema = z
  .object({
    v: z.literal(1),
    kind: z.literal("chunk"),
    versionId: z.string().uuid(),
    approvedAtMs: z.number().int().nullable(),
    idsDigest: z.string().min(16).max(64),
    targetId: z.string().min(1).max(64),
    targetOccurrence: z.number().int().nonnegative(),
    targetDigest: z.string().min(16).max(64),
    offset: z.number().int().nonnegative(),
    ranges: calendarIndexRangesSchema.optional(),
    from: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    to: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    network: z.string().trim().min(1).max(40).optional(),
    pillar: z.string().trim().min(1).max(80).optional(),
    status: z.string().trim().min(1).max(40).optional(),
    fields: z.array(z.string().trim().min(1).max(40)).min(1).max(20).optional(),
  })
  .strict()
  .refine(
    (payload) => (payload.from === undefined) === (payload.to === undefined),
    "from and to must be paired",
  )
  .refine(
    (payload) => !(payload.ranges !== undefined && payload.from !== undefined),
    "ranges and from/to are mutually exclusive",
  );

const idsCursorPayloadSchema = z
  .object({
    v: z.literal(1),
    kind: z.literal("ids"),
    versionId: z.string().uuid(),
    approvedAtMs: z.number().int().nullable(),
    idsDigest: z.string().min(16).max(64),
    ranges: calendarIndexRangesSchema,
    network: z.string().trim().min(1).max(40).optional(),
    pillar: z.string().trim().min(1).max(80).optional(),
    status: z.string().trim().min(1).max(40).optional(),
    fields: z.array(z.string().trim().min(1).max(40)).min(1).max(20).optional(),
  })
  .strict();

const calendarCursorPayloadSchema = z.union([
  rangeCursorPayloadSchema,
  chunkCursorPayloadSchema,
  idsCursorPayloadSchema,
]);

type CalendarCursorPayload = z.infer<typeof calendarCursorPayloadSchema>;

export function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function compressIndexRanges(
  indices: readonly number[],
): [number, number][] {
  const ranges: [number, number][] = [];
  for (const idx of indices) {
    const last = ranges[ranges.length - 1];
    if (last && last[0] + last[1] === idx) {
      last[1] += 1;
    } else {
      ranges.push([idx, 1]);
    }
  }
  return ranges;
}

export function expandIndexRanges(
  ranges: readonly (readonly [number, number])[],
  calendarLength: number,
): number[] {
  const expanded: number[] = [];
  const seen = new Set<number>();
  for (const [start, count] of ranges) {
    if (start + count > calendarLength) {
      throw new SokoBotRuntimeValidationError(
        "Invalid read_calendar cursor: pass the nextCursor returned by a previous cursor read.",
      );
    }
    for (let i = 0; i < count; i += 1) {
      const idx = start + i;
      if (seen.has(idx) || expanded.length >= calendarLength) {
        throw new SokoBotRuntimeValidationError(
          "Invalid read_calendar cursor: pass the nextCursor returned by a previous cursor read.",
        );
      }
      seen.add(idx);
      expanded.push(idx);
    }
  }
  return expanded;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value
      .map((item) => (item === undefined ? "null" : canonicalJson(item)))
      .join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, val]) => val !== undefined)
    .sort(([left], [right]) => compareCodeUnits(left, right));
  return `{${entries
    .map(([key, val]) => `${JSON.stringify(key)}:${canonicalJson(val)}`)
    .join(",")}}`;
}

export function contentDigest(raw: string): string {
  return createHash("sha256").update(raw).digest("base64url").slice(0, 16);
}

/**
 * Compact digest of the sorted calendar entry IDs: unique-ID entries hash their
 * `id` (plus `socialPostId` when distinct from `id`, staying 100% invariant to
 * live SocialPost reschedules, caption, status, and media edits while catching
 * pending relinks and materialization), while duplicate-ID entries include each
 * occurrence's canonical content fingerprint so relative reorders or edits
 * among same-ID pieces fail closed alongside approval / replacement flips.
 */
export function calendarIdsDigest(
  entries: readonly { id: string; socialPostId?: string }[],
): string {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
  }
  const tokens = entries.map((entry) =>
    (counts.get(entry.id) ?? 0) > 1
      ? ["dup", entry.id, contentDigest(canonicalJson(entry))]
      : entry.socialPostId && entry.socialPostId !== entry.id
        ? [entry.id, entry.socialPostId]
        : entry.id,
  );
  return createHash("sha256")
    .update(JSON.stringify(tokens))
    .digest("base64url")
    .slice(0, 22);
}

export function formatCalendarCursor(
  payload: CalendarCursorPayload,
): string | null {
  if (!calendarCursorPayloadSchema.safeParse(payload).success) {
    return null;
  }
  const jsonBuf = Buffer.from(JSON.stringify(payload), "utf8");
  if (jsonBuf.byteLength > CALENDAR_CURSOR_MAX_DECOMPRESSED_BYTES) {
    return null;
  }
  const v1 = `${CALENDAR_CURSOR_PREFIX}${jsonBuf.toString("base64url")}`;
  let token = v1;
  if (v1.length > CALENDAR_CURSOR_COMPRESS_THRESHOLD) {
    const v2 = `${CALENDAR_CURSOR_V2_PREFIX}${deflateRawSync(jsonBuf).toString("base64url")}`;
    if (v2.length < v1.length) {
      token = v2;
    }
  }
  return token.length <= CALENDAR_CURSOR_MAX_CHARS ? token : null;
}

export function parseCalendarCursor(raw: string): CalendarCursorPayload {
  const invalidCursorError = () =>
    new SokoBotRuntimeValidationError(
      "Invalid read_calendar cursor: pass the nextCursor returned by a previous cursor read.",
    );
  const isV1 = raw.startsWith(CALENDAR_CURSOR_PREFIX);
  const isV2 = raw.startsWith(CALENDAR_CURSOR_V2_PREFIX);
  if (!isV1 && !isV2) {
    throw invalidCursorError();
  }
  const encoded = raw.slice(
    isV2 ? CALENDAR_CURSOR_V2_PREFIX.length : CALENDAR_CURSOR_PREFIX.length,
  );
  if (!encoded || !/^[A-Za-z0-9_-]+$/.test(encoded)) {
    throw invalidCursorError();
  }
  let parsedJson: unknown;
  try {
    const rawBytes = Buffer.from(encoded, "base64url");
    const jsonText = isV2
      ? inflateRawSync(rawBytes, {
          maxOutputLength: CALENDAR_CURSOR_MAX_DECOMPRESSED_BYTES,
        }).toString("utf8")
      : rawBytes.toString("utf8");
    parsedJson = JSON.parse(jsonText);
  } catch {
    throw invalidCursorError();
  }
  const result = calendarCursorPayloadSchema.safeParse(parsedJson);
  if (!result.success) {
    throw invalidCursorError();
  }
  return result.data;
}

export function bytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
}

/**
 * Packs whole IDs in order (never slicing an ID mid-string) so the JSON array
 * fits within `maxBytes` UTF-8 bytes.
 */
export function packWholeIdsWithinBytes(
  ids: readonly string[],
  maxBytes: number,
): { kept: string[]; omitted: number } {
  const kept: string[] = [];
  let used = 2;
  for (const id of ids) {
    const itemBytes =
      Buffer.byteLength(JSON.stringify(id), "utf8") + (kept.length > 0 ? 1 : 0);
    if (used + itemBytes > maxBytes) break;
    kept.push(id);
    used += itemBytes;
  }
  return { kept, omitted: ids.length - kept.length };
}

/**
 * Slices a contiguous chunk of `raw` starting at `start` whose JSON-encoded
 * form fits within `maxEncodedBytes`, never splitting a UTF-16 surrogate pair
 * so concatenating successive chunks reproduces `raw` verbatim.
 */
export function sliceJsonChunkWithinBytes(
  raw: string,
  start: number,
  maxEncodedBytes: number,
): string {
  if (start >= raw.length) return "";
  let low = start;
  let high = raw.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (
      Buffer.byteLength(JSON.stringify(raw.slice(start, mid)), "utf8") <=
      maxEncodedBytes
    ) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  if (
    low > start &&
    low < raw.length &&
    raw.charCodeAt(low - 1) >= 0xd800 &&
    raw.charCodeAt(low - 1) <= 0xdbff &&
    raw.charCodeAt(low) >= 0xdc00 &&
    raw.charCodeAt(low) <= 0xdfff
  ) {
    low -= 1;
  }
  return raw.slice(start, low);
}
