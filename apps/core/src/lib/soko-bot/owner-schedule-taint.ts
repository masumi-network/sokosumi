import {
  isOwnerAuthorityExpired,
  parseOwnerAuthority,
  SOKO_BOT_TAINTED_OWNER_SCHEDULE_ARTIFACT_CAPABILITIES,
  type SokoBotCapability,
} from "@sokosumi/soko-bot";
import prisma from "@/lib/db/prisma";
import { directChatNeedle } from "@/lib/soko-bot/direct-chat-target";
import {
  isScheduleAuthorityRevoked,
  isScheduleRowRevoked,
  isWatchClientTurnId,
  type OwnerAuthorityRevocationClient,
  resolveSocialWriteOrigin,
  type ScheduleSocialAuthorityClient,
  type TurnAuthorityNode,
} from "@/lib/soko-bot/owner-authority";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SCHEDULE_CLIENT_TURN_RE =
  /^schedule:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):/i;
const SCHEDULE_RUN_HEADER_RE =
  /^\[Schedule "[\s\S]*?" \(scheduleId [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\)\.[^\]]*\]\s*/i;
const URL_RE = /\b(?:https?:\/\/|mailto:)\S+/gi;
const MARKDOWN_LINK_URL_RE = /(?<=\])\([^)]*\)/g;

const OWNER_SCHEDULE_ARTIFACT_SET: ReadonlySet<string> = new Set(
  SOKO_BOT_TAINTED_OWNER_SCHEDULE_ARTIFACT_CAPABILITIES,
);

export type SokoBotTurnBudgetClass =
  | "default"
  | "owner_schedule"
  | "person"
  | "background";

const VALID_BUDGET_CLASSES: ReadonlySet<string> =
  new Set<SokoBotTurnBudgetClass>([
    "default",
    "owner_schedule",
    "person",
    "background",
  ]);

export interface OwnerSchedulePolicy {
  scheduleId: string;
  allowedRoomIds: string[];
}

export function storedTurnBudgetClass(
  classification: unknown,
): SokoBotTurnBudgetClass | null {
  if (!classification || typeof classification !== "object") return null;
  const raw = (classification as { budgetClass?: unknown }).budgetClass;
  return typeof raw === "string" && VALID_BUDGET_CLASSES.has(raw)
    ? (raw as SokoBotTurnBudgetClass)
    : null;
}

export function storedOwnerSchedulePolicy(
  classification: unknown,
): OwnerSchedulePolicy | null {
  if (!classification || typeof classification !== "object") return null;
  const raw = (classification as { ownerSchedule?: unknown }).ownerSchedule;
  if (!raw || typeof raw !== "object") return null;
  const { scheduleId, allowedRoomIds } = raw as {
    scheduleId?: unknown;
    allowedRoomIds?: unknown;
  };
  if (typeof scheduleId !== "string" || !UUID_RE.test(scheduleId)) {
    return null;
  }
  if (!Array.isArray(allowedRoomIds)) return null;
  const normalizedIds: string[] = [];
  const seen = new Set<string>();
  for (const id of allowedRoomIds) {
    if (typeof id !== "string" || !UUID_RE.test(id)) return null;
    if (!seen.has(id)) {
      seen.add(id);
      normalizedIds.push(id);
    }
  }
  return { scheduleId, allowedRoomIds: normalizedIds };
}

/**
 * Common English words that must not authorize a bare unhashed/unquoted room
 * reference without a `channel`/`room` qualifier; owners can still target such
 * rooms explicitly via `#name`, `"name"`, or `<name> channel`.
 */
const BARE_ROOM_NAME_STOPWORDS: ReadonlySet<string> = new Set([
  "add",
  "all",
  "and",
  "any",
  "are",
  "bot",
  "both",
  "build",
  "but",
  "can",
  "chat",
  "check",
  "create",
  "day",
  "each",
  "end",
  "etc",
  "file",
  "find",
  "fix",
  "for",
  "from",
  "get",
  "had",
  "has",
  "have",
  "help",
  "her",
  "here",
  "him",
  "his",
  "into",
  "its",
  "just",
  "keep",
  "link",
  "list",
  "make",
  "many",
  "more",
  "most",
  "new",
  "not",
  "note",
  "now",
  "one",
  "only",
  "onto",
  "our",
  "out",
  "over",
  "per",
  "post",
  "read",
  "review",
  "room",
  "run",
  "see",
  "send",
  "set",
  "she",
  "show",
  "some",
  "start",
  "stop",
  "team",
  "test",
  "than",
  "that",
  "the",
  "them",
  "then",
  "they",
  "this",
  "time",
  "two",
  "update",
  "use",
  "very",
  "via",
  "was",
  "week",
  "what",
  "when",
  "will",
  "with",
  "work",
  "write",
  "you",
]);

export const OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL =
  "After this scheduled run read the web or ran a command, it may only post to internal workspace channels explicitly named as delivery destinations in this occurrence's owner prompt. Report the draft to the owner in chat instead.";

export const OWNER_SCHEDULE_OVERWRITE_REFUSAL_DETAIL =
  "After this scheduled run read the web or ran a command, upload_file may only create new files and cannot overwrite existing files. Choose a new filename instead.";

