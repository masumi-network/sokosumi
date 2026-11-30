import { createHash } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import {
  cmoReadsOnDemand,
  getSokoBotVersion,
  type MarketingStrategyPlan,
  SOKO_BOT_TOOL_INPUT_SCHEMAS,
} from "@sokosumi/soko-bot";
import { z } from "zod";
import prisma from "@/lib/db/prisma";
import { TOOL_RESULT_MAX_BYTES } from "@/lib/soko-bot/persisted-value";
import { parseBrandBrain } from "@/services/brand-brain.service";
import { findCusoForBot } from "@/services/cmo-cuso.service";
import { listCmoReports } from "@/services/cmo-reports.service";
import {
  cmoStrategyVersionForProject,
  cmoTurnExecutesPlan,
  cmoWorkingStrategy,
} from "@/services/cmo-strategy.service";
import { recentCompetitorMoves } from "@/services/competitor-feed.service";
import { readMarketingPlan } from "@/services/marketing-strategy.service";
import {
  type AuthorizedSokoBotRuntime,
  type ExecuteSokoBotToolInput,
  SokoBotRuntimeAuthorizationError,
  SokoBotRuntimeValidationError,
} from "../soko-bot-runtime.service";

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
/** Per-field UTF-8 byte cap for echoed `ids` / `remainingIds` lists. */
const CALENDAR_ID_LIST_MAX_BYTES = 3_600;
/** Match `cmoReadCalendarInputSchema.ids` max item count. */
const CALENDAR_MAX_IDS = 40;
/** Max encoded cursor length (comfortably under schema max 6,144). */
const CALENDAR_CURSOR_MAX_CHARS = 5_800;
/** Max `[start, count]` index ranges permitted in an exact-ID cursor. */
const CALENDAR_CURSOR_MAX_RANGES = 2_048;
/** Switch to raw-deflate `v2.` encoding once plain `v1.` would exceed this length. */
const CALENDAR_CURSOR_COMPRESS_THRESHOLD = 1_500;
/** Hard cap on inflated `v2.` cursor JSON bytes (guards against zip bombs). */
const CALENDAR_CURSOR_MAX_DECOMPRESSED_BYTES = 65_536;
/** Minimum UTF-8 chunk budget guaranteed on chunked responses so every chunk advances. */
const CALENDAR_MIN_CHUNK_BYTES = 1_024;
/** Keep `pieces` below `sanitizePersistedValue`'s 100-item collection limit. */
const CALENDAR_MAX_PIECES_PER_PAGE = 95;
/** Days a calendar read may span. */
const MAX_CALENDAR_DAYS = 31;
const DAY_MS = 86_400_000;
const REPORTS_LISTED = 30;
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

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compressIndexRanges(indices: readonly number[]): [number, number][] {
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

function expandIndexRanges(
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

function contentDigest(raw: string): string {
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
function calendarIdsDigest(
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

function normalizeCalendarFields(
  fields: readonly string[] | undefined,
): string[] | undefined {
  if (!fields || fields.length === 0) return undefined;
  return [...new Set(fields)];
}

function formatCalendarCursor(payload: CalendarCursorPayload): string | null {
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

function parseCalendarCursor(raw: string): CalendarCursorPayload {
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

function bytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
}

/** Items while they fit the cap, with how many more matched. */
export function capped<T>(
  items: readonly T[],
  cap: number = CMO_READ_CAP_BYTES,
): { items: T[]; more: number } {
  const kept: T[] = [];
  let size = 2;
  for (const item of items) {
    const next = bytes(item) + 1;
    if (size + next > cap) break;
    kept.push(item);
    size += next;
  }
  return { items: kept, more: items.length - kept.length };
}

function cutText(value: unknown, cap: number = CMO_READ_CAP_BYTES): unknown {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) <= cap) return value;
  return {
    cut: true,
    note: "Longer than one read: this is its start as text.",
    text: Buffer.from(text).subarray(0, cap).toString("utf8"),
  };
}

/**
 * The Cuso a read is for: only his own Project, only on a version that reads
 * on demand, and never on a teammate's question (a teammate never sees the
 * plan, ADR 0061).
 */
async function cusoForRead(authorized: AuthorizedSokoBotRuntime) {
  const version = getSokoBotVersion(authorized.turn.versionId);
  if (version.profile !== "cmo" || !cmoReadsOnDemand(version.skills))
    throw new SokoBotRuntimeAuthorizationError(
      "Only a CMO assistant on an organized context reads these",
    );
  if (!(await turnSeesThePlan(authorized.turn.id)))
    throw new SokoBotRuntimeAuthorizationError(
      "A teammate's question does not read the marketing plan",
    );
  const cuso = await findCusoForBot(authorized.turn.sokoBotId);
  if (!cuso)
    throw new SokoBotRuntimeValidationError(
      "This bot has no marketing Project.",
    );
  return cuso;
}

/**
 * Whether the turn's context carries the plan: Core leaves it out of a
 * teammate's question (`ContextPacketBuilder`), and the reads follow it.
 * Every member's turn of a shared Cuso is asked by a TEAMMATE, so the
 * packet, not the asker's kind, decides.
 */
async function turnSeesThePlan(turnId: string): Promise<boolean> {
  const snapshot = await prisma.sokoBotContextSnapshot.findUnique({
    where: { turnId },
    select: { packet: true },
  });
  const packet = snapshot?.packet as
    | { workspace?: { marketing?: unknown } }
    | null
    | undefined;
  return packet?.workspace?.marketing != null;
}

/** The strategy version this turn works on: explicit project-scoped versionId, or approved while executing. */
async function workingPlan(
  authorized: AuthorizedSokoBotRuntime,
  projectId: string,
  versionId?: string,
): Promise<{
  versionId: string | null;
  plan: MarketingStrategyPlan | null;
  approved: boolean;
  approvedAtMs: number | null;
}> {
  if (versionId) {
    const version = await cmoStrategyVersionForProject(projectId, versionId);
    if (!version) {
      throw new SokoBotRuntimeValidationError(
        "No strategy version with this id exists for this project.",
      );
    }
    return {
      versionId: version.id,
      plan: await readMarketingPlan(version),
      approved: version.approvedAt != null,
      approvedAtMs: version.approvedAt ? version.approvedAt.getTime() : null,
    };
  }
  const turn = await prisma.sokoBotTurn.findUnique({
    where: { id: authorized.turn.id },
    select: { source: true, clientTurnId: true },
  });
  const version = await cmoWorkingStrategy(
    projectId,
    turn ? cmoTurnExecutesPlan(turn) : false,
  );
  return {
    versionId: version?.id ?? null,
    plan: await readMarketingPlan(version),
    approved: version?.approvedAt != null,
    approvedAtMs: version?.approvedAt ? version.approvedAt.getTime() : null,
  };
}

/**
 * Packs whole IDs in order (never slicing an ID mid-string) so the JSON array
 * fits within `maxBytes` UTF-8 bytes.
 */
function packWholeIdsWithinBytes(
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
function sliceJsonChunkWithinBytes(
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

function projectCalendarEntry(
  entry: MarketingStrategyPlan["calendar"][number],
  fields: readonly string[] | undefined,
): Record<string, unknown> {
  if (!fields || fields.length === 0) {
    return entry as unknown as Record<string, unknown>;
  }
  const source = entry as unknown as Record<string, unknown>;
  const picked: Record<string, unknown> = { id: entry.id };
  for (const field of fields) {
    if (field in source && source[field] !== undefined) {
      picked[field] = source[field];
    }
  }
  return picked;
}

function isoDay(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
}

function same(left: string | undefined, right: string): boolean {
  return (left ?? "").trim().toLowerCase() === right.trim().toLowerCase();
}

export async function executeCmoRead(
  input: ExecuteSokoBotToolInput,
  authorized: AuthorizedSokoBotRuntime,
  now: Date = new Date(),
): Promise<unknown> {
  const cuso = await cusoForRead(authorized);
  switch (input.capability) {
    case "read_calendar": {
      const query = SOKO_BOT_TOOL_INPUT_SCHEMAS.read_calendar.parse(
        input.input,
      );
      if (query.cursor && query.ids) {
        throw new SokoBotRuntimeValidationError(
          "cursor cannot be combined with ids; pass { cursor } alone for cursor reads, or omit cursor and pass ids/remainingIds/offset.",
        );
      }
      const parsedCursor = query.cursor
        ? parseCalendarCursor(query.cursor)
        : null;
      const parsedChunkCursor =
        parsedCursor && "kind" in parsedCursor && parsedCursor.kind === "chunk"
          ? parsedCursor
          : null;
      const parsedIdsCursor =
        parsedCursor && "kind" in parsedCursor && parsedCursor.kind === "ids"
          ? parsedCursor
          : null;
      const parsedRangeCursor =
        parsedCursor && !("kind" in parsedCursor) ? parsedCursor : null;
      const requestedFields = normalizeCalendarFields(query.fields);
      if (parsedCursor) {
        const cursorFrom =
          "from" in parsedCursor ? parsedCursor.from : undefined;
        const cursorTo = "to" in parsedCursor ? parsedCursor.to : undefined;
        if (
          query.versionId &&
          parsedCursor.versionId.toLowerCase() !== query.versionId.toLowerCase()
        ) {
          throw new SokoBotRuntimeValidationError(
            "cursor belongs to a different strategy version than versionId.",
          );
        }
        if (query.from !== undefined && query.from !== cursorFrom) {
          throw new SokoBotRuntimeValidationError(
            "cursor does not match the requested from date; omit from or pass the same range.",
          );
        }
        if (query.to !== undefined && query.to !== cursorTo) {
          throw new SokoBotRuntimeValidationError(
            "cursor does not match the requested to date; omit to or pass the same range.",
          );
        }
        if (
          query.network !== undefined &&
          (!parsedCursor.network || !same(parsedCursor.network, query.network))
        ) {
          throw new SokoBotRuntimeValidationError(
            "cursor does not match the requested network filter.",
          );
        }
        if (
          query.pillar !== undefined &&
          (!parsedCursor.pillar || !same(parsedCursor.pillar, query.pillar))
        ) {
          throw new SokoBotRuntimeValidationError(
            "cursor does not match the requested pillar filter.",
          );
        }
        if (
          query.status !== undefined &&
          (!parsedCursor.status || !same(parsedCursor.status, query.status))
        ) {
          throw new SokoBotRuntimeValidationError(
            "cursor does not match the requested status filter.",
          );
        }
        if (
          requestedFields !== undefined &&
          JSON.stringify(requestedFields) !==
            JSON.stringify(parsedCursor.fields ?? [])
        ) {
          throw new SokoBotRuntimeValidationError(
            "cursor does not match the requested fields projection.",
          );
        }
        if (query.offset !== undefined && !parsedChunkCursor) {
          throw new SokoBotRuntimeValidationError(
            "offset cannot be combined with a page cursor; pass { cursor } alone to continue.",
          );
        }
        if (
          parsedChunkCursor &&
          query.offset !== undefined &&
          query.offset !== parsedChunkCursor.offset
        ) {
          throw new SokoBotRuntimeValidationError(
            "cursor does not match the requested offset.",
          );
        }
      }
      const effectiveVersionId = query.versionId ?? parsedCursor?.versionId;
      const requestedIds = query.ids ? [...new Set(query.ids)] : null;
      const hasRangeScope =
        !requestedIds &&
        !parsedIdsCursor &&
        (!parsedChunkCursor ||
          (parsedChunkCursor.from !== undefined &&
            parsedChunkCursor.to !== undefined));
      const from = parsedRangeCursor
        ? parsedRangeCursor.from
        : parsedChunkCursor?.from !== undefined
          ? parsedChunkCursor.from
          : hasRangeScope
            ? (query.from ?? isoDay(now))
            : undefined;
      const to = parsedRangeCursor
        ? parsedRangeCursor.to
        : parsedChunkCursor?.to !== undefined
          ? parsedChunkCursor.to
          : hasRangeScope && from !== undefined
            ? (query.to ?? isoDay(new Date(Date.parse(from) + 6 * DAY_MS)))
            : undefined;
      const effectiveNetwork = parsedCursor?.network ?? query.network;
      const effectivePillar = parsedCursor?.pillar ?? query.pillar;
      const effectiveStatus = parsedCursor?.status ?? query.status;
      const effectiveFields = parsedCursor?.fields ?? requestedFields;
      const effectiveOffset = parsedChunkCursor?.offset ?? query.offset;
      if (
        hasRangeScope &&
        from !== undefined &&
        to !== undefined &&
        (to < from || daysBetween(from, to) > MAX_CALENDAR_DAYS)
      )
        throw new SokoBotRuntimeValidationError(
          `Read at most ${MAX_CALENDAR_DAYS} days at once, with to on or after from.`,
        );
      const {
        versionId: resolvedVersionId,
        plan,
        approved,
        approvedAtMs,
      } = await workingPlan(authorized, cuso.projectId, effectiveVersionId);
      if (!plan) return { pieces: [], note: "There is no strategy yet." };
      // Tag every entry with its 0-based occurrence among equal IDs (in
      // plan.calendar order, which matches sorted-by-id tie-break order), then
      // assign immutable sortedIndex positions in sortedByIdCalendar. Because
      // (versionId, approvedAtMs, idsDigest) pins sortedByIdCalendar's index
      // mapping while staying invariant to live SocialPost reschedules and
      // unrelated moves, exact-ID selections compress to compact [start, count]
      // index ranges that fit comfortably in every cursor.
      const seenById = new Map<string, number>();
      const indexedCalendar = plan.calendar.map((entry, planIndex) => {
        const occurrence = seenById.get(entry.id) ?? 0;
        seenById.set(entry.id, occurrence + 1);
        return { entry, planIndex, occurrence };
      });
      const sortedByIdCalendar = [...indexedCalendar]
        .sort(
          (left, right) =>
            compareCodeUnits(left.entry.id, right.entry.id) ||
            left.planIndex - right.planIndex,
        )
        .map((item, sortedIndex) => ({ ...item, sortedIndex }));
      const idsDigest = calendarIdsDigest(
        sortedByIdCalendar.map(({ entry }) => entry),
      );
      if (
        parsedCursor &&
        (parsedCursor.approvedAtMs !== approvedAtMs ||
          parsedCursor.idsDigest !== idsDigest)
      ) {
        throw new SokoBotRuntimeValidationError(
          "The strategy calendar changed; call read_calendar again without cursor to restart.",
        );
      }
      type CalendarItem = (typeof sortedByIdCalendar)[number];
      const matchesFilters = ({ entry }: CalendarItem) =>
        (!effectiveNetwork || same(entry.channel, effectiveNetwork)) &&
        (!effectivePillar || same(entry.pillar, effectivePillar)) &&
        (!effectiveStatus || same(entry.status, effectiveStatus));

      const lookupKeyBySortedIndex = new Map<number, string>();
      const lookupKeyOf = (item: CalendarItem) =>
        lookupKeyBySortedIndex.get(item.sortedIndex) ??
        item.entry.socialPostId ??
        item.entry.id;

      let selectedUnfilteredIndices: number[] | null = null;
      let chunkRemainingUnfilteredIndices: number[] | null = null;
      let matching: CalendarItem[];
      let pageMatching: CalendarItem[];
      if (parsedChunkCursor) {
        const targetItem = sortedByIdCalendar.find(
          ({ entry, occurrence }) =>
            entry.id === parsedChunkCursor.targetId &&
            occurrence === parsedChunkCursor.targetOccurrence,
        );
        if (
          !targetItem ||
          !matchesFilters(targetItem) ||
          (from !== undefined &&
            to !== undefined &&
            (targetItem.entry.date < from || targetItem.entry.date > to))
        ) {
          throw new SokoBotRuntimeValidationError(
            "The strategy calendar changed; call read_calendar again without cursor to restart.",
          );
        }
        const projectedTarget = projectCalendarEntry(
          targetItem.entry,
          effectiveFields,
        );
        if (
          contentDigest(JSON.stringify(projectedTarget)) !==
          parsedChunkCursor.targetDigest
        ) {
          throw new SokoBotRuntimeValidationError(
            "The strategy calendar changed; call read_calendar again without cursor to restart.",
          );
        }
        if (from !== undefined && to !== undefined) {
          matching = sortedByIdCalendar.filter(
            (item) =>
              item.entry.date >= from &&
              item.entry.date <= to &&
              matchesFilters(item),
          );
          const afterTarget = matching.filter(({ entry, occurrence }) => {
            const cmp = compareCodeUnits(entry.id, targetItem.entry.id);
            return cmp > 0 || (cmp === 0 && occurrence > targetItem.occurrence);
          });
          pageMatching = [targetItem, ...afterTarget];
        } else if (parsedChunkCursor.ranges) {
          const expanded = expandIndexRanges(
            parsedChunkCursor.ranges,
            sortedByIdCalendar.length,
          );
          if (expanded.includes(targetItem.sortedIndex)) {
            throw new SokoBotRuntimeValidationError(
              "Invalid read_calendar cursor: pass the nextCursor returned by a previous cursor read.",
            );
          }
          chunkRemainingUnfilteredIndices = expanded;
          const afterTarget = expanded
            .map((idx) => sortedByIdCalendar[idx]!)
            .filter(matchesFilters);
          pageMatching = [targetItem, ...afterTarget];
          matching = pageMatching;
        } else {
          chunkRemainingUnfilteredIndices = [];
          matching = [targetItem];
          pageMatching = [targetItem];
        }
      } else if (requestedIds) {
        const selectedIndices: number[] = [];
        for (const requestedKey of requestedIds) {
          for (const item of sortedByIdCalendar) {
            if (lookupKeyBySortedIndex.has(item.sortedIndex)) continue;
            if (
              item.entry.id === requestedKey ||
              item.entry.socialPostId === requestedKey
            ) {
              lookupKeyBySortedIndex.set(item.sortedIndex, requestedKey);
              selectedIndices.push(item.sortedIndex);
            }
          }
        }
        selectedUnfilteredIndices = selectedIndices;
        matching = selectedIndices
          .map((idx) => sortedByIdCalendar[idx]!)
          .filter(matchesFilters);
        pageMatching = matching;
      } else if (parsedIdsCursor) {
        const selectedIndices = expandIndexRanges(
          parsedIdsCursor.ranges,
          sortedByIdCalendar.length,
        );
        selectedUnfilteredIndices = selectedIndices;
        matching = selectedIndices
          .map((idx) => sortedByIdCalendar[idx]!)
          .filter(matchesFilters);
        pageMatching = matching;
      } else {
        matching = sortedByIdCalendar.filter(
          (item) =>
            from !== undefined &&
            to !== undefined &&
            item.entry.date >= from &&
            item.entry.date <= to &&
            matchesFilters(item),
        );
        pageMatching = parsedRangeCursor
          ? matching.filter(({ entry, occurrence }) => {
              const cmp = compareCodeUnits(entry.id, parsedRangeCursor.afterId);
              return (
                cmp > 0 ||
                (cmp === 0 && occurrence > parsedRangeCursor.afterOccurrence)
              );
            })
          : matching;
      }

      const remainingUnfilteredAfter = (
        boundary: CalendarItem,
      ): [number, number][] => {
        if (hasRangeScope) return [];
        if (chunkRemainingUnfilteredIndices !== null) {
          return compressIndexRanges(chunkRemainingUnfilteredIndices);
        }
        if (!selectedUnfilteredIndices) return [];
        const pos = selectedUnfilteredIndices.indexOf(boundary.sortedIndex);
        if (pos < 0) return [];
        return compressIndexRanges(selectedUnfilteredIndices.slice(pos + 1));
      };

      const pageProjected = pageMatching.map(({ entry }) =>
        projectCalendarEntry(entry, effectiveFields),
      );
      const rangeCursorForBoundary = (boundary: CalendarItem) => {
        if (
          !hasRangeScope ||
          !resolvedVersionId ||
          from === undefined ||
          to === undefined
        ) {
          return null;
        }
        return formatCalendarCursor({
          v: 1,
          versionId: resolvedVersionId,
          approvedAtMs,
          idsDigest,
          afterId: boundary.entry.id,
          afterOccurrence: boundary.occurrence,
          from,
          to,
          ...(effectiveNetwork ? { network: effectiveNetwork } : {}),
          ...(effectivePillar ? { pillar: effectivePillar } : {}),
          ...(effectiveStatus ? { status: effectiveStatus } : {}),
          ...(effectiveFields ? { fields: effectiveFields } : {}),
        });
      };
      const buildIdsContinuation = (
        boundary: CalendarItem,
        keptKeysSet: ReadonlySet<string>,
        remainingItems: readonly CalendarItem[],
        maxRemainingIdsBytes: number,
      ): {
        nextCursor: string | null;
        boundedRemaining: { kept: string[]; omitted: number };
      } => {
        if (hasRangeScope || remainingItems.length === 0) {
          return {
            nextCursor: null,
            boundedRemaining: { kept: [], omitted: 0 },
          };
        }
        const remainingRanges = remainingUnfilteredAfter(boundary);
        const nextCursor =
          resolvedVersionId && remainingRanges.length > 0
            ? formatCalendarCursor({
                v: 1,
                kind: "ids",
                versionId: resolvedVersionId,
                approvedAtMs,
                idsDigest,
                ranges: remainingRanges,
                ...(effectiveNetwork ? { network: effectiveNetwork } : {}),
                ...(effectivePillar ? { pillar: effectivePillar } : {}),
                ...(effectiveStatus ? { status: effectiveStatus } : {}),
                ...(effectiveFields ? { fields: effectiveFields } : {}),
              })
            : null;
        const remainingDistinctKeys = [
          ...new Set(remainingItems.map((item) => lookupKeyOf(item))),
        ];
        const hasDuplicateBoundary = remainingItems.some((item) =>
          keptKeysSet.has(lookupKeyOf(item)),
        );
        if (hasDuplicateBoundary && nextCursor) {
          return {
            nextCursor,
            boundedRemaining: { kept: [], omitted: 0 },
          };
        }
        const capped = remainingDistinctKeys.slice(0, CALENDAR_MAX_IDS);
        const packed = packWholeIdsWithinBytes(capped, maxRemainingIdsBytes);
        return {
          nextCursor,
          boundedRemaining: {
            kept: packed.kept,
            omitted: remainingDistinctKeys.length - packed.kept.length,
          },
        };
      };
      const strategyMeta = {
        ...(resolvedVersionId ? { versionId: resolvedVersionId } : {}),
        month: plan.month,
        approved,
      };
      const echoIdsRaw = !hasRangeScope
        ? (requestedIds ?? [
            ...new Set(pageMatching.map((item) => lookupKeyOf(item))),
          ])
        : null;
      const buildScopeFields = (maxIdsBytes: number) => {
        if (!echoIdsRaw) {
          return { from: from!, to: to! };
        }
        const boundedIds = packWholeIdsWithinBytes(
          echoIdsRaw.slice(0, CALENDAR_MAX_IDS),
          maxIdsBytes,
        );
        const omitted = echoIdsRaw.length - boundedIds.kept.length;
        return {
          ids: boundedIds.kept,
          ...(omitted > 0 ? { idsMore: omitted } : {}),
        };
      };
      const scopeFields = buildScopeFields(CALENDAR_ID_LIST_MAX_BYTES);
      const buildStructuredResponse = (
        keptItems: Record<string, unknown>[],
      ) => {
        const more = Math.max(0, pageProjected.length - keptItems.length);
        const keptMatchItems = pageMatching.slice(0, keptItems.length);
        const remainingMatchItems = pageMatching.slice(keptItems.length);
        const keptKeysSet = new Set(
          keptMatchItems.map((item) => lookupKeyOf(item)),
        );
        const lastKept =
          keptItems.length > 0 ? pageMatching[keptItems.length - 1] : undefined;
        const idsContinuation =
          !hasRangeScope && more > 0 && lastKept
            ? buildIdsContinuation(
                lastKept,
                keptKeysSet,
                remainingMatchItems,
                CALENDAR_ID_LIST_MAX_BYTES,
              )
            : {
                nextCursor: null,
                boundedRemaining: { kept: [] as string[], omitted: 0 },
              };
        const boundedRemaining = idsContinuation.boundedRemaining;
        const nextCursor =
          more > 0 && lastKept
            ? (idsContinuation.nextCursor ?? rangeCursorForBoundary(lastKept))
            : null;
        return {
          strategy: strategyMeta,
          ...scopeFields,
          pieces: keptItems,
          matched: matching.length,
          ...(more > 0
            ? {
                more,
                ...(nextCursor ? { nextCursor } : {}),
                ...(boundedRemaining.kept.length > 0
                  ? { remainingIds: boundedRemaining.kept }
                  : {}),
                ...(boundedRemaining.omitted > 0
                  ? { remainingIdsMore: boundedRemaining.omitted }
                  : {}),
                note: nextCursor
                  ? `${more} more ${more === 1 ? "piece matches" : "pieces match"}: call read_calendar({ cursor: nextCursor }) to continue on this version, or read a narrower range (network, pillar or status).`
                  : boundedRemaining.kept.length > 0
                    ? `${more} more matched ${more === 1 ? "piece did" : "pieces did"} not fit in one read: call read_calendar with the listed remainingIds${resolvedVersionId ? ` and versionId: ${JSON.stringify(resolvedVersionId)}` : ""}${boundedRemaining.omitted > 0 ? ` (${boundedRemaining.omitted} additional matched ids omitted; narrow the request)` : ""} (or narrow with fields).`
                    : `${more} more pieces match: read a narrower range, or narrow by network, pillar or status.`,
              }
            : {}),
          ...(matching.length === 0
            ? { note: "No piece matches: say so rather than guess." }
            : pageProjected.length === 0
              ? { note: "No more pieces match after this cursor." }
              : {}),
        };
      };
      if (pageProjected.length === 0) {
        return buildStructuredResponse([]);
      }
      if (effectiveOffset === undefined) {
        const items: Record<string, unknown>[] = [];
        let bestResponse: ReturnType<typeof buildStructuredResponse> | null =
          null;
        for (const entry of pageProjected) {
          if (items.length >= CALENDAR_MAX_PIECES_PER_PAGE) break;
          const candidateItems = [...items, entry];
          const candidateResponse = buildStructuredResponse(candidateItems);
          if (bytes(candidateResponse) > CMO_CALENDAR_RESPONSE_CAP_BYTES) break;
          items.push(entry);
          bestResponse = candidateResponse;
        }
        if (bestResponse) return bestResponse;
      }
      const target = pageProjected[0]!;
      const fullTargetItem = pageMatching[0]!;
      const fullTarget = fullTargetItem.entry;
      const raw = JSON.stringify(target);
      const targetDigest = contentDigest(raw);
      const requestedOffset = effectiveOffset ?? 0;
      const start =
        requestedOffset > 0 &&
        requestedOffset < raw.length &&
        raw.charCodeAt(requestedOffset) >= 0xdc00 &&
        raw.charCodeAt(requestedOffset) <= 0xdfff
          ? requestedOffset - 1
          : Math.min(requestedOffset, raw.length);
      const remainingMatchItems = pageMatching.slice(1);
      const remainingPieces = remainingMatchItems.length;
      const remainingRangesForChunk =
        !hasRangeScope && remainingPieces > 0
          ? remainingUnfilteredAfter(fullTargetItem)
          : [];
      const versionArg = resolvedVersionId
        ? `versionId: ${JSON.stringify(resolvedVersionId)}, `
        : "";
      const fieldsArg = effectiveFields
        ? `, fields: ${JSON.stringify(effectiveFields)}`
        : "";
      const availableFields = Object.keys(fullTarget);

      const makeChunkCursor = (offset: number): string | null => {
        if (!resolvedVersionId) return null;
        return formatCalendarCursor({
          v: 1,
          kind: "chunk",
          versionId: resolvedVersionId,
          approvedAtMs,
          idsDigest,
          targetId: fullTarget.id,
          targetOccurrence: fullTargetItem.occurrence,
          targetDigest,
          offset,
          ...(hasRangeScope && from !== undefined && to !== undefined
            ? { from, to }
            : {}),
          ...(!hasRangeScope && remainingRangesForChunk.length > 0
            ? { ranges: remainingRangesForChunk }
            : {}),
          ...(effectiveNetwork ? { network: effectiveNetwork } : {}),
          ...(effectivePillar ? { pillar: effectivePillar } : {}),
          ...(effectiveStatus ? { status: effectiveStatus } : {}),
          ...(effectiveFields ? { fields: effectiveFields } : {}),
        });
      };

      const buildChunkEnvelope = (options: {
        idsCap: number;
        remainingIdsCap: number;
      }) => {
        const chunkScopeFields = buildScopeFields(options.idsCap);
        const idsCont =
          !hasRangeScope && remainingPieces > 0
            ? buildIdsContinuation(
                fullTargetItem,
                new Set([lookupKeyOf(fullTargetItem)]),
                remainingMatchItems,
                options.remainingIdsCap,
              )
            : {
                nextCursor: null,
                boundedRemaining: { kept: [] as string[], omitted: 0 },
              };
        const boundedRemaining = idsCont.boundedRemaining;
        const nextCursor =
          remainingPieces > 0
            ? (idsCont.nextCursor ?? rangeCursorForBoundary(fullTargetItem))
            : null;
        return (chunk: string, nextOffset: number | null) => {
          const nextChunkCursor =
            nextOffset !== null ? makeChunkCursor(nextOffset) : null;
          const continuationSuffix =
            remainingPieces > 0
              ? ` ${remainingPieces} more matched ${remainingPieces === 1 ? "piece remains" : "pieces remain"}${nextCursor ? " (call read_calendar({ cursor: nextCursor }) to continue)" : boundedRemaining.kept.length > 0 ? " (see remainingIds)" : ""}.`
              : "";
          return {
            strategy: strategyMeta,
            ...chunkScopeFields,
            pieces: [
              {
                id: fullTarget.id,
                partial: true,
                offset: start,
                nextOffset,
                ...(nextChunkCursor ? { nextCursor: nextChunkCursor } : {}),
                totalLength: raw.length,
                chunk,
                availableFields,
              },
            ],
            matched: matching.length,
            ...(remainingPieces > 0
              ? {
                  more: remainingPieces,
                  ...(nextCursor ? { nextCursor } : {}),
                  ...(boundedRemaining.kept.length > 0
                    ? { remainingIds: boundedRemaining.kept }
                    : {}),
                  ...(boundedRemaining.omitted > 0
                    ? { remainingIdsMore: boundedRemaining.omitted }
                    : {}),
                }
              : {}),
            note:
              nextOffset !== null
                ? nextChunkCursor
                  ? `Entry ${fullTarget.id} exceeds the calendar read size cap: showing characters ${start}..${start + chunk.length} of ${raw.length}. Call read_calendar({ cursor: pieces[0].nextCursor }) (offset: ${nextOffset}) for the next portion, or pass fields to read specific fields.${continuationSuffix}`
                  : `Entry ${fullTarget.id} exceeds the calendar read size cap: showing characters ${start}..${start + chunk.length} of ${raw.length}. Call read_calendar({ ${versionArg}ids: [${JSON.stringify(fullTarget.id)}]${fieldsArg}, offset: ${nextOffset} }) for the next portion, or pass fields to read specific fields.${continuationSuffix}`
                : remainingPieces > 0
                  ? `Reached the end of entry ${fullTarget.id}. ${remainingPieces} more matched ${remainingPieces === 1 ? "piece remains" : "pieces remain"}${nextCursor ? " (call read_calendar({ cursor: nextCursor }) to continue)" : boundedRemaining.kept.length > 0 ? ` (call read_calendar with the listed remainingIds${resolvedVersionId ? ` and versionId: ${JSON.stringify(resolvedVersionId)}` : ""})` : ""}.`
                  : `Reached the end of entry ${fullTarget.id}.`,
          };
        };
      };

      // Step down only optional echoed ids / remainingIds budgets (never dropping
      // cursors or ranges) so every chunk guarantees >= CALENDAR_MIN_CHUNK_BYTES
      // of non-empty progress strictly under CMO_CALENDAR_RESPONSE_CAP_BYTES.
      const envelopePresets = [
        {
          idsCap: CALENDAR_ID_LIST_MAX_BYTES,
          remainingIdsCap: CALENDAR_ID_LIST_MAX_BYTES,
        },
        { idsCap: 1_800, remainingIdsCap: 1_800 },
        { idsCap: 600, remainingIdsCap: 600 },
        { idsCap: 0, remainingIdsCap: 0 },
      ];
      let buildChunkResponse = buildChunkEnvelope(envelopePresets[0]!);
      let emptyEnvelopeBytes = bytes(buildChunkResponse("", raw.length));
      for (const preset of envelopePresets.slice(1)) {
        if (
          CMO_CALENDAR_RESPONSE_CAP_BYTES - emptyEnvelopeBytes >=
          CALENDAR_MIN_CHUNK_BYTES
        ) {
          break;
        }
        buildChunkResponse = buildChunkEnvelope(preset);
        emptyEnvelopeBytes = bytes(buildChunkResponse("", raw.length));
      }
      let chunkBudget = Math.max(
        0,
        CMO_CALENDAR_RESPONSE_CAP_BYTES - emptyEnvelopeBytes,
      );
      let chunk = sliceJsonChunkWithinBytes(raw, start, chunkBudget);
      let nextOffset =
        start + chunk.length < raw.length ? start + chunk.length : null;
      let response = buildChunkResponse(chunk, nextOffset);
      while (
        bytes(response) > CMO_CALENDAR_RESPONSE_CAP_BYTES &&
        chunk.length > 0
      ) {
        const excess = bytes(response) - CMO_CALENDAR_RESPONSE_CAP_BYTES;
        chunkBudget = Math.max(0, chunkBudget - excess - 16);
        chunk = sliceJsonChunkWithinBytes(raw, start, chunkBudget);
        nextOffset =
          start + chunk.length < raw.length ? start + chunk.length : null;
        response = buildChunkResponse(chunk, nextOffset);
      }
      return response;
    }
    case "read_strategy": {
      const { part } = SOKO_BOT_TOOL_INPUT_SCHEMAS.read_strategy.parse(
        input.input,
      );
      const { plan, approved } = await workingPlan(authorized, cuso.projectId);
      if (!plan)
        return { part, value: null, note: "There is no strategy yet." };
      const value = (plan as Record<string, unknown>)[part] ?? null;
      return {
        strategy: { month: plan.month, approved },
        part,
        value: cutText(value),
        ...(value === null ? { note: "This strategy has no such part." } : {}),
      };
    }
    case "read_brand_brain": {
      const { part } = SOKO_BOT_TOOL_INPUT_SCHEMAS.read_brand_brain.parse(
        input.input,
      );
      const brain = parseBrandBrain(cuso.brandBrain);
      if (!brain)
        return { part, value: null, note: "There is no Brand Brain yet." };
      const profile = brain.profile as Record<string, unknown>;
      const value =
        part in profile
          ? profile[part]
          : ((brain as Record<string, unknown>)[part] ?? null);
      return {
        part,
        value: cutText(value ?? null),
        ...(value === null || value === undefined
          ? { note: "The Brand Brain has nothing under this part yet." }
          : {}),
      };
    }
    case "read_report": {
      const query = SOKO_BOT_TOOL_INPUT_SCHEMAS.read_report.parse(input.input);
      const reports = await listCmoReports(
        authorized.turn.sokoBotId,
        query.id ? 100 : REPORTS_LISTED,
      );
      if (query.id) {
        const report = reports.find((candidate) => candidate.id === query.id);
        if (!report)
          throw new SokoBotRuntimeValidationError(
            "No report has this id: list them with read_report without id.",
          );
        const {
          previousVersionId: _previous,
          versionId: _version,
          ...shown
        } = report;
        return { report: cutText(shown) };
      }
      const listed = reports.filter(
        (report) =>
          (query.kind === "any" || report.kind === query.kind) &&
          (!query.from || report.at.slice(0, 10) >= query.from) &&
          (!query.to || report.at.slice(0, 10) <= query.to),
      );
      return {
        reports: listed.map((report) => ({
          id: report.id,
          at: report.at.slice(0, 10),
          kind: report.kind,
          headline: report.headline,
          ...(report.verdict ? { verdict: report.verdict } : {}),
        })),
        ...(listed.length === 0 ? { note: "No report matches." } : {}),
      };
    }
    case "read_competitor_moves": {
      const query = SOKO_BOT_TOOL_INPUT_SCHEMAS.read_competitor_moves.parse(
        input.input,
      );
      const moves = await recentCompetitorMoves(cuso.projectId, now, {
        ...(query.from ? { from: new Date(`${query.from}T00:00:00Z`) } : {}),
        ...(query.to ? { to: new Date(`${query.to}T23:59:59Z`) } : {}),
        take: 60,
      });
      const matching = query.competitor
        ? moves.filter((move) =>
            (move.competitor ?? "")
              .toLowerCase()
              .includes((query.competitor as string).toLowerCase()),
          )
        : moves;
      const { items, more } = capped(matching);
      return {
        moves: items,
        ...(more > 0 ? { more } : {}),
        ...(matching.length === 0
          ? { note: "The competitor feed found no move here." }
          : {}),
      };
    }
    default:
      throw new SokoBotRuntimeValidationError("Not a CMO read.");
  }
}
