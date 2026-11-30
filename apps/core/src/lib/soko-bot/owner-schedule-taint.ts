import { type Prisma } from "@sokosumi/database";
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
  type TurnAuthorityNode,
} from "@/lib/soko-bot/owner-authority";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SCHEDULE_CLIENT_TURN_RE =
  /^schedule:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):/i;

const OWNER_SCHEDULE_ARTIFACT_SET: ReadonlySet<string> = new Set(
  SOKO_BOT_TAINTED_OWNER_SCHEDULE_ARTIFACT_CAPABILITIES,
);

/**
 * Common English words that must not authorize a bare unhashed/unquoted room
 * reference (e.g. "post to the team" matching a room named "the" or "team");
 * owners can still target such rooms explicitly via `#name`, `"name"`, or
 * `<name> channel`.
 */
const BARE_ROOM_NAME_STOPWORDS: ReadonlySet<string> = new Set([
  "all",
  "and",
  "any",
  "are",
  "bot",
  "both",
  "but",
  "can",
  "chat",
  "day",
  "each",
  "etc",
  "file",
  "for",
  "from",
  "had",
  "has",
  "have",
  "her",
  "here",
  "him",
  "his",
  "into",
  "its",
  "just",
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
  "room",
  "run",
  "send",
  "she",
  "some",
  "team",
  "than",
  "that",
  "the",
  "them",
  "then",
  "they",
  "this",
  "time",
  "two",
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
  "you",
]);

export const OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL =
  "After this scheduled run read the web or ran a command, it may only post to internal workspace channels explicitly named in the owner's schedule prompt. Report the draft to the owner in chat instead.";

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
 * rhythm, never a self-created system/bot or teammate schedule).
 *
 * - Built-in rhythms (`systemKey !== null`) return false.
 * - Rows with persisted `OwnerAuthority` (`authority != null`) must parse
 *   cleanly, originate from the owner (`owner_chat` or `owner_ui`), keep write
 *   scope (`scope !== "read_only"`), match this bot/workspace/schedule, match
 *   the bot's owner on personal bots, and be neither expired nor revoked.
 * - Legacy pre-OwnerAuthority rows (`authority == null`) require an enabled
 *   (or `runOnce`) custom row with `requestedByUserId` set, matching
 *   `sokoBot.userId` on personal bots.
 */
export function isOwnerAuthoredCustomSchedule(
  schedule: OwnerAuthoredScheduleCandidate,
  options?: { revoked?: boolean; now?: Date },
): boolean {
  if (schedule.systemKey !== null) return false;
  if (options?.revoked === true || isScheduleRowRevoked(schedule)) return false;
  const botUserId = schedule.sokoBot?.userId ?? null;
  // Shared workspace bots (`userId === null`) have no single owner and allow
  // any workspace member to edit schedules, so they never qualify for the
  // personal owner-authored custom-schedule budget or taint allowance.
  if (!botUserId) return false;
  if (schedule.authority !== null && schedule.authority !== undefined) {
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
  if (!schedule.requestedByUserId) return false;
  return schedule.requestedByUserId === botUserId;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizedCandidates(room: {
  name: string;
  slug?: string | null;
}): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [room.name, room.slug]) {
    if (typeof raw !== "string") continue;
    const collapsed = raw.trim().replace(/\s+/g, " ");
    if (!collapsed) continue;
    const key = collapsed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(collapsed);
  }
  return out;
}

const LEFT_BOUNDARY = "(?<![\\p{L}\\p{N}_-])";
const RIGHT_BOUNDARY = "(?![\\p{L}\\p{N}_-])";

/**
 * Deterministic check whether an immutable owner-authored schedule prompt or
 * name explicitly names `room`, preventing substring false positives (e.g.
 * room `"a"` matching `"make a graphic"` or `"art"` matching `"start"`).
 */