export const OWNER_SCHEDULE_WATCH_REFUSAL_DETAIL =
  "After this scheduled run read the web or ran a command, send_message cannot register a reply watch (`then`). Post the update without `then` instead.";

export interface OwnerAuthoredScheduleCandidate {
  id: string;
  sokoBotId: string;
  workspaceId: string;
  systemKey: string | null;
  requestedByUserId: string | null;
  enabled?: boolean;
  runOnce?: boolean;
  lastRunAt?: Date | null;
  authority?: unknown;
  sokoBot?: { userId: string | null } | null;
}

/**
 * Whether a schedule is an owner-authored custom schedule (never a built-in
 * rhythm, never a shared workspace bot, never a bot/system/teammate schedule,
 * and never a legacy null-authority row whose provenance cannot be verified).
 */
export function isOwnerAuthoredCustomSchedule(
  schedule: OwnerAuthoredScheduleCandidate,
  options?: { revoked?: boolean; now?: Date },
): boolean {
  if (schedule.systemKey !== null) return false;
  if (options?.revoked === true || isScheduleRowRevoked(schedule)) return false;
  const botUserId = schedule.sokoBot?.userId ?? null;
  // Shared workspace bots (`userId === null`) have no single owner and allow
  // any workspace member to edit schedules, so they never qualify.
  if (!botUserId) return false;
  // Legacy rows created before OwnerAuthority persistence (#8321) stored only
  // the acting user id, which could reflect a teammate turn running as the bot
  // owner. Fail closed until the owner re-saves the schedule with verified
  // OwnerAuthority.
  if (schedule.authority === null || schedule.authority === undefined) {
    return false;
  }
  const persisted = parseOwnerAuthority(schedule.authority);
  if (!persisted) return false;
  if (persisted.origin !== "owner_chat" && persisted.origin !== "owner_ui") {
    return false;
  }
  if (persisted.scope === "read_only") return false;
  if (
    persisted.sokoBotId !== schedule.sokoBotId ||
    persisted.workspaceId !== schedule.workspaceId
  ) {
    return false;
  }
  if (
    persisted.scheduleId !== undefined &&
    persisted.scheduleId !== schedule.id
  ) {
    return false;
  }
  if (isOwnerAuthorityExpired(persisted, options?.now ?? new Date())) {
    return false;
  }
  return persisted.ownerUserId === botUserId;
}

export interface ScheduleChannelCandidate {
  id: string;
  name: string;
  slug?: string | null;
  kind: string;
  discoverability?: string | null;
  /** Defaults to true when omitted (for callers that already filtered by bot membership). */
  botIsMember?: boolean;
}

export function isInternalChannelRoom(room: {
  kind: string;
  discoverability?: string | null;
}): boolean {
  return (
    room.kind === "channel" &&
    (room.discoverability === "public" || room.discoverability === "private")
  );
}

/**
 * Strips the Core-generated `[Schedule "<name>" (scheduleId <uuid>). ...]`
 * wrapper from `SokoBotScheduleRun.prompt` so mutable schedule names in the
 * header never authorize delivery rooms; one-off overrides without the header
 * pass through unchanged.
 */
export function stripScheduleRunPromptHeader(text: string): string {
  return text.replace(SCHEDULE_RUN_HEADER_RE, "").trim();
}

