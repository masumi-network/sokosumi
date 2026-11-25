/** App Router shell for full-page chat (`/chat/...`). */
export const CHAT_APP_ROUTE_PREFIX = "/chat" as const;

/** In-app href for a chat room (`/chat/rooms/{id}`). */
export function chatRoomHref(roomId: string): string {
  return `${CHAT_APP_ROUTE_PREFIX}/rooms/${roomId}`;
}

/** The room id of a room page path (`/chat/rooms/{id}`, query ignored). */
export function roomIdFromPath(
  path: string | null | undefined,
): string | undefined {
  return path?.split("?")[0].match(/^\/chat\/rooms\/([^/]+)\/?$/)?.[1];
}

/**
 * Asks a room to open its edit dialog, on the room's own URL.
 *
 * The channel row's overflow menu sits in the app sidebar, which carries the
 * room and nothing else: no org roster, no coworkers, no membership role. The
 * dialog needs all three, and the room shell already loads them, so the row
 * sends the reader to the room and the room opens the dialog. Read once and
 * taken back off the URL, the same way `message` is.
 */
export const CHAT_EDIT_CHANNEL_PARAM = "edit";

/** In-app href for a channel, with its edit dialog asked to open. */
export function chatRoomEditHref(roomId: string): string {
  return `${chatRoomHref(roomId)}?${CHAT_EDIT_CHANNEL_PARAM}=1`;
}

/**
 * Asks a room to open its thread list, on the room's own URL.
 *
 * The sidebar lists at most three unread Threads under a room and states the
 * rest in an overflow row (ADR-0037). That row lives in the app sidebar, and
 * the thread list is a panel of the room, so it asks the way the edit dialog
 * is asked for. Read once and taken back off the URL.
 */
export const CHAT_THREAD_LIST_PARAM = "threads";

/** In-app href for a room, with its thread list asked to open. */
export function chatRoomThreadListHref(roomId: string): string {
  return `${chatRoomHref(roomId)}?${CHAT_THREAD_LIST_PARAM}=1`;
}

/**
 * Next.js BFF for room-keyed Core chat stream APIs.
 *
 * - `GET ${CHAT_API_PATH}?roomId=…` → Core `/v1/chats/rooms/{roomId}/stream/messages`
 * - `POST ${CHAT_API_PATH}` with `{ roomId, … }` → Core `/v1/chats/rooms/{roomId}/stream`
 * - `GET ${CHAT_API_PATH}/{roomId}/stream` → Core `/v1/chats/rooms/{roomId}/stream/active`
 */
export const CHAT_API_PATH = "/api/chat" as const;

/** Mobile Chats list route (mounted at `/chat/rooms`). */
export const CHAT_CHATS_LIST_PATH = `${CHAT_APP_ROUTE_PREFIX}/rooms` as const;

/** Every unread Thread across the reader's rooms (SOK-1159). */
export const CHAT_THREADS_PATH = `${CHAT_APP_ROUTE_PREFIX}/threads` as const;
/** The reader's "while you were away" across every room (chat signals). */
export const CHAT_CATCH_UP_PATH = `${CHAT_APP_ROUTE_PREFIX}/catch-up` as const;
/** Catch up's Saved tab: the reader's messages saved for later. */
export const CHAT_SAVED_PATH = `${CHAT_CATCH_UP_PATH}/saved` as const;
/** Catch up's Decisions tab: decisions across the reader's rooms, read or not. */
export const CHAT_DECISIONS_PATH = `${CHAT_CATCH_UP_PATH}/decisions` as const;
/** The Feed: messages that need the reader, across their rooms (feed mode). */
export const CHAT_FEED_PATH = `${CHAT_APP_ROUTE_PREFIX}/feed` as const;

/** Welcome home (notices land here). */
export const CHAT_WELCOME_PATH = CHAT_APP_ROUTE_PREFIX;

/** Mobile chrome surface for pathname-driven shell/header behavior. */
export type ChatChromeSurface = "home" | "chats" | "room" | "other-chat";

const CHAT_ROOM_PATHNAME_RE = /^\/chat\/rooms\/[^/]+/;

type SearchParamsLike =
  | URLSearchParams
  | { get?: (key: string) => string | null }
  | null
  | undefined;

export type NextSearchParamsRecord = Record<
  string,
  string | string[] | undefined
>;

function pathMatchesChatPrefix(pathname: string): boolean {
  return (
    pathname === CHAT_APP_ROUTE_PREFIX ||
    pathname.startsWith(`${CHAT_APP_ROUTE_PREFIX}/`)
  );
}

/** True for full-page `/chat` shell routes (and nested paths). */
export function isChatShellPathname(
  pathname: string | null | undefined,
): boolean {
  if (!pathname) {
    return false;
  }
  return pathMatchesChatPrefix(pathname);
}

/** True for `/chat/rooms/:roomId` (and nested room paths). */
export function isChatRoomPathname(
  pathname: string | null | undefined,
): boolean {
  if (!pathname) {
    return false;
  }
  return CHAT_ROOM_PATHNAME_RE.test(pathname);
}

/** True for the mobile Chats list route (`/chat/rooms`). */
export function isChatChatsPathname(
  pathname: string | null | undefined,
): boolean {
  if (!pathname) {
    return false;
  }
  return pathname === CHAT_CHATS_LIST_PATH;
}

function readSearchParam(
  searchParams: SearchParamsLike,
  key: string,
): string | null {
  if (!searchParams) {
    return null;
  }
  if (typeof searchParams.get === "function") {
    return searchParams.get(key);
  }
  return null;
}

function isWelcomeHomePathname(pathname: string | null | undefined): boolean {
  return pathname === CHAT_WELCOME_PATH || pathname === "/";
}

/**
 * Soft-land notice query — wins over the mobile list and must land on
 * Welcome (`/chat`).
 */
export function hasChatNoticeQuery(searchParams: SearchParamsLike): boolean {
  return readSearchParam(searchParams, "notice") != null;
}

/** Build `URLSearchParams` from a Next.js `searchParams` record. */
export function toURLSearchParamsFromRecord(
  params: NextSearchParamsRecord,
): URLSearchParams {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) {
      continue;
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        qs.append(key, entry);
      }
    } else {
      qs.set(key, value);
    }
  }
  return qs;
}

/** `pathname` or `pathname?query` (empty query omitted). */
export function pathWithSearch(
  pathname: string,
  searchParams: URLSearchParams,
): string {
  const search = searchParams.toString();
  return search.length > 0 ? `${pathname}?${search}` : pathname;
}

/** True when a Next.js searchParams record carries a notice key. */
export function hasChatNoticeFromRecord(
  params: NextSearchParamsRecord,
): boolean {
  return hasChatNoticeQuery(toURLSearchParamsFromRecord(params));
}

/**
 * Classifies chat mobile chrome by pathname (+ optional search).
 * Welcome home is `/chat`. The mobile chats list is `/chat/rooms`. Callers
 * outside chat still get `"other-chat"` (safe default for hamburger).
 * Do not treat `/` as a chat shell path — use `isChatShellPathname` for that.
 */
export function classifyChatChromeSurface(
  pathname: string | null | undefined,
  _searchParams?: SearchParamsLike,
): ChatChromeSurface {
  if (isChatRoomPathname(pathname)) {
    return "room";
  }

  if (isChatChatsPathname(pathname)) {
    return "chats";
  }

  if (isWelcomeHomePathname(pathname)) {
    return "home";
  }

  return "other-chat";
}
