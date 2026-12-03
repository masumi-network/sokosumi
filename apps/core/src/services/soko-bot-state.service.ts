import type { Prisma } from "@sokosumi/database";
import { CMO_SOKO_BOT_VERSION_IDS } from "@sokosumi/soko-bot";
import {
  filterBotPendingDecisions,
  type PreprodTurnViewer,
} from "@/helpers/soko-bot-delegation-job";
import { canManageSokoBot } from "@/helpers/soko-bot-management";
import {
  ME_SOKO_BOT,
  memberSokoBot,
  type SokoBotSelector,
} from "@/helpers/soko-bot-resolver";
import { sokoBotWorkspaceAccessWhere } from "@/helpers/soko-bot-workspace-access";
import { sokoBotFace } from "@/lib/cuso-face";
import {
  createNetworkScope,
  type NetworkScope,
  sharedTxAsNetworkDb,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import {
  ACTIVE_TURN_STATUSES,
  FOREGROUND_TURN,
  safeMemoryRevision,
} from "@/services/soko-bot-control-plane.service";

/**
 * The bot a request reads. `me` keeps its single indexed read on the owner;
 * `id` resolves access first (live membership, someone else's personal bot
 * hidden) and then reads by id. An archived bot is visible by id, so its
 * console can offer reactivation; `me` hides it, as before.
 */
async function stateWhere(
  viewerUserId: string,
  workspaceId: string,
  selector: SokoBotSelector,
): Promise<Prisma.SokoBotWhereInput | null> {
  if (selector.kind === "me") {
    return { userId: viewerUserId, workspaceId, archivedAt: null };
  }
  const bot = await memberSokoBot(viewerUserId, workspaceId, selector);
  return bot ? { id: bot.id } : null;
}

/**
 * Is anything happening, in one indexed read for `me`.
 *
 * The console watches turns it did not start, so it has to poll often enough
 * to catch one that runs for a few seconds. Polling the full chat state that
 * often is not affordable, so this carries only what tells the client
 * whether to go and fetch it.
 */
export async function getSokoBotActivity(
  viewerUserId: string,
  workspaceId: string,
  selector: SokoBotSelector = ME_SOKO_BOT,
): Promise<{
  status: string;
  activeTurnId: string | null;
  lastTurnAt: Date | null;
  lastActivityAt: Date | null;
  id: string;
  userId: string | null;
  avatarSeed: string | null;
  avatarImageUrl: string | null;
  avatarCode: string | null;
} | null> {
  const where = await stateWhere(viewerUserId, workspaceId, selector);
  if (!where) return null;
  // One Prisma call, though not one SQL statement: the generator does not
  // enable `relationJoins`. Both predicates are indexed and the payload is a
  // few columns, which is what makes it affordable to ask every couple of
  // seconds.
  const bot = await prisma.sokoBot.findFirst({
    where,
    select: {
      status: true,
      lastTurnAt: true,
      lastActivityAt: true,
      id: true,
      userId: true,
      avatarSeed: true,
      avatarImageUrl: true,
      avatarCode: true,
      versionId: true,
      turns: {
        where: {
          ...FOREGROUND_TURN,
          status: { in: [...ACTIVE_TURN_STATUSES] },
        },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { id: true },
      },
    },
  });
  if (!bot) return null;
  return {
    status: bot.status,
    activeTurnId: bot.turns[0]?.id ?? null,
    lastTurnAt: bot.lastTurnAt,
    lastActivityAt: bot.lastActivityAt,
    id: bot.id,
    userId: bot.userId,
    avatarSeed: bot.avatarSeed,
    ...sokoBotFace(bot),
  };
}

/** The bot's schedules on the split layout, newest first, as the relation reads them. */
async function withSchedulesOnSplit<T extends { id: string }>(
  scope: NetworkScope,
  bot: T | null,
) {
  if (!bot) return null;
  const schedules = await scope.networkDb.sokoBotSchedule.findMany({
    where: { sokoBotId: bot.id },
    orderBy: { createdAt: "desc" },
  });
  return { ...bot, schedules };
}

/** The console's chat state, with whether the viewer may manage the bot. */
export async function getSokoBotState(
  viewerUserId: string,
  workspaceId: string,
  selector: SokoBotSelector = ME_SOKO_BOT,
  viewer: PreprodTurnViewer | null = { userId: viewerUserId },
) {
  const where = await stateWhere(viewerUserId, workspaceId, selector);
  if (!where) return null;
  const include = {
    memoryRevisions: { orderBy: { version: "desc" }, take: 1 },
    legacyMessages: {
      orderBy: { createdAt: "desc" },
      take: 200,
    },
    pendingDecisions: {
      where: { status: "PENDING", expiresAt: { gt: new Date() } },
      orderBy: { createdAt: "desc" },
      take: 10,
    },
  } satisfies Prisma.SokoBotInclude;
  // shortcut: every schedule run is Mainnet's until 30-5 runs Preprod's schedules
  const scope = createNetworkScope("mainnet");
  const bot = sharedTxAsNetworkDb(scope, scope.sharedDb)
    ? await prisma.sokoBot.findFirst({
        where,
        include: {
          ...include,
          schedules: { orderBy: { createdAt: "desc" } },
        },
      })
    : await withSchedulesOnSplit(
        scope,
        await prisma.sokoBot.findFirst({ where, include }),
      );
  if (!bot) return null;
  const pendingDecisions = bot.pendingDecisions
    ? await filterBotPendingDecisions(bot.pendingDecisions, bot.workspaceId, {
        viewer,
      })
    : bot.pendingDecisions;
  const memoryRevisions = (bot.memoryRevisions ?? []).map(safeMemoryRevision);
  return {
    ...bot,
    pendingDecisions,
    ...sokoBotFace(bot),
    memoryHash: memoryRevisions[0]?.hash ?? bot.memoryHash,
    memoryRevisions,
    viewerCanManage: await canManageSokoBot(viewerUserId, bot),
  };
}

/**
 * Project and workspace bots of a workspace the viewer belongs to, archived
 * ones included so a manager can reactivate them. Deleted bots stay hidden.
 */
export async function listSharedSokoBots(
  viewerUserId: string,
  workspaceId: string,
) {
  const bots = await prisma.sokoBot.findMany({
    where: {
      workspaceId,
      userId: null,
      deletedAt: null,
      workspace: {
        ...sokoBotWorkspaceAccessWhere(viewerUserId, workspaceId),
        organizationId: { not: null },
      },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      userId: true,
      workspaceId: true,
      name: true,
      projectId: true,
      avatarSeed: true,
      avatarImageUrl: true,
      avatarCode: true,
      status: true,
      archivedAt: true,
      sharedRoomId: true,
      versionId: true,
    },
  });
  const first = bots[0];
  // One role read covers every bot: they share the workspace's Organization.
  const viewerCanManage = first
    ? await canManageSokoBot(viewerUserId, first)
    : false;
  return bots.map(
    ({ userId: _userId, workspaceId: _workspaceId, versionId, ...bot }) => ({
      ...bot,
      ...sokoBotFace({ ...bot, versionId }),
      // Cuso as `CUSO_BOT_WHERE` finds him: a Project bot on CMO's version.
      cuso:
        bot.projectId !== null &&
        versionId !== null &&
        CMO_SOKO_BOT_VERSION_IDS.includes(versionId),
      scope:
        bot.projectId === null ? ("workspace" as const) : ("project" as const),
      viewerCanManage,
    }),
  );
}

/**
 * Where the bot's last failed foreground turn happened, for the person
 * reading it. A failed chat reply returns its message and room only when the
 * reader is a member of that room and the reply still exists; anything else
 * (scheduled or event work, a room they cannot open) returns nulls.
 */
export async function getSokoBotLastFailure(
  sokoBotId: string,
  viewerUserId: string,
): Promise<{ roomId: string | null; messageId: string | null } | null> {
  const turn = await prisma.sokoBotTurn.findFirst({
    where: { sokoBotId, parentTurnId: null, status: "FAILED" },
    orderBy: { createdAt: "desc" },
    select: {
      source: true,
      destinationRoomId: true,
      chatResponseMessageId: true,
    },
  });
  if (!turn) return null;
  const reply =
    turn.source === "CHAT" &&
    turn.chatResponseMessageId &&
    turn.destinationRoomId
      ? await prisma.chatRoomMessage.findFirst({
          where: {
            id: turn.chatResponseMessageId,
            roomId: turn.destinationRoomId,
            deletedAt: null,
            room: {
              archivedAt: null,
              userMembers: { some: { userId: viewerUserId } },
            },
          },
          select: { id: true, roomId: true },
        })
      : null;
  return reply
    ? { roomId: reply.roomId, messageId: reply.id }
    : { roomId: null, messageId: null };
}