function normalizeToken(value: string): string {
  return value.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

const WORD_CHAR_RE = /[\p{L}\p{N}\p{M}_-]/u;

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && WORD_CHAR_RE.test(char);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildChannelCatalog(rooms: readonly ScheduleChannelCandidate[]) {
  const byName = new Map<string, ScheduleChannelCandidate[]>();
  const byHashOrQualified = new Map<string, ScheduleChannelCandidate[]>();
  const candidateStrings = new Set<string>();

  const pushUnique = (
    map: Map<string, ScheduleChannelCandidate[]>,
    key: string,
    room: ScheduleChannelCandidate,
  ) => {
    if (!key) return;
    const list = map.get(key);
    if (!list) {
      map.set(key, [room]);
      return;
    }
    if (!list.some((existing) => existing.id === room.id)) {
      list.push(room);
    }
  };

  for (const room of rooms) {
    if (room.kind !== "channel") continue;
    const normName = normalizeToken(room.name);
    const normSlug = room.slug ? normalizeToken(room.slug) : "";
    if (normName) {
      pushUnique(byName, normName, room);
      pushUnique(byHashOrQualified, normName, room);
      candidateStrings.add(normName);
    }
    if (normSlug) {
      pushUnique(byHashOrQualified, normSlug, room);
      candidateStrings.add(normSlug);
    }
  }

  // Descending length guarantees longest match wins at any anchor (e.g.
  // "Dev Ops" beats "Dev", preventing prefix leaks across spaces).
  const sortedCandidates = [...candidateStrings].sort(
    (left, right) => right.length - left.length,
  );

  return { byName, byHashOrQualified, sortedCandidates };
}

type ChannelCatalog = ReturnType<typeof buildChannelCatalog>;

const NEGATION_TRIGGER_RE =
  /(?<![\p{L}\p{N}\p{M}])(?:don['’]t|do\s+not|never|avoid|skip|without|except|instead\s+of|rather\s+than|not)(?![\p{L}\p{N}\p{M}])/giu;
const AFFIRMATIVE_CONTRAST_RE =
  /(?:,\s*|\s+)but\s+(?:post|posting|send|sending|share|sharing|publish|publishing|deliver|delivering|write|writing|drop|dropping|put|putting|report|reporting|broadcast|broadcasting|announce|announcing)\b/iu;

const DIRECT_DELIVERY_VERBS =
  "post|posting|send|sending|share|sharing|publish|publishing|deliver|delivering|drop|dropping|put|putting|report|reporting|broadcast|broadcasting|announce|announcing";
const SOURCE_OR_NEGATION_WORD_RE =
  /^(?:from|read|reading|check|checking|fetch|fetching|pull|pulling|scan|scanning|review|reviewing|inspect|inspecting|monitor|monitoring|watch|watching|not|never|avoid|skip|without|except|instead|rather|don't|don’t)$/i;

const DELIVERY_VERB_RE = new RegExp(
  `(?<![\\p{L}\\p{N}\\p{M}])(${DIRECT_DELIVERY_VERBS}|write|writing)(?![\\p{L}\\p{N}\\p{M}])`,
  "giu",
);
const TARGET_PREPOSITION_RE = /\b(to|in|into)\b(?:\s+the)?\s+/giu;
const DELIVERY_HEADER_RE =
  /(?:^|[\n.;])\s*(?:(?:delivery|destination|target)\s*(?:channel|room)?|(?:channel|room))\s*[:=]\s*/giu;

function matchChannelAt(
  lowerText: string,
  pos: number,
  catalog: ChannelCatalog,
  options: { requireExplicitFormat: boolean },
): {
  rooms: ScheduleChannelCandidate[];
  endPos: number;
  explicit: boolean;
} | null {
  let cursor = pos;
  while (cursor < lowerText.length && /\s/.test(lowerText[cursor]!)) {
    cursor++;
  }
  if (cursor >= lowerText.length) return null;

  const first = lowerText[cursor]!;
  let hashed = false;
  let closingQuote: string | null = null;
  if (first === "#") {
    if (cursor > 0 && isWordChar(lowerText[cursor - 1])) return null;
    hashed = true;
    cursor++;
  } else if (first === '"' || first === "“") {
    closingQuote = first === '"' ? '"' : "”";
    cursor++;
  }

  for (const cand of catalog.sortedCandidates) {
    if (!lowerText.startsWith(cand, cursor)) continue;
    const end = cursor + cand.length;
    if (closingQuote) {
      if (lowerText[end] !== closingQuote) continue;
      const afterQuote = end + 1;
      const qualifierMatch =
        /^\s+(?:channel|room)(?![\p{L}\p{N}\p{M}_-])/u.exec(
          lowerText.slice(afterQuote),
        );
      const endPos = afterQuote + (qualifierMatch?.[0].length ?? 0);
      const rooms = qualifierMatch
        ? (catalog.byHashOrQualified.get(cand) ?? [])
        : (catalog.byName.get(cand) ?? []);
      return { rooms, endPos, explicit: true };
    }
    if (isWordChar(lowerText[end])) continue;
    const qualifierMatch = /^\s+(?:channel|room)(?![\p{L}\p{N}\p{M}_-])/u.exec(
      lowerText.slice(end),
    );
    const hasQualifier = Boolean(qualifierMatch);
    const explicit = hashed || hasQualifier;
    if (options.requireExplicitFormat && !explicit) continue;
    if (!explicit) {
      if (cand.length < 3 || BARE_ROOM_NAME_STOPWORDS.has(cand)) continue;
    }
    const endPos = end + (qualifierMatch?.[0].length ?? 0);
    const rooms = explicit
      ? (catalog.byHashOrQualified.get(cand) ?? [])
      : (catalog.byName.get(cand) ?? []);
    return { rooms, endPos, explicit };
  }
  return null;
}

function collectExcludedRoomIds(
  lowerClause: string,
  catalog: ChannelCatalog,
): { excludedRoomIds: Set<string>; affirmativeClause: string } {
  const excludedRoomIds = new Set<string>();
  const ranges: Array<[number, number]> = [];
  NEGATION_TRIGGER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = NEGATION_TRIGGER_RE.exec(lowerClause)) !== null) {
    const start = match.index;
    const rest = lowerClause.slice(start);
    const contrast = AFFIRMATIVE_CONTRAST_RE.exec(rest);
    const end = contrast ? start + contrast.index : lowerClause.length;
    ranges.push([start, end]);
    const span = lowerClause.slice(start, end);
    for (const cand of catalog.sortedCandidates) {
      const re = new RegExp(
        `(?<![\\p{L}\\p{N}\\p{M}_-])(?:#|["“])?${escapeRegex(cand)}(?:["”])?(?![\\p{L}\\p{N}\\p{M}_-])`,
        "gu",
      );
      if (re.test(span)) {
        for (const room of catalog.byHashOrQualified.get(cand) ?? []) {
          excludedRoomIds.add(room.id);
        }
      }
    }
    NEGATION_TRIGGER_RE.lastIndex = end;
  }
  if (ranges.length === 0) {
    return { excludedRoomIds, affirmativeClause: lowerClause };
  }
  let out = "";
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start > cursor) out += lowerClause.slice(cursor, start);
    out += " ; ";
    cursor = Math.max(cursor, end);
  }
  if (cursor < lowerClause.length) out += lowerClause.slice(cursor);
  return { excludedRoomIds, affirmativeClause: out };
}

