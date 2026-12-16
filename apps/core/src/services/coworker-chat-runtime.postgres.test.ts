import { randomUUID } from "node:crypto";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

/**
 * A pull Coworker's chat turn against a real database: admission, the
 * one-time start grant, competing claims, stale fences, and the visible
 * answer when no runtime comes (offline) or one goes away mid-turn
 * (interrupted). Realtime, notifications and Workspace access are stubbed;
 * the mention, claim and reply writes are the real ones.
 */

const { workspace } = vi.hoisted(() => ({
  workspace: { id: "" },
}));
// Production bounds in the same order, shortened (the bounds test pins the real ones).
vi.mock("./coworker-chat-runtime.bounds", () => ({
  CHAT_RUNTIME_BOUNDS: {
    onlineWindowMs: 20_000,
    queueMs: 1_500,
    leaseMs: 1_000,
    turnMs: 4_000,
    watchIntervalMs: 100,
    seenWriteIntervalMs: 0,
  },
}));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({ ...actual.getEnv(), COWORKER_CHAT_RUNTIME_ENABLED: true }),
  };
});
vi.mock("@/helpers/access-control", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/access-control")>()),
  findUsableCoworkerByCapabilityInWorkspace: vi.fn(async () => ({ id: "ok" })),
}));
vi.mock("@/routes/v1/chats/rooms/helpers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/routes/v1/chats/rooms/helpers")>()),
  resolveWorkspaceIdForChatRoom: vi.fn(async () => workspace.id),
}));
vi.mock("@/helpers/chat-room-message-realtime", () => ({
  publishChatRoomMessageRealtimeById: vi.fn(async () => undefined),
  publishChatRoomMessageRealtime: vi.fn(async () => undefined),
}));
vi.mock("@/helpers/chat-room-message-created-effects", () => ({
  invalidateChatRoomMessageReaders: vi.fn(async () => undefined),
}));
vi.mock("@/helpers/chat-human-mentions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/chat-human-mentions")>()),
  emitChatMessageNotifications: vi.fn(),
}));

const COLD_IMPORT_TIMEOUT_MS = 30_000;
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

