import { z } from "@hono/zod-openapi";
import { getOrganizationMetadata } from "@sokosumi/utils";
import pLimit from "p-limit";
import prisma from "@/lib/db/prisma";
import { chatRoomSchema } from "@/schemas/chat-room.schema";
import { getChatRoomNeedsYouCounts } from "@/services/chat-signal-views.service";
import {
  type ChatRoomWithMembers,
  getChatRoomPinnedMessageCounts,
  getChatRoomSidebarFlags,
  getPeerInActiveOrganizationFlags,
  loadFormerDirectUserMembers,
  mapChatRoom,
} from "./helpers";
import { getChatRoomUnreadMentionCounts } from "./room-mention-counts";
import {
  getChatRoomUnreadCountsAndThreads,
  unreadCountFields,
} from "./room-unread";

/**
 * Rooms as the sidebar's list receives them: each with what is unread in it,
 * the reader's marks and its Organization's name, logo and website.
 */
export async function mapSidebarRooms(
  rooms: ChatRoomWithMembers[],
  userId: string,
  organizationId: string | null | undefined,
) {
  const roomIds = rooms.map((room) => room.id);
  const organizationIds = [
    ...new Set(
      rooms
        .map((room) => room.organizationId)
        .filter((id): id is string => id != null),
    ),
  ];
  const viewerReadStates = rooms.flatMap((room) =>
    room.readStates
      .filter((state) => state.userId === userId)
      .map((state) => ({
        roomId: room.id,
        lastReadAt: state.lastReadAt,
        markedUnreadAt: state.markedUnreadAt,
      })),
  );
  const roomReadAtByRoomId = new Map(
    viewerReadStates.map((state) => [state.roomId, state.lastReadAt]),
  );

  // Bound concurrent DB checkouts per request so sidebar polls do not saturate
  // Core's shared 10-connection pg.Pool.
  const limit = pLimit(4);

  const [
    { unreadCounts, unreadThreads },
    unreadMentionCounts,
    needsYouCounts,
    sidebarFlags,
    pinnedMessageCounts,
    peerInActiveOrganizationFlags,
    formerUserMembers,
    organizations,
  ] = await Promise.all([
    getChatRoomUnreadCountsAndThreads(roomIds, userId, prisma, limit),
    limit(() =>
      getChatRoomUnreadMentionCounts(
        roomIds,
        userId,
        prisma,
        roomReadAtByRoomId,
      ),
    ),
    limit(() => getChatRoomNeedsYouCounts(roomIds, userId, prisma)),
    getChatRoomSidebarFlags(
      roomIds,
      userId,
      prisma,
      rooms.flatMap((room) =>
        room.userMembers.filter((member) => member.userId === userId),
      ),
      viewerReadStates,
    ),
    limit(() => getChatRoomPinnedMessageCounts(roomIds, prisma)),
    limit(() =>
      getPeerInActiveOrganizationFlags(
        rooms,
        userId,
        organizationId ?? null,
        prisma,
      ),
    ),
    limit(() => loadFormerDirectUserMembers(rooms, prisma)),
    organizationIds.length > 0
      ? limit(() =>
          prisma.organization.findMany({
            where: { id: { in: organizationIds } },
            select: { id: true, name: true, logo: true, metadata: true },
          }),
        )
      : Promise.resolve(
          [] as Array<{
            id: string;
            name: string;
            logo: string | null;
            metadata: string | null;
          }>,
        ),
  ]);
  const organizationById = new Map(organizations.map((org) => [org.id, org]));

  return z.array(chatRoomSchema).parse(
    rooms.map((room) => {
      const flags = sidebarFlags.get(room.id);
      const organization = room.organizationId
        ? organizationById.get(room.organizationId)
        : undefined;
      return mapChatRoom(room, userId, {
        ...unreadCountFields(unreadCounts.get(room.id)),
        unreadThreads: unreadThreads.get(room.id),
        unreadMentionCount: unreadMentionCounts.get(room.id) ?? 0,
        unreadNeedsYouCount: needsYouCounts.get(room.id) ?? 0,
        starredAt: flags?.starredAt ?? null,
        pinnedMessageCount: pinnedMessageCounts.get(room.id) ?? 0,
        mutedAt: flags?.mutedAt ?? null,
        markedUnread: flags?.markedUnread ?? false,
        organizationName: organization?.name ?? null,
        organizationLogo: organization?.logo ?? null,
        organizationWebsiteUrl: organization
          ? getOrganizationMetadata(organization.metadata).url
          : null,
        peerInActiveOrganization:
          peerInActiveOrganizationFlags.get(room.id) ?? false,
        formerUserMembers: formerUserMembers.get(room.id),
      });
    }),
  );
}
