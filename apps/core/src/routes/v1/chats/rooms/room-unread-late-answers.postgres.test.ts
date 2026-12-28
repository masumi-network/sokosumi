/**
 * Room unread finds late answers through `chat_room_mention."roomId"`. The
 * trigger `chat_room_mention_set_room` keeps it for every writer, one that
 * knows nothing of the column included, and the migration's backfill fills the
 * rows that are older than the trigger.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import prisma from "@/lib/db/prisma";

import {
  getChatRoomFirstUnreadMessage,
  getChatRoomUnreadCounts,
  sqlMessageAttentionAt,
} from "./room-unread";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const BACKFILL = readFileSync(
  new URL(
    "../../../../../../../packages/database/network-migrations/shared/migrations/20261228093012_chat_room_mention_room_backfill/migration.sql",
    import.meta.url,
  ),
  "utf8",
);

const READER = `late-reader-${randomUUID()}`;
const PEER = `late-peer-${randomUUID()}`;
const COWORKER = `late-coworker-${randomUUID()}`;
const VENDOR = randomUUID();
const [ROOM, OTHER_ROOM, UNREAD_ROOM] = [
  randomUUID(),
  randomUUID(),
  randomUUID(),
];
const ROOMS = [ROOM, OTHER_ROOM, UNREAD_ROOM];

const READ_AT = new Date("2026-09-29T09:00:00.000Z");
const at = (minutes: number) => new Date(READ_AT.getTime() + minutes * 60_000);

async function message(
  roomId: string,
  createdAt: Date,
  data: {
    senderUserId?: string;
    parentMessageId?: string;
    deletedAt?: Date;
    metadata?: PrismaRaw.InputJsonObject;
  } = {},
) {
  const row = await prisma.chatRoomMessage.create({
    data: {
      roomId,
      content: "text",
      createdAt,
      ...(data.senderUserId ? {} : { senderCoworkerId: COWORKER }),
      ...data,
    },
    select: { id: true },
  });
  return row.id;
}

/** A question and its mention, written the way Core writes them: no roomId. */
async function ask(
  roomId: string,
  answer: {
    responseMessageId?: string;
    status?: string;
    updatedAt?: Date;
  } = {},
) {
  const messageId = await message(roomId, at(-60), { senderUserId: READER });
  const mention = await prisma.chatRoomMention.create({
    data: { messageId, coworkerId: COWORKER, ...answer },
    select: { id: true },
  });
  return mention.id;
}

const roomOf = async (id: string) =>
  (await prisma.chatRoomMention.findUniqueOrThrow({ where: { id } })).roomId;

/** The rule itself, read from every message: the reference for the index. */
function unreadByRule() {
  return prisma.$queryRaw<Array<{ roomId: string; id: string }>>`
    SELECT message."roomId", message.id
    FROM ${sharedTable("chat_room_message")} message
    LEFT JOIN ${sharedTable("chat_room_read_state")} read_state
      ON read_state."roomId" = message."roomId" AND read_state."userId" = ${READER}
    WHERE message."roomId" = ANY(${ROOMS}::uuid[])
      AND message."parentMessageId" IS NULL
      AND message."deletedAt" IS NULL
      AND message.metadata->'groupNameChange' IS NULL
      AND message."senderUserId" IS DISTINCT FROM ${READER}
      AND ${sqlMessageAttentionAt(PrismaRaw.sql`message`)}
        > COALESCE(read_state."lastReadAt", '-infinity'::timestamp)
    ORDER BY message."createdAt", message.id
  `;
}

async function expectUnreadMatchesRule() {
  const expected = await unreadByRule();
  const counts = await getChatRoomUnreadCounts(ROOMS, READER, prisma);
  for (const roomId of ROOMS) {
    const inRoom = expected.filter((row) => row.roomId === roomId);
    expect(counts.get(roomId)?.channel ?? 0).toBe(inRoom.length);
    const first = await getChatRoomFirstUnreadMessage(roomId, READER, prisma);
    expect(first?.id).toBe(inRoom[0]?.id);
  }
  return expected.map((row) => row.id);
}

