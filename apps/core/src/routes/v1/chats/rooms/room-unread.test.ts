import { PrismaRaw as Prisma } from "@sokosumi/database/client";
import { describe, expect, it, vi } from "vitest";

import {
  getChatRoomThreadAggregates,
  getChatRoomUnreadCounts,
  listChatRoomUnreadThreadsWithCounts,
  listEarlierThreadsAcrossRooms,
  listUnreadThreadsAcrossRooms,
  markAllChatRoomThreadsRead,
  setChatRoomThreadMuted,
  sqlMessageAttentionAt,
} from "./room-unread";

describe("getChatRoomUnreadCounts", () => {
  it("counts top-level by room lastReadAt and participant thread replies by look baseline", async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValue([
        { roomId: "room-a", source: "channel", unreadCount: 3 },
      ]);
    const tx = { $queryRaw: queryRaw } as never;

    const counts = await getChatRoomUnreadCounts(["room-a"], "user_1", tx);

    expect(counts.get("room-a")).toEqual({ channel: 3, thread: 0, total: 3 });
    const sql = (queryRaw.mock.calls[0]?.[0] as { text: string }).text;
    // Top-level leg uses room lastReadAt
    expect(sql).toContain('message."parentMessageId" IS NULL');
    expect(sql).toMatch(/read_state\."lastReadAt"/);
    // Thread leg uses look baseline, not room lastReadAt
    expect(sql).toContain('thread_read."lastReadAt"');
    expect(sql).toContain('read_state."createdAt"');
    expect(sql).toContain('r."parentMessageId" IS NOT NULL');
    expect(sql).toContain('parent."senderUserId"');
    expect(sql).toContain("chat_room_user_mention");
    expect(sql).toContain("own_reply");
    expect(sql).not.toMatch(
      /reply\."createdAt" > COALESCE\(\s*read_state\."lastReadAt"/,
    );
    expect(sql).toContain('message."deletedAt" IS NULL');
    expect(sql).toContain('r."deletedAt" IS NULL');
  });
});

// Tripwire, not behaviour coverage (SOK-1147). Mocked Prisma supplies its own
// rows, so nothing else would notice a refactor that dropped either gate from
// the Thread leg. Keep this to the two gates; do not grow it.
describe("getChatRoomUnreadCounts gating tripwire", () => {
  it("still gates the Thread leg by mute (ADR-0030) and Participant (ADR-0013)", async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);

    await getChatRoomUnreadCounts(["room-a"], "user_1", {
      $queryRaw: queryRaw,
    } as never);

    const sql = (queryRaw.mock.calls[0]?.[0] as { text: string }).text;
    expect(sql).toContain('"mutedAt" IS NULL');
    expect(sql).toMatch(/parent\."senderUserId" = \$\d+/);
  });
});

