import "server-only";

import type { Session } from "@sokosumi/utils";
import { cacheLife } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { connection } from "next/server";

import { WORKSPACE_COLUMN_ROWS } from "@/app/projects/constants";
import { getRenderSessionResult, getSession } from "@/lib/auth/auth.server";
import { CoreAuthUnavailableError } from "@/lib/auth/errors";
import { PREFETCHED_CONTENT_STALE_SECONDS } from "@/lib/navigation/prefetched-content-stale-time";
import { chatRoomService } from "@/lib/services/chat-room.service";
import { notificationService } from "@/lib/services/notification.service";
import { sokoBotService } from "@/lib/services/soko-bot.service";
import { taskService } from "@/lib/services/task.service";
import { userService } from "@/lib/services/user.service";
import { workspaceAccessFrom } from "@/lib/workspace-gate";

import {
  SOKO_BOT_HOME_TASK_LIMIT,
  type SokoBotHomeRoom,
} from "./components/soko-bot-home-data";

/**
 * How much of the bot's Direct Home reads for the reader's latest question:
 * Core's newest 20 top-level messages, deleted ones included, no further page.
 */
const SOKO_BOT_ROOM_MESSAGE_LIMIT = 20;

/**
 * Wraps a read in a browser-only cache, so a link prefetch carries Home. A
 * read that throws is never kept: the page then renders fresh on the click,
 * with the same read uncached. A failure a read turns into a fallback value,
 * such as a missing bot or an empty room list, is kept for the stale window
 * until the refresh on mount replaces it.
 */
function withFreshFallback<T>(
  privateCached: () => Promise<T>,
  uncached: () => Promise<T>,
): Promise<T> {
  return privateCached().catch(async (error: unknown) => {
    unstable_rethrow(error);
    await connection();
    return uncached();
  });
}

type WorkspaceAccess = Awaited<
  ReturnType<typeof userService.getWorkspaceAccess>
>;

async function readHomeGate(
  sessionRead: Promise<Session | null>,
  readAccess: () => Promise<WorkspaceAccess>,
) {
  // The workspaces read authenticates from the cookie, so it runs beside the
  // session read instead of one round trip after it.
  const [session, access] = await Promise.all([sessionRead, readAccess()]);
  return {
    userId: session?.user.id ?? null,
    userName: session?.user.name ?? null,
    activeOrganizationId: session?.session.activeOrganizationId ?? null,
    gate: access?.gate ?? null,
    // Read here, inside the cache: a clock read while the page renders for
    // a prefetch would stop that prefetch.
    now: new Date(),
  };
}

type HomeGate = Awaited<ReturnType<typeof readHomeGate>>;

async function readPrivateCachedHomeGate(): Promise<HomeGate> {
  "use cache: private";
  cacheLife({ stale: PREFETCHED_CONTENT_STALE_SECONDS });
  // Thrown, never cached: an outage must not be kept as "signed out".
  // The frame's own reads: one each per request (`getRenderSessionResult`).
  const sessionRead = getRenderSessionResult().then((result) => {
    if (result.isErr()) {
      throw new CoreAuthUnavailableError(result.error.reason);
    }
    return result.value;
  });
  // A failed access read throws here, so a Core blip is not kept as "not set
  // up": the click would redirect to setup with nothing to repair it.
  return readHomeGate(sessionRead, () =>
    userService.getRenderWorkspaces().then(workspaceAccessFrom),
  );
}

/**
 * Who reads Home, in which workspace, and whether it is set up. The app frame
 * reads the session and workspaces too; both share one read per request.
 */
export function loadHomeGate(): Promise<HomeGate> {
  return withFreshFallback(readPrivateCachedHomeGate, () =>
    readHomeGate(getSession(), () =>
      userService.getWorkspaceAccess().catch(() => null),
    ),
  );
}

export type HomeScope = "workspace" | "owned";

function readHomeBot() {
  return sokoBotService
    .getMineWithLastFailure()
    .catch(() => ({ sokoBot: null, lastFailure: null }));
}

type HomeBot = Awaited<ReturnType<typeof readHomeBot>>;

async function readPrivateCachedHomeBot(): Promise<HomeBot> {
  "use cache: private";
  cacheLife({ stale: PREFETCHED_CONTENT_STALE_SECONDS });
  return readHomeBot();
}