function collectTargetListAt(
  lowerText: string,
  startPos: number,
  catalog: ChannelCatalog,
  options: { requireExplicitFormat: boolean; preposition: string },
  excludedRoomIds: ReadonlySet<string>,
  allowedRoomIds: Set<string>,
): void {
  let cursor = startPos;
  let first = true;
  while (cursor < lowerText.length) {
    const matched = matchChannelAt(lowerText, cursor, catalog, {
      requireExplicitFormat: options.requireExplicitFormat,
    });
    if (!matched) break;
    // "Post a summary of messages in #Finance to #Everyone": when `in <room>`
    // is immediately followed by `to <target>`, `<room>` is the source
    // qualifier rather than the delivery destination.
    if (
      first &&
      options.preposition === "in" &&
      /^\s+to\s+(?:the\s+)?(?:#|["“]|[\p{L}\p{N}])/u.test(
        lowerText.slice(matched.endPos),
      )
    ) {
      break;
    }
    if (matched.rooms.length === 1) {
      const room = matched.rooms[0]!;
      if (
        isInternalChannelRoom(room) &&
        room.botIsMember !== false &&
        !excludedRoomIds.has(room.id)
      ) {
        allowedRoomIds.add(room.id);
      }
    }
    first = false;
    const sep = /^\s*(?:,\s*(?:and\s+)?|\band\s+|&\s+)/u.exec(
      lowerText.slice(matched.endPos),
    );
    if (!sep) break;
    cursor = matched.endPos + sep[0].length;
  }
}

/**
 * Resolves the exact, unambiguous internal channel IDs explicitly named as
 * delivery destinations in an occurrence's owner-authored prompt.
 *
 * - Strips URLs (`https://example.com/#finance`) and markdown link targets.
 * - Requires an affirmative delivery verb or explicit destination header
 *   (so source channels like "Read #Finance" or "Check invoices in Finance"
 *   and negated channels like "Do not post to #Finance" never qualify).
 * - Uses NFC normalization, Unicode combining-mark boundaries, and longest
 *   org-wide channel matching (so `#Dev Ops` never authorizes `#Dev`, and
 *   `#Dev\u0301` never matches `#Dev`).
 * - Fails closed on duplicate display names or canonical equivalents.
 */