describe.skipIf(!enabled)("pull Coworker chat turns", () => {
  let db: typeof import("@/lib/db/prisma").default;
  let runtime: typeof import("./coworker-chat-runtime.service");
  const ownerId = randomUUID();
  const otherId = randomUUID();
  const organizationId = randomUUID();
  const vendorId = randomUUID();
  const coworkerId = randomUUID();
  const roomId = randomUUID();
  const keyId = randomUUID();
  const key = () => ({
    keyId,
    coworkerId,
    roomId,
    network: "mainnet" as const,
  });

  beforeAll(async () => {
    db = (await import("@/lib/db/prisma")).default;
    runtime = await import("./coworker-chat-runtime.service");
    workspace.id = randomUUID();
    for (const id of [ownerId, otherId])
      await db.user.create({
        data: {
          id,
          name: id === ownerId ? "Owner" : "Teammate",
          email: `chat-runtime-${id}@sokosumi.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
    await db.organization.create({
      data: {
        id: organizationId,
        name: "Pilot",
        slug: `pilot-${organizationId}`,
        createdAt: new Date(),
        members: {
          create: [
            { userId: ownerId, role: "owner" },
            { userId: otherId, role: "member" },
          ],
        },
        workspace: { create: { id: workspace.id } },
      },
    });
    await db.vendor.create({
      data: { id: vendorId, name: "Vendor", slug: `vendor-${vendorId}` },
    });
    await db.coworker.create({
      data: {
        id: coworkerId,
        name: "Codex",
        slug: `codex-${coworkerId}`,
        vendorId,
        capabilities: ["chat"],
        chatRuntimeOwnerUserId: ownerId,
      },
    });
    await db.chatRoom.create({
      data: {
        id: roomId,
        name: "pilot",
        slug: "pilot",
        kind: "channel",
        discoverability: "private",
        organizationId,
        createdByUserId: ownerId,
        userMembers: {
          create: [{ userId: ownerId }, { userId: otherId }],
        },
        coworkerMembers: { create: { coworkerId } },
      },
    });
    await db.coworkerApiKey.create({
      data: {
        id: keyId,
        keyHash: `hash-${keyId}`,
        keyStart: "coworker_x",
        coworkerId,
        chatRoomId: roomId,
        network: "mainnet",
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
  }, COLD_IMPORT_TIMEOUT_MS);

  afterAll(async () => {
    if (!db) return;
    await db.chatRoom.deleteMany({ where: { id: roomId } });
    await db.coworker.deleteMany({ where: { id: coworkerId } });
    await db.vendor.deleteMany({ where: { id: vendorId } });
    await db.organization.deleteMany({ where: { id: organizationId } });
    await db.user.deleteMany({ where: { id: { in: [ownerId, otherId] } } });
  });

  beforeEach(async () => {
    // No turn of an earlier case may still hold the Coworker's one claim.
    await db.$executeRaw`UPDATE ${sharedTable("chat_room_mention")}
      SET "status" = 'failed' WHERE "coworkerId" = ${coworkerId}
        AND "status" IN ('pending', 'sent')`;
  });

  async function setOnline(online: boolean) {
    await db.coworkerApiKey.update({
      where: { id: keyId },
      data: { runtimeSeenAt: online ? new Date() : null },
    });
  }

  async function mention(senderUserId = ownerId) {
    const source = await db.chatRoomMessage.create({
      data: { roomId, senderUserId, content: "What changed today?" },
    });
    return db.chatRoomMention.create({
      data: {
        messageId: source.id,
        coworkerId,
        status: "pending",
        network: "mainnet",
      },
    });
  }

  function dispatch(
    m: Awaited<ReturnType<typeof mention>>,
    fail = vi.fn(async () => undefined),
    senderUserId = ownerId,
  ) {
    const done = runtime.dispatchPullMention({
      mention: {
        id: m.id,
        messageId: m.messageId,
        responseMessageId: null,
        runtimeQueuedUntil: null,
        network: "mainnet",
        coworkerId,
        ownerUserId: ownerId,
        message: { roomId, parentMessageId: null, senderUserId },
      },
      workspaceId: workspace.id,
      askedByBot: false,
      fail,
    });
    return { done, fail };
  }

  async function admitted(mentionId: string) {
    for (let i = 0; i < 50; i += 1) {
      const row = await db.chatRoomMention.findUniqueOrThrow({
        where: { id: mentionId },
      });
      if (row.runtimeQueuedUntil && row.responseMessageId) return row;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("mention was not admitted");
  }

  async function failureKind(mentionId: string) {
    const row = await db.chatRoomMention.findUniqueOrThrow({
      where: { id: mentionId },
      include: { responseMessage: true },
    });
    const metadata = row.responseMessage?.metadata as Record<string, unknown>;
    return {
      status: row.status,
      kind: (metadata?.mention_failure as { kind?: string } | undefined)?.kind,
    };
  }

  it("answers offline at once when no runtime polled", async () => {
    await setOnline(false);
    const m = await mention();
    const { done, fail } = dispatch(m);
    await done;
    expect(fail).toHaveBeenCalledWith(
      "The Coworker's runtime is not running",
      runtime.CHAT_RUNTIME_FAILURE.OFFLINE,
    );
    expect(
      (await db.chatRoomMention.findUniqueOrThrow({ where: { id: m.id } }))
        .runtimeQueuedUntil,
    ).toBeNull();
  });

  it("answers owner-only for a teammate, and never queues", async () => {
    await setOnline(true);
    const m = await mention(otherId);
    const { done, fail } = dispatch(m, undefined, otherId);
    await done;
    expect(fail).toHaveBeenCalledWith(
      expect.any(String),
      runtime.CHAT_RUNTIME_FAILURE.OWNER_ONLY,
    );
  });

  it("starts a turn once and writes its answer once", async () => {
    await setOnline(true);
    const m = await mention();
    const { done, fail } = dispatch(m);
    await admitted(m.id);

    const turn = await runtime.claimPullTurn(key(), "runner-a");
    expect(turn?.mentionId).toBe(m.id);
    const claim = { fence: turn!.fence, runnerId: "runner-a" };
    // Only one live claim per Coworker.
    expect(await runtime.claimPullTurn(key(), "runner-b")).toBeNull();

    const started = await runtime.startPullTurn(key(), m.id, claim);
    expect(started.prompt).toContain("What changed today?");
    await expect(runtime.startPullTurn(key(), m.id, claim)).rejects.toThrow(
      /can no longer start/,
    );

    const finished = await runtime.finishPullTurn(key(), m.id, claim, {
      text: "Two invoices went out.",
    });
    await finished.effects.run();
    // The same answer again is acknowledged without a second write.
    const repeat = await runtime.finishPullTurn(key(), m.id, claim, {
      text: "Two invoices went out.",
    });
    expect(repeat.replyId).toBe(finished.replyId);
    await expect(
      runtime.finishPullTurn(key(), m.id, claim, { text: "Something else." }),
    ).rejects.toThrow();

    await done;
    expect(fail).not.toHaveBeenCalled();
    const row = await db.chatRoomMention.findUniqueOrThrow({
      where: { id: m.id },
      include: { responseMessage: true },
    });
    expect(row.status).toBe("responded");
    expect(row.responseMessage?.content).toBe("Two invoices went out.");
  });

  it("shows offline when an admitted mention is not picked up in time", async () => {
    await setOnline(true);
    const m = await mention();
    const { done } = dispatch(m);
    await done;
    expect(await failureKind(m.id)).toEqual({
      status: "failed",
      kind: runtime.CHAT_RUNTIME_FAILURE.OFFLINE,
    });
  });

  it("shows interrupted when a started turn stops renewing, and refuses its late answer", async () => {
    await setOnline(true);
    const m = await mention();
    const { done } = dispatch(m);
    await admitted(m.id);
    const turn = await runtime.claimPullTurn(key(), "runner-a");
    const claim = { fence: turn!.fence, runnerId: "runner-a" };
    await runtime.startPullTurn(key(), m.id, claim);
    await done;
    expect(await failureKind(m.id)).toEqual({
      status: "failed",
      kind: runtime.CHAT_RUNTIME_FAILURE.INTERRUPTED,
    });
    await expect(
      runtime.finishPullTurn(key(), m.id, claim, { text: "Too late." }),
    ).rejects.toThrow();
    // A started turn may have run: Retry refuses it rather than run it twice.
    expect(
      (await db.chatRoomMention.findUniqueOrThrow({ where: { id: m.id } }))
        .runtimeStartedAt,
    ).not.toBeNull();
  });

  it("refuses a stale fence after a lapsed claim is taken again", async () => {
    await setOnline(true);
    const m = await mention();
    const { done } = dispatch(m);
    await admitted(m.id);
    const first = await runtime.claimPullTurn(key(), "runner-a");
    await new Promise((r) => setTimeout(r, 1_100));
    const second = await runtime.claimPullTurn(key(), "runner-b");
    expect(second?.mentionId).toBe(m.id);
    expect(second!.fence).toBe(first!.fence + 1);
    await expect(
      runtime.startPullTurn(key(), m.id, {
        fence: first!.fence,
        runnerId: "runner-a",
      }),
    ).rejects.toThrow(/can no longer start/);
    await expect(
      runtime.renewPullTurn(key(), m.id, {
        fence: first!.fence,
        runnerId: "runner-a",
      }),
    ).rejects.toThrow();
    await runtime.startPullTurn(key(), m.id, {
      fence: second!.fence,
      runnerId: "runner-b",
    });
    await runtime.finishPullTurn(
      key(),
      m.id,
      { fence: second!.fence, runnerId: "runner-b" },
      { text: "Answered by B." },
    );
    await done;
    expect(
      (await db.chatRoomMention.findUniqueOrThrow({ where: { id: m.id } }))
        .status,
    ).toBe("responded");
  });

  it("gives one of two concurrent claims the turn", async () => {
    await setOnline(true);
    const m = await mention();
    const { done } = dispatch(m);
    await admitted(m.id);
    const claims = await Promise.all([
      runtime.claimPullTurn(key(), "runner-a"),
      runtime.claimPullTurn(key(), "runner-b"),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    await done;
  });
});
