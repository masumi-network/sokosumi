/**
 * Chat signals against a real database: the batch tagger's leases and
 * writes, the sweep behind it, and every read built on the stored tags
 * (needs-you counts, catch-up, decisions, open loops, corrections, the
 * cached summary). Jev and the summary model are scripted.
 */
import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { ChatSignalEvaluator } from "@/lib/chat-signals/jev-tagger";
import prisma from "@/lib/db/prisma";
import type { SyncExecutionContext } from "@/routes/sync/handler";
import {
  type ChatSummaryDeps,
  getChatCatchUpSummary,
} from "./chat-catch-up-summary.service";
import {
  sweepChatMessageSignals,
  tagRoomChatSignals,
} from "./chat-message-signals.service";
import {
  correctChatMessageSignal,
  getChatRoomCatchUp,
  getChatRoomNeedsYouCounts,
  listChatDecisions,
  listChatOpenLoops,
  listChatRoomMessagesWithTag,
  setChatMessageSignalLoop,
} from "./chat-signal-views.service";

const { publishChatRoomsChangedMock, publishChatRoomMessageRealtimeByIdMock } =
  vi.hoisted(() => ({
    publishChatRoomsChangedMock: vi.fn(),
    publishChatRoomMessageRealtimeByIdMock: vi.fn(),
  }));

