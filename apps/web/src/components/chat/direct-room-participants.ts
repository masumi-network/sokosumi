import { type ChatRoom, ChatRoomSokoBotScope } from "@sokosumi/core-client";
import {
  type ChatParticipantHoverProfile,
  getRoomParticipantPreviews,
} from "@/app/chat/components/room-helpers";
import { SOKO_BOT_ROUTE, sokoBotConsoleRoute } from "@/lib/soko-bot/constants";

/**
 * Direct avatars show peers, or the owner for Self Direct. With every peer
 * gone they show the Former members instead, so the row still says who the
 * Direct was with rather than falling back to a generic mark.
 */
export function getDirectParticipants(
  room: ChatRoom,
  currentUserId: string,
): ChatParticipantHoverProfile[] {
  const participants = getRoomParticipantPreviews(room).filter(
    (participant) =>
      room.isSelfDirect ||
      participant.kind === "coworker" ||
      participant.id !== currentUserId,
  );
  if (participants.length > 0) {
    return participants.slice(0, 3);
  }
  return room.formerUserMembers.slice(0, 3).map((member) => ({
    kind: "human",
    id: member.id,
    name: member.name || member.email,
    email: member.email,
    image: member.image,
    presence: "offline",
  }));
}

/**
 * Your own Soko Bot's id when the room is your Direct with it alone. Read
 * from the room, so the server knows it too, before any status poll.
 */
export function ownSokoBotIdOfDirect(
  room: ChatRoom,
  currentUserId: string,
): string | null {
  const bot = room.sokoBotMembers.find(
    ({ scope, ownerUserId }) =>
      scope === "personal" && ownerUserId === currentUserId,
  );
  return bot && isDirectWithSokoBot(room, currentUserId, bot.id)
    ? bot.id
    : null;
}

/** A Direct of you and one Soko Bot, which its row can say the status of. */
export function isDirectWithSokoBot(
  room: ChatRoom,
  currentUserId: string,
  sokoBotId: string,
): boolean {
  if (room.isSelfDirect || room.isReadOnly) return false;
  const participants = getDirectParticipants(room, currentUserId);
  return (
    participants.length === 1 &&
    participants[0]?.kind === "sokoBot" &&
    participants[0].id === sokoBotId
  );
}

/**
 * Settings/console href for the Soko Bot in a 1:1 Direct row, or `null` when
 * the viewer cannot configure that bot or the room is not a 1:1 bot Direct.
 */
export function sokoBotSettingsHrefOfDirect(
  room: ChatRoom,
  currentUserId: string | null | undefined,
): string | null {
  if (
    !currentUserId ||
    room.kind !== "direct" ||
    room.isGroupDirect ||
    room.isSelfDirect ||
    room.isReadOnly
  ) {
    return null;
  }
  const participants = getDirectParticipants(room, currentUserId);
  if (participants.length !== 1 || participants[0]?.kind !== "sokoBot") {
    return null;
  }
  const participantId = participants[0].id;
  const bot = room.sokoBotMembers.find((member) => member.id === participantId);
  if (!bot) {
    return null;
  }
  if (bot.scope === ChatRoomSokoBotScope.PERSONAL) {
    return bot.ownerUserId === currentUserId ? SOKO_BOT_ROUTE : null;
  }
  // Shared project/workspace consoles live at `/soko-bots/[id]`, which Core
  // opens only to members of an organization workspace (never guests).
  if (
    (bot.scope === ChatRoomSokoBotScope.PROJECT ||
      bot.scope === ChatRoomSokoBotScope.WORKSPACE) &&
    bot.ownerUserId === null &&
    room.organizationId !== null &&
    room.myAccess === "member"
  ) {
    return sokoBotConsoleRoute(bot.id);
  }
  return null;
}