describe("getChatRoomThreadAggregates", () => {
  it("counts participant unread after dual-baseline and excludes soft-deleted/self replies", async () => {
    const queryRaw = vi.fn().mockResolvedValue([
      {
        parentMessageId: "550e8400-e29b-41d4-a716-446655440001",
        replyCount: 5,
        lastReplyAt: new Date("2026-07-02T11:00:00.000Z"),
        unreadReplyCount: 3,
        lastUnreadReplyAt: new Date("2026-07-02T12:00:00.000Z"),
        hasLooked: true,
      },
    ]);
    const tx = { $queryRaw: queryRaw } as never;

    const rows = await getChatRoomThreadAggregates(
      "550e8400-e29b-41d4-a716-446655440000",
      "user_123",
      tx,
    );

    expect(rows).toEqual([
      {
        parentMessageId: "550e8400-e29b-41d4-a716-446655440001",
        replyCount: 5,
        lastReplyAt: new Date("2026-07-02T11:00:00.000Z"),
        unreadReplyCount: 3,
        lastUnreadReplyAt: new Date("2026-07-02T12:00:00.000Z"),
        hasLooked: true,
      },
    ]);

    const sql = (queryRaw.mock.calls[0]?.[0] as { text: string }).text;
    expect(sql).toContain("chat_room_user_mention");
    expect(sql).toContain("own_reply");
    expect(sql).toContain('parent."senderUserId"');
    expect(sql).toContain('MAX(thread_read."lastReadAt") IS NOT NULL');
    expect(sql).toContain('"hasLooked"');
    expect(sql).not.toContain('"attentionReplyCount"');
    expect(sql).toContain('room_read."createdAt"');
    expect(sql).toContain("'-infinity'::timestamp");
    expect(sql).not.toMatch(/room_read\."lastReadAt"/);
    expect(sql).toContain('reply."deletedAt" IS NULL');
    expect(sql).toContain('parent."deletedAt" IS NULL');
    expect(sql).toMatch(
      /reply\."senderUserId" IS NULL OR reply\."senderUserId" <>/,
    );
  });

  it("filters unread threads in SQL (participant dual-baseline), newest reply first", async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    const tx = { $queryRaw: queryRaw } as never;

    await getChatRoomThreadAggregates(
      "550e8400-e29b-41d4-a716-446655440000",
      "user_123",
      tx,
      { unreadOnly: true },
    );

    const sql = (queryRaw.mock.calls[0]?.[0] as { text: string }).text;
    expect(sql).toContain('"unreadReplyCount" >= 1');
    expect(sql).toContain(
      'ORDER BY "lastReplyAt" DESC, "parentMessageId" DESC',
    );
    expect(sql).not.toContain('"attentionReplyCount"');
    expect(sql).not.toContain('"lastUnreadReplyAt" DESC');
  });

  it("pages looked and never-looked threads by last reply, excluding unread", async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    const tx = { $queryRaw: queryRaw } as never;

    await getChatRoomThreadAggregates(
      "550e8400-e29b-41d4-a716-446655440000",
      "user_123",
      tx,
      {
        recency: {
          cursor: "550e8400-e29b-41d4-a716-446655440099",
          limit: 50,
        },
      },
    );

    const sql = (queryRaw.mock.calls[0]?.[0] as { text: string }).text;
    expect(sql).toContain('"unreadReplyCount" = 0');
    expect(sql).not.toContain('"attentionReplyCount"');
    expect(sql).toMatch(/LIMIT \$\d+/);
    expect(sql).toContain(
      'ORDER BY "lastReplyAt" DESC, "parentMessageId" DESC',
    );
    // Scalar subqueries only — no MAX(...) + p.createdAt without GROUP BY
    // (Postgres 42803 / SOKOSUMI-CORE-32).
    expect(sql).toContain('SELECT MAX(r."createdAt")');
    expect(sql).toContain('SELECT p."createdAt"');
    expect(sql).not.toMatch(
      /LEFT JOIN (?:"public"\.)?"chat_room_message" r[\s\S]*GROUP BY/i,
    );
    expect(sql).not.toContain(
      'MAX(r."createdAt") FILTER (WHERE r."deletedAt" IS NULL)',
    );
    expect(
      (queryRaw.mock.calls[0]?.[0] as { values: unknown[] }).values,
    ).toEqual(
      expect.arrayContaining(["550e8400-e29b-41d4-a716-446655440099", 51]),
    );
  });

  it("first recency page omits cursor baseline so null $3 never hits Postgres", async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    const tx = { $queryRaw: queryRaw } as never;

    await getChatRoomThreadAggregates(
      "550e8400-e29b-41d4-a716-446655440000",
      "user_123",
      tx,
      {
        recency: {
          limit: 50,
        },
      },
    );

    const sql = (queryRaw.mock.calls[0]?.[0] as { text: string }).text;
    expect(sql).toContain('"unreadReplyCount" = 0');
    expect(sql).toMatch(/LIMIT \$\d+/);
    expect(sql).not.toContain("$3::uuid IS NULL");
    expect(sql).not.toContain('SELECT MAX(r."createdAt")');
    expect(
      (queryRaw.mock.calls[0]?.[0] as { values: unknown[] }).values,
    ).toEqual(
      expect.arrayContaining([
        "550e8400-e29b-41d4-a716-446655440000",
        "user_123",
        51,
      ]),
    );
  });
});