export function resolveOwnerScheduleDestinationRoomIds(
  occurrencePrompt: string,
  rooms: readonly ScheduleChannelCandidate[],
): string[] {
  const body = stripScheduleRunPromptHeader(occurrencePrompt);
  if (!body || rooms.length === 0) return [];
  const catalog = buildChannelCatalog(rooms);
  if (catalog.sortedCandidates.length === 0) return [];

  const sanitized = body
    .normalize("NFC")
    .replace(MARKDOWN_LINK_URL_RE, " ")
    .replace(URL_RE, " ")
    .replace(/[^\S\n]+/g, " ");
  const clauses = sanitized.split(/[.!?\n;]+/);

  const globalExcluded = new Set<string>();
  const affirmativeClauses: string[] = [];
  for (const rawClause of clauses) {
    const lowerClause = rawClause.toLowerCase();
    const { excludedRoomIds, affirmativeClause } = collectExcludedRoomIds(
      lowerClause,
      catalog,
    );
    for (const id of excludedRoomIds) globalExcluded.add(id);
    affirmativeClauses.push(affirmativeClause);
  }

  const allowedRoomIds = new Set<string>();
  for (const clause of affirmativeClauses) {
    DELIVERY_HEADER_RE.lastIndex = 0;
    let headerMatch: RegExpExecArray | null;
    while ((headerMatch = DELIVERY_HEADER_RE.exec(clause)) !== null) {
      collectTargetListAt(
        clause,
        headerMatch.index + headerMatch[0].length,
        catalog,
        { requireExplicitFormat: false, preposition: "header" },
        globalExcluded,
        allowedRoomIds,
      );
    }

    DELIVERY_VERB_RE.lastIndex = 0;
    const verbMatches: Array<{ verb: string; start: number; end: number }> = [];
    let verbMatch: RegExpExecArray | null;
    while ((verbMatch = DELIVERY_VERB_RE.exec(clause)) !== null) {
      verbMatches.push({
        verb: verbMatch[1]!.toLowerCase(),
        start: verbMatch.index,
        end: verbMatch.index + verbMatch[0].length,
      });
    }
    for (let index = 0; index < verbMatches.length; index++) {
      const current = verbMatches[index]!;
      const scopeEnd = Math.min(
        verbMatches[index + 1]?.start ?? clause.length,
        current.end + 160,
      );
      const scope = clause.slice(current.end, scopeEnd);
      TARGET_PREPOSITION_RE.lastIndex = 0;
      let prepMatch: RegExpExecArray | null;
      while ((prepMatch = TARGET_PREPOSITION_RE.exec(scope)) !== null) {
        const middle = scope.slice(0, prepMatch.index);
        const preposition = prepMatch[1]!.toLowerCase();
        const middleWords = middle
          .split(/[\s,()[\]{}:"“”]+/)
          .filter((word) => word.length > 0);
        if (middleWords.length > 12) continue;
        if (
          preposition === "in" &&
          middleWords.some((word) => SOURCE_OR_NEGATION_WORD_RE.test(word))
        ) {
          continue;
        }
        if (
          preposition !== "in" &&
          middleWords.some((word) =>
            /^(?:not|never|avoid|skip|without|except|instead|rather|don't|don’t)$/i.test(
              word,
            ),
          )
        ) {
          continue;
        }
        const targetStart = current.end + prepMatch.index + prepMatch[0].length;
        collectTargetListAt(
          clause,
          targetStart,
          catalog,
          {
            requireExplicitFormat:
              current.verb === "write" || current.verb === "writing",
            preposition,
          },
          globalExcluded,
          allowedRoomIds,
        );
      }
    }
  }

  for (const id of globalExcluded) {
    allowedRoomIds.delete(id);
  }
  return [...allowedRoomIds].sort();
}

export const OWNER_SCHEDULE_TAINT_SELECT = {
  id: true,
  sokoBotId: true,
  workspaceId: true,
  name: true,
  prompt: true,
  systemKey: true,
  requestedByUserId: true,
  enabled: true,
  runOnce: true,
  lastRunAt: true,
  authority: true,
  sokoBot: { select: { userId: true } },
} as const;

export interface ResolvedOwnerSchedule {
  id: string;
  sokoBotId: string;
  workspaceId: string;
  name: string;
  prompt: string;
  systemKey: string | null;
  requestedByUserId: string | null;
  enabled: boolean;
  runOnce: boolean;
  lastRunAt: Date | null;
  authority: unknown;
  sokoBot: { userId: string | null } | null;
}

interface OrgChannelRow {
  id: string;
  name: string;
  slug: string | null;
  kind: string;
  discoverability: string | null;
  sokoBotMembers?: Array<{ sokoBotId: string }>;
}

type QueryMethod = (args: never) => PromiseLike<unknown>;

/**
 * Minimal structural Prisma subset so production `prisma` / `tx` AND unit-test
 * stubs satisfy the client without casts at call sites.
 */
export interface OwnerScheduleTaintClient {
  sokoBotTurn?: {
    findFirst?: QueryMethod;
    findUnique?: QueryMethod;
  };
  sokoBotScheduleRun?: {
    findFirst?: QueryMethod;
  };
  sokoBotSchedule?: {
    findFirst?: QueryMethod;
    findUnique?: QueryMethod;
  };
  workspace?: {
    findUnique?: QueryMethod;
  };
  chatRoom?: {
    findFirst?: QueryMethod;
    findMany?: QueryMethod;
  };
  sokoBotRuntimeEvent?: {
    findFirst?: QueryMethod;
  };
}

interface StoredTurnRow {
  id: string;
  sokoBotId: string;
  workspaceId: string;
  versionId: string | null;
  source: string;
  status: string;
  clientTurnId: string;
  parentTurnId: string | null;
  askedByUserId: string | null;
  requestedByUserId: string | null;
  chainDepth: number;
  classification?: unknown;
  sokoBot: { userId: string | null } | null;
}

async function runQuery<T>(
  fn: QueryMethod | undefined,
  args: Record<string, unknown>,
): Promise<T | null> {
  if (typeof fn !== "function") return null;
  const invoke = fn as (input: Record<string, unknown>) => PromiseLike<T>;
  return await invoke(args);
}

async function resolveWorkspaceOrganizationId(
  workspaceId: string,
  client: OwnerScheduleTaintClient,
): Promise<string | null> {
  const workspace = await runQuery<{ organizationId: string | null } | null>(
    client.workspace?.findUnique,
    {
      where: { id: workspaceId },
      select: { organizationId: true },
    },
  );
  return workspace?.organizationId ?? null;
}

async function loadOrgChannelsForScheduleResolution(
  workspaceId: string,
  sokoBotId: string,
  client: OwnerScheduleTaintClient,
): Promise<ScheduleChannelCandidate[]> {
  if (typeof client.chatRoom?.findMany !== "function") return [];
  const organizationId = await resolveWorkspaceOrganizationId(
    workspaceId,
    client,
  );
  if (!organizationId) return [];
  const rows =
    (await runQuery<OrgChannelRow[]>(client.chatRoom.findMany, {
      where: {
        organizationId,
        archivedAt: null,
        kind: "channel",
      },
      select: {
        id: true,
        name: true,
        slug: true,
        kind: true,
        discoverability: true,
        sokoBotMembers: {
          where: { sokoBotId },
          select: { sokoBotId: true },
        },
      },
    })) ?? [];
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    slug: row.slug,
    kind: row.kind,
    discoverability: row.discoverability,
    botIsMember:
      row.sokoBotMembers === undefined
        ? true
        : row.sokoBotMembers.some((member) => member.sokoBotId === sokoBotId),
  }));
}

/**
 * Resolves and pins the owner-authored custom schedule policy (including exact
 * destination channel IDs from the occurrence's frozen prompt) at schedule
 * start or retry time. Returns `null` for built-in rhythms, shared bots,
 * legacy null-authority rows, system/teammate schedules, or revoked schedules.
 */