/**
 * The reader's personal Soko Bot, or none. With the gate it is all the page's
 * first paint waits on for a reader without one: the setup screen.
 */
export function loadHomeBot(): Promise<HomeBot> {
  return withFreshFallback(readPrivateCachedHomeBot, readHomeBot);
}

async function readHomeTop(scope: HomeScope) {
  // Read beside the bot rather than one round trip after it, so the bot home
  // paints in the bot's round trip. Without a bot they go unused: accepted.
  //
  // The rooms are read only to find the bot's Direct. Outside this cache the
  // read shared the sidebar's per-request room list. React's per-request
  // cache does not reach into a "use cache" scope, so a fresh render now reads
  // the room list once more.
  const [rooms, needsYou, summary] = await Promise.all([
    chatRoomService
      .listRooms()
      .then(({ rooms }) => rooms)
      .catch(() => []),
    notificationService
      .readNeedsYou(WORKSPACE_COLUMN_ROWS)
      .catch((error: unknown) => {
        console.warn("Workspace column feed failed", { error });
        return null;
      }),
    // Window is session-derived in Core (`max(Session.updatedAt)`). No stamp.
    taskService.getActivitySummary({ scope }),
  ]);
  return { rooms, needsYou, summary };
}

type HomeTop = Awaited<ReturnType<typeof readHomeTop>>;

async function readPrivateCachedHomeTop(scope: HomeScope): Promise<HomeTop> {
  "use cache: private";
  cacheLife({ stale: PREFETCHED_CONTENT_STALE_SECONDS });
  return readHomeTop(scope);
}

/**
 * What the bot home paints with its greeting: the rooms (for the bot's
 * Direct, where the composer sends), and the counts its pills show beside
 * the composer. Pills streamed in later would move the prompts beside them.
 * `scope` counts the whole workspace in an org and the reader's own work in a
 * personal one.
 */
export function loadHomeTop(scope: HomeScope): Promise<HomeTop> {
  return withFreshFallback(
    () => readPrivateCachedHomeTop(scope),
    () => readHomeTop(scope),
  );
}

async function readHomeFeed(scope: HomeScope, botDirectId: string | null) {
  const [important, recentTasks, botRoom] = await Promise.all([
    chatRoomService.listImportantMessages().catch(() => []),
    taskService
      .listTasks({
        scope,
        sort: "updatedAt",
        limit: SOKO_BOT_HOME_TASK_LIMIT * 2,
      })
      .then(({ tasks }) => tasks)
      .catch(() => []),
    // The bot's Direct, for Home's row of the reader's latest chat with it,
    // read or not. It spends one of Core's per-user message reads; a failed
    // or throttled read shows no row. The Unread divider comes with the same
    // read, so whether the bot's welcome is still unread matches the
    // messages Home shows.
    // ponytail: one page only, so a question followed by 20 or more top-level
    // bot posts drops off; follow `nextCursor` if bots start posting that much.
    botDirectId
      ? chatRoomService
          .listMessages(botDirectId, { limit: SOKO_BOT_ROOM_MESSAGE_LIMIT })
          .then(
            ({ messages, firstUnreadMessageId }): SokoBotHomeRoom => ({
              roomId: botDirectId,
              messages,
              firstUnreadMessageId: firstUnreadMessageId ?? null,
            }),
          )
          .catch(
            (): SokoBotHomeRoom => ({
              roomId: botDirectId,
              messages: [],
              firstUnreadMessageId: null,
            }),
          )
      : null,
  ]);
  return { important, recentTasks, botRoom };
}

type HomeFeed = Awaited<ReturnType<typeof readHomeFeed>>;

async function readPrivateCachedHomeFeed(
  scope: HomeScope,
  botDirectId: string | null,
): Promise<HomeFeed> {
  "use cache: private";
  cacheLife({ stale: PREFETCHED_CONTENT_STALE_SECONDS });
  return readHomeFeed(scope, botDirectId);
}

/**
 * The bot home's day below the composer: important chats, the team's recent
 * Tasks and the bot's Direct (`botDirectId`, none when it has none yet). Read
 * once the bot is known, and streamed in after the first paint.
 */
export function loadHomeFeed(
  scope: HomeScope,
  botDirectId: string | null,
): Promise<HomeFeed> {
  return withFreshFallback(
    () => readPrivateCachedHomeFeed(scope, botDirectId),
    () => readHomeFeed(scope, botDirectId),
  );
}