vi.mock("@/lib/ably/publish", () => ({
  publishChatRoomsChanged: publishChatRoomsChangedMock,
}));
vi.mock("@/helpers/chat-room-message-realtime", () => ({
  publishChatRoomMessageRealtimeById: publishChatRoomMessageRealtimeByIdMock,
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const alice = randomUUID();
const bob = randomUUID();
const carla = randomUUID();
const organizationId = randomUUID();
const channelId = randomUUID();
const quietChannelId = randomUUID();
const carlaOnlyChannelId = randomUUID();
const otherOrganizationId = randomUUID();
const otherChannelId = randomUUID();
const HOUR = 60 * 60 * 1000;
const now = Date.now();

/** Jev, scripted by what each message says. */
const evaluate: ChatSignalEvaluator = async ({ state, questions }) => {
  const messages = state.messages as { key: string; text: string }[];
  const answers: Record<string, unknown> = {};
  for (const { key, text } of messages) {
    const yes = (tag: string, probability: number) => {
      answers[`${key}_${tag}`] = { probability };
    };
    for (const tag of [
      "question",
      "needsDecision",
      "commitment",
      "blocker",
      "decisionMade",
      "fyi",
      "urgent",
      "chitChat",
      "workRequest",
    ]) {
      yes(tag, 0.02);
    }
    answers[`${key}_due`] = { choice: "NONE", probabilities: { NONE: 0.9 } };
    if (text.includes("pricing sheet")) {
      yes("question", 0.97);
      // Bob wrote it; Jev picks Alice by name, regardless of member order.
      const addressee = questions[`${key}_addressee`];
      const choice =
        addressee?.type === "choice"
          ? Object.entries(addressee.criteria).find(
              ([, name]) => name === "Alice",
            )?.[0]
          : undefined;
      if (!choice) throw new Error("Missing Alice from the addressee choices");
      answers[`${key}_addressee`] = {
        choice,
        probabilities: { [choice]: 0.9 },
      };
    } else if (text.startsWith("Decided")) {
      yes("decisionMade", 0.98);
    } else if (text.startsWith("I'll send")) {
      yes("commitment", 0.97);
      answers[`${key}_due`] = {
        choice: "TODAY",
        probabilities: { TODAY: 0.9 },
      };
    } else {
      yes("fyi", 0.9);
    }
  }
  return {
    answers,
    costUsd: 0.00001,
  };
};

const context: SyncExecutionContext = {
  abortSignal: new AbortController().signal,
  deadlineMs: Date.now() + 60_000,
  msRemaining: () => 60_000,
  shouldContinue: () => true,
};

async function postMessage(
  senderUserId: string,
  content: string,
  createdAt: Date,
): Promise<string> {
  const message = await prisma.chatRoomMessage.create({
    data: { roomId: channelId, senderUserId, content, createdAt },
  });
  await prisma.chatMessageSignal.create({
    data: { messageId: message.id, roomId: channelId, createdAt },
  });
  return message.id;
}

/** A message Jev already read as a decision (or not), straight to the store. */
async function taggedMessage(input: {
  roomId: string;
  content: string;
  createdAt: Date;
  decision?: boolean;
  parentMessageId?: string;
  deletedAt?: Date;
}): Promise<string> {
  const message = await prisma.chatRoomMessage.create({
    data: {
      roomId: input.roomId,
      senderUserId: carla,
      content: input.content,
      createdAt: input.createdAt,
      ...(input.parentMessageId !== undefined
        ? { parentMessageId: input.parentMessageId }
        : {}),
      ...(input.deletedAt !== undefined ? { deletedAt: input.deletedAt } : {}),
    },
  });
  await prisma.chatMessageSignal.create({
    data: {
      messageId: message.id,
      roomId: input.roomId,
      state: "tagged",
      probabilities: {
        decisionMade: input.decision === false ? 0.1 : 0.95,
      },
      taggedAt: input.createdAt,
    },
  });
  return message.id;
}

beforeEach(() => {
  publishChatRoomsChangedMock.mockResolvedValue(undefined);
  publishChatRoomMessageRealtimeByIdMock.mockResolvedValue(undefined);
});

describe.runIf(enabled)("chat signals on PostgreSQL", () => {
  let question: string;
  let decision: string;
  let commitment: string;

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
          email: `signals-${id}@sokosumi.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
    }
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: "Signals test",
        slug: `signals-${organizationId}`,
      },
    });
    await prisma.member.createMany({
      data: [alice, bob, carla].map((userId) => ({ userId, organizationId })),
    });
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
        readStates: {
          create: [alice, bob, carla].map((userId) => ({
            userId,
            lastReadAt: new Date(now - 7 * 24 * HOUR),
            createdAt: new Date(now - 30 * 24 * HOUR),
          })),
        },
      },
    });
    question = await postMessage(
      bob,
      "Alice, can you send the pricing sheet before the call?",
      new Date(now - 5 * HOUR),
    );
    decision = await postMessage(
      carla,
      "Decided: we launch Monday with the reduced set.",
      new Date(now - 4 * HOUR),
    );
    commitment = await postMessage(
      alice,
      "I'll send the press kit to the agency today.",
      new Date(now - 3 * 24 * HOUR),
    );
  });

  afterAll(async () => {
    await prisma.chatRoom.deleteMany({
      where: {
        id: {
          in: [channelId, quietChannelId, carlaOnlyChannelId, otherChannelId],
        },
      },
    });
    await prisma.organization.deleteMany({
      where: { id: { in: [organizationId, otherOrganizationId] } },
    });
    await prisma.user.deleteMany({
      where: { id: { in: [alice, bob, carla] } },
    });
  });

  it("tags a room's pending messages, one Jev call each, and stores who they ask", async () => {
    const calls = vi.fn(evaluate);
    const outcome = await tagRoomChatSignals(channelId, {
      source: "live",
      evaluate: calls,
    });
    expect(outcome).toMatchObject({ claimed: 3, tagged: 3 });
    expect(calls).toHaveBeenCalledTimes(3);

    const stored = await prisma.chatMessageSignal.findUniqueOrThrow({
      where: { messageId: question },
    });
    expect(stored).toMatchObject({
      state: "tagged",
      lease: null,
      addressedUserIds: [alice],
      model: "typesafe-ai/jev",
    });
    const committed = await prisma.chatMessageSignal.findUniqueOrThrow({
      where: { messageId: commitment },
    });
    // TODAY, counted from when it was said: three days ago, so overdue.
    expect(committed.commitmentDueAt?.getTime()).toBeLessThan(now);

    // A second flush finds nothing left to claim.
    expect(
      await tagRoomChatSignals(channelId, { source: "live", evaluate: calls }),
    ).toMatchObject({ claimed: 0 });
  });

  it("counts what needs each reader, until they read the room", async () => {
    expect(await getChatRoomNeedsYouCounts([channelId], alice)).toEqual(
      new Map([[channelId, 1]]),
    );
    expect(await getChatRoomNeedsYouCounts([channelId], carla)).toEqual(
      new Map(),
    );
  });

  it("buckets the catch-up line, one bucket per unread message", async () => {
    const catchUp = await getChatRoomCatchUp(channelId, alice);
    expect(catchUp).toMatchObject({ unreadCount: 2, taggedCount: 2 });
    expect(catchUp.buckets).toEqual([
      { bucket: "needsYou", count: 1, messageIds: [question] },
      { bucket: "decisionMade", count: 1, messageIds: [decision] },
    ]);
  });

  it("lists decisions, and a correction takes one out for everyone", async () => {
    const page = await listChatRoomMessagesWithTag(
      channelId,
      bob,
      "decisionMade",
      { take: 10 },
    );
    expect(page.messages.map((message) => message.id)).toEqual([decision]);
    // A cursor pages to what is older than it.
    expect(
      await listChatRoomMessagesWithTag(channelId, bob, "decisionMade", {
        cursor: decision,
        take: 10,
      }),
    ).toEqual({ messages: [], total: 0, nextCursor: null });
    expect(
      (
        await listChatRoomMessagesWithTag(channelId, bob, "question", {
          cursor: decision,
          take: 10,
        })
      ).messages.map((message) => message.id),
    ).toEqual([question]);
    expect(await getChatRoomNeedsYouCounts([], alice)).toEqual(new Map());

    await correctChatMessageSignal({
      messageId: decision,
      userId: bob,
      tag: "decisionMade",
      applies: false,
    });
    expect(
      (
        await listChatRoomMessagesWithTag(channelId, carla, "decisionMade", {
          take: 10,
        })
      ).messages,
    ).toEqual([]);

    await correctChatMessageSignal({
      messageId: decision,
      userId: bob,
      tag: "decisionMade",
      applies: true,
    });
    expect(
      await prisma.chatMessageSignalCorrection.count({
        where: { signal: { messageId: decision } },
      }),
    ).toBe(1);
  });

  it("finds open loops: an unanswered question and an overdue commitment", async () => {
    const loops = await listChatOpenLoops(alice, organizationId);
    expect(loops.map((loop) => [loop.kind, loop.message.id]).sort()).toEqual(
      [
        ["commitment", commitment],
        ["question", question],
      ].sort(),
    );

    await setChatMessageSignalLoop({
      messageId: commitment,
      userId: alice,
      workspaceId: randomUUID(),
      closed: true,
    });
    // Alice answers in the channel: the question is no longer open.
    await prisma.chatRoomMessage.create({
      data: {
        roomId: channelId,
        senderUserId: alice,
        content: "Sent it just now.",
      },
    });
    expect(await listChatOpenLoops(alice, organizationId)).toEqual([]);
  });

  it("writes the summary once and reuses it until a new tagged message", async () => {
    const generate = vi.fn<ChatSummaryDeps["generate"]>(async ({ prompt }) => ({
      text: JSON.stringify({
        headline: "Bob needs the pricing sheet; launch is Monday.",
        topics: [
          {
            title: "Pricing sheet before the call",
            summary: "Bob wants the pricing sheet; Dan set launch for Monday.",
            status: "fyi",
            messages: JSON.parse(prompt).rooms.flatMap(
              (room: { messages: { key: string }[] }) =>
                room.messages.map((message) => message.key),
            ),
          },
        ],
      }),
      costUsd: 0.0001,
    }));
    const first = await getChatCatchUpSummary(
      { userId: alice, organizationId, roomId: null },
      { generate },
    );
    expect(first.headline).toBe(
      "Bob needs the pricing sheet; launch is Monday.",
    );
    // One topic over both messages; it waits on Alice because Jev tagged a
    // message in it as needing her, whatever the model called it.
    expect(first.topics).toHaveLength(1);
    expect(first.topics[0]).toMatchObject({
      title: "Pricing sheet before the call",
      status: "waitingOnYou",
      roomId: channelId,
      roomName: "launch",
    });
    expect(
      first.topics[0].messages.map((item) => item.messageId).sort(),
    ).toEqual([question, decision].sort());
    expect(first.unreadMessageCount).toBeGreaterThanOrEqual(2);
    expect(first.unreadRoomCount).toBe(1);
    expect(first.quietRooms).toEqual([]);
    expect(first.needsYou.map((item) => item.messageId)).toEqual([question]);
    expect(first.counts).toEqual([
      { bucket: "needsYou", count: 1 },
      { bucket: "decisionMade", count: 1 },
    ]);
    expect(first.decisions.map((item) => item.messageId)).toEqual([decision]);
    // A decision carries what it answers, so a bare reply reads on its own.
    expect(first.decisions[0].inReplyTo).toEqual({
      senderName: "Bob",
      excerpt: "Alice, can you send the pricing sheet before the call?",
    });
    // The prompt carries no ids, only message keys, authors, labels and text.
    expect(generate.mock.calls[0][0].prompt).not.toContain(channelId);

    await prisma.chatCatchUpSummary.update({
      where: { userId_scope: { userId: alice, scope: "all" } },
      data: { content: { headline: "Cached pricing summary", topics: [] } },
    });
    const cached = await getChatCatchUpSummary(
      { userId: alice, organizationId, roomId: null },
      { generate },
    );
    expect(cached.headline).toBe("Cached pricing summary");
    expect(generate).toHaveBeenCalledOnce();

    await postMessage(
      carla,
      "The staging environment is down for maintenance this afternoon.",
      new Date(),
    );
    await tagRoomChatSignals(channelId, { source: "live", evaluate });
    await getChatCatchUpSummary(
      { userId: alice, organizationId, roomId: null },
      { generate },
    );
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it("rewrites old background failures in catch-up excerpts and the summary prompt", async () => {
    const room = await prisma.chatRoom.create({
      data: {
        organizationId,
        name: "failure-review",
        slug: `failure-${channelId.slice(0, 8)}`,
        kind: "channel",
        discoverability: "public",
        createdByUserId: alice,
        userMembers: { create: [{ userId: alice }] },
        readStates: {
          create: {
            userId: alice,
            lastReadAt: new Date(now - 2 * HOUR),
            createdAt: new Date(now - 2 * HOUR),
          },
        },
      },
    });
    const workspace = await prisma.workspace.create({
      data: { organizationId },
    });
    try {
      const bot = await prisma.sokoBot.create({
        data: { workspaceId: workspace.id, name: "Assistant" },
      });
      const failure = await prisma.chatRoomMessage.create({
        data: {
          roomId: room.id,
          senderSokoBotId: bot.id,
          createdAt: new Date(now - HOUR),
          content:
            'Background run "Review" failed before it could report. (Raw provider diagnostic)',
          metadata: { soko_bot: { background_run_title: "Review" } },
        },
      });
      const input = { userId: alice, organizationId, roomId: room.id };
      const quiet = await getChatCatchUpSummary(input);
      expect(quiet.quietRooms[0]?.latest).toMatchObject({
        messageId: failure.id,
        excerpt: expect.stringContaining('Background run "Review" failed'),
      });
      expect(JSON.stringify(quiet.quietRooms)).not.toContain(
        "Raw provider diagnostic",
      );
      await prisma.chatMessageSignal.create({
        data: {
          messageId: failure.id,
          roomId: room.id,
          state: "tagged",
          probabilities: { urgent: 0.95 },
        },
      });
      const reply = await taggedMessage({
        roomId: room.id,
        parentMessageId: failure.id,
        content: "Decided to postpone the review.",
        createdAt: new Date(now),
      });
      const generate = vi.fn<ChatSummaryDeps["generate"]>(async () => ({
        text: JSON.stringify({ headline: "Review postponed", topics: [] }),
        costUsd: 0,
      }));

      const summary = await getChatCatchUpSummary(input, { generate });
      expect(
        summary.topics.find((topic) => topic.id === failure.id),
      ).toMatchObject({
        summary: expect.stringContaining('Background run "Review" failed'),
        messages: [
          {
            excerpt: expect.stringContaining('Background run "Review" failed'),
          },
        ],
      });
      expect(
        summary.decisions.find((item) => item.messageId === reply)?.inReplyTo
          ?.excerpt,
      ).toContain('Background run "Review" failed');
      expect(JSON.stringify(summary)).not.toContain("Raw provider diagnostic");
      expect(summary.headline).toBe("Review postponed");
      expect(generate.mock.calls[0][0].prompt).not.toContain(
        "Raw provider diagnostic",
      );
    } finally {
      await prisma.chatRoom.delete({ where: { id: room.id } });
      await prisma.workspace.delete({ where: { id: workspace.id } });
    }
  });

  it("keeps old provider diagnostics out of Jev's earlier and parent context", async () => {
    const workspace = await prisma.workspace.create({
      data: { organizationId },
    });
    const room = await prisma.chatRoom.create({
      data: {
        organizationId,
        name: "jev-review",
        slug: `jev-${channelId.slice(0, 8)}`,
        kind: "channel",
        discoverability: "public",
        createdByUserId: alice,
        userMembers: { create: [{ userId: alice }, { userId: bob }] },
      },
    });
    const diagnostic = "Raw provider diagnostic in Jev context";
    const createdAt = new Date();
    try {
      const bot = await prisma.sokoBot.create({
        data: { workspaceId: workspace.id },
      });
      const failure = await prisma.chatRoomMessage.create({
        data: {
          roomId: room.id,
          senderSokoBotId: bot.id,
          createdAt: new Date(createdAt.getTime() - 1),
          content: `Background run "Review" failed before it could report. (${diagnostic})`,
          metadata: { soko_bot: { background_run_title: "Review" } },
        },
      });
      const reply = await prisma.chatRoomMessage.create({
        data: {
          roomId: room.id,
          parentMessageId: failure.id,
          senderUserId: bob,
          createdAt,
          content: "The review can wait until Monday.",
        },
      });
      await prisma.chatMessageSignal.create({
        data: { messageId: reply.id, roomId: room.id, createdAt },
      });
      const classify = vi.fn(evaluate);
      await tagRoomChatSignals(room.id, { source: "live", evaluate: classify });

      const state = classify.mock.calls[0]?.[0].state;
      const safeHeading =
        'Background run "Review" failed before it could report.';
      expect(state?.earlierMessages).toEqual(
        expect.arrayContaining([
          { author: "Someone", text: expect.stringContaining(safeHeading) },
        ]),
      );
      expect(state?.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            text: "The review can wait until Monday.",
            repliesTo: expect.stringContaining(safeHeading),
          }),
        ]),
      );
      expect
        .soft(JSON.stringify(state?.earlierMessages))
        .not.toContain(diagnostic);
      expect.soft(JSON.stringify(state?.messages)).not.toContain(diagnostic);
    } finally {
      await prisma.chatRoom.delete({ where: { id: room.id } });
      await prisma.workspace.delete({ where: { id: workspace.id } });
    }
  });

  it("sweeps a lease a crashed batch left, and fails rows out of attempts", async () => {
    const stuck = await postMessage(
      bob,
      "Heads up: the brand guidelines moved to the shared drive.",
      new Date(now - HOUR),
    );
    await prisma.chatMessageSignal.update({
      where: { messageId: stuck },
      data: {
        state: "running",
        lease: randomUUID(),
        attempts: 1,
        availableAt: new Date(now - 1_000),
      },
    });
    await sweepChatMessageSignals(context, { evaluate });
    expect(
      await prisma.chatMessageSignal.findUniqueOrThrow({
        where: { messageId: stuck },
      }),
    ).toMatchObject({ state: "tagged", lease: null, attempts: 2 });

    const doomed = await postMessage(
      bob,
      "One more update for everyone about the launch checklist.",
      new Date(now - HOUR),
    );
    await prisma.chatMessageSignal.update({
      where: { messageId: doomed },
      data: {
        state: "running",
        lease: randomUUID(),
        attempts: 3,
        availableAt: new Date(now - 1_000),
      },
    });
    await sweepChatMessageSignals(context, { evaluate });
    expect(
      await prisma.chatMessageSignal.findUniqueOrThrow({
        where: { messageId: doomed },
      }),
    ).toMatchObject({ state: "failed", lease: null });
  });

  it("hands rows back when Jev fails, without tagging them", async () => {
    const message = await postMessage(
      carla,
      "Reminder that the quarterly review deck is due next week.",
      new Date(),
    );
    const failing: ChatSignalEvaluator = async () => {
      throw new Error("gateway down");
    };
    const outcome = await tagRoomChatSignals(channelId, {
      source: "live",
      evaluate: failing,
    });
    expect(outcome).toMatchObject({ claimed: 1, tagged: 0 });
    const row = await prisma.chatMessageSignal.findUniqueOrThrow({
      where: { messageId: message },
    });
    expect(row).toMatchObject({ state: "pending", lease: null, attempts: 1 });
    expect(row.availableAt.getTime()).toBeGreaterThan(Date.now());
  });

  it("shows a mention in a Thread reply under Other messages", async () => {
    await prisma.chatRoom.create({
      data: {
        id: quietChannelId,
        organizationId,
        name: "random",
        slug: `random-${quietChannelId.slice(0, 8)}`,
        kind: "channel",
        discoverability: "public",
        createdByUserId: bob,
        userMembers: {
          create: [alice, bob, carla].map((userId) => ({ userId })),
        },
        readStates: {
          create: [alice, bob, carla].map((userId) => ({
            userId,
            lastReadAt: new Date(now - 7 * 24 * HOUR),
            createdAt: new Date(now - 30 * 24 * HOUR),
          })),
        },
      },
    });
    const parent = await prisma.chatRoomMessage.create({
      data: {
        roomId: quietChannelId,
        senderUserId: bob,
        content: "Fun fact from the conference.",
        createdAt: new Date(now - 3 * HOUR),
      },
    });
    const reply = await prisma.chatRoomMessage.create({
      data: {
        roomId: quietChannelId,
        parentMessageId: parent.id,
        senderUserId: carla,
        content: "Alice would love this one.",
        createdAt: new Date(now - 2 * HOUR),
        userMentionsAsSource: { create: { userId: alice } },
      },
    });
    await prisma.chatRoomMessage.create({
      data: {
        roomId: quietChannelId,
        senderUserId: bob,
        content: "Newer post, no mention.",
        createdAt: new Date(now - HOUR),
      },
    });

    const summary = await getChatCatchUpSummary(
      { userId: alice, organizationId, roomId: null },
      { generate: async () => ({ text: "{}", costUsd: 0 }) },
    );
    const quiet = summary.quietRooms.find(
      (room) => room.roomId === quietChannelId,
    );
    expect(quiet).toMatchObject({
      mentionsYou: true,
      latest: { messageId: reply.id, parentMessageId: parent.id },
    });
    expect(summary.quietRooms[0].roomId).toBe(quietChannelId);

    const forBob = await getChatCatchUpSummary(
      { userId: bob, organizationId, roomId: null },
      { generate: async () => ({ text: "{}", costUsd: 0 }) },
    );
    expect(
      forBob.quietRooms.find((room) => room.roomId === quietChannelId),
    ).toMatchObject({ mentionsYou: false });
  });
  it("lists decisions across rooms, read or not, muted, in Threads, paged by position", async () => {
    // Bob has read the channel and muted it: the decision stays listed.
    await prisma.chatRoomReadState.updateMany({
      where: { roomId: channelId, userId: bob },
      data: { lastReadAt: new Date() },
    });
    await prisma.chatRoomUserMember.updateMany({
      where: { roomId: channelId, userId: bob },
      data: { mutedAt: new Date() },
    });
    const sameInstant = new Date(now - 2 * HOUR);
    const inThread = await taggedMessage({
      roomId: channelId,
      content: "Agreed in the thread: blue, not orange.",
      createdAt: sameInstant,
      parentMessageId: decision,
    });
    const alsoThen = await taggedMessage({
      roomId: channelId,
      content: "We go with the annual plan only.",
      createdAt: sameInstant,
    });
    await taggedMessage({
      roomId: channelId,
      content: "Deleted: we drop the beta.",
      createdAt: new Date(now - HOUR),
      deletedAt: new Date(),
    });
    await taggedMessage({
      roomId: channelId,
      content: "Lunch at noon?",
      createdAt: new Date(now - HOUR),
      decision: false,
    });
    await prisma.chatRoom.create({
      data: {
        id: carlaOnlyChannelId,
        organizationId,
        name: "carla-only",
        slug: `carla-only-${carlaOnlyChannelId.slice(0, 8)}`,
        kind: "channel",
        discoverability: "private",
        createdByUserId: carla,
        userMembers: { create: [{ userId: carla }] },
      },
    });
    const elsewhere = await taggedMessage({
      roomId: carlaOnlyChannelId,
      content: "Private call: we hire two people.",
      createdAt: new Date(now - HOUR),
    });

    // One row per page walks every decision once, the equal timestamps too.
    const seen: string[] = [];
    let after: { createdAt: Date; id: string } | undefined;
    for (let pages = 0; pages < 10; pages++) {
      const page = await listChatDecisions(bob, organizationId, {
        after,
        take: 1,
      });
      expect(page.total).toBe(3);
      seen.push(...page.messages.map((message) => message.id));
      const last = page.messages.at(-1);
      if (!page.hasMore || !last) break;
      after = { createdAt: last.createdAt, id: last.id };
    }
    expect(seen).toHaveLength(3);
    expect(new Set(seen)).toEqual(new Set([inThread, alsoThen, decision]));
    expect(seen.at(-1)).toBe(decision);

    // Carla sees her private room's decision; Bob never does.
    const carlaIds = (
      await listChatDecisions(carla, organizationId, { take: 10 })
    ).messages.map((message) => message.id);
    expect(carlaIds[0]).toBe(elsewhere);
    expect(seen).not.toContain(elsewhere);

    // Another workspace's sidebar does not list this organization's rooms.
    expect(
      (await listChatDecisions(bob, randomUUID(), { take: 10 })).messages,
    ).toEqual([]);

    // A reader's correction takes a decision out for everyone.
    await correctChatMessageSignal({
      messageId: alsoThen,
      userId: carla,
      tag: "decisionMade",
      applies: false,
    });
    expect(
      (await listChatDecisions(bob, organizationId, { take: 10 })).total,
    ).toBe(2);
  });
  it("keeps workspaces apart, survives a deleted page boundary, and drops a room the reader left", async () => {
    await prisma.organization.create({
      data: {
        id: otherOrganizationId,
        name: "Signals other",
        slug: `signals-other-${otherOrganizationId}`,
      },
    });
    await prisma.member.createMany({
      data: [bob, carla].map((userId) => ({
        userId,
        organizationId: otherOrganizationId,
      })),
    });
    await prisma.chatRoom.create({
      data: {
        id: otherChannelId,
        organizationId: otherOrganizationId,
        name: "other",
        slug: `other-${otherChannelId.slice(0, 8)}`,
        kind: "channel",
        discoverability: "public",
        createdByUserId: carla,
        userMembers: { create: [bob, carla].map((userId) => ({ userId })) },
      },
    });
    const newest = await taggedMessage({
      roomId: otherChannelId,
      content: "We sign with the Berlin studio.",
      createdAt: new Date(now - 10 * 60 * 1000),
    });
    const middle = await taggedMessage({
      roomId: otherChannelId,
      content: "Budget stays at 40k.",
      createdAt: new Date(now - 20 * 60 * 1000),
    });
    const corrected = await taggedMessage({
      roomId: otherChannelId,
      content: "Let's keep Fridays meeting-free.",
      createdAt: new Date(now - 30 * 60 * 1000),
      decision: false,
    });
    // A reader marks a message Jev missed: it joins the list.
    await correctChatMessageSignal({
      messageId: corrected,
      userId: carla,
      tag: "decisionMade",
      applies: true,
    });

    const ids = async (organization: string, userId = bob) =>
      (
        await listChatDecisions(userId, organization, { take: 50 })
      ).messages.map((message) => message.id);

    // Each workspace lists only its own rooms' decisions.
    expect(await ids(otherOrganizationId)).toEqual([newest, middle, corrected]);
    const firstWorkspace = await ids(organizationId);
    expect(firstWorkspace).toContain(decision);
    for (const id of [newest, middle, corrected]) {
      expect(firstWorkspace).not.toContain(id);
    }

    // The boundary row is deleted between pages: the next page still
    // starts right after it.
    const first = await listChatDecisions(bob, otherOrganizationId, {
      take: 1,
    });
    expect(first.messages.map((message) => message.id)).toEqual([newest]);
    const boundary = first.messages[0];
    await prisma.chatRoomMessage.update({
      where: { id: newest },
      data: { deletedAt: new Date() },
    });
    const next = await listChatDecisions(bob, otherOrganizationId, {
      after: { createdAt: boundary.createdAt, id: boundary.id },
      take: 5,
    });
    expect(next.messages.map((message) => message.id)).toEqual([
      middle,
      corrected,
    ]);
    expect(next.total).toBe(2);

    // Bob leaves the first workspace's channel after reading its decisions.
    await prisma.chatRoomUserMember.deleteMany({
      where: { roomId: channelId, userId: bob },
    });
    expect(await ids(organizationId)).not.toContain(decision);
    expect(await ids(organizationId, carla)).toContain(decision);
    // The other workspace is untouched.
    expect(await ids(otherOrganizationId)).toEqual([middle, corrected]);
  });
});