export function schedulePromptNamesRoom(
  text: string | null | undefined,
  room: { name: string; slug?: string | null },
): boolean {
  if (!text) return false;
  for (const candidate of normalizedCandidates(room)) {
    const pattern = escapeRegex(candidate).replace(/\\ /g, "\\s+");
    // 1. Explicit hash channel mention (#Everyone, #launch-team, #ai, #a).
    if (
      new RegExp(`${LEFT_BOUNDARY}#${pattern}${RIGHT_BOUNDARY}`, "iu").test(
        text,
      )
    ) {
      return true;
    }
    // 2. Quoted room name ("Launch team", 'Everyone', `Ops`).
    if (
      candidate.length >= 2 &&
      new RegExp(
        `${LEFT_BOUNDARY}["'\`“‘]${pattern}["'\`”’]${RIGHT_BOUNDARY}`,
        "iu",
      ).test(text)
    ) {
      return true;
    }
    if (candidate.length < 3) continue;
    // 3. Explicit `<room> channel` or `<room> room` phrase.
    if (
      new RegExp(
        `${LEFT_BOUNDARY}${pattern}\\s+(?:channel|room)${RIGHT_BOUNDARY}`,
        "iu",
      ).test(text)
    ) {
      return true;
    }
    // 4. Destination preposition (`to Everyone`, `in Launch team`, `into the Engineering`).
    if (
      !BARE_ROOM_NAME_STOPWORDS.has(candidate.toLowerCase()) &&
      new RegExp(
        `${LEFT_BOUNDARY}(?:in|into|to|channel|room)\\s+(?:the\\s+)?${pattern}${RIGHT_BOUNDARY}`,
        "iu",
      ).test(text)
    ) {
      return true;
    }
  }
  return false;
}

