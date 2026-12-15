import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { createPrismaClient } from "@sokosumi/database/client";
import { afterAll, describe, expect, it } from "vitest";
import { testSchemaNames } from "@/test/split-layout";

import { membershipVisibleActiveRoomWhere } from "./helpers";
import {
  getChatRoomUnreadCounts,
  getChatRoomUnreadCountsAndThreads,
  listChatRoomUnreadThreads,
} from "./room-unread";

const url = process.env.DATABASE_URL;
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  url?.startsWith("postgres");
const db =
  enabled && url
    ? createPrismaClient(url, {
        schema: testSchemaNames().DATABASE_SCHEMA_SHARED,
      })
    : null;
afterAll(async () => {
  await db?.$disconnect();
});

const READER = `reader-${randomUUID()}`;
const PEER = `peer-${randomUUID()}`;
const ORG1 = `org1-${randomUUID()}`;
const ORG2 = `org2-${randomUUID()}`;
const PARTNER_ORG = `partner-${randomUUID()}`;
const COWORKER = `coworker-${randomUUID()}`;
const SOKO_BOT = randomUUID();

const ROOMS = {
  hostedExternal: randomUUID(),
  guestExternal: randomUUID(),
  publicChannel: randomUUID(),
  privateChannel: randomUUID(),
  otherOrgChannel: randomUUID(),
  matched: randomUUID(),
  personalHumanDirect: randomUUID(),
  personalCoworkerDirect: randomUUID(),
  personalSokoBotDirect: randomUUID(),
  orgCoworkerDirect: randomUUID(),
  orgSokoBotDirect: randomUUID(),
};
type RoomName = keyof typeof ROOMS;

class Rollback extends Error {}

// Opt-in real Postgres proof of the sidebar room rule. Foreign keys and
// triggers are off inside the rolled-back transaction, so the fixture holds
// only the rows the filter reads.
async function withRooms(run: (tx: Prisma.TransactionClient) => Promise<void>) {
  if (!db) throw new Error("Missing integration database");
  await db
    .$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(
          "SET LOCAL session_replication_role = replica",
        );
        const channel = async (
          name: RoomName,
          organizationId: string | null,
          discoverability: string,
          access: "member" | "guest" = "member",
        ) => {
          await tx.chatRoom.create({
            data: {
              id: ROOMS[name],
              organizationId,
              kind: "channel",
              name,
              slug: name.toLowerCase(),
              discoverability,
              createdByUserId: READER,
              userMembers: { create: { userId: READER, access } },
            },
          });
        };
        const direct = async (
          name: RoomName,
          organizationId: string | null,
          ai: { coworker?: boolean; sokoBot?: boolean } = {},
        ) => {
          await tx.chatRoom.create({
            data: {
              id: ROOMS[name],
              organizationId,
              kind: "direct",
              name,
              directKey: `${name}:${ROOMS[name]}`,
              createdByUserId: READER,
              userMembers: {
                create: [
                  { userId: READER },
                  ...(ai.coworker || ai.sokoBot ? [] : [{ userId: PEER }]),
                ],
              },
              ...(ai.coworker
                ? { coworkerMembers: { create: { coworkerId: COWORKER } } }
                : {}),
              ...(ai.sokoBot
                ? { sokoBotMembers: { create: { sokoBotId: SOKO_BOT } } }
                : {}),
            },
          });
        };

        await channel("hostedExternal", ORG1, "external");
        await channel("guestExternal", PARTNER_ORG, "external", "guest");
        await channel("publicChannel", ORG1, "public");
        await channel("privateChannel", ORG1, "private");
        await channel("otherOrgChannel", ORG2, "public");
        await channel("matched", null, "matched");
        await direct("personalHumanDirect", null);
        await direct("personalCoworkerDirect", null, { coworker: true });
        await direct("personalSokoBotDirect", null, { sokoBot: true });
        await direct("orgCoworkerDirect", ORG1, { coworker: true });
        await direct("orgSokoBotDirect", ORG1, { sokoBot: true });

        await run(tx);
        throw new Rollback();
      },
      { timeout: 20000 },
    )
    .catch((error: unknown) => {
      if (!(error instanceof Rollback)) throw error;
    });
}