export async function resolvePinnedOwnerSchedulePolicy(input: {
  schedule: OwnerAuthoredScheduleCandidate & { prompt: string };
  occurrencePrompt?: string | null;
  revoked?: boolean;
  existingPolicy?: OwnerSchedulePolicy | null;
  client?: OwnerScheduleTaintClient;
  now?: Date;
}): Promise<OwnerSchedulePolicy | null> {
  if (
    !isOwnerAuthoredCustomSchedule(input.schedule, {
      revoked: input.revoked,
      now: input.now,
    })
  ) {
    return null;
  }
  if (
    input.existingPolicy &&
    input.existingPolicy.scheduleId === input.schedule.id
  ) {
    return {
      scheduleId: input.schedule.id,
      allowedRoomIds: [...input.existingPolicy.allowedRoomIds],
    };
  }
  const client: OwnerScheduleTaintClient = input.client ?? prisma;
  const frozenPrompt = input.occurrencePrompt ?? input.schedule.prompt;
  const channels = await loadOrgChannelsForScheduleResolution(
    input.schedule.workspaceId,
    input.schedule.sokoBotId,
    client,
  );
  return {
    scheduleId: input.schedule.id,
    allowedRoomIds: resolveOwnerScheduleDestinationRoomIds(
      frozenPrompt,
      channels,
    ),
  };
}

interface VerifiedOwnerScheduleGrant {
  schedule: ResolvedOwnerSchedule;
  allowedRoomIds: readonly string[];
}

export type OwnerScheduleTurnNode = TurnAuthorityNode & {
  classification?: unknown;
};

async function resolveOwnerScheduleGrantForTurn(
  turn: OwnerScheduleTurnNode,
  client: OwnerScheduleTaintClient,
): Promise<VerifiedOwnerScheduleGrant | null> {
  if (
    (turn.source !== "SCHEDULE" && turn.source !== "ADMIN_RETRY") ||
    turn.chainDepth !== 0 ||
    turn.parentTurnId !== null ||
    isWatchClientTurnId(turn.clientTurnId)
  ) {
    return null;
  }
  const botUserId = turn.sokoBot?.userId ?? null;
  if (!botUserId) {
    return null;
  }
  if (
    turn.requestedByUserId !== null &&
    turn.requestedByUserId !== undefined &&
    turn.requestedByUserId !== botUserId
  ) {
    return null;
  }
  if (
    turn.askedByUserId !== null &&
    turn.askedByUserId !== undefined &&
    turn.askedByUserId !== botUserId
  ) {
    return null;
  }

  let classification = turn.classification;
  if (classification === undefined) {
    const stored = await runQuery<{ classification?: unknown } | null>(
      client.sokoBotTurn?.findUnique,
      {
        where: { id: turn.id },
        select: { classification: true },
      },
    );
    classification = stored?.classification;
  }
  const pinned = storedOwnerSchedulePolicy(classification);

  let schedule: ResolvedOwnerSchedule | null = null;
  let occurrencePrompt: string | null = null;

  if (pinned) {
    schedule = await runQuery<ResolvedOwnerSchedule | null>(
      client.sokoBotSchedule?.findFirst,
      {
        where: { id: pinned.scheduleId, sokoBotId: turn.sokoBotId },
        select: OWNER_SCHEDULE_TAINT_SELECT,
      },
    );
  } else if (turn.source === "SCHEDULE") {
    const run = await runQuery<{
      prompt?: string | null;
      schedule?: ResolvedOwnerSchedule | null;
    } | null>(client.sokoBotScheduleRun?.findFirst, {
      where: { turnId: turn.id, schedule: { sokoBotId: turn.sokoBotId } },
      select: {
        prompt: true,
        schedule: { select: OWNER_SCHEDULE_TAINT_SELECT },
      },
    });
    schedule = run?.schedule ?? null;
    occurrencePrompt = run?.prompt ?? null;
    if (!schedule) {
      const clientTurnId = turn.clientTurnId ?? null;
      const match = clientTurnId
        ? SCHEDULE_CLIENT_TURN_RE.exec(clientTurnId)
        : null;
      if (match?.[1]) {
        schedule = await runQuery<ResolvedOwnerSchedule | null>(
          client.sokoBotSchedule?.findFirst,
          {
            where: { id: match[1], sokoBotId: turn.sokoBotId },
            select: OWNER_SCHEDULE_TAINT_SELECT,
          },
        );
      }
    }
  } else if (turn.source === "ADMIN_RETRY") {
    const origin = await resolveSocialWriteOrigin(
      {
        id: turn.id,
        sokoBotId: turn.sokoBotId,
        source: turn.source,
        clientTurnId: turn.clientTurnId,
      },
      client as unknown as ScheduleSocialAuthorityClient,
    );
    if (
      origin.source === "SCHEDULE" &&
      origin.scheduleAuthority.kind === "schedule" &&
      !origin.scheduleAuthority.revoked
    ) {
      schedule = await runQuery<ResolvedOwnerSchedule | null>(
        client.sokoBotSchedule?.findFirst,
        {
          where: {
            id: origin.scheduleAuthority.scheduleId,
            sokoBotId: turn.sokoBotId,
          },
          select: OWNER_SCHEDULE_TAINT_SELECT,
        },
      );
      const run = await runQuery<{ prompt?: string | null } | null>(
        client.sokoBotScheduleRun?.findFirst,
        {
          where: {
            turnId: turn.id,
            schedule: { sokoBotId: turn.sokoBotId },
          },
          select: { prompt: true },
        },
      );
      occurrencePrompt = run?.prompt ?? null;
    }
  }

  if (
    !schedule ||
    schedule.sokoBotId !== turn.sokoBotId ||
    schedule.workspaceId !== turn.workspaceId
  ) {
    return null;
  }
  const revoked = await isScheduleAuthorityRevoked(
    schedule,
    client as unknown as OwnerAuthorityRevocationClient,
  );
  if (!isOwnerAuthoredCustomSchedule(schedule, { revoked })) {
    return null;
  }

  if (pinned) {
    return { schedule, allowedRoomIds: pinned.allowedRoomIds };
  }
  // Fallback only for pre-pin turns or unit tests that construct runs without
  // turn classification: resolve strictly from the occurrence's frozen prompt
  // (never live schedule.name).
  const channels = await loadOrgChannelsForScheduleResolution(
    turn.workspaceId,
    turn.sokoBotId,
    client,
  );
  return {
    schedule,
    allowedRoomIds: resolveOwnerScheduleDestinationRoomIds(
      occurrencePrompt ?? schedule.prompt,
      channels,
    ),
  };
}