describe("markAllChatRoomThreadsRead", () => {
  it("upserts looks for participant unread parents including never-looked", async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValue([
        { parentMessageId: "550e8400-e29b-41d4-a716-446655440001" },
        { parentMessageId: "550e8400-e29b-41d4-a716-446655440002" },
      ]);
    const upsert = vi.fn().mockResolvedValue({});
    const tx = {
      $queryRaw: queryRaw,
      chatRoomThreadReadState: { upsert },
    } as never;

    const marked = await markAllChatRoomThreadsRead(
      "550e8400-e29b-41d4-a716-446655440000",
      "user_123",
      tx,
    );

    expect(marked).toBe(2);
    const sql = (queryRaw.mock.calls[0]?.[0] as { text: string }).text;
    expect(sql).toContain('room_read."createdAt"');
    expect(sql).toContain("'-infinity'::timestamp");
    expect(sql).toContain('thread_read."lastReadAt"');
    expect(sql).toContain("chat_room_user_mention");
    expect(sql).toContain("own_reply");
    expect(upsert).toHaveBeenCalledTimes(2);
  });

  it("returns 0 without upserting when no parents need a look", async () => {
    const upsert = vi.fn();
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      chatRoomThreadReadState: { upsert },
    } as never;

    await expect(
      markAllChatRoomThreadsRead(
        "550e8400-e29b-41d4-a716-446655440000",
        "user_123",
        tx,
      ),
    ).resolves.toBe(0);
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe("completed reply attention", () => {
  it("uses the successful response transition without changing message identity", () => {
    const sql = sqlMessageAttentionAt(Prisma.sql`message`).text;
    expect(sql).toContain('GREATEST(message."createdAt"');
    expect(sql).toContain('response_mention."responseMessageId" = message.id');
    expect(sql).toContain("response_mention.status = 'responded'");
    expect(sql).toContain('response_mention."updatedAt"');
    expect(sql).not.toContain("editedAt");
    expect(sql).not.toContain("metadata");
  });

  it("leaves Group name changes out of Room unread", async () => {
    const query = vi.fn().mockResolvedValue([]);
    await getChatRoomUnreadCounts(["room-a"], "user-a", {
      $queryRaw: query,
    } as never);
    const sql = (query.mock.calls[0]?.[0] as { text: string }).text;
    expect(sql).toContain(`message."metadata"->'groupNameChange' IS NULL`);
  });

  it("uses completion for both room unread legs", async () => {
    const query = vi.fn().mockResolvedValue([]);
    await getChatRoomUnreadCounts(["room-a"], "user-a", {
      $queryRaw: query,
    } as never);
    const sql = (query.mock.calls[0]?.[0] as { text: string }).text;
    // Both legs probe chat_room_mention via bounded LATERAL joins on
    // responseMessageId (never scanning chat_room_mention across orgs).
    expect(sql).toContain('response_mention."responseMessageId" = message.id');
    expect(sql).toContain('GREATEST(reply."createdAt"');
    expect(sql.match(/response_mention\.status = 'responded'/g)).toHaveLength(
      2,
    );
  });

  it("uses completion in every thread unread query while recency stays stable", async () => {
    const query = vi.fn().mockResolvedValue([]);
    const tx = { $queryRaw: query } as never;
    await getChatRoomThreadAggregates("room-a", "user-a", tx);
    await markAllChatRoomThreadsRead("room-a", "user-a", tx);
    for (const [sql] of query.mock.calls) {
      expect((sql as { text: string }).text).toContain(
        'GREATEST(reply."createdAt"',
      );
      expect((sql as { text: string }).text).toContain(
        "response_mention.status = 'responded'",
      );
    }
    const aggregateSql = (query.mock.calls[0]?.[0] as { text: string }).text;
    expect(aggregateSql).toContain('MAX(GREATEST(reply."createdAt"');
    expect(aggregateSql).toContain('MAX(reply."createdAt") AS "lastReplyAt"');
    expect(aggregateSql).toContain('ORDER BY MAX(reply."createdAt") DESC');
  });
});

/**
 * ADR-0030: a muted Thread stops paging its Participant. The gate lives in one
 * predicate, so each query that pages a reader has to carry it. These assert
 * the predicate reached every one of them; behaviour of the join itself is
 * proved against Postgres.
 */
describe("thread mute gate", () => {
  const ROOM_ID = "550e8400-e29b-41d4-a716-446655440000";
  const USER_ID = "user_123";

  function sqlOf(run: (tx: never) => Promise<unknown>, rows: unknown[] = []) {
    const queryRaw = vi.fn().mockResolvedValue(rows);
    const tx = {
      $queryRaw: queryRaw,
      chatRoomThreadReadState: { upsert: vi.fn().mockResolvedValue({}) },
    } as never;
    return run(tx).then(() =>
      queryRaw.mock.calls.map((call) => (call[0] as { text: string }).text),
    );
  }

  it.each([
    [
      "room unread",
      (tx: never) => getChatRoomUnreadCounts([ROOM_ID], USER_ID, tx),
    ],
    [
      "thread aggregates",
      (tx: never) => getChatRoomThreadAggregates(ROOM_ID, USER_ID, tx),
    ],
    [
      "mark all threads",
      (tx: never) => markAllChatRoomThreadsRead(ROOM_ID, USER_ID, tx),
    ],
  ])("leaves a muted thread out of %s", async (_name, run) => {
    const [sql] = await sqlOf(run);

    expect(sql).toContain('"mutedAt" IS NULL');
  });

  it.each([
    [
      "room unread",
      (tx: never) => getChatRoomUnreadCounts([ROOM_ID], USER_ID, tx),
    ],
    [
      "thread aggregates",
      (tx: never) => getChatRoomThreadAggregates(ROOM_ID, USER_ID, tx),
    ],
  ])("still pages a named reader in %s", async (_name, run) => {
    const [sql] = await sqlOf(run);

    expect(sql).toMatch(
      /(OR EXISTS \(\s*SELECT 1\s*FROM "public"\."chat_room_user_mention" reply_mention|OR reply_mention\."messageId" IS NOT NULL)/,
    );
  });

  it("keeps muted threads out of Mark all even when a reply names the reader", async () => {
    const [sql] = await sqlOf((tx: never) =>
      markAllChatRoomThreadsRead(ROOM_ID, USER_ID, tx),
    );

    expect(sql).toContain('thread_read."mutedAt" IS NULL');
    expect(sql).not.toContain('reply_mention."messageId" = reply.id');
  });

  it("reads the viewer's own mute state onto each thread", async () => {
    const [sql] = await sqlOf((tx: never) =>
      getChatRoomThreadAggregates(ROOM_ID, USER_ID, tx),
    );

    expect(sql).toContain('MAX(thread_read."mutedAt") AS "mutedAt"');
  });
});

describe("setChatRoomThreadMuted", () => {
  const ROOM_ID = "550e8400-e29b-41d4-a716-446655440000";
  const PARENT_ID = "550e8400-e29b-41d4-a716-446655440001";
  const USER_ID = "user_123";

  function txWith(
    parent: { id: string } | null,
    options: {
      state?: { lastReadAt: Date; mutedAt: Date | null } | null;
      naming?: { createdAt: Date } | null;
    } = {},
  ) {
    const findFirst = vi
      .fn()
      .mockResolvedValueOnce(parent)
      .mockResolvedValue(options.naming ?? null);
    const upsert = vi
      .fn()
      .mockImplementation(async ({ create }: { create: unknown }) => create);
    const update = vi.fn().mockResolvedValue({});
    const findUnique = vi.fn().mockResolvedValue(options.state ?? null);
    return {
      tx: {
        chatRoomMessage: { findFirst },
        chatRoomThreadReadState: { upsert, update, findUnique },
      } as never,
      findFirst,
      upsert,
      update,
      findUnique,
    };
  }

  it("mutes the thread and looks it in the same row", async () => {
    const { tx, upsert } = txWith({ id: PARENT_ID });
    const now = new Date("2026-07-02T12:00:00.000Z");

    const state = await setChatRoomThreadMuted(
      ROOM_ID,
      USER_ID,
      PARENT_ID,
      true,
      tx,
      now,
    );

    expect(state).toEqual({ parentMessageId: PARENT_ID, mutedAt: now });
    expect(upsert).toHaveBeenCalledWith({
      where: {
        userId_parentMessageId: { userId: USER_ID, parentMessageId: PARENT_ID },
      },
      update: { mutedAt: now, lastReadAt: now },
      create: {
        userId: USER_ID,
        parentMessageId: PARENT_ID,
        mutedAt: now,
        lastReadAt: now,
      },
    });
  });

  /** Repeating the mute must not step over a reply that broke through it. */
  it("writes nothing when the thread is already muted", async () => {
    const mutedAt = new Date("2026-07-02T10:00:00.000Z");
    const { tx, upsert } = txWith(
      { id: PARENT_ID },
      { state: { lastReadAt: mutedAt, mutedAt } },
    );

    const state = await setChatRoomThreadMuted(
      ROOM_ID,
      USER_ID,
      PARENT_ID,
      true,
      tx,
      new Date("2026-07-02T12:00:00.000Z"),
    );

    expect(state).toEqual({ parentMessageId: PARENT_ID, mutedAt });
    expect(upsert).not.toHaveBeenCalled();
  });

  /** Unmuting resumes from now; it does not hand back the silenced stretch. */
  it("unmutes and looks the thread, without creating a row", async () => {
    const now = new Date("2026-07-02T12:00:00.000Z");
    const { tx, upsert, update } = txWith(
      { id: PARENT_ID },
      {
        state: {
          lastReadAt: new Date("2026-07-02T10:00:00.000Z"),
          mutedAt: new Date("2026-07-02T10:00:00.000Z"),
        },
      },
    );

    const state = await setChatRoomThreadMuted(
      ROOM_ID,
      USER_ID,
      PARENT_ID,
      false,
      tx,
      now,
    );

    expect(state).toEqual({ parentMessageId: PARENT_ID, mutedAt: null });
    expect(upsert).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith({
      where: {
        userId_parentMessageId: { userId: USER_ID, parentMessageId: PARENT_ID },
      },
      data: { mutedAt: null, lastReadAt: now },
    });
  });

  /** A reply that named the reader was never silenced, so it stays unread. */
  it("keeps the look where mute put it when the thread named the reader", async () => {
    const lastReadAt = new Date("2026-07-02T10:00:00.000Z");
    const { tx, update } = txWith(
      { id: PARENT_ID },
      {
        state: { lastReadAt, mutedAt: lastReadAt },
        naming: { createdAt: new Date("2026-07-02T11:00:00.000Z") },
      },
    );

    await setChatRoomThreadMuted(
      ROOM_ID,
      USER_ID,
      PARENT_ID,
      false,
      tx,
      new Date("2026-07-02T12:00:00.000Z"),
    );

    expect(update).toHaveBeenCalledWith({
      where: {
        userId_parentMessageId: { userId: USER_ID, parentMessageId: PARENT_ID },
      },
      data: { mutedAt: null },
    });
  });

  it("writes nothing when the thread was not muted", async () => {
    const { tx, update, upsert } = txWith(
      { id: PARENT_ID },
      {
        state: {
          lastReadAt: new Date("2026-07-02T10:00:00.000Z"),
          mutedAt: null,
        },
      },
    );

    const state = await setChatRoomThreadMuted(
      ROOM_ID,
      USER_ID,
      PARENT_ID,
      false,
      tx,
    );

    expect(state).toEqual({ parentMessageId: PARENT_ID, mutedAt: null });
    expect(update).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("writes nothing for a parent that is not a live thread here", async () => {
    const { tx, upsert, update, findFirst } = txWith(null);

    const state = await setChatRoomThreadMuted(
      ROOM_ID,
      USER_ID,
      PARENT_ID,
      true,
      tx,
    );

    expect(state).toBeNull();
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        id: PARENT_ID,
        roomId: ROOM_ID,
        parentMessageId: null,
        deletedAt: null,
        replies: { some: { deletedAt: null } },
      },
      select: { id: true },
    });
    expect(upsert).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});

describe("listUnreadThreadsAcrossRooms", () => {
  const PARENT_A = "550e8400-e29b-41d4-a716-4466554400a1";
  const PARENT_B = "550e8400-e29b-41d4-a716-4466554400b2";

  function unreadRow(roomId: string, parentMessageId: string) {
    return {
      roomId,
      parentMessageId,
      firstUnreadReplyId: `${parentMessageId}-reply`,
      parentContent: "should be vendor-wide",
      unreadReplyCount: BigInt(2),
      unreadMentionCount: BigInt(1),
      lastUnreadAt: new Date("2026-09-23T09:00:00.000Z"),
      totalThreadCount: BigInt(7),
    };
  }

  it("lists each unread Thread with its room, newest first, and states the rest", async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValue([
        unreadRow("room-a", PARENT_A),
        unreadRow("room-b", PARENT_B),
      ]);

    const page = await listUnreadThreadsAcrossRooms(
      ["room-a", "room-b"],
      "user_1",
      { $queryRaw: queryRaw } as never,
      { limit: 1 },
    );

    expect(page).toEqual({
      threads: [
        {
          roomId: "room-a",
          parentMessageId: PARENT_A,
          firstUnreadReplyId: `${PARENT_A}-reply`,
          parentContent: "should be vendor-wide",
          unreadReplyCount: 2,
          unreadMentionCount: 1,
          lastUnreadAt: new Date("2026-09-23T09:00:00.000Z"),
        },
      ],
      nextCursor: PARENT_A,
      total: 7,
    });
  });

  it("ends the list when the page holds every remaining Thread", async () => {
    const queryRaw = vi.fn().mockResolvedValue([unreadRow("room-a", PARENT_A)]);

    const page = await listUnreadThreadsAcrossRooms(
      ["room-a"],
      "user_1",
      { $queryRaw: queryRaw } as never,
      { limit: 20 },
    );

    expect(page.threads).toHaveLength(1);
    expect(page.nextCursor).toBeNull();
  });

  it("continues after the cursor Thread", async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);

    await listUnreadThreadsAcrossRooms(
      ["room-a"],
      "user_1",
      { $queryRaw: queryRaw } as never,
      { cursor: PARENT_A, limit: 20 },
    );

    expect(
      (queryRaw.mock.calls[0]?.[0] as { values: unknown[] }).values,
    ).toEqual(expect.arrayContaining([["room-a"], "user_1", 21, PARENT_A]));
  });

  // A cursor Thread read since has no place left in the ranking, so its page
  // is empty. The total still counts every unread Thread (PR #5119 review).
  it("states the total even when the page after the cursor is empty", async () => {
    const queryRaw = vi.fn().mockResolvedValue([
      {
        roomId: null,
        parentMessageId: null,
        firstUnreadReplyId: null,
        parentContent: null,
        unreadReplyCount: null,
        unreadMentionCount: null,
        totalThreadCount: 5,
      },
    ]);

    const page = await listUnreadThreadsAcrossRooms(
      ["room-a"],
      "user_1",
      { $queryRaw: queryRaw } as never,
      { cursor: PARENT_A, limit: 20 },
    );

    expect(page).toEqual({ threads: [], nextCursor: null, total: 5 });
  });

  it("reads nothing when the reader is in no room", async () => {
    const queryRaw = vi.fn();

    const page = await listUnreadThreadsAcrossRooms(
      [],
      "user_1",
      { $queryRaw: queryRaw } as never,
      { limit: 20 },
    );

    expect(page).toEqual({ threads: [], nextCursor: null, total: 0 });
    expect(queryRaw).not.toHaveBeenCalled();
  });

  // Tripwire (SOK-1159): the list must stay on the fragment the room's
  // Thread unread number counts, so a Thread cannot be listed here while
  // adding nothing to that number. Keep this to the two gates.
  it("still gates by mute (ADR-0030) and Participant (ADR-0013)", async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);

    await listUnreadThreadsAcrossRooms(
      ["room-a"],
      "user_1",
      { $queryRaw: queryRaw } as never,
      { limit: 20 },
    );

    const sql = (queryRaw.mock.calls[0]?.[0] as { text: string }).text;
    expect(sql).toContain('"mutedAt" IS NULL');
    expect(sql).toMatch(/parent\."senderUserId" = \$\d+/);
  });
});