describe.skipIf(!enabled)("late answers in Room unread on PostgreSQL", () => {
  beforeAll(async () => {
    await prisma.user.createMany({
      data: [READER, PEER].map((id) => ({
        id,
        name: id,
        email: `${id}@example.com`,
        emailVerified: true,
        createdAt: READ_AT,
        updatedAt: READ_AT,
      })),
    });
    await prisma.vendor.create({
      data: { id: VENDOR, slug: `late-${VENDOR}`, name: "Vendor" },
    });
    await prisma.coworker.create({
      data: {
        id: COWORKER,
        slug: COWORKER,
        name: "Coworker",
        vendorId: VENDOR,
      },
    });
    await prisma.chatRoom.createMany({
      data: ROOMS.map((id) => ({
        id,
        kind: "channel",
        discoverability: "matched",
        name: "Late answers",
        slug: id,
        createdByUserId: READER,
      })),
    });
    // UNREAD_ROOM was never read: everything in it is unread as it is.
    await prisma.chatRoomReadState.createMany({
      data: [ROOM, OTHER_ROOM].map((roomId) => ({
        roomId,
        userId: READER,
        createdAt: at(-600),
        lastReadAt: READ_AT,
      })),
    });
  });

  // Each test brings its own messages; their mentions go with them.
  beforeEach(async () => {
    await prisma.chatRoomMessage.deleteMany({
      where: { roomId: { in: ROOMS } },
    });
  });

  afterAll(async () => {
    await prisma.chatRoom.deleteMany({ where: { id: { in: ROOMS } } });
    await prisma.coworker.deleteMany({ where: { id: COWORKER } });
    await prisma.vendor.deleteMany({ where: { id: VENDOR } });
    await prisma.user.deleteMany({ where: { id: { in: [READER, PEER] } } });
    await prisma.$disconnect();
  });

  it("fills the room for a writer that leaves it out, and follows the answer", async () => {
    const mentionId = await ask(ROOM);
    expect(await roomOf(mentionId)).toBe(ROOM);

    // Core answers in the asking room. If an answer ever sits elsewhere, its
    // own room is the one that must show it.
    const elsewhere = await message(OTHER_ROOM, at(-50));
    await prisma.chatRoomMention.update({
      where: { id: mentionId },
      data: {
        status: "responded",
        responseMessageId: elsewhere,
        updatedAt: at(5),
      },
    });
    expect(await roomOf(mentionId)).toBe(OTHER_ROOM);
    expect(await expectUnreadMatchesRule()).toEqual([elsewhere]);

    await prisma.chatRoomMessage.delete({ where: { id: elsewhere } });
    expect(await roomOf(mentionId)).toBe(ROOM);
  });

  it("refuses to move a message to another room, so its answer stays counted", async () => {
    const late = await message(ROOM, at(-40));
    const mentionId = await ask(ROOM, {
      status: "responded",
      responseMessageId: late,
      updatedAt: at(10),
    });

    await expect(
      prisma.chatRoomMessage.update({
        where: { id: late },
        data: { roomId: OTHER_ROOM },
      }),
    ).rejects.toThrow("cannot move to another room");
    // Writing the same room again is not a move.
    await prisma.chatRoomMessage.update({
      where: { id: late },
      data: { roomId: ROOM, content: "edited" },
    });

    expect(await roomOf(mentionId)).toBe(ROOM);
    expect(await expectUnreadMatchesRule()).toEqual([late]);
  });

  it("counts the messages the attention rule names, in every state of an answer", async () => {
    const late = await message(ROOM, at(-40));
    await ask(ROOM, {
      status: "responded",
      responseMessageId: late,
      updatedAt: at(10),
    });
    const lateAndNew = await message(ROOM, at(3));
    await ask(ROOM, {
      status: "responded",
      responseMessageId: lateAndNew,
      updatedAt: at(12),
    });
    const fromPeer = await message(ROOM, at(4), { senderUserId: PEER });
    const neverRead = await message(UNREAD_ROOM, at(-40));
    await ask(UNREAD_ROOM, {
      status: "responded",
      responseMessageId: neverRead,
      updatedAt: at(10),
    });

    // None of these is unread: answered before or exactly at the last read,
    // not answered yet, failed, deleted, a Thread reply, a Group name change.
    const quiet: Array<[string, string, Date]> = [
      [await message(ROOM, at(-40)), "responded", at(-5)],
      [await message(ROOM, at(-40)), "responded", READ_AT],
      [await message(ROOM, at(-40)), "sent", at(10)],
      [await message(ROOM, at(-40)), "failed", at(10)],
      [
        await message(ROOM, at(-40), { deletedAt: at(11) }),
        "responded",
        at(10),
      ],
      [
        await message(ROOM, at(-40), { parentMessageId: late }),
        "responded",
        at(10),
      ],
      [
        await message(ROOM, at(-40), {
          metadata: { groupNameChange: { from: "a", to: "b" } },
        }),
        "responded",
        at(10),
      ],
    ];
    for (const [responseMessageId, status, updatedAt] of quiet) {
      await ask(ROOM, { responseMessageId, status, updatedAt });
    }

    expect(await expectUnreadMatchesRule()).toEqual([
      ...[late, neverRead].sort(),
      lateAndNew,
      fromPeer,
    ]);
  });

  it("backfills older rows across batches, skips a held row and returns to it", async () => {
    const late = await message(ROOM, at(-40));
    await ask(ROOM, {
      status: "responded",
      responseMessageId: late,
      updatedAt: at(10),
    });
    await prisma.$executeRaw`
      WITH question AS (
        INSERT INTO ${sharedTable("chat_room_message")} (id, "roomId", "senderUserId", content, "createdAt")
        SELECT gen_random_uuid(), ${ROOM}::uuid, ${READER}, 'text', ${at(-60)}
        FROM generate_series(1, 1200)
        RETURNING id
      )
      INSERT INTO ${sharedTable("chat_room_mention")} (id, "messageId", "coworkerId", "updatedAt")
      SELECT gen_random_uuid(), id, ${COWORKER}, ${at(-60)} FROM question
    `;
    const mine = { message: { roomId: { in: ROOMS } } };
    const before = await prisma.chatRoomMention.findMany({
      where: mine,
      orderBy: { id: "asc" },
    });
    expect(before).toHaveLength(1201);
    expect(before.every((row) => row.roomId)).toBe(true);
    await prisma.chatRoomMention.updateMany({
      where: mine,
      data: { roomId: null, updatedAt: PrismaRaw.skip },
    });
    // The rows as they were before the migration, answer times included.
    await prisma.$executeRaw`
      UPDATE ${sharedTable("chat_room_mention")} mention SET "updatedAt" = old."updatedAt"
      FROM unnest(${before.map((row) => row.id)}::uuid[], ${before.map((row) => row.updatedAt)}::timestamp[]) old(id, "updatedAt")
      WHERE mention.id = old.id
    `;

    const connectionString = process.env.DATABASE_URL;
    const [migration, writer] = [
      new Client({ connectionString }),
      new Client({ connectionString }),
    ];
    await Promise.all([migration.connect(), writer.connect()]);
    try {
      // A live write holds the first row of the first batch.
      const held = before[0]?.id;
      await writer.query("BEGIN");
      await writer.query(
        `SELECT id FROM shared."chat_room_mention" WHERE id = $1 FOR UPDATE`,
        [held],
      );
      const backfill = migration.query(BACKFILL);
      await expect
        .poll(
          () =>
            prisma.chatRoomMention.findMany({
              where: { ...mine, roomId: null },
              select: { id: true },
            }),
          { timeout: 10_000 },
        )
        .toEqual([{ id: held }]);
      await writer.query("COMMIT");
      await backfill;
    } finally {
      await Promise.all([migration.end(), writer.end()]);
    }

    const after = await prisma.chatRoomMention.findMany({
      where: mine,
      orderBy: { id: "asc" },
    });
    expect(after).toEqual(before);
    expect(await expectUnreadMatchesRule()).toEqual([late]);
  });
});
