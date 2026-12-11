import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  isOwnerAuthorityExpired,
  parseOwnerAuthority,
  SOKO_BOT_TAINTED_OWNER_SCHEDULE_ARTIFACT_CAPABILITIES,
  type SokoBotCapability,
} from "@sokosumi/soko-bot";
import {
  createNetworkScope,
  networkUsesSharedSchema,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { stripCustomSchedulePromptFraming } from "@/lib/soko-bot/custom-schedule-prompt";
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
  /^\[Schedule "[\s\S]*?" \(scheduleId [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:; [^)\]]*)?\)\.[^\]]*\]\s*/i;
const SCHEDULE_RUN_AUTH_HEADER_RE =
  /^\[Schedule "[^"\]]*" \(scheduleId ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:; (owner grant ([A-Za-z0-9._-]+)|standard))?\)\./i;

export type ScheduleRunOwnerAuthorization =
  | { kind: "owner"; grantId: string }
  | { kind: "standard" };

/**
 * Parses the claim-time owner-schedule authorization marker stamped by Core's
 * `scheduleRunPrompt` inside the immutable occurrence header. Returns `null`
 * only for pre-rollout occurrences or historical null-prompt rows that carry
 * no persisted claim-time marker.
 */
export function parseScheduleRunOwnerAuthorization(
  occurrencePrompt: string | null | undefined,
  expectedScheduleId: string,
): ScheduleRunOwnerAuthorization | null {
  if (typeof occurrencePrompt !== "string") return null;
  const match = SCHEDULE_RUN_AUTH_HEADER_RE.exec(occurrencePrompt);
  if (!match) return null;
  if (match[1]!.toLowerCase() !== expectedScheduleId.toLowerCase()) return null;
  if (!match[2]) return null;
  if (match[3]) {
    return { kind: "owner", grantId: match[3] };
  }
  if (match[2].toLowerCase() === "standard") {
    return { kind: "standard" };
  }
  return null;
}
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
  options?: {
    revoked?: boolean;
    now?: Date;
    /**
     * When resolving an unpinned/historical occurrence without a recorded
     * positive grant, require `persisted.issuedAt <= occurrenceCreatedAt` so a
     * later owner rewrite cannot retroactively bless an older non-owner run.
     */
    occurrenceCreatedAt?: Date | null;
  },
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
  if (persisted.unapprovedInstructionEdit === true) return false;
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
  if (options?.occurrenceCreatedAt && persisted.issuedAt) {
    const issuedMs = Date.parse(persisted.issuedAt);
    if (
      Number.isNaN(issuedMs) ||
      issuedMs > options.occurrenceCreatedAt.getTime()
    ) {
      return false;
    }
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
const AMBIGUOUS_NOUN_DELIVERY_WORDS: ReadonlySet<string> = new Set([
  "post",
  "report",
  "share",
  "drop",
]);
const NEGATION_WORD_RE =
  /^(?:not|never|avoid|skip|without|except|instead|rather|don't|don’t)$/i;
const SOURCE_VERB_BEFORE_IN_RE =
  /^(?:from|read|reading|check|checking|checked|fetch|fetching|fetched|pull|pulling|pulled|scan|scanning|scanned|review|reviewing|reviewed|inspect|inspecting|inspected|monitor|monitoring|monitored|watch|watching|watched|found|seen|logged|posted|shared|reported|sent|written|discussed|mentioned|raised|opened|filed|created|happened|changed)$/i;
const READ_OR_SOURCE_VERB_RE =
  /^(?:check|checking|read|reading|summarize|summarizing|review|reviewing|scan|scanning|fetch|fetching|pull|pulling|inspect|inspecting|monitor|monitoring|watch|watching|track|tracking|find|finding|search|searching|list|listing|count|counting|collect|collecting|gather|gathering|extract|extracting|look|looking|see|seeing|spot|spotting|catch|catching|detect|detecting|analyze|analyzing|audit|auditing|log|logging|note|noting)$/i;
const VERB_INTRODUCER_RE =
  /^(?:to|will|would|should|shall|can|could|must|may|might|please|always|also|just|simply|directly|automatically|then|immediately|only|go|help|try)$/i;
const CADENCE_ADVERB_RE =
  /^(?:daily|weekly|monthly|hourly|nightly|quarterly|annually)$/i;
const NOUN_PRECEDING_WORD_RE =
  /^(?:a|an|the|any|every|each|all|some|no|this|that|these|those|my|our|your|their|his|her|its|another|other|of|new|latest|recent|last|first|next|previous|prior|open|unread|pending|price|stock|market|revenue|sales|status|weekly|daily|monthly|hourly|quarterly|annual|final|draft|full|short|brief|slack|chat|channel|room|team|user|customer|client|internal|external|big|sudden|major|minor|single)$/i;
const CADENCE_ADVERBIAL_TAIL_RE =
  /\b(?:every|each)\s+(?:morning|evening|afternoon|night|day|weekday|week|month|hour|monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?$/i;
const DETERMINER_BEFORE_CONTENT_RE =
  /^(?:the|any|all|every|each|these|those|this|that|new|recent|latest|open|unread|existing|pending|my|our|their|of)$/i;
const STRONG_ROOM_CONTENT_NOUN_RE =
  /^(?:messages?|posts?|threads?|replies|reply|alerts?|conversations?|discussions?|mentions?|chats?|comments?|invoices?|tickets?|items?|approvals?|questions?|requests?)$/i;
const CONTEXTUAL_ROOM_CONTENT_NOUN_RE =
  /^(?:updates?|activity|notes?|issues?|deals?|numbers?|backlog|feedback|bugs?|events?|logs?|changes?|entries|records?|files?|docs?|documents?|links?)$/i;
const DOWNSTREAM_RECIPIENT_AFTER_TO_RE =
  /^(?:(?:the\s+)?(?:team|board|group|org|organization|company|leadership|execs|executives|founders|staff|everyone|all|channel|room|owner)|me|us|him|her|them|dm|dms|chat|slack|email|inbox|@[\p{L}\p{N}_-])(?![\p{L}\p{N}\p{M}])/iu;
const PURE_COORDINATION_GAP_RE =
  /^\s*(?:,\s*(?:(?:(?:and|&)\s+(?:also\s+)?|also\s+|plus\s+|as\s+well\s+as\s+))?|(?:(?:and|&)\s+(?:also\s+)?|also\s+|plus\s+|as\s+well\s+as\s+))$/i;
const TARGET_LIST_SEP_RE =
  /^\s*(?:,\s*(?:(?:(?:and|&)\s+(?:also\s+)?|also\s+|plus\s+|as\s+well\s+as\s+))?|(?:(?:and|&)\s+(?:also\s+)?|plus\s+|as\s+well\s+as\s+))/iu;
const COORDINATED_HEADER_PREP_RE = /^(?:to|in|into)\s+(?:the\s+)?/iu;
const ADDITIVE_VERB_PREFIX_RE =
  /(?:^|[\s,;—–-])(?:(?:and|&)\s+(?:also\s+)?|also|plus|as\s+well\s+as)\s*$/iu;

const DELIVERY_VERB_RE = new RegExp(
  `(?<![\\p{L}\\p{N}\\p{M}])(${DIRECT_DELIVERY_VERBS}|write|writing)(?![\\p{L}\\p{N}\\p{M}])`,
  "giu",
);
const TARGET_PREPOSITION_RE = /\b(to|in|into)\b(?:\s+the)?\s+/giu;
const DELIVERY_HEADER_RE =
  /(?:^|[\n.;])\s*(?:(?:delivery|destination|target)\s*(?:channel|room)?|(?:post|deliver|send|share|publish|report)\s+(?:to|in|into))\s*[:=]\s*/giu;

function isLikelyNounOccurrence(
  clause: string,
  verbStart: number,
  verb: string,
): boolean {
  if (!AMBIGUOUS_NOUN_DELIVERY_WORDS.has(verb)) return false;
  const before = clause.slice(0, verbStart);
  const subPrefix = (
    before.split(/(?:,|;|:|\band\b|\bthen\b|\bbut\b|\bor\b)/i).at(-1) ?? ""
  ).trim();
  if (!subPrefix) return false;
  if (CADENCE_ADVERBIAL_TAIL_RE.test(subPrefix)) return false;
  const words = subPrefix
    .split(/[\s()[\]{}"“”]+/)
    .filter((word) => word.length > 0);
  if (words.length === 0) return false;
  const prevWord = words[words.length - 1]!;
  // Clause-initial bare cadence adverbs ("Daily post the roundup to #Everyone")
  // introduce a delivery verb rather than modifying a noun, whereas "the daily
  // report" or "check daily report" carries a preceding determiner or read verb.
  if (words.length === 1 && CADENCE_ADVERB_RE.test(prevWord)) return false;
  if (VERB_INTRODUCER_RE.test(prevWord)) return false;
  if (NOUN_PRECEDING_WORD_RE.test(prevWord)) return true;
  if (words.some((word) => READ_OR_SOURCE_VERB_RE.test(word))) return true;
  return false;
}

function measureTargetListEndPos(
  lowerText: string,
  startPos: number,
  catalog: ChannelCatalog,
  options: { requireExplicitFormat: boolean },
): number | null {
  let cursor = startPos;
  let lastEnd: number | null = null;
  while (cursor < lowerText.length) {
    const matched = matchChannelAt(lowerText, cursor, catalog, options);
    if (!matched) break;
    lastEnd = matched.endPos;
    const sep = TARGET_LIST_SEP_RE.exec(lowerText.slice(matched.endPos));
    if (!sep) break;
    cursor = matched.endPos + sep[0].length;
  }
  return lastEnd;
}

function spanContainsChannelRef(
  span: string,
  catalog: ChannelCatalog,
): boolean {
  for (let i = 0; i < span.length; i++) {
    if (i > 0 && isWordChar(span[i - 1])) continue;
    const matched = matchChannelAt(span, i, catalog, {
      requireExplicitFormat: false,
    });
    if (matched) return true;
  }
  return false;
}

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
  options: {
    requireExplicitFormat: boolean;
    preposition: string;
    allowCoordinatedPreposition?: boolean;
  },
  excludedRoomIds: ReadonlySet<string>,
  allowedRoomIds: Set<string>,
): { lastEndPos: number | null; admittedCount: number } {
  let cursor = startPos;
  let lastEndPos: number | null = null;
  let admittedCount = 0;
  while (cursor < lowerText.length) {
    const matched = matchChannelAt(lowerText, cursor, catalog, {
      requireExplicitFormat: options.requireExplicitFormat,
    });
    if (!matched) break;
    lastEndPos = matched.endPos;
    if (matched.rooms.length === 1) {
      const room = matched.rooms[0]!;
      if (
        isInternalChannelRoom(room) &&
        room.botIsMember !== false &&
        !excludedRoomIds.has(room.id)
      ) {
        allowedRoomIds.add(room.id);
        admittedCount += 1;
      }
    }
    const sep = TARGET_LIST_SEP_RE.exec(lowerText.slice(matched.endPos));
    if (!sep) break;
    cursor = matched.endPos + sep[0].length;
    if (options.allowCoordinatedPreposition) {
      const prep = COORDINATED_HEADER_PREP_RE.exec(lowerText.slice(cursor));
      if (prep) cursor += prep[0].length;
    }
  }
  return { lastEndPos, admittedCount };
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
  const body = stripScheduleRunPromptHeader(
    stripCustomSchedulePromptFraming(occurrencePrompt),
  );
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
    const consumedHeaderRanges: Array<[number, number]> = [];
    let headerAdmittedRecipient = false;
    let headerMatch: RegExpExecArray | null;
    while ((headerMatch = DELIVERY_HEADER_RE.exec(clause)) !== null) {
      const targetStart = headerMatch.index + headerMatch[0].length;
      const collected = collectTargetListAt(
        clause,
        targetStart,
        catalog,
        {
          requireExplicitFormat: false,
          preposition: "header",
          allowCoordinatedPreposition: true,
        },
        globalExcluded,
        allowedRoomIds,
      );
      const consumedEnd = collected.lastEndPos ?? targetStart;
      if (collected.admittedCount > 0 || collected.lastEndPos !== null) {
        headerAdmittedRecipient = true;
      }
      consumedHeaderRanges.push([headerMatch.index, consumedEnd]);
      DELIVERY_HEADER_RE.lastIndex = consumedEnd;
    }
    let proseClause = clause;
    if (consumedHeaderRanges.length > 0) {
      let rebuilt = "";
      let cursor = 0;
      for (const [start, end] of consumedHeaderRanges) {
        if (start > cursor) rebuilt += clause.slice(cursor, start);
        rebuilt += " ; ";
        cursor = Math.max(cursor, end);
      }
      if (cursor < clause.length) rebuilt += clause.slice(cursor);
      proseClause = rebuilt;
    }

    DELIVERY_VERB_RE.lastIndex = 0;
    const verbMatches: Array<{ verb: string; start: number; end: number }> = [];
    let verbMatch: RegExpExecArray | null;
    while ((verbMatch = DELIVERY_VERB_RE.exec(proseClause)) !== null) {
      const verb = verbMatch[1]!.toLowerCase();
      if (isLikelyNounOccurrence(proseClause, verbMatch.index, verb)) continue;
      if (
        headerAdmittedRecipient &&
        !ADDITIVE_VERB_PREFIX_RE.test(proseClause.slice(0, verbMatch.index))
      ) {
        continue;
      }
      verbMatches.push({
        verb,
        start: verbMatch.index,
        end: verbMatch.index + verbMatch[0].length,
      });
    }
    for (let index = 0; index < verbMatches.length; index++) {
      const current = verbMatches[index]!;
      const requireExplicitFormat =
        current.verb === "write" || current.verb === "writing";
      const scopeEnd = Math.min(
        verbMatches[index + 1]?.start ?? proseClause.length,
        current.end + 160,
      );
      const scope = proseClause.slice(current.end, scopeEnd);
      TARGET_PREPOSITION_RE.lastIndex = 0;
      const prepMatches: Array<{
        preposition: string;
        index: number;
        middle: string;
        middleWords: string[];
        targetStart: number;
        targetEndPos: number | null;
        hasChannelTarget: boolean;
      }> = [];
      let prepMatch: RegExpExecArray | null;
      while ((prepMatch = TARGET_PREPOSITION_RE.exec(scope)) !== null) {
        const middle = scope.slice(0, prepMatch.index);
        const preposition = prepMatch[1]!.toLowerCase();
        const middleWords = middle
          .split(/[\s,()[\]{}:"“”]+/)
          .filter((word) => word.length > 0);
        const targetStart = current.end + prepMatch.index + prepMatch[0].length;
        const targetEndPos = measureTargetListEndPos(
          proseClause,
          targetStart,
          catalog,
          { requireExplicitFormat },
        );
        prepMatches.push({
          preposition,
          index: prepMatch.index,
          middle,
          middleWords,
          targetStart,
          targetEndPos,
          hasChannelTarget: targetEndPos !== null,
        });
      }
      let lastAcceptedTargetEndPos: number | null = null;
      for (const prep of prepMatches) {
        const { preposition, middle, middleWords, targetStart, targetEndPos } =
          prep;
        const maxMiddleWords = preposition === "in" ? 16 : 18;
        if (middleWords.length > maxMiddleWords) continue;
        if (middleWords.some((word) => NEGATION_WORD_RE.test(word))) {
          continue;
        }
        // Destination-first vs coordinated multi-destination: once this verb
        // scope has already accepted a channel destination, a later preposition
        // is admitted ONLY when purely coordinated right after it (e.g. "to
        // #Everyone and also to #Engineering"), never after object/source text
        // (e.g. "Post to #Everyone a summary of approvals in #Finance").
        if (lastAcceptedTargetEndPos !== null) {
          const gap = proseClause.slice(
            lastAcceptedTargetEndPos,
            current.end + prep.index,
          );
          if (!PURE_COORDINATION_GAP_RE.test(gap)) {
            continue;
          }
        }
        if (preposition === "in") {
          // Suppress an object-modifying `in <targetList>` (`middleWords.length > 0`,
          // not verb-adjacent like "Post in #Everyone what changed in #Finance")
          // whenever a later non-coordinated `in`/`to`/`into` in the same verb
          // scope targets a channel or group recipient (e.g. "Send the updates
          // in #Finance every morning to the team in #Everyone", "Post the
          // updates in #Finance every morning in #Everyone", "Share the thread
          // in #Finance with the team in #Everyone", "Post a summary of alerts
          // in #Finance and #Legal to #Everyone"). Purely coordinated
          // multi-destinations ("in #Everyone and also in #Engineering") remain allowed.
          const hasLaterNonCoordinatedDeliveryTarget =
            middleWords.length > 0 &&
            prepMatches.some((other) => {
              if (other.index <= prep.index) return false;
              if (
                targetEndPos !== null &&
                PURE_COORDINATION_GAP_RE.test(
                  proseClause.slice(targetEndPos, current.end + other.index),
                )
              ) {
                return false;
              }
              if (other.preposition === "in") {
                if (!other.hasChannelTarget) return false;
                const otherWordBeforeIn =
                  other.middleWords[other.middleWords.length - 1] ?? "";
                if (
                  SOURCE_VERB_BEFORE_IN_RE.test(otherWordBeforeIn) ||
                  STRONG_ROOM_CONTENT_NOUN_RE.test(otherWordBeforeIn)
                ) {
                  return false;
                }
                return true;
              }
              if (other.hasChannelTarget) return true;
              return DOWNSTREAM_RECIPIENT_AFTER_TO_RE.test(
                proseClause.slice(other.targetStart),
              );
            });
          if (hasLaterNonCoordinatedDeliveryTarget) continue;

          // Scope source-verb and room-content-noun checks to the phrase
          // directly preceding `in`: "Post updates from #Finance in #Everyone"
          // and "Post a summary of #Finance activity in #Everyone" already
          // bound their source to `#Finance`, so `in #Everyone` is the delivery
          // target; whereas "Send the updates in #Finance", "Post a summary of
          // messages in #Finance", and "Send what you read in #Finance" modify
          // the source noun/verb and must not authorize `#Finance`.
          const wordBeforeIn = middleWords[middleWords.length - 1] ?? "";
          if (SOURCE_VERB_BEFORE_IN_RE.test(wordBeforeIn)) {
            continue;
          }
          const middleBeforeNoun =
            wordBeforeIn.length > 0
              ? middle.slice(0, middle.lastIndexOf(wordBeforeIn))
              : middle;
          const alreadyHasSourceChannel = spanContainsChannelRef(
            middleBeforeNoun,
            catalog,
          );
          if (!alreadyHasSourceChannel) {
            if (STRONG_ROOM_CONTENT_NOUN_RE.test(wordBeforeIn)) {
              continue;
            }
            const prevWordBeforeNoun =
              middleWords[middleWords.length - 2] ?? "";
            if (
              CONTEXTUAL_ROOM_CONTENT_NOUN_RE.test(wordBeforeIn) &&
              (middleWords.includes("of") ||
                DETERMINER_BEFORE_CONTENT_RE.test(prevWordBeforeNoun))
            ) {
              continue;
            }
          }
        }
        collectTargetListAt(
          proseClause,
          targetStart,
          catalog,
          {
            requireExplicitFormat,
            preposition,
          },
          globalExcluded,
          allowedRoomIds,
        );
        if (targetEndPos !== null) {
          lastAcceptedTargetEndPos = targetEndPos;
        }
      }
    }
  }

  for (const id of globalExcluded) {
    allowedRoomIds.delete(id);
  }
  return [...allowedRoomIds].sort();
}

/** The split layout's reads, exported for their twin test. */
export const taintScheduleReads = { readTaintSchedule, readTaintRun };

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

// Schedules are Mainnet's: the taint check reads an owner's schedule in Mainnet's tables.
function taintScope() {
  return createNetworkScope("mainnet");
}

type TaintScheduleRow = Omit<ResolvedOwnerSchedule, "sokoBot"> & {
  botUserId: string | null;
};

function resolvedSchedule({
  botUserId,
  ...schedule
}: TaintScheduleRow): ResolvedOwnerSchedule {
  return { ...schedule, sokoBot: { userId: botUserId } };
}

/** The schedule with its bot's owner, on the split layout, where the bot is a shared row. */
async function readTaintSchedule(
  client: OwnerScheduleTaintClient,
  where: { id: string; sokoBotId: string },
): Promise<ResolvedOwnerSchedule | null> {
  const scope = taintScope();
  const [row] = await client.$queryRaw!<TaintScheduleRow[]>`
    SELECT s."id", s."sokoBotId", s."workspaceId", s."name", s."prompt",
      s."systemKey", s."requestedByUserId", s."enabled", s."runOnce",
      s."lastRunAt", s."authority", b."userId" AS "botUserId"
    FROM ${scope.networkTable("soko_bot_schedule")} s
    JOIN ${sharedTable("soko_bot")} b ON b."id" = s."sokoBotId"
    WHERE s."id" = ${where.id}::uuid AND s."sokoBotId" = ${where.sokoBotId}::uuid`;
  return row ? resolvedSchedule(row) : null;
}

/** The run of a turn with its schedule; see `readTaintSchedule`. */
async function readTaintRun(
  client: OwnerScheduleTaintClient,
  where: { turnId: string; sokoBotId: string },
) {
  const scope = taintScope();
  const [row] = await client.$queryRaw!<
    (TaintScheduleRow & { runPrompt: string | null; runCreatedAt: Date })[]
  >`
    SELECT r."prompt" AS "runPrompt", r."createdAt" AS "runCreatedAt",
      s."id", s."sokoBotId", s."workspaceId", s."name", s."prompt",
      s."systemKey", s."requestedByUserId", s."enabled", s."runOnce",
      s."lastRunAt", s."authority", b."userId" AS "botUserId"
    FROM ${scope.networkTable("soko_bot_schedule_run")} r
    JOIN ${scope.networkTable("soko_bot_schedule")} s ON s."id" = r."scheduleId"
    JOIN ${sharedTable("soko_bot")} b ON b."id" = s."sokoBotId"
    WHERE r."turnId" = ${where.turnId}::uuid AND s."sokoBotId" = ${where.sokoBotId}::uuid`;
  if (!row) return null;
  const { runPrompt, runCreatedAt, ...schedule } = row;
  return {
    prompt: runPrompt,
    createdAt: runCreatedAt,
    schedule: resolvedSchedule(schedule),
  };
}

/**
 * Minimal structural Prisma subset so unit-test stubs satisfy the client
 * without casts, unioned with real `prisma` / `Prisma.TransactionClient` so
 * authority bridge helpers need zero `as unknown as` casts.
 */
export interface StructuralOwnerScheduleTaintClient {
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
  $queryRaw?: Prisma.TransactionClient["$queryRaw"];
}

export type OwnerScheduleTaintClient =
  | Prisma.TransactionClient
  | typeof prisma
  | StructuralOwnerScheduleTaintClient;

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
  createdAt?: Date;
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
  /**
   * When re-checking a retry of an existing turn, pass its persisted
   * `classification.budgetClass`. If a turn already recorded a negative
   * decision (`budgetClass !== null` without `existingPolicy`), honor that
   * decision and never promote it after a later owner schedule edit.
   */
  recordedBudgetClass?: SokoBotTurnBudgetClass | null;
  /**
   * Creation time of the occurrence or failed turn. For unpinned/historical
   * occurrences, require `authority.issuedAt <= occurrenceCreatedAt` so a later
   * owner rewrite cannot retroactively bless an older run.
   */
  occurrenceCreatedAt?: Date | null;
  revoked?: boolean;
  existingPolicy?: OwnerSchedulePolicy | null;
  client?: OwnerScheduleTaintClient;
  now?: Date;
}): Promise<OwnerSchedulePolicy | null> {
  const hasExistingPositivePolicy =
    input.existingPolicy !== null &&
    input.existingPolicy !== undefined &&
    input.existingPolicy.scheduleId === input.schedule.id;

  // Honor an explicit recorded negative decision from a prior run: if the
  // failed turn recorded a post-pin `budgetClass` without `ownerSchedule`, a
  // later owner edit to the schedule must never retroactively promote it.
  if (
    !hasExistingPositivePolicy &&
    input.recordedBudgetClass !== undefined &&
    input.recordedBudgetClass !== null
  ) {
    return null;
  }

  // Honor the occurrence's persisted claim-time authorization decision when
  // present in the immutable Core schedule header: an occurrence claimed as
  // `standard` must never be promoted by a later owner approval, and an
  // occurrence claimed under `owner grant <grantId>` must still match the live
  // grantId (in addition to live revocation/expiry checks below).
  const claimedAuth = !hasExistingPositivePolicy
    ? parseScheduleRunOwnerAuthorization(
        input.occurrencePrompt,
        input.schedule.id,
      )
    : null;
  if (claimedAuth?.kind === "standard") {
    return null;
  }

  // Always intersect with live schedule authority (revocation, downgrade,
  // unapproved instruction edit, expiry). For unpinned/historical runs without
  // a persisted claim-time marker, also enforce `authority.issuedAt <=
  // occurrenceCreatedAt`.
  if (
    !isOwnerAuthoredCustomSchedule(input.schedule, {
      revoked: input.revoked,
      now: input.now,
      ...(hasExistingPositivePolicy || claimedAuth?.kind === "owner"
        ? {}
        : { occurrenceCreatedAt: input.occurrenceCreatedAt ?? null }),
    })
  ) {
    return null;
  }
  if (claimedAuth?.kind === "owner") {
    const liveAuthority = parseOwnerAuthority(input.schedule.authority);
    if (!liveAuthority || liveAuthority.grantId !== claimedAuth.grantId) {
      return null;
    }
  }
  if (hasExistingPositivePolicy && input.existingPolicy) {
    return {
      scheduleId: input.schedule.id,
      allowedRoomIds: [...input.existingPolicy.allowedRoomIds],
    };
  }
  const client: OwnerScheduleTaintClient = input.client ?? prisma;
  // Never fall back to live `schedule.prompt` when an occurrence has neither a
  // pinned policy nor a saved occurrence prompt: withhold room delivery for
  // that historical occurrence so later schedule edits cannot redirect it.
  if (
    typeof input.occurrencePrompt !== "string" ||
    input.occurrencePrompt.trim().length === 0
  ) {
    return {
      scheduleId: input.schedule.id,
      allowedRoomIds: [],
    };
  }
  const channels = await loadOrgChannelsForScheduleResolution(
    input.schedule.workspaceId,
    input.schedule.sokoBotId,
    client,
  );
  return {
    scheduleId: input.schedule.id,
    allowedRoomIds: resolveOwnerScheduleDestinationRoomIds(
      input.occurrencePrompt,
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
  createdAt?: Date;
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
  let turnCreatedAt = turn.createdAt ?? null;
  if (classification === undefined) {
    const stored = await runQuery<{
      classification?: unknown;
      createdAt?: Date;
    } | null>(client.sokoBotTurn?.findUnique, {
      where: { id: turn.id },
      select: { classification: true, createdAt: true },
    });
    classification = stored?.classification;
    turnCreatedAt = stored?.createdAt ?? turnCreatedAt;
  }
  const pinned = storedOwnerSchedulePolicy(classification);
  const recordedBudgetClass = storedTurnBudgetClass(classification);
  // Honor an explicit negative decision recorded at turn start: if the turn
  // persisted `classification.budgetClass` without `ownerSchedule`, never
  // fall back to live schedule authority/prompt.
  if (!pinned && recordedBudgetClass !== null) {
    return null;
  }

  let schedule: ResolvedOwnerSchedule | null = null;
  let occurrencePrompt: string | null = null;
  let occurrenceCreatedAt: Date | null = turnCreatedAt;

  if (pinned) {
    schedule = !networkUsesSharedSchema()
      ? await taintScheduleReads.readTaintSchedule(client, {
          id: pinned.scheduleId,
          sokoBotId: turn.sokoBotId,
        })
      : await runQuery<ResolvedOwnerSchedule | null>(
          client.sokoBotSchedule?.findFirst,
          {
            where: { id: pinned.scheduleId, sokoBotId: turn.sokoBotId },
            select: OWNER_SCHEDULE_TAINT_SELECT,
          },
        );
  } else if (turn.source === "SCHEDULE") {
    const run = !networkUsesSharedSchema()
      ? await taintScheduleReads.readTaintRun(client, {
          turnId: turn.id,
          sokoBotId: turn.sokoBotId,
        })
      : await runQuery<{
          prompt?: string | null;
          createdAt?: Date;
          schedule?: ResolvedOwnerSchedule | null;
        } | null>(client.sokoBotScheduleRun?.findFirst, {
          where: { turnId: turn.id, schedule: { sokoBotId: turn.sokoBotId } },
          select: {
            prompt: true,
            createdAt: true,
            schedule: { select: OWNER_SCHEDULE_TAINT_SELECT },
          },
        });
    schedule = run?.schedule ?? null;
    occurrencePrompt = run?.prompt ?? null;
    occurrenceCreatedAt = run?.createdAt ?? occurrenceCreatedAt;
    if (!schedule) {
      const clientTurnId = turn.clientTurnId ?? null;
      const match = clientTurnId
        ? SCHEDULE_CLIENT_TURN_RE.exec(clientTurnId)
        : null;
      if (match?.[1]) {
        schedule = !networkUsesSharedSchema()
          ? await taintScheduleReads.readTaintSchedule(client, {
              id: match[1],
              sokoBotId: turn.sokoBotId,
            })
          : await runQuery<ResolvedOwnerSchedule | null>(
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
      client as ScheduleSocialAuthorityClient,
    );
    if (
      origin.source === "SCHEDULE" &&
      origin.scheduleAuthority.kind === "schedule" &&
      !origin.scheduleAuthority.revoked
    ) {
      schedule = !networkUsesSharedSchema()
        ? await taintScheduleReads.readTaintSchedule(client, {
            id: origin.scheduleAuthority.scheduleId,
            sokoBotId: turn.sokoBotId,
          })
        : await runQuery<ResolvedOwnerSchedule | null>(
            client.sokoBotSchedule?.findFirst,
            {
              where: {
                id: origin.scheduleAuthority.scheduleId,
                sokoBotId: turn.sokoBotId,
              },
              select: OWNER_SCHEDULE_TAINT_SELECT,
            },
          );
      const run = !networkUsesSharedSchema()
        ? await taintScheduleReads.readTaintRun(client, {
            turnId: turn.id,
            sokoBotId: turn.sokoBotId,
          })
        : await runQuery<{
            prompt?: string | null;
            createdAt?: Date;
          } | null>(client.sokoBotScheduleRun?.findFirst, {
            where: {
              turnId: turn.id,
              schedule: { sokoBotId: turn.sokoBotId },
            },
            select: { prompt: true, createdAt: true },
          });
      occurrencePrompt = run?.prompt ?? null;
      occurrenceCreatedAt = run?.createdAt ?? occurrenceCreatedAt;
    }
  }

  if (
    !schedule ||
    schedule.sokoBotId !== turn.sokoBotId ||
    schedule.workspaceId !== turn.workspaceId
  ) {
    return null;
  }
  const claimedAuth = !pinned
    ? parseScheduleRunOwnerAuthorization(occurrencePrompt, schedule.id)
    : null;
  if (claimedAuth?.kind === "standard") {
    return null;
  }
  const revoked = await isScheduleAuthorityRevoked(
    schedule,
    client as OwnerAuthorityRevocationClient,
  );
  if (
    !isOwnerAuthoredCustomSchedule(schedule, {
      revoked,
      ...(pinned || claimedAuth?.kind === "owner"
        ? {}
        : { occurrenceCreatedAt }),
    })
  ) {
    return null;
  }
  if (claimedAuth?.kind === "owner") {
    const liveAuthority = parseOwnerAuthority(schedule.authority);
    if (!liveAuthority || liveAuthority.grantId !== claimedAuth.grantId) {
      return null;
    }
  }

  if (pinned) {
    return { schedule, allowedRoomIds: pinned.allowedRoomIds };
  }
  // Fallback only for pre-pin turns that still have a saved occurrence prompt:
  // when both `turn.classification.ownerSchedule` and `run.prompt` are missing,
  // fail closed and withhold room delivery rather than reading live
  // `schedule.prompt` (a later edit must never redirect an earlier occurrence).
  if (!occurrencePrompt || occurrencePrompt.trim().length === 0) {
    return { schedule, allowedRoomIds: [] };
  }
  const channels = await loadOrgChannelsForScheduleResolution(
    turn.workspaceId,
    turn.sokoBotId,
    client,
  );
  return {
    schedule,
    allowedRoomIds: resolveOwnerScheduleDestinationRoomIds(
      occurrencePrompt,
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
        createdAt: true,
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
        createdAt: true,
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
