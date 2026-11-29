import { createHash } from "node:crypto";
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
/** Minimum UTF-8 chunk budget guaranteed on chunked responses so every chunk advances. */
const CALENDAR_MIN_CHUNK_BYTES = 1_024;
/** Keep `pieces` below `sanitizePersistedValue`'s 100-item collection limit. */
const CALENDAR_MAX_PIECES_PER_PAGE = 95;
/** Days a calendar read may span. */
const MAX_CALENDAR_DAYS = 31;
const DAY_MS = 86_400_000;
const REPORTS_LISTED = 30;
const CALENDAR_CURSOR_PREFIX = "v1.";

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
    ids: z
      .array(z.string().trim().min(1).max(64))
      .min(1)
      .max(CALENDAR_MAX_IDS)
      .optional(),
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
    (payload) => !(payload.ids !== undefined && payload.from !== undefined),
    "ids and from/to are mutually exclusive",
  );

const idsCursorPayloadSchema = z
  .object({
    v: z.literal(1),
    kind: z.literal("ids"),
    versionId: z.string().uuid(),
    approvedAtMs: z.number().int().nullable(),
    idsDigest: z.string().min(16).max(64),
    ids: z.array(z.string().trim().min(1).max(64)).min(1).max(CALENDAR_MAX_IDS),
    afterId: z.string().min(1).max(64),
    afterOccurrence: z.number().int().nonnegative().default(0),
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
 * Compact digest of the sorted calendar entry IDs: unique-ID entries hash only
 * their `id` (staying 100% invariant to live SocialPost reschedules, caption,
 * status, and media edits), while duplicate-ID entries include each
 * occurrence's canonical content fingerprint so relative reorders or edits
 * among same-ID pieces fail closed alongside approval / replacement flips.
 */
function calendarIdsDigest(entries: readonly { id: string }[]): string {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
  }
  const tokens = entries.map((entry) =>
    (counts.get(entry.id) ?? 0) > 1
      ? ["dup", entry.id, contentDigest(canonicalJson(entry))]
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

function formatCalendarCursor(payload: CalendarCursorPayload): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  return `${CALENDAR_CURSOR_PREFIX}${encoded}`;
}

function parseCalendarCursor(raw: string): CalendarCursorPayload {
  if (!raw.startsWith(CALENDAR_CURSOR_PREFIX)) {
    throw new SokoBotRuntimeValidationError(
      "Invalid read_calendar cursor: pass the nextCursor returned by a previous cursor read.",
    );
  }
  const encoded = raw.slice(CALENDAR_CURSOR_PREFIX.length);
  if (!encoded || !/^[A-Za-z0-9_-]+$/.test(encoded)) {
    throw new SokoBotRuntimeValidationError(
      "Invalid read_calendar cursor: pass the nextCursor returned by a previous cursor read.",
    );
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    throw new SokoBotRuntimeValidationError(
      "Invalid read_calendar cursor: pass the nextCursor returned by a previous cursor read.",
    );
  }
  const result = calendarCursorPayloadSchema.safeParse(parsedJson);
  if (!result.success) {
    throw new SokoBotRuntimeValidationError(
      "Invalid read_calendar cursor: pass the nextCursor returned by a previous cursor read.",
    );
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
      const effectiveIdsList = query.ids
        ? [...new Set(query.ids)]
        : (parsedIdsCursor?.ids ?? parsedChunkCursor?.ids ?? null);
      const ids = effectiveIdsList ? new Set(effectiveIdsList) : null;
      const hasRangeScope =
        !ids &&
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
      // order range reads by immutable (id, occurrence) and exact-ID reads by
      // requested ID rank + immutable (id, occurrence) so moving unrelated
      // pieces or rescheduling unique SocialPosts never shifts pagination and
      // same-ID entries stay contiguous.
      const seenById = new Map<string, number>();
      const indexedCalendar = plan.calendar.map((entry, planIndex) => {
        const occurrence = seenById.get(entry.id) ?? 0;
        seenById.set(entry.id, occurrence + 1);
        return { entry, planIndex, occurrence };
      });
      const sortedByIdCalendar = [...indexedCalendar].sort(
        (left, right) =>
          compareCodeUnits(left.entry.id, right.entry.id) ||
          left.planIndex - right.planIndex,
      );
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
      type CalendarItem = (typeof indexedCalendar)[number];
      const idRank = effectiveIdsList
        ? new Map(effectiveIdsList.map((id, index) => [id, index]))
        : null;
      const rankOf = (entry: MarketingStrategyPlan["calendar"][number]) => {
        if (!idRank) return 0;
        const direct = idRank.get(entry.id);
        if (direct !== undefined) return direct;
        if (entry.socialPostId !== undefined) {
          const byPost = idRank.get(entry.socialPostId);
          if (byPost !== undefined) return byPost;
        }
        return Number.MAX_SAFE_INTEGER;
      };
      const sortIdsItems = (items: readonly CalendarItem[]) =>
        [...items].sort(
          (left, right) =>
            rankOf(left.entry) - rankOf(right.entry) ||
            compareCodeUnits(left.entry.id, right.entry.id) ||
            left.occurrence - right.occurrence,
        );
      const isAfterIdsBoundary = (
        item: CalendarItem,
        afterId: string,
        afterOccurrence: number,
      ) => {
        const afterRank = idRank?.get(afterId) ?? -1;
        const itemRank = rankOf(item.entry);
        if (itemRank !== afterRank) return itemRank > afterRank;
        const cmp = compareCodeUnits(item.entry.id, afterId);
        return cmp > 0 || (cmp === 0 && item.occurrence > afterOccurrence);
      };
      const matchesFilters = ({ entry }: CalendarItem) =>
        (!effectiveNetwork || same(entry.channel, effectiveNetwork)) &&
        (!effectivePillar || same(entry.pillar, effectivePillar)) &&
        (!effectiveStatus || same(entry.status, effectiveStatus));
      const matchesIds = ({ entry }: CalendarItem) =>
        ids !== null &&
        (ids.has(entry.id) ||
          (entry.socialPostId !== undefined && ids.has(entry.socialPostId)));

      let matching: CalendarItem[];
      let pageMatching: CalendarItem[];
      if (parsedChunkCursor) {
        const targetItem = sortedByIdCalendar.find(
          ({ entry, occurrence }) =>
            entry.id === parsedChunkCursor.targetId &&
            occurrence === parsedChunkCursor.targetOccurrence,
        );
        if (!targetItem) {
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
        } else if (ids) {
          const scopedMatching = sortIdsItems(
            sortedByIdCalendar.filter(
              (item) => matchesIds(item) && matchesFilters(item),
            ),
          );
          const afterTarget = scopedMatching.filter((item) =>
            isAfterIdsBoundary(
              item,
              targetItem.entry.id,
              targetItem.occurrence,
            ),
          );
          pageMatching = [targetItem, ...afterTarget];
          matching = scopedMatching.some(
            (item) =>
              item.entry.id === targetItem.entry.id &&
              item.occurrence === targetItem.occurrence,
          )
            ? scopedMatching
            : pageMatching;
        } else {
          matching = [targetItem];
          pageMatching = [targetItem];
        }
      } else {
        if (ids) {
          matching = sortIdsItems(
            sortedByIdCalendar.filter(
              (item) => matchesIds(item) && matchesFilters(item),
            ),
          );
          pageMatching = parsedIdsCursor
            ? matching.filter((item) =>
                isAfterIdsBoundary(
                  item,
                  parsedIdsCursor.afterId,
                  parsedIdsCursor.afterOccurrence,
                ),
              )
            : matching;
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
                const cmp = compareCodeUnits(
                  entry.id,
                  parsedRangeCursor.afterId,
                );
                return (
                  cmp > 0 ||
                  (cmp === 0 && occurrence > parsedRangeCursor.afterOccurrence)
                );
              })
            : matching;
        }
      }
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
        keptIdsSet: ReadonlySet<string>,
        remainingItems: readonly CalendarItem[],
        maxCursorChars: number,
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
        const remainingDistinctIds = [
          ...new Set(remainingItems.map(({ entry }) => entry.id)),
        ];
        const hasDuplicateBoundary = remainingItems.some(({ entry }) =>
          keptIdsSet.has(entry.id),
        );
        const needsIdsCursor =
          resolvedVersionId !== null &&
          (hasDuplicateBoundary || parsedIdsCursor !== null);
        if (!needsIdsCursor) {
          const capped = remainingDistinctIds.slice(0, CALENDAR_MAX_IDS);
          const packed = packWholeIdsWithinBytes(capped, maxRemainingIdsBytes);
          return {
            nextCursor: null,
            boundedRemaining: {
              kept: packed.kept,
              omitted: remainingDistinctIds.length - packed.kept.length,
            },
          };
        }
        // Pack the longest prefix of remainingDistinctIds (always starting with
        // remainingDistinctIds[0], which equals boundary.entry.id on duplicate
        // boundaries) that fits within maxCursorChars. Any disjoint tail goes
        // into deduplicated remainingIds (<= 40), preventing overflow loops.
        let bestCursor: string | null = null;
        let packedCount = 0;
        const limit = Math.min(remainingDistinctIds.length, CALENDAR_MAX_IDS);
        for (let count = 1; count <= limit; count += 1) {
          const candidateIds = remainingDistinctIds.slice(0, count);
          const token = formatCalendarCursor({
            v: 1,
            kind: "ids",
            versionId: resolvedVersionId,
            approvedAtMs,
            idsDigest,
            ids: candidateIds,
            afterId: boundary.entry.id,
            afterOccurrence: boundary.occurrence,
            ...(effectiveNetwork ? { network: effectiveNetwork } : {}),
            ...(effectivePillar ? { pillar: effectivePillar } : {}),
            ...(effectiveStatus ? { status: effectiveStatus } : {}),
            ...(effectiveFields ? { fields: effectiveFields } : {}),
          });
          if (token.length > maxCursorChars) break;
          bestCursor = token;
          packedCount = count;
        }
        const tailDistinctIds = remainingDistinctIds.slice(packedCount);
        const cappedTail = tailDistinctIds.slice(0, CALENDAR_MAX_IDS);
        const packedTail = packWholeIdsWithinBytes(
          cappedTail,
          maxRemainingIdsBytes,
        );
        return {
          nextCursor: bestCursor,
          boundedRemaining: {
            kept: packedTail.kept,
            omitted: tailDistinctIds.length - packedTail.kept.length,
          },
        };
      };
      const strategyMeta = {
        ...(resolvedVersionId ? { versionId: resolvedVersionId } : {}),
        month: plan.month,
        approved,
      };
      const echoIdsRaw = !hasRangeScope
        ? parsedChunkCursor
          ? [
              ...new Set([
                parsedChunkCursor.targetId,
                ...(parsedChunkCursor.ids ?? []),
              ]),
            ]
          : (effectiveIdsList ?? [])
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
        const keptIdsSet = new Set(keptMatchItems.map(({ entry }) => entry.id));
        const lastKept =
          keptItems.length > 0 ? pageMatching[keptItems.length - 1] : undefined;
        const idsContinuation =
          !hasRangeScope && more > 0 && lastKept
            ? buildIdsContinuation(
                lastKept,
                keptIdsSet,
                remainingMatchItems,
                CALENDAR_CURSOR_MAX_CHARS,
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
                note:
                  nextCursor && boundedRemaining.kept.length > 0
                    ? `${more} more matched pieces did not fit in one read: call read_calendar({ cursor: nextCursor }) to continue on this version, then read_calendar with the listed remainingIds${resolvedVersionId ? ` and versionId: ${JSON.stringify(resolvedVersionId)}` : ""}${boundedRemaining.omitted > 0 ? ` (${boundedRemaining.omitted} additional matched ids omitted; narrow the request)` : ""} (or narrow with fields).`
                    : boundedRemaining.kept.length > 0
                      ? `${more} more matched ${more === 1 ? "piece did" : "pieces did"} not fit in one read: call read_calendar with the listed remainingIds${resolvedVersionId ? ` and versionId: ${JSON.stringify(resolvedVersionId)}` : ""}${boundedRemaining.omitted > 0 ? ` (${boundedRemaining.omitted} additional matched ids omitted; narrow the request)` : ""} (or narrow with fields).`
                      : nextCursor
                        ? `${more} more ${more === 1 ? "piece matches" : "pieces match"}: call read_calendar({ cursor: nextCursor }) to continue on this version, or read a narrower range (network, pillar or status).`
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
      const remainingDistinctIdsForChunk = !hasRangeScope
        ? [...new Set(remainingMatchItems.map(({ entry }) => entry.id))]
        : [];
      const versionArg = resolvedVersionId
        ? `versionId: ${JSON.stringify(resolvedVersionId)}, `
        : "";
      const fieldsArg = effectiveFields
        ? `, fields: ${JSON.stringify(effectiveFields)}`
        : "";
      const availableFields = Object.keys(fullTarget);

      const makeChunkCursor = (
        offset: number,
        maxCursorChars: number,
        includeRemainingIds: boolean,
      ): string | null => {
        if (!resolvedVersionId) return null;
        const basePayload = {
          v: 1 as const,
          kind: "chunk" as const,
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
          ...(effectiveNetwork ? { network: effectiveNetwork } : {}),
          ...(effectivePillar ? { pillar: effectivePillar } : {}),
          ...(effectiveStatus ? { status: effectiveStatus } : {}),
          ...(effectiveFields ? { fields: effectiveFields } : {}),
        };
        if (
          hasRangeScope ||
          !includeRemainingIds ||
          remainingDistinctIdsForChunk.length === 0
        ) {
          const token = formatCalendarCursor(basePayload);
          return token.length <= CALENDAR_CURSOR_MAX_CHARS ? token : null;
        }
        let bestToken: string | null = null;
        const limit = Math.min(
          remainingDistinctIdsForChunk.length,
          CALENDAR_MAX_IDS,
        );
        for (let count = 1; count <= limit; count += 1) {
          const token = formatCalendarCursor({
            ...basePayload,
            ids: remainingDistinctIdsForChunk.slice(0, count),
          });
          if (token.length > maxCursorChars) break;
          bestToken = token;
        }
        if (bestToken) return bestToken;
        const fallback = formatCalendarCursor(basePayload);
        return fallback.length <= CALENDAR_CURSOR_MAX_CHARS ? fallback : null;
      };

      const buildChunkEnvelope = (options: {
        idsCap: number;
        remainingIdsCap: number;
        idsCursorCap: number;
        chunkCursorCap: number;
        includeChunkRemainingIds: boolean;
      }) => {
        const chunkScopeFields = buildScopeFields(options.idsCap);
        const idsCont =
          !hasRangeScope && remainingPieces > 0
            ? buildIdsContinuation(
                fullTargetItem,
                new Set([fullTarget.id]),
                remainingMatchItems,
                options.idsCursorCap,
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
            nextOffset !== null
              ? makeChunkCursor(
                  nextOffset,
                  options.chunkCursorCap,
                  options.includeChunkRemainingIds,
                )
              : null;
          const continuationSuffix =
            remainingPieces > 0
              ? ` ${remainingPieces} more matched ${remainingPieces === 1 ? "piece remains" : "pieces remain"}${nextCursor && boundedRemaining.kept.length > 0 ? " (call read_calendar({ cursor: nextCursor }) to continue, then see remainingIds)" : boundedRemaining.kept.length > 0 ? " (see remainingIds)" : nextCursor ? " (call read_calendar({ cursor: nextCursor }) to continue)" : ""}.`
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
                  ? `Reached the end of entry ${fullTarget.id}. ${remainingPieces} more matched ${remainingPieces === 1 ? "piece remains" : "pieces remain"}${nextCursor && boundedRemaining.kept.length > 0 ? " (call read_calendar({ cursor: nextCursor }) to continue, then see remainingIds)" : boundedRemaining.kept.length > 0 ? ` (call read_calendar with the listed remainingIds${resolvedVersionId ? ` and versionId: ${JSON.stringify(resolvedVersionId)}` : ""})` : nextCursor ? " (call read_calendar({ cursor: nextCursor }) to continue)" : ""}.`
                  : `Reached the end of entry ${fullTarget.id}.`,
          };
        };
      };

      // Fit envelope cleanly under cap while preserving >= CALENDAR_MIN_CHUNK_BYTES
      // of non-empty chunk progress even under extreme CJK/emoji inputs.
      const envelopePresets = [
        {
          idsCap: CALENDAR_ID_LIST_MAX_BYTES,
          remainingIdsCap: CALENDAR_ID_LIST_MAX_BYTES,
          idsCursorCap: CALENDAR_CURSOR_MAX_CHARS,
          chunkCursorCap: 4_800,
          includeChunkRemainingIds: true,
        },
        {
          idsCap: CALENDAR_ID_LIST_MAX_BYTES,
          remainingIdsCap: CALENDAR_ID_LIST_MAX_BYTES,
          idsCursorCap: 4_600,
          chunkCursorCap: 2_400,
          includeChunkRemainingIds: true,
        },
        {
          idsCap: 1_800,
          remainingIdsCap: 1_800,
          idsCursorCap: 3_600,
          chunkCursorCap: 1_600,
          includeChunkRemainingIds: false,
        },
        {
          idsCap: 600,
          remainingIdsCap: 600,
          idsCursorCap: 1_600,
          chunkCursorCap: 1_200,
          includeChunkRemainingIds: false,
        },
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