const OWNER_SCHEDULE_TAINT_SELECT = {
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

export type OwnerScheduleTaintClient = OwnerAuthorityRevocationClient & {
  sokoBotScheduleRun?: Pick<
    Prisma.TransactionClient["sokoBotScheduleRun"],
    "findFirst"
  >;
  sokoBotSchedule?: Pick<
    Prisma.TransactionClient["sokoBotSchedule"],
    "findFirst"
  >;
  workspace?: Pick<Prisma.TransactionClient["workspace"], "findUnique">;
  chatRoom?: Pick<
    Prisma.TransactionClient["chatRoom"],
    "findFirst" | "findMany"
  >;
};

interface ResolvedOwnerSchedule {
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

async function loadOwnerScheduleForTurn(
  turn: TurnAuthorityNode,
  client: OwnerScheduleTaintClient,
): Promise<ResolvedOwnerSchedule | null> {
  if (
    turn.source !== "SCHEDULE" ||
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
  let schedule: ResolvedOwnerSchedule | null = null;
  if (typeof client.sokoBotScheduleRun?.findFirst === "function") {
    const run = await client.sokoBotScheduleRun.findFirst({
      where: { turnId: turn.id, schedule: { sokoBotId: turn.sokoBotId } },
      select: { schedule: { select: OWNER_SCHEDULE_TAINT_SELECT } },
    });
    schedule = run?.schedule ?? null;
  }
  if (!schedule && typeof client.sokoBotSchedule?.findFirst === "function") {
    const clientTurnId = turn.clientTurnId ?? null;
    const match = clientTurnId
      ? SCHEDULE_CLIENT_TURN_RE.exec(clientTurnId)
      : null;
    if (match?.[1]) {
      schedule = await client.sokoBotSchedule.findFirst({
        where: { id: match[1], sokoBotId: turn.sokoBotId },
        select: OWNER_SCHEDULE_TAINT_SELECT,
      });
    }
  }
  if (
    !schedule ||
    schedule.sokoBotId !== turn.sokoBotId ||
    schedule.workspaceId !== turn.workspaceId
  ) {
    return null;
  }
  const revoked = await isScheduleAuthorityRevoked(schedule, client);
  if (!isOwnerAuthoredCustomSchedule(schedule, { revoked })) {
    return null;
  }
  return schedule;
}

function isInternalChannelRoom(room: {
  kind: string;
  discoverability?: string | null;
}): boolean {
  return (
    room.kind === "channel" &&
    (room.discoverability === "public" || room.discoverability === "private")
  );
}

function scheduleExplicitlyNamesRoom(
  schedule: Pick<ResolvedOwnerSchedule, "prompt" | "name">,
  room: { name: string; slug?: string | null },
): boolean {
  return (
    schedulePromptNamesRoom(schedule.prompt, room) ||
    schedulePromptNamesRoom(schedule.name, room)
  );
}

async function resolveWorkspaceOrganizationId(
  workspaceId: string,
  client: OwnerScheduleTaintClient,
): Promise<string | null> {
  if (typeof client.workspace?.findUnique !== "function") return null;
  const workspace = await client.workspace.findUnique({
    where: { id: workspaceId },
    select: { organizationId: true },
  });
  return workspace?.organizationId ?? null;
}

async function isPostChatRoomAllowed(
  turn: TurnAuthorityNode,
  schedule: ResolvedOwnerSchedule,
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
  if (!UUID_RE.test(roomId)) return false;
  if (typeof client.chatRoom?.findFirst !== "function") return false;
  const organizationId = await resolveWorkspaceOrganizationId(
    turn.workspaceId,
    client,
  );
  if (!organizationId) return false;
  const room = await client.chatRoom.findFirst({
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
  if (!room || !isInternalChannelRoom(room)) return false;
  return scheduleExplicitlyNamesRoom(schedule, room);
}

async function isSendMessageRoomAllowed(
  turn: TurnAuthorityNode,
  schedule: ResolvedOwnerSchedule,
  rawInput: unknown,
  client: OwnerScheduleTaintClient,
): Promise<boolean> {
  if (
    typeof rawInput !== "object" ||
    rawInput === null ||
    typeof (rawInput as { to?: unknown }).to !== "string"
  ) {
    return false;
  }
  const rawTo = (rawInput as { to: string }).to.trim();
  // `@handle` targets a Coworker or person, never an internal channel.
  if (!rawTo || rawTo.startsWith("@")) return false;
  const needle = directChatNeedle(rawTo);
  const target = (needle.startsWith("#") ? needle.slice(1) : needle)
    .trim()
    .toLowerCase();
  if (!target) return false;
  if (typeof client.chatRoom?.findMany !== "function") return false;
  const organizationId = await resolveWorkspaceOrganizationId(
    turn.workspaceId,
    client,
  );
  if (!organizationId) return false;
  const rooms = await client.chatRoom.findMany({
    where: {
      organizationId,
      archivedAt: null,
      kind: "channel",
      discoverability: { in: ["public", "private"] },
      sokoBotMembers: { some: { sokoBotId: turn.sokoBotId } },
      OR: [
        { name: { equals: target, mode: "insensitive" } },
        { slug: { equals: target, mode: "insensitive" } },
      ],
    },
    select: {
      id: true,
      name: true,
      slug: true,
      kind: true,
      discoverability: true,
    },
    take: 10,
  });
  const matches = rooms.filter(
    (room) =>
      isInternalChannelRoom(room) &&
      (room.name.trim().toLowerCase() === target ||
        (room.slug ?? "").trim().toLowerCase() === target),
  );
  if (matches.length !== 1) return false;
  return scheduleExplicitlyNamesRoom(schedule, matches[0]!);
}

/**
 * Prompt-injection-safe taint allowance for top-level owner-authored custom
 * `SCHEDULE` turns (`systemKey === null`, `chainDepth === 0`, `parentTurnId === null`):
 * - Allows safe workspace artifact creation (`upload_file`, `generate_image`).
 * - Allows `post_chat` and room-targeted `send_message` ONLY to an internal
 *   non-DM workspace channel explicitly named in the immutable owner-authored
 *   `SokoBotSchedule.prompt` (or `.name`).
 * - Keeps every other tainted capability (other rooms, DMs, Coworkers, email,
 *   schedules, social posts, ads, file deletion, skills, integrations) refused.
 */
export async function evaluateOwnerScheduleWebTaint(
  turn: TurnAuthorityNode,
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
  const schedule = await loadOwnerScheduleForTurn(turn, client);
  if (!schedule) {
    return { blocked: true };
  }
  if (isSafeArtifact) {
    return { blocked: false };
  }
  const allowed =
    capability === "post_chat"
      ? await isPostChatRoomAllowed(turn, schedule, rawInput, client)
      : await isSendMessageRoomAllowed(turn, schedule, rawInput, client);
  if (allowed) {
    return { blocked: false };
  }
  return { blocked: true, detail: OWNER_SCHEDULE_UNNAMED_ROOM_DETAIL };
}
