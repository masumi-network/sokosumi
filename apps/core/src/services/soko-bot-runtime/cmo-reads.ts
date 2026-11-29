import {
  cmoReadsOnDemand,
  getSokoBotVersion,
  type MarketingStrategyPlan,
  SOKO_BOT_TOOL_INPUT_SCHEMAS,
} from "@sokosumi/soko-bot";
import prisma from "@/lib/db/prisma";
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
/** Days a calendar read may span. */
const MAX_CALENDAR_DAYS = 31;
const DAY_MS = 86_400_000;
const REPORTS_LISTED = 30;

function bytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? "");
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
  };
}

/** Room reserved for JSON envelope fields around one chunked calendar entry. */
const SINGLE_ENTRY_CHUNK_OVERHEAD_BYTES = 1_536;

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
      const from = query.from ?? isoDay(now);
      const to = query.to ?? isoDay(new Date(Date.parse(from) + 6 * DAY_MS));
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
      } = await workingPlan(authorized, cuso.projectId, query.versionId);
      if (!plan) return { pieces: [], note: "There is no strategy yet." };
      const ids = query.ids ? new Set(query.ids) : null;
      const matching = plan.calendar.filter(
        (entry) =>
          (ids
            ? ids.has(entry.id) ||
              (entry.socialPostId !== undefined && ids.has(entry.socialPostId))
            : entry.date >= from && entry.date <= to) &&
          (!query.network || same(entry.channel, query.network)) &&
          (!query.pillar || same(entry.pillar, query.pillar)) &&
          (!query.status || same(entry.status, query.status)),
      );
      const projected = matching.map((entry) =>
        projectCalendarEntry(entry, query.fields),
      );
      const strategyMeta = {
        ...(resolvedVersionId ? { versionId: resolvedVersionId } : {}),
        month: plan.month,
        approved,
      };
      const { items, more } =
        query.offset === undefined
          ? capped(projected)
          : { items: [], more: projected.length };
      if (items.length === 0 && projected.length > 0) {
        const target = projected[0]!;
        const fullTarget = matching[0]!;
        const raw = JSON.stringify(target);
        const requestedOffset = query.offset ?? 0;
        const start =
          requestedOffset > 0 &&
          requestedOffset < raw.length &&
          raw.charCodeAt(requestedOffset) >= 0xdc00 &&
          raw.charCodeAt(requestedOffset) <= 0xdfff
            ? requestedOffset - 1
            : Math.min(requestedOffset, raw.length);
        const chunkBudget =
          CMO_READ_CAP_BYTES - SINGLE_ENTRY_CHUNK_OVERHEAD_BYTES;
        const chunk = sliceJsonChunkWithinBytes(raw, start, chunkBudget);
        const nextOffset =
          start + chunk.length < raw.length ? start + chunk.length : null;
        const remainingPieces = projected.length - 1;
        const versionArg = resolvedVersionId
          ? `versionId: ${JSON.stringify(resolvedVersionId)}, `
          : "";
        const fieldsArg = query.fields
          ? `, fields: ${JSON.stringify(query.fields)}`
          : "";
        return {
          strategy: strategyMeta,
          ...(ids ? { ids: [...ids] } : { from, to }),
          pieces: [
            {
              id: fullTarget.id,
              partial: true,
              offset: start,
              nextOffset,
              totalLength: raw.length,
              chunk,
              availableFields: Object.keys(fullTarget),
            },
          ],
          matched: matching.length,
          ...(remainingPieces > 0 ? { more: remainingPieces } : {}),
          note:
            nextOffset !== null
              ? `Entry ${fullTarget.id} exceeds the calendar read size cap: showing characters ${start}..${start + chunk.length} of ${raw.length}. Call read_calendar({ ${versionArg}ids: [${JSON.stringify(fullTarget.id)}]${fieldsArg}, offset: ${nextOffset} }) for the next portion, or pass fields to read specific fields.`
              : remainingPieces > 0
                ? `Reached the end of entry ${fullTarget.id}. ${remainingPieces} more matched ${remainingPieces === 1 ? "piece remains" : "pieces remain"}.`
                : `Reached the end of entry ${fullTarget.id}.`,
        };
      }
      const remainingIds =
        ids && more > 0 ? matching.slice(items.length).map((e) => e.id) : [];
      return {
        strategy: strategyMeta,
        ...(ids ? { ids: [...ids] } : { from, to }),
        pieces: items,
        matched: matching.length,
        ...(more > 0
          ? {
              more,
              ...(remainingIds.length > 0 ? { remainingIds } : {}),
              note:
                remainingIds.length > 0
                  ? `${more} more matched ${more === 1 ? "piece did" : "pieces did"} not fit in one read: call read_calendar with ids: ${JSON.stringify(remainingIds)}${resolvedVersionId ? ` and versionId: ${JSON.stringify(resolvedVersionId)}` : ""} (or narrow with fields).`
                  : `${more} more pieces match: read a narrower range, or narrow by network, pillar or status.`,
            }
          : {}),
        ...(matching.length === 0
          ? { note: "No piece matches: say so rather than guess." }
          : {}),
      };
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
