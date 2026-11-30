/**
 * The Feed against a real database: which messages need the viewer, the
 * position cursor, and the unread count. Signals are written straight to
 * the store, so Jev does not run.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import prisma from "@/lib/db/prisma";
import { readerRooms } from "@/services/chat-signal-views.service";
import { listChatFeed } from "./chat-feed.service";

vi.mock("@/services/chat-signal-views.service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/services/chat-signal-views.service")
    >();
  return { ...actual, readerRooms: vi.fn(actual.readerRooms) };
});

vi.mock("@/lib/ably/publish", () => ({
  publishChatRoomsChanged: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/helpers/chat-room-message-realtime", () => ({
  publishChatRoomMessageRealtimeById: vi.fn().mockResolvedValue(undefined),
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const alice = randomUUID();
const bob = randomUUID();
const carla = randomUUID();
const organizationId = randomUUID();
const workspaceId = randomUUID();
const botId = randomUUID();
const channelId = randomUUID();
const mutedChannelId = randomUUID();
const bobDirectId = randomUUID();
const botDirectId = randomUUID();
const MINUTE = 60 * 1000;
const start = Date.now() - 60 * MINUTE;
const at = (minute: number) => new Date(start + minute * MINUTE);

async function message(input: {
  roomId: string;
  minute: number;
  senderUserId?: string;
  senderSokoBotId?: string;
  mentions?: string[];
  deletedAt?: Date;
  parentMessageId?: string;
}): Promise<string> {
  const created = await prisma.chatRoomMessage.create({
    data: {
      roomId: input.roomId,
      senderUserId: input.senderUserId ?? null,
      senderSokoBotId: input.senderSokoBotId ?? null,
      content: `message at ${input.minute}`,
      createdAt: at(input.minute),
      deletedAt: input.deletedAt ?? null,
      parentMessageId: input.parentMessageId ?? null,
      userMentionsAsSource: {
        create: (input.mentions ?? []).map((userId) => ({ userId })),
      },
    },
  });
  return created.id;
}

/** A message Jev read as a question addressed to `addressee`. */
async function question(input: {
  roomId: string;
  minute: number;
  senderUserId: string;
  addressee: string;
}): Promise<{ messageId: string; signalId: string }> {
  const messageId = await message(input);
  const signal = await prisma.chatMessageSignal.create({
    data: {
      messageId,
      roomId: input.roomId,
      state: "tagged",
      probabilities: { question: 0.95 },
      addressedUserIds: [input.addressee],
      taggedAt: at(input.minute),
    },
  });
  return { messageId, signalId: signal.id };
}

/**
 * The Soko Bot's answer to `sourceMessageId`, linked the way a turn links it.
 * A turn links its Thought placeholder at once and marks it `responded` when
 * the answer is complete.
 */
async function botAnswer(input: {
  roomId: string;
  minute: number;
  sourceMessageId: string;
  status?: "pending" | "failed" | "responded";
}): Promise<string> {
  const answer = await message({
    roomId: input.roomId,
    minute: input.minute,
    senderSokoBotId: botId,
  });
  await prisma.chatRoomMention.create({
    data: {
      messageId: input.sourceMessageId,
      sokoBotId: botId,
      responseMessageId: answer,
      status: input.status ?? "responded",
    },
  });
  return answer;
}

async function allPages(take: number): Promise<string[]> {
  const ids: string[] = [];
  let after: { createdAt: Date; id: string } | undefined;
  for (;;) {
    const page = await listChatFeed(alice, organizationId, { after, take });
    ids.push(...page.items.map((item) => item.message.id));
    const last = page.items.at(-1)?.message;
    if (!page.hasMore || !last) return ids;
    after = { createdAt: last.createdAt, id: last.id };
  }
}