describe("listChatRoomUnreadThreadsWithCounts", () => {
  it("states a room's Thread mentions past the cap, not only the listed ones", async () => {
    const queryRaw = vi.fn().mockResolvedValue([
      {
        roomId: "room-a",
        parentMessageId: "p1",
        firstUnreadReplyId: "r1",
        parentContent: "",
        unreadReplyCount: 1,
        unreadMentionCount: 0,
        unreadThreadCount: 4,
        unreadThreadMentionCount: BigInt(2),
      },
    ]);

    const { threadsByRoom } = await listChatRoomUnreadThreadsWithCounts(
      ["room-a"],
      "user_1",
      { $queryRaw: queryRaw } as never,
    );

    expect(threadsByRoom.get("room-a")).toMatchObject({
      unreadThreadCount: 4,
      unreadThreadMentionCount: 2,
    });
  });
});

describe("listEarlierThreadsAcrossRooms", () => {
  const PARENT = "550e8400-e29b-41d4-a716-4466554400e1";
  const LAST_REPLY = "550e8400-e29b-41d4-a716-4466554400e2";
  const lastReplyAt = new Date("2026-09-23T09:00:00.000Z");

  function earlierRow(parentMessageId: string) {
    return {
      roomId: "room-a",
      parentMessageId,
      parentContent: "we support max 1GB",
      replyCount: BigInt(6),
      lastReplyAt,
      lastReplyId: LAST_REPLY,
      totalThreadCount: BigInt(9),
    };
  }

  it("lists the reader's read Threads across rooms, newest reply first, one page", async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValue([earlierRow(PARENT), earlierRow("next")]);

    const page = await listEarlierThreadsAcrossRooms(
      ["room-a"],
      "user_1",
      { $queryRaw: queryRaw } as never,
      { limit: 1 },
    );

    expect(page).toEqual({
      threads: [
        {
          roomId: "room-a",
          parentMessageId: PARENT,
          parentContent: "we support max 1GB",
          replyCount: 6,
          lastReplyAt,
          lastReplyId: LAST_REPLY,
        },
      ],
      nextCursor: PARENT,
      total: 9,
    });
  });

  it("states the total even when the page after the cursor is empty", async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValue([{ parentMessageId: null, totalThreadCount: 4 }]);

    const page = await listEarlierThreadsAcrossRooms(
      ["room-a"],
      "user_1",
      { $queryRaw: queryRaw } as never,
      { cursor: PARENT, limit: 20 },
    );

    expect(page).toEqual({ threads: [], nextCursor: null, total: 4 });
    expect(
      (queryRaw.mock.calls[0]?.[0] as { values: unknown[] }).values,
    ).toEqual(expect.arrayContaining([21, PARENT]));
  });

  it("reads nothing when the reader is in no room", async () => {
    const queryRaw = vi.fn();

    const page = await listEarlierThreadsAcrossRooms(
      [],
      "user_1",
      { $queryRaw: queryRaw } as never,
      { limit: 20 },
    );

    expect(page).toEqual({ threads: [], nextCursor: null, total: 0 });
    expect(queryRaw).not.toHaveBeenCalled();
  });

  // Tripwire (SOK-1159): Earlier is the reader's Participant Threads less the
  // unread ones, and the unread ones are the unread list's own fragment, so a
  // Thread is in exactly one of the two groups. Keep this to those two gates.
  it("still takes Participant (ADR-0013) and leaves out the unread fragment", async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);

    await listEarlierThreadsAcrossRooms(
      ["room-a"],
      "user_1",
      { $queryRaw: queryRaw } as never,
      { limit: 20 },
    );

    const sql = (queryRaw.mock.calls[0]?.[0] as { text: string }).text;
    expect(sql).toContain("own_reply");
    expect(sql).toContain('"mutedAt" IS NULL');
  });
});