async function sidebarRooms(
  tx: Prisma.TransactionClient,
  organizationId: string | null,
) {
  const rows = await tx.chatRoom.findMany({
    where: {
      userMembers: { some: { userId: READER } },
      ...membershipVisibleActiveRoomWhere(organizationId),
    },
    select: { id: true },
  });
  const names = new Map<string, string>(
    Object.entries(ROOMS).map(([name, id]) => [id, name]),
  );
  return rows.map((row) => names.get(row.id)).sort();
}

describe.skipIf(!enabled)("sidebar rooms against PostgreSQL", () => {
  it("shows the personal workspace its own AI Directs plus the rooms shown everywhere", async () => {
    await withRooms(async (tx) => {
      expect(await sidebarRooms(tx, null)).toEqual([
        "guestExternal",
        "hostedExternal",
        "matched",
        "personalCoworkerDirect",
        "personalHumanDirect",
        "personalSokoBotDirect",
      ]);
    });
  });

  it("shows the host Organization its Channels and AI Directs plus the rooms shown everywhere", async () => {
    await withRooms(async (tx) => {
      expect(await sidebarRooms(tx, ORG1)).toEqual([
        "guestExternal",
        "hostedExternal",
        "matched",
        "orgCoworkerDirect",
        "orgSokoBotDirect",
        "personalHumanDirect",
        "privateChannel",
        "publicChannel",
      ]);
    });
  });

  it("shows another Organization the hosted External channel but no personal AI Direct", async () => {
    await withRooms(async (tx) => {
      expect(await sidebarRooms(tx, ORG2)).toEqual([
        "guestExternal",
        "hostedExternal",
        "matched",
        "otherOrgChannel",
        "personalHumanDirect",
      ]);
    });
  });

  it("counts and previews threads joined by a reply or a mention", async () => {
    await withRooms(async (tx) => {
      const roomId = ROOMS.publicChannel;
      const ownReplyParent = randomUUID();
      const mentionedParent = randomUUID();
      const mentionedReplyParent = randomUUID();
      const lurkerParent = randomUUID();
      const olderMentionedReply = randomUUID();
      const readAt = new Date("2026-07-02T10:00:00Z");
      const unreadAt = new Date("2026-07-02T11:00:00Z");
      const parents = [
        ownReplyParent,
        mentionedParent,
        mentionedReplyParent,
        lurkerParent,
      ];
      await tx.chatRoomReadState.create({
        data: { roomId, userId: READER, createdAt: readAt, lastReadAt: readAt },
      });
      await tx.chatRoomMessage.createMany({
        data: [
          ...parents.map((id) => ({
            id,
            roomId,
            senderUserId: PEER,
            content: "parent",
            createdAt: readAt,
          })),
          {
            roomId,
            parentMessageId: ownReplyParent,
            senderUserId: READER,
            content: "own reply",
            createdAt: readAt,
          },
          {
            id: olderMentionedReply,
            roomId,
            parentMessageId: mentionedReplyParent,
            senderUserId: PEER,
            content: "earlier mention",
            createdAt: readAt,
          },
          {
            roomId,
            parentMessageId: lurkerParent,
            senderUserId: READER,
            content: "deleted own reply",
            createdAt: readAt,
            deletedAt: readAt,
          },
          ...parents.map((parentMessageId) => ({
            roomId,
            parentMessageId,
            senderUserId: PEER,
            content: "follow-up",
            createdAt: unreadAt,
          })),
        ],
      });
      await tx.chatRoomUserMention.createMany({
        data: [mentionedParent, olderMentionedReply].map((messageId) => ({
          messageId,
          userId: READER,
        })),
      });

      const page = [ROOMS.hostedExternal, roomId];
      const counts = await getChatRoomUnreadCounts(page, READER, tx);
      expect([...counts]).toEqual([
        [roomId, { channel: 0, thread: 3, total: 3 }],
      ]);

      const previews = await listChatRoomUnreadThreads(page, READER, tx);
      expect(
        previews
          .get(roomId)
          ?.threads.map((thread) => thread.parentMessageId)
          .sort(),
      ).toEqual([ownReplyParent, mentionedParent, mentionedReplyParent].sort());
    });
  });

  it("matches channel + thread counts (including late-responded mentions, mute breakthrough, and counts past the preview cap)", async () => {
    await withRooms(async (tx) => {
      const roomId = ROOMS.publicChannel;
      const beforeRead = new Date("2026-09-29T08:00:00.000Z");
      const readAt = new Date("2026-09-29T09:00:00.000Z");
      const afterRead = new Date("2026-09-29T10:00:00.000Z");

      const vendorId = randomUUID();
      const coworkerId = `coworker-${randomUUID()}`;
      await tx.vendor.create({
        data: { id: vendorId, slug: `v-${vendorId}`, name: "Vendor" },
      });
      await tx.coworker.create({
        data: {
          id: coworkerId,
          slug: `cw-${vendorId}`,
          name: "Coworker",
          vendorId,
        },
      });
      await tx.chatRoomReadState.create({
        data: {
          roomId,
          userId: READER,
          createdAt: beforeRead,
          lastReadAt: readAt,
        },
      });

      const sourceTop = randomUUID();
      const latePlaceholderTop = randomUUID();
      const unreadTop = randomUUID();
      const groupRenameTop = randomUUID();
      const mutedParent = randomUUID();
      const extraParents = Array.from({ length: 4 }, () => randomUUID());

      await tx.chatRoomMessage.createMany({
        data: [
          {
            id: sourceTop,
            roomId,
            senderUserId: READER,
            content: "ask coworker",
            createdAt: beforeRead,
          },
          {
            id: latePlaceholderTop,
            roomId,
            senderCoworkerId: coworkerId,
            content: "Thought finished after readAt",
            createdAt: beforeRead,
          },
          {
            id: unreadTop,
            roomId,
            senderUserId: PEER,
            content: "fresh top-level",
            createdAt: afterRead,
          },
          {
            id: groupRenameTop,
            roomId,
            senderUserId: null,
            content: "renamed",
            metadata: { groupNameChange: { from: "a", to: "b" } },
            createdAt: afterRead,
          },
          {
            id: mutedParent,
            roomId,
            senderUserId: READER,
            content: "muted thread",
            createdAt: beforeRead,
          },
          ...extraParents.map((id, i) => ({
            id,
            roomId,
            senderUserId: READER,
            content: `thread ${i}`,
            createdAt: beforeRead,
          })),
        ],
      });

      // Late-responded mention whose placeholder was created before readAt
      // but reached status='responded' after readAt -> must count as channel unread.
      await tx.chatRoomMention.create({
        data: {
          messageId: sourceTop,
          coworkerId,
          status: "responded",
          responseMessageId: latePlaceholderTop,
          createdAt: beforeRead,
          updatedAt: afterRead,
        },
      });

      // Muted thread: 1 ordinary reply (silenced) + 1 reply that @mentions READER (breaks through).
      await tx.chatRoomThreadReadState.create({
        data: {
          userId: READER,
          parentMessageId: mutedParent,
          lastReadAt: readAt,
          mutedAt: readAt,
        },
      });
      const mutedBreakthroughReply = randomUUID();
      await tx.chatRoomMessage.createMany({
        data: [
          {
            roomId,
            parentMessageId: mutedParent,
            senderUserId: PEER,
            content: "silenced chatter",
            createdAt: afterRead,
          },
          {
            id: mutedBreakthroughReply,
            roomId,
            parentMessageId: mutedParent,
            senderUserId: PEER,
            content: "direct mention breaks mute",
            createdAt: afterRead,
          },
          // 4 additional unread threads (more than preview cap 3)
          ...extraParents.map((parentMessageId) => ({
            roomId,
            parentMessageId,
            senderUserId: PEER,
            content: "unread reply",
            createdAt: afterRead,
          })),
        ],
      });
      await tx.chatRoomUserMention.create({
        data: { messageId: mutedBreakthroughReply, userId: READER },
      });

      const page = [ROOMS.hostedExternal, roomId];
      const counts = await getChatRoomUnreadCounts(page, READER, tx);
      // Channel: latePlaceholderTop + unreadTop = 2 (groupRenameTop excluded).
      // Thread: mutedBreakthroughReply + 4 extraParents = 5 (silenced chatter excluded).
      expect(counts.get(roomId)).toEqual({ channel: 2, thread: 5, total: 7 });

      const combined = await getChatRoomUnreadCountsAndThreads(
        page,
        READER,
        tx,
      );
      expect(combined.unreadCounts.get(roomId)).toEqual({
        channel: 2,
        thread: 5,
        total: 7,
      });
      // Preview list is capped at 3, while unreadThreadCount reports all 5.
      expect(combined.unreadThreads.get(roomId)?.threads).toHaveLength(3);
      expect(combined.unreadThreads.get(roomId)?.unreadThreadCount).toBe(5);
      expect(combined.unreadThreads.get(roomId)?.unreadThreadMentionCount).toBe(
        1,
      );
    });
  });
});