describe.runIf(enabled)("chat feed on PostgreSQL", () => {
  const expected: Record<string, string> = {};
  const excluded: Record<string, string> = {};

  beforeAll(async () => {
    for (const [id, name] of [
      [alice, "Alice"],
      [bob, "Bob"],
      [carla, "Carla"],
    ] as const) {
      await prisma.user.create({
        data: {
          id,
          name,
          email: `feed-${id}@sokosumi.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
    }
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: "Feed test",
        slug: `feed-${organizationId}`,
      },
    });
    await prisma.member.createMany({
      data: [alice, bob, carla].map((userId) => ({ userId, organizationId })),
    });
    await prisma.workspace.create({ data: { id: workspaceId, userId: alice } });
    await prisma.sokoBot.create({
      data: { id: botId, userId: alice, workspaceId },
    });
    const readEarlier = (userIds: string[]) =>
      userIds.map((userId) => ({
        userId,
        lastReadAt: at(-10),
        createdAt: at(-20),
      }));
    await prisma.chatRoom.create({
      data: {
        id: channelId,
        organizationId,
        name: "launch",
        slug: `launch-${channelId.slice(0, 8)}`,
        kind: "channel",
        discoverability: "public",
        createdByUserId: alice,
        userMembers: {
          create: [alice, bob, carla].map((userId) => ({ userId })),
        },
        sokoBotMembers: { create: { sokoBotId: botId } },
        readStates: { create: readEarlier([alice, bob, carla]) },
      },
    });
    await prisma.chatRoom.create({
      data: {
        id: mutedChannelId,
        organizationId,
        name: "random",
        slug: `random-${mutedChannelId.slice(0, 8)}`,
        kind: "channel",
        discoverability: "public",
        createdByUserId: bob,
        userMembers: {
          create: [{ userId: alice, mutedAt: at(-30) }, { userId: bob }],
        },
      },
    });
    await prisma.chatRoom.create({
      data: {
        id: bobDirectId,
        organizationId,
        name: "Alice, Bob",
        kind: "direct",
        directKey: `feed:${bobDirectId}`,
        createdByUserId: alice,
        userMembers: { create: [alice, bob].map((userId) => ({ userId })) },
      },
    });
    await prisma.chatRoom.create({
      data: {
        id: botDirectId,
        organizationId,
        name: "Alice's assistant",
        kind: "direct",
        directKey: `feed:${botDirectId}`,
        createdByUserId: alice,
        userMembers: { create: { userId: alice } },
        sokoBotMembers: { create: { sokoBotId: botId } },
      },
    });

    excluded.chatter = await message({
      roomId: channelId,
      minute: 1,
      senderUserId: bob,
    });
    expected.mention = await message({
      roomId: channelId,
      minute: 2,
      senderUserId: bob,
      mentions: [alice],
    });
    // Same instant as the mention: the cursor must keep both.
    expected.question = (
      await question({
        roomId: channelId,
        minute: 2,
        senderUserId: carla,
        addressee: alice,
      })
    ).messageId;
    const corrected = await question({
      roomId: channelId,
      minute: 3,
      senderUserId: carla,
      addressee: alice,
    });
    await prisma.chatMessageSignalCorrection.create({
      data: {
        signalId: corrected.signalId,
        userId: alice,
        tag: "question",
        applies: false,
      },
    });
    excluded.corrected = corrected.messageId;
    excluded.questionForBob = (
      await question({
        roomId: channelId,
        minute: 4,
        senderUserId: carla,
        addressee: bob,
      })
    ).messageId;
    excluded.own = await message({
      roomId: channelId,
      minute: 5,
      senderUserId: alice,
      mentions: [bob],
    });
    expected.answerToAlice = await botAnswer({
      roomId: channelId,
      minute: 6,
      sourceMessageId: excluded.own,
    });
    const bobAsks = await message({
      roomId: channelId,
      minute: 7,
      senderUserId: bob,
    });
    excluded.answerToBob = await botAnswer({
      roomId: channelId,
      minute: 8,
      sourceMessageId: bobAsks,
    });
    expected.direct = await message({
      roomId: bobDirectId,
      minute: 9,
      senderUserId: bob,
    });
    excluded.ownDirect = await message({
      roomId: bobDirectId,
      minute: 10,
      senderUserId: alice,
    });
    excluded.deletedDirect = await message({
      roomId: bobDirectId,
      minute: 11,
      senderUserId: bob,
      deletedAt: at(12),
    });
    const aliceAsksBot = await message({
      roomId: botDirectId,
      minute: 13,
      senderUserId: alice,
    });
    excluded.botDirectAnswer = await botAnswer({
      roomId: botDirectId,
      minute: 14,
      sourceMessageId: aliceAsksBot,
    });
    const aliceAsksAgain = await message({
      roomId: channelId,
      minute: 16,
      senderUserId: alice,
    });
    excluded.pendingAnswer = await botAnswer({
      roomId: channelId,
      minute: 17,
      sourceMessageId: aliceAsksAgain,
      status: "pending",
    });
    const aliceAsksOnceMore = await message({
      roomId: channelId,
      minute: 18,
      senderUserId: alice,
    });
    excluded.failedAnswer = await botAnswer({
      roomId: channelId,
      minute: 19,
      sourceMessageId: aliceAsksOnceMore,
      status: "failed",
    });
    excluded.muted = await message({
      roomId: mutedChannelId,
      minute: 15,
      senderUserId: bob,
      mentions: [alice],
    });
  });

  afterAll(async () => {
    await prisma.chatRoom.deleteMany({
      where: {
        id: { in: [channelId, mutedChannelId, bobDirectId, botDirectId] },
      },
    });
    await prisma.sokoBot.deleteMany({ where: { id: botId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.user.deleteMany({
      where: { id: { in: [alice, bob, carla] } },
    });
  });

  it("lists what needs the viewer, newest first, and nothing else", async () => {
    const page = await listChatFeed(alice, organizationId, { take: 50 });
    const ids = page.items.map((item) => item.message.id);
    expect(ids).toEqual([
      expected.direct,
      expected.answerToAlice,
      ...[expected.mention, expected.question].sort().reverse(),
    ]);
    for (const [name, id] of Object.entries(excluded)) {
      expect(ids, name).not.toContain(id);
    }
    expect(page.hasMore).toBe(false);
    expect(page.items[0]).toMatchObject({
      lane: "feed",
      room: { id: bobDirectId, kind: "direct" },
    });
  });

  it("says why each message is there and what to read before it", async () => {
    const page = await listChatFeed(alice, organizationId, { take: 50 });
    const item = (id: string) => {
      const found = page.items.find((each) => each.message.id === id);
      if (!found) throw new Error(`${id} is not in the Feed`);
      return { reason: found.reason, before: found.before?.id ?? null };
    };
    // The mention and the question share an instant; the id orders them.
    const [first, second] = [expected.mention, expected.question].sort();
    expect({
      direct: item(expected.direct),
      answer: item(expected.answerToAlice),
      mention: item(expected.mention).reason,
      question: item(expected.question).reason,
      first: item(first).before,
      second: item(second).before,
    }).toEqual({
      direct: { reason: "direct", before: null },
      answer: { reason: "answer", before: excluded.own },
      mention: "mention",
      question: "asked",
      first: excluded.chatter,
      second: first,
    });
  });

  // A message can need the viewer for two reasons; the card names the first.
  it("names a mention in a Direct a mention, not a Direct message", async () => {
    const both = await message({
      roomId: bobDirectId,
      minute: 40,
      senderUserId: bob,
      mentions: [alice],
    });
    try {
      const page = await listChatFeed(alice, organizationId, { take: 50 });
      const found = page.items.find((each) => each.message.id === both);
      expect(found?.reason).toBe("mention");
    } finally {
      await prisma.chatRoomMessage.deleteMany({ where: { id: both } });
    }
  });

  it("gives a Thread reply its Thread start in its own room, and skips replies, deleted messages and status notes before a message", async () => {
    const root = await message({
      roomId: channelId,
      minute: 30,
      senderUserId: bob,
    });
    const reply = await message({
      roomId: channelId,
      minute: 31,
      senderUserId: carla,
      mentions: [alice],
      parentMessageId: root,
    });
    const deletedRoot = await message({
      roomId: channelId,
      minute: 32,
      senderUserId: bob,
      deletedAt: at(32),
    });
    const replyToDeleted = await message({
      roomId: channelId,
      minute: 33,
      senderUserId: carla,
      mentions: [alice],
      parentMessageId: deletedRoot,
    });
    const { id: joined } = await prisma.chatRoomMessage.create({
      data: {
        roomId: channelId,
        content: "Carla joined",
        createdAt: at(33.5),
        metadata: {
          membership: {
            action: "joined",
            subject: { type: "user", id: carla, name: "Carla" },
          },
        },
      },
    });
    const after = await message({
      roomId: channelId,
      minute: 34,
      senderUserId: bob,
      mentions: [alice],
    });
    const otherRoomRoot = await message({
      roomId: mutedChannelId,
      minute: 35,
      senderUserId: bob,
    });
    const crossRoomReply = await message({
      roomId: channelId,
      minute: 36,
      senderUserId: carla,
      mentions: [alice],
      parentMessageId: otherRoomRoot,
    });
    try {
      const page = await listChatFeed(alice, organizationId, { take: 50 });
      const before = Object.fromEntries(
        page.items.map((each) => [each.message.id, each.before?.id ?? null]),
      );
      expect([
        before[reply],
        before[replyToDeleted],
        before[after],
        before[crossRoomReply],
      ]).toEqual([root, null, root, null]);
    } finally {
      await prisma.chatRoomMessage.deleteMany({
        where: { id: { in: [reply, replyToDeleted, after, crossRoomReply] } },
      });
      await prisma.chatRoomMessage.deleteMany({
        where: { id: { in: [root, deletedRoot, joined, otherRoomRoot] } },
      });
    }
  });

  it("pages by position, each item once, across equal timestamps", async () => {
    const whole = (await listChatFeed(alice, organizationId, { take: 50 }))
      .items;
    expect(await allPages(1)).toEqual(whole.map((item) => item.message.id));
    expect(await allPages(2)).toEqual(whole.map((item) => item.message.id));
  });

  it("counts unread items across pages, until the viewer reads the room", async () => {
    const first = await listChatFeed(alice, organizationId, { take: 1 });
    expect(first.unreadCount).toBe(4);
    await prisma.chatRoomReadState.create({
      data: { roomId: bobDirectId, userId: alice, lastReadAt: new Date() },
    });
    expect(
      (await listChatFeed(alice, organizationId, { take: 1 })).unreadCount,
    ).toBe(3);
  });

  it("keeps an answer unread when the viewer read only its Thought placeholder", async () => {
    // Alice reads the channel after the placeholder was posted (minute 6) but
    // before the answer completed (the mention's updatedAt, now).
    await prisma.chatRoomReadState.update({
      where: { roomId_userId: { roomId: channelId, userId: alice } },
      data: { lastReadAt: at(7) },
    });
    await prisma.chatRoomReadState.upsert({
      where: { roomId_userId: { roomId: bobDirectId, userId: alice } },
      create: { roomId: bobDirectId, userId: alice, lastReadAt: new Date() },
      update: { lastReadAt: new Date() },
    });
    expect(
      (await listChatFeed(alice, organizationId, { take: 1 })).unreadCount,
    ).toBe(1);
  });

  /**
   * Runs `change` on the Direct after `readerRooms` returned it, then checks
   * that the Feed drops the Direct's unread message. The count is compared
   * with a baseline from this test, so earlier tests' read states do not
   * matter, and the Direct read state is put back afterwards.
   */
  async function expectDirectDroppedAfterRoomRead(
    change: () => Promise<unknown>,
    undo: () => Promise<unknown>,
  ) {
    const actual = vi.mocked(readerRooms).getMockImplementation();
    if (!actual) throw new Error("readerRooms is not wrapped");
    const readState = await prisma.chatRoomReadState.findUnique({
      where: { roomId_userId: { roomId: bobDirectId, userId: alice } },
    });
    await prisma.chatRoomReadState.deleteMany({
      where: { roomId: bobDirectId, userId: alice },
    });
    try {
      const baseline = await listChatFeed(alice, organizationId, { take: 50 });
      expect(baseline.items.map((item) => item.room.id)).toContain(bobDirectId);
      vi.mocked(readerRooms).mockImplementationOnce(async (...args) => {
        const rooms = await actual(...args);
        await change();
        return rooms;
      });
      try {
        const page = await listChatFeed(alice, organizationId, { take: 50 });
        expect(page.items.map((item) => item.room.id)).not.toContain(
          bobDirectId,
        );
        expect(page.unreadCount).toBe(baseline.unreadCount - 1);
      } finally {
        await undo();
      }
    } finally {
      if (readState) await prisma.chatRoomReadState.create({ data: readState });
    }
  }

  it("drops a room the viewer leaves after the room list was read", async () => {
    const where = { roomId_userId: { roomId: bobDirectId, userId: alice } };
    const membership = await prisma.chatRoomUserMember.findUniqueOrThrow({
      where,
    });
    await expectDirectDroppedAfterRoomRead(
      () =>
        prisma.chatRoomUserMember.deleteMany({
          where: { roomId: bobDirectId, userId: alice },
        }),
      () =>
        prisma.chatRoomUserMember.upsert({
          where,
          create: membership,
          update: {},
        }),
    );
  });

  it("drops a room archived after the room list was read", async () => {
    await expectDirectDroppedAfterRoomRead(
      () =>
        prisma.chatRoom.update({
          where: { id: bobDirectId },
          data: { archivedAt: new Date() },
        }),
      () =>
        prisma.chatRoom.update({
          where: { id: bobDirectId },
          data: { archivedAt: null },
        }),
    );
  });
});