async function verifyLiveInternalChannelRoom(
  turn: Pick<OwnerScheduleTurnNode, "sokoBotId" | "workspaceId">,
  roomId: string,
  client: OwnerScheduleTaintClient,
): Promise<boolean> {
  if (!UUID_RE.test(roomId)) return false;
  if (typeof client.chatRoom?.findFirst !== "function") return false;
  const organizationId = await resolveWorkspaceOrganizationId(
    turn.workspaceId,
    client,
  );
  if (!organizationId) return false;
  const room = await runQuery<OrgChannelRow | null>(client.chatRoom.findFirst, {
    where: {
      id: roomId,
      organizationId,
      archivedAt: null,
      kind: "channel",
      discoverability: { in: ["public", "private"] },
      sokoBotMembers: { some: { sokoBotId: turn.sokoBotId } },
    },
    select: {
      id: true,
      name: true,
      slug: true,
      kind: true,
      discoverability: true,
    },
  });
  return Boolean(room && isInternalChannelRoom(room));
}

async function isPostChatRoomAllowed(
  turn: OwnerScheduleTurnNode,
  grant: VerifiedOwnerScheduleGrant,
  rawInput: unknown,
  client: OwnerScheduleTaintClient,
): Promise<boolean> {
  if (
    typeof rawInput !== "object" ||
    rawInput === null ||
    typeof (rawInput as { roomId?: unknown }).roomId !== "string"
  ) {
    return false;
  }
  const roomId = (rawInput as { roomId: string }).roomId.trim();
  if (!grant.allowedRoomIds.includes(roomId)) return false;
  return verifyLiveInternalChannelRoom(turn, roomId, client);
}

async function isSendMessageRoomAllowed(
  turn: OwnerScheduleTurnNode,
  grant: VerifiedOwnerScheduleGrant,
  rawInput: unknown,
  client: OwnerScheduleTaintClient,
): Promise<{ allowed: boolean; detail?: string }> {
  if (typeof rawInput !== "object" || rawInput === null) {
    return { allowed: false, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL };
  }
  const record = rawInput as { to?: unknown; then?: unknown };
  // Never allow a web-tainted scheduled turn to register a reply watch (`then`)
  // that would spawn a fresh untainted background turn.
  if (typeof record.then === "string" && record.then.trim().length > 0) {
    return { allowed: false, detail: OWNER_SCHEDULE_WATCH_REFUSAL_DETAIL };
  }
  if (typeof record.to !== "string") {
    return { allowed: false, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL };
  }
  const rawTo = record.to.trim();
  // `@handle` targets a Coworker or person, never an internal channel.
  if (!rawTo || rawTo.startsWith("@")) {
    return { allowed: false, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL };
  }
  const needle = directChatNeedle(rawTo);
  const target = normalizeToken(
    needle.startsWith("#") ? needle.slice(1) : needle,
  );
  if (!target) {
    return { allowed: false, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL };
  }
  if (typeof client.chatRoom?.findMany !== "function") {
    return { allowed: false, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL };
  }
  const organizationId = await resolveWorkspaceOrganizationId(
    turn.workspaceId,
    client,
  );
  if (!organizationId) {
    return { allowed: false, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL };
  }
  // Align with `chat-message.ts:matching`: match by channel display `name`
  // (NFC-normalized, case-insensitive) and require an unambiguous single room
  // whose concrete ID is pinned in `grant.allowedRoomIds`.
  const rooms =
    (await runQuery<OrgChannelRow[]>(client.chatRoom.findMany, {
      where: {
        organizationId,
        archivedAt: null,
        kind: "channel",
        discoverability: { in: ["public", "private"] },
        sokoBotMembers: { some: { sokoBotId: turn.sokoBotId } },
      },
      select: {
        id: true,
        name: true,
        slug: true,
        kind: true,
        discoverability: true,
      },
    })) ?? [];
  const matches = rooms.filter(
    (room) =>
      isInternalChannelRoom(room) && normalizeToken(room.name) === target,
  );
  if (matches.length !== 1) {
    return { allowed: false, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL };
  }
  if (!grant.allowedRoomIds.includes(matches[0]!.id)) {
    return { allowed: false, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL };
  }
  return { allowed: true };
}

