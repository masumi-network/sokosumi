import prisma from "@/lib/db/prisma";
import { type KeptInboxEntry, keptInbox } from "./kept-inbox";

/**
 * A personal Soko Bot's X direct messages of the last day. Contact capture is
 * the only reader of X DMs (X bills every event it returns); it keeps the new
 * ones here, on the bot's own X connection, and the hourly ingest, the
 * stand-up and search_inbox read them from here.
 */
export const X_INBOX_PROVIDER = "twitter";

/**
 * A room the owner's X DMs may be shown in: a direct room whose only person
 * is the owner, with no Coworker and no bot but their own.
 */
export function onlyOwnerAndBot(
  room: {
    kind: string;
    userMembers: readonly { userId: string }[];
    coworkerMembers: readonly unknown[];
    sokoBotMembers: readonly { sokoBotId: string }[];
  },
  who: { ownerId: string; sokoBotId: string },
): boolean {
  return (
    room.kind === "direct" &&
    room.userMembers.length === 1 &&
    room.userMembers[0]?.userId === who.ownerId &&
    room.coworkerMembers.length === 0 &&
    room.sokoBotMembers.every((member) => member.sokoBotId === who.sokoBotId)
  );
}

/** No room is the owner's own chat; otherwise the room must be theirs alone. */
export async function ownerPrivateRoom(
  roomId: string | null,
  who: { ownerId: string; sokoBotId: string },
): Promise<boolean> {
  if (!roomId) return true;
  const room = await prisma.chatRoom.findUnique({
    where: { id: roomId },
    select: {
      kind: true,
      userMembers: { select: { userId: true } },
      coworkerMembers: { select: { coworkerId: true } },
      sokoBotMembers: { select: { sokoBotId: true } },
    },
  });
  return room !== null && onlyOwnerAndBot(room, who);
}

/**
 * What an X tool does with direct messages, by its Composio slug. Any tool
 * about DMs or messages that does not say it only reads counts as a write,
 * so a tool Composio adds later is held back, not let through.
 */
export function xDmToolKind(tool: string): "read" | "write" | null {
  const slug = tool.trim().toUpperCase();
  if (!/^TWITTER_/.test(slug)) return null;
  if (!/(^|_)(DMS?|DIRECT_MESSAGES?|MESSAGES?)(_|$)/.test(slug)) return null;
  return /^TWITTER_(GET|RETRIEVE|LIST|LOOKUP|SEARCH|FETCH)_/.test(slug)
    ? "read"
    : "write";
}

export type XInboxEntry = KeptInboxEntry;

export const X_INBOX = keptInbox({
  provider: X_INBOX_PROVIDER,
  entriesKey: "xDms",
  seenKey: "xSeenIds",
  subject: "X DM",
  label: "X_DM",
});

export const xInboxEntries = X_INBOX.entries;
export const xInboxSeenIds = X_INBOX.seenIds;
export const keepXDms = X_INBOX.keep;
export const markXDmsSeen = X_INBOX.markSeen;
export const xInboxMessages = X_INBOX.messages;
export const xInboxMessageDetail = X_INBOX.detail;
