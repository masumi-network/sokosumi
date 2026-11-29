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
/** Keep `pieces` below `sanitizePersistedValue`'s 100-item collection limit. */
const CALENDAR_MAX_PIECES_PER_PAGE = 95;
/** Days a calendar read may span. */
const MAX_CALENDAR_DAYS = 31;
const DAY_MS = 86_400_000;
const REPORTS_LISTED = 30;
const CALENDAR_CURSOR_PREFIX = "v1.";

const calendarCursorPayloadSchema = z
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

type CalendarCursorPayload = z.infer<typeof calendarCursorPayloadSchema>;

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Compact digest of the sorted calendar entry IDs: invariant to date, time,
 * status, caption, and media edits, while immediately detecting approval /
 * replacement namespace flips (`planId <-> SocialPost UUID`) or added/removed/
 * newly materialized entries.
 */
function calendarIdsDigest(entries: readonly { id: string }[]): string {
  return createHash("sha256")
    .update(JSON.stringify(entries.map((entry) => entry.id)))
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
      "Invalid read_calendar cursor: pass the nextCursor returned by a previous range read.",
    );
  }
  const encoded = raw.slice(CALENDAR_CURSOR_PREFIX.length);
  if (!encoded || !/^[A-Za-z0-9_-]+$/.test(encoded)) {
    throw new SokoBotRuntimeValidationError(
      "Invalid read_calendar cursor: pass the nextCursor returned by a previous range read.",
    );
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    throw new SokoBotRuntimeValidationError(
      "Invalid read_calendar cursor: pass the nextCursor returned by a previous range read.",
    );
  }
  const result = calendarCursorPayloadSchema.safeParse(parsedJson);
  if (!result.success) {
    throw new SokoBotRuntimeValidationError(
      "Invalid read_calendar cursor: pass the nextCursor returned by a previous range read.",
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
          "cursor is only supported on range reads (without ids); with ids, pass remainingIds or offset.",
        );
      }
      const parsedCursor = query.cursor
        ? parseCalendarCursor(query.cursor)
        : null;
      const requestedFields = normalizeCalendarFields(query.fields);
      if (parsedCursor) {
        if (
          query.versionId &&
          parsedCursor.versionId.toLowerCase() !== query.versionId.toLowerCase()
        ) {
          throw new SokoBotRuntimeValidationError(
            "cursor belongs to a different strategy version than versionId.",
          );
        }
        if (query.from !== undefined && query.from !== parsedCursor.from) {
          throw new SokoBotRuntimeValidationError(
            "cursor does not match the requested from date; omit from or pass the same range.",
          );
        }
        if (query.to !== undefined && query.to !== parsedCursor.to) {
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
      }
      const effectiveVersionId = query.versionId ?? parsedCursor?.versionId;
      const from = parsedCursor?.from ?? query.from ?? isoDay(now);
      const to =
        parsedCursor?.to ??
        query.to ??
        isoDay(new Date(Date.parse(from) + 6 * DAY_MS));
      const effectiveNetwork = parsedCursor?.network ?? query.network;
      const effectivePillar = parsedCursor?.pillar ?? query.pillar;
      const effectiveStatus = parsedCursor?.status ?? query.status;
      const effectiveFields = parsedCursor?.fields ?? requestedFields;
      if (
        !query.ids &&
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
      const ids = query.ids ? new Set(query.ids) : null;
      // Order range reads by immutable entry id (with original calendar index
      // as a deterministic tie-breaker for duplicate planning IDs) so live
      // reschedules (scheduledAt edits on SocialPost) never cause unread
      // entries to skip behind a cursor or duplicate planning IDs across a
      // page boundary to be skipped.
      const indexedCalendar = plan.calendar.map((entry, planIndex) => ({
        entry,
        planIndex,
      }));
      const sortedCalendar = ids
        ? indexedCalendar
        : [...indexedCalendar].sort(
            (left, right) =>
              compareCodeUnits(left.entry.id, right.entry.id) ||
              left.planIndex - right.planIndex,
          );
      const seenById = new Map<string, number>();
      const orderedCalendar = sortedCalendar.map(({ entry }) => {
        const occurrence = seenById.get(entry.id) ?? 0;
        seenById.set(entry.id, occurrence + 1);
        return { entry, occurrence };
      });
      const idsDigest = ids
        ? ""
        : calendarIdsDigest(orderedCalendar.map(({ entry }) => entry));
      if (
        parsedCursor &&
        (parsedCursor.approvedAtMs !== approvedAtMs ||
          parsedCursor.idsDigest !== idsDigest)
      ) {
        throw new SokoBotRuntimeValidationError(
          "The strategy calendar changed; call read_calendar again without cursor to restart.",
        );
      }
      const matching = orderedCalendar.filter(
        ({ entry }) =>
          (ids
            ? ids.has(entry.id) ||
              (entry.socialPostId !== undefined && ids.has(entry.socialPostId))
            : entry.date >= from && entry.date <= to) &&
          (!effectiveNetwork || same(entry.channel, effectiveNetwork)) &&
          (!effectivePillar || same(entry.pillar, effectivePillar)) &&
          (!effectiveStatus || same(entry.status, effectiveStatus)),
      );
      const pageMatching = parsedCursor
        ? matching.filter(({ entry, occurrence }) => {
            const cmp = compareCodeUnits(entry.id, parsedCursor.afterId);
            return (
              cmp > 0 ||
              (cmp === 0 && occurrence > parsedCursor.afterOccurrence)
            );
          })
        : matching;
      const pageProjected = pageMatching.map(({ entry }) =>
        projectCalendarEntry(entry, effectiveFields),
      );
      const cursorForBoundary = (boundary: {
        entry: MarketingStrategyPlan["calendar"][number];
        occurrence: number;
      }) => {
        if (ids || !resolvedVersionId) return null;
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
      const strategyMeta = {
        ...(resolvedVersionId ? { versionId: resolvedVersionId } : {}),
        month: plan.month,
        approved,
      };
      const boundedIds = ids
        ? packWholeIdsWithinBytes([...ids], CALENDAR_ID_LIST_MAX_BYTES)
        : null;
      const scopeFields = boundedIds
        ? {
            ids: boundedIds.kept,
            ...(boundedIds.omitted > 0 ? { idsMore: boundedIds.omitted } : {}),
          }
        : { from, to };
      const buildStructuredResponse = (
        keptItems: Record<string, unknown>[],
      ) => {
        const more = Math.max(0, pageProjected.length - keptItems.length);
        const remainingRaw =
          ids && more > 0
            ? pageMatching.slice(keptItems.length).map(({ entry }) => entry.id)
            : [];
        const boundedRemaining = packWholeIdsWithinBytes(
          remainingRaw,
          CALENDAR_ID_LIST_MAX_BYTES,
        );
        const lastKept =
          keptItems.length > 0 ? pageMatching[keptItems.length - 1] : undefined;
        const nextCursor =
          more > 0 && lastKept ? cursorForBoundary(lastKept) : null;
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
                  boundedRemaining.kept.length > 0
                    ? `${more} more matched ${more === 1 ? "piece did" : "pieces did"} not fit in one read: call read_calendar with the listed remainingIds${resolvedVersionId ? ` and versionId: ${JSON.stringify(resolvedVersionId)}` : ""}${boundedRemaining.omitted > 0 ? ` (${boundedRemaining.omitted} additional matched ids omitted; narrow the request)` : ""} (or narrow with fields).`
                    : nextCursor
                      ? `${more} more ${more === 1 ? "piece matches" : "pieces match"}: call read_calendar({ cursor: ${JSON.stringify(nextCursor)} }) to continue on this version, or read a narrower range (network, pillar or status).`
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
      if (query.offset === undefined) {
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
      const requestedOffset = query.offset ?? 0;
      const start =
        requestedOffset > 0 &&
        requestedOffset < raw.length &&
        raw.charCodeAt(requestedOffset) >= 0xdc00 &&
        raw.charCodeAt(requestedOffset) <= 0xdfff
          ? requestedOffset - 1
          : Math.min(requestedOffset, raw.length);
      const remainingPieces = pageProjected.length - 1;
      const remainingRaw =
        ids && remainingPieces > 0
          ? pageMatching.slice(1).map(({ entry }) => entry.id)
          : [];
      const boundedRemaining = packWholeIdsWithinBytes(
        remainingRaw,
        CALENDAR_ID_LIST_MAX_BYTES,
      );
      const nextCursor =
        remainingPieces > 0 ? cursorForBoundary(fullTargetItem) : null;
      const versionArg = resolvedVersionId
        ? `versionId: ${JSON.stringify(resolvedVersionId)}, `
        : "";
      const fieldsArg = effectiveFields
        ? `, fields: ${JSON.stringify(effectiveFields)}`
        : "";
      const availableFields = Object.keys(fullTarget);
      const buildChunkResponse = (
        chunk: string,
        nextOffset: number | null,
      ) => ({
        strategy: strategyMeta,
        ...scopeFields,
        pieces: [
          {
            id: fullTarget.id,
            partial: true,
            offset: start,
            nextOffset,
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
            ? `Entry ${fullTarget.id} exceeds the calendar read size cap: showing characters ${start}..${start + chunk.length} of ${raw.length}. Call read_calendar({ ${versionArg}ids: [${JSON.stringify(fullTarget.id)}]${fieldsArg}, offset: ${nextOffset} }) for the next portion, or pass fields to read specific fields.${remainingPieces > 0 ? ` ${remainingPieces} more matched ${remainingPieces === 1 ? "piece remains" : "pieces remain"}${boundedRemaining.kept.length > 0 ? " (see remainingIds)" : nextCursor ? ` (call read_calendar({ cursor: ${JSON.stringify(nextCursor)} }) to continue the range)` : ""}.` : ""}`
            : remainingPieces > 0
              ? `Reached the end of entry ${fullTarget.id}. ${remainingPieces} more matched ${remainingPieces === 1 ? "piece remains" : "pieces remain"}${boundedRemaining.kept.length > 0 ? ` (call read_calendar with the listed remainingIds${resolvedVersionId ? ` and versionId: ${JSON.stringify(resolvedVersionId)}` : ""})` : nextCursor ? ` (call read_calendar({ cursor: ${JSON.stringify(nextCursor)} }) to continue the range)` : ""}.`
              : `Reached the end of entry ${fullTarget.id}.`,
      });
      const emptyEnvelopeBytes = bytes(buildChunkResponse("", raw.length));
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