/**
 * Prompt-injection-safe taint allowance for top-level personal owner-authored
 * custom `SCHEDULE` turns (and verified admin retries of them):
 * - Allows create-only `upload_file` (blocks `overwrite: true`; persistence
 *   in `drive-writes.ts` also blocks replacing existing paths) and
 *   `generate_image`.
 * - Allows `post_chat` and watch-free room-targeted `send_message` ONLY to
 *   internal non-DM workspace channels whose concrete UUIDs were pinned from
 *   the occurrence's owner-authored prompt.
 * - Keeps every other tainted capability strictly refused.
 */
export async function evaluateOwnerScheduleWebTaint(
  turn: OwnerScheduleTurnNode,
  capability: SokoBotCapability,
  rawInput?: unknown,
  client: OwnerScheduleTaintClient = prisma,
): Promise<{ blocked: boolean; detail?: string }> {
  const isSafeArtifact = OWNER_SCHEDULE_ARTIFACT_SET.has(capability);
  const isChatPost =
    capability === "post_chat" || capability === "send_message";
  if (!isSafeArtifact && !isChatPost) {
    return { blocked: true };
  }
  const grant = await resolveOwnerScheduleGrantForTurn(turn, client);
  if (!grant) {
    return { blocked: true };
  }
  if (capability === "upload_file") {
    if (
      typeof rawInput === "object" &&
      rawInput !== null &&
      (rawInput as { overwrite?: unknown }).overwrite === true
    ) {
      return { blocked: true, detail: OWNER_SCHEDULE_OVERWRITE_REFUSAL_DETAIL };
    }
    return { blocked: false };
  }
  if (isSafeArtifact) {
    return { blocked: false };
  }
  if (capability === "post_chat") {
    const allowed = await isPostChatRoomAllowed(turn, grant, rawInput, client);
    return allowed
      ? { blocked: false }
      : { blocked: true, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL };
  }
  const result = await isSendMessageRoomAllowed(turn, grant, rawInput, client);
  return result.allowed
    ? { blocked: false }
    : {
        blocked: true,
        detail: result.detail ?? OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL,
      };
}

/**
 * Transaction-time recheck called inside `chat-post.ts` when committing a post
 * on a web-tainted non-CHAT turn: re-verifies the pinned owner-schedule grant,
 * live schedule revocation/expiry, pinned room ID allowlist, and live internal
 * org channel membership before inserting the message.
 */
export async function requireTaintedSchedulePostAllowed(
  tx: OwnerScheduleTaintClient,
  turnId: string,
  roomId: string,
): Promise<{ allowed: boolean; detail?: string }> {
  const turn = await runQuery<StoredTurnRow | null>(
    tx.sokoBotTurn?.findUnique,
    {
      where: { id: turnId },
      select: {
        id: true,
        sokoBotId: true,
        workspaceId: true,
        versionId: true,
        source: true,
        status: true,
        clientTurnId: true,
        parentTurnId: true,
        askedByUserId: true,
        requestedByUserId: true,
        chainDepth: true,
        classification: true,
        sokoBot: { select: { userId: true } },
      },
    },
  );
  if (!turn) {
    return { allowed: false, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL };
  }
  const grant = await resolveOwnerScheduleGrantForTurn(turn, tx);
  if (!grant) {
    return { allowed: false, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL };
  }
  if (!grant.allowedRoomIds.includes(roomId)) {
    return { allowed: false, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL };
  }
  const liveRoomOk = await verifyLiveInternalChannelRoom(turn, roomId, tx);
  if (!liveRoomOk) {
    return { allowed: false, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL };
  }
  return { allowed: true };
}

/**
 * Whether `turnId` is a verified personal owner-authored custom schedule turn
 * (used by `prepareTurn` so ordinary chat and eval control prompts remain
 * byte-for-byte unchanged).
 */
export async function isVerifiedOwnerScheduleTurn(
  turnId: string,
  client: OwnerScheduleTaintClient = prisma,
): Promise<boolean> {
  const turn = await runQuery<StoredTurnRow | null>(
    client.sokoBotTurn?.findUnique,
    {
      where: { id: turnId },
      select: {
        id: true,
        sokoBotId: true,
        workspaceId: true,
        versionId: true,
        source: true,
        status: true,
        clientTurnId: true,
        parentTurnId: true,
        askedByUserId: true,
        requestedByUserId: true,
        chainDepth: true,
        classification: true,
        sokoBot: { select: { userId: true } },
      },
    },
  );
  if (!turn) return false;
  if (turn.source !== "SCHEDULE" && turn.source !== "ADMIN_RETRY") {
    return false;
  }
  const grant = await resolveOwnerScheduleGrantForTurn(turn, client);
  return grant !== null;
}
