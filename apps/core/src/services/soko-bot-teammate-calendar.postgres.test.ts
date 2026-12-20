import { randomUUID } from "node:crypto";
import {
  isSokoBotGuestCapability,
  SOKO_BOT_CAPABILITIES,
} from "@sokosumi/soko-bot";
import { beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Item 735: a teammate's chat mention of another person's Soko Bot runs a guest
 * turn: busy blocks from the owner's calendar, the rooms the teammate is in,
 * and nothing else of the owner's.
 * Real dispatch, turn start, grant and tool call; only the model, the classifier and Google are faked.
 */

vi.mock("@/config/env", async (load) => {
  const actual = await load<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({ ...actual.getEnv(), SOKO_BOT_ENABLED: true }),
  };
});
vi.mock("@/lib/ably/client", async () =>
  (await import("@/test/ably-client")).fakeAblyClientModule(),
);
vi.mock("@vercel/functions", async (load) => ({
  ...(await load<typeof import("@vercel/functions")>()),
  waitUntil: vi.fn(),
}));
vi.mock("@/helpers/chat-room-message-realtime", () => ({
  publishChatRoomMessageRealtimeById: vi.fn(async () => undefined),
  publishChatRoomMessageRealtime: vi.fn(async () => undefined),
}));
vi.mock("@/helpers/chat-room-message-created-effects", () => ({
  invalidateChatRoomMessageReaders: vi.fn(async () => undefined),
}));
vi.mock("./soko-bot-billing.service", async (load) => ({
  ...(await load<object>()),
  requireSokoBotTurnFunding: vi.fn(),
}));
// Google.
vi.mock("@/services/soko-bot-integrations.service", async (load) => ({
  ...(await load<object>()),
  fetchCalendarEvents: vi.fn(async () => {
    return [
      {
        id: "private",
        title: "Oncology follow-up",
        provider: "googlecalendar",
        startsAt: new Date(Date.now() + 3_600_000).toISOString(),
        endsAt: null,
        allDay: false,
        location: "City clinic",
        description: "Bring the scan results",
        link: null,
        attendees: ["dr@clinic.example"],
        organizer: null,
      },
    ];
  }),
}));
vi.mock("@/services/soko-bot-control-plane.service", async (load) => {
  const actual =
    await load<typeof import("@/services/soko-bot-control-plane.service")>();
  const { presetClassificationResult } = await import(
    "@/lib/soko-bot/classifier"
  );
  return {
    ...actual,
    sokoBotControlPlane: new actual.SokoBotControlPlane(
      {
        createSession: async () => ({
          sessionId: randomUUID(),
          runtimeVersion: "test",
          acceptedAt: new Date().toISOString(),
        }),
        streamEvents: () => new Promise(() => {}) as never,
        cancelTurn: async () => undefined,
        resetSession: async () => undefined,
        inspectSession: async () => ({
          healthy: true,
          runtimeVersion: "test",
          sessionStatus: "waiting",
        }),
      },
      undefined,
      {
        classify: async (message) =>
          presetClassificationResult(message, {
            route: "DIRECT_RESPONSE",
            reason: "No model call",
          }),
      },
    ),
  };
});

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const DENIED = "not available when someone other than the owner asks";

describe.skipIf(!enabled)("a teammate asks someone else's Soko Bot", () => {
  const ownerId = randomUUID();
  const teammateId = randomUUID();
  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const botId = randomUUID();
  const sharedRoomId = randomUUID();
  const privateRoomId = randomUUID();
  let db: typeof import("@/lib/db/prisma").default;
  let runtime: import("./soko-bot-runtime.service").SokoBotRuntimeService;
  let turn: { id: string; eveSessionId: string };
  let dispatchGrant: string[] = [];

  const call = (
    capability: string,
    input: unknown = {},
    toolCallId = randomUUID(),
  ) =>
    runtime.executeTool({
      sessionId: turn.eveSessionId,
      turnId: turn.id,
      capability: capability as never,
      toolCallId,
      input,
    });

  /** Rewrites who the stored turn says asked: a guest, the owner, or no packet role at all. */
  async function setAsker(kind: "TEAMMATE" | "OWNER" | "missing") {
    await db.sokoBotTurn.update({
      where: { id: turn.id },
      data: {
        askedByUserId: kind === "TEAMMATE" ? teammateId : null,
        contextSnapshot: {
          update: {
            packet:
              kind === "missing" ? {} : { trigger: { askedBy: { kind } } },
          },
        },
      },
    });
  }

  beforeAll(async () => {
    db = (await import("@/lib/db/prisma")).default;
    for (const [id, name] of [
      [ownerId, "Olga Owner"],
      [teammateId, "Tom Teammate"],
    ] as const) {
      await db.user.create({
        data: {
          id,
          name,
          email: `${id}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
    }
    await db.organization.create({
      data: { id: organizationId, name: "Proof", slug: organizationId },
    });
    for (const userId of [ownerId, teammateId]) {
      await db.member.create({
        data: {
          id: randomUUID(),
          userId,
          organizationId,
          role: "member",
          createdAt: new Date(),
        },
      });
    }
    await db.workspace.create({ data: { id: workspaceId, organizationId } });
    await db.sokoBot.create({
      data: { id: botId, userId: ownerId, workspaceId },
    });
    await db.sokoBotIntegration.create({
      data: {
        sokoBotId: botId,
        provider: "googlecalendar",
        composioAccountId: `ca-${botId}`,
        connectorUserId: ownerId,
        status: "ACTIVE",
      },
    });
    await db.sokoBotMemoryRevision.create({
      data: {
        sokoBotId: botId,
        version: 1,
        hash: "h",
        source: "test",
        markdown: "# Memory\nOlga's salary is secret",
      },
    });
    for (const [id, slug, discoverability, members] of [
      [sharedRoomId, "general", "public", [ownerId, teammateId]],
      [privateRoomId, "owner-only", "private", [ownerId]],
    ] as const) {
      await db.chatRoom.create({
        data: {
          id,
          name: slug,
          slug,
          kind: "channel",
          discoverability,
          organizationId,
          createdByUserId: ownerId,
          userMembers: { create: members.map((userId) => ({ userId })) },
          sokoBotMembers: { create: { sokoBotId: botId } },
        },
      });
    }
    await db.chatRoomMessage.create({
      data: {
        roomId: privateRoomId,
        senderUserId: ownerId,
        content: "Private plans",
      },
    });

    const { runSokoBotMentionDispatch } = await import(
      "./chat-room-soko-bot-dispatch.service"
    );
    runtime = (await import("./soko-bot-runtime.service"))
      .sokoBotRuntimeService;
    const message = await db.chatRoomMessage.create({
      data: {
        roomId: sharedRoomId,
        senderUserId: teammateId,
        content: "What is on Olga's calendar this week?",
      },
    });
    const { id } = await db.chatRoomMention.create({
      data: { messageId: message.id, sokoBotId: botId, status: "pending" },
    });
    const mention = await db.chatRoomMention.findUniqueOrThrow({
      where: { id },
      include: {
        sokoBot: true,
        message: { include: { room: true, senderUser: true } },
      },
    });
    await runSokoBotMentionDispatch({
      mentionId: id,
      provenance: { network: "mainnet" },
      mention,
      userId: teammateId,
      failWithShell: async (error) => {
        throw error;
      },
      askedByBot: false,
      chainDepth: 0,
    });
    const stored = await db.sokoBotTurn.findFirstOrThrow({
      where: { sokoBotId: botId },
    });
    turn = { id: stored.id, eveSessionId: stored.eveSessionId! };
    expect(stored).toMatchObject({
      requestedByUserId: ownerId,
      askedByUserId: teammateId,
    });
    dispatchGrant = stored.capabilityNames;
    // Everything granted, so only the guest rule can refuse a tool.
    await db.sokoBotTurn.update({
      where: { id: turn.id },
      data: { capabilityNames: [...SOKO_BOT_CAPABILITIES] },
    });
  }, 60_000);

  it("grants only the guest allowlist at dispatch", () => {
    expect(dispatchGrant).toContain("list_calendar_events");
    expect(
      dispatchGrant.filter((name) => !isSokoBotGuestCapability(name)),
    ).toEqual([]);
  });

  it("refuses every tool outside the allowlist, one by one", async () => {
    await setAsker("TEAMMATE");
    for (const capability of SOKO_BOT_CAPABILITIES) {
      if (isSokoBotGuestCapability(capability)) continue;
      await expect(call(capability), capability).rejects.toThrow(DENIED);
    }
  }, 120_000);

  it("answers the calendar with busy blocks and no hidden counts", async () => {
    await setAsker("TEAMMATE");
    const result = await call("list_calendar_events");
    const [event] = (result as { events: Record<string, unknown>[] }).events;
    expect(Object.keys(event!).sort()).toEqual([
      "allDay",
      "busy",
      "endsAt",
      "endsAtLocal",
      "startsAt",
      "startsAtLocal",
    ]);
    expect(JSON.stringify(result)).not.toMatch(
      /Oncology|clinic|scan results|Olga|dr@/,
    );
    expect(JSON.stringify(result)).not.toMatch(/scannedCount|omittedCount/);
  });

  it("does not replay a full calendar receipt stored before the rule", async () => {
    const toolCallId = randomUUID();
    await setAsker("OWNER");
    const first = await call("list_calendar_events", {}, toolCallId);
    expect(JSON.stringify(first)).toContain("Oncology follow-up");
    await setAsker("TEAMMATE");
    const replay = await call("list_calendar_events", {}, toolCallId);
    expect(JSON.stringify(replay)).not.toMatch(
      /Oncology|clinic|dr@|scannedCount/,
    );
    expect((replay as { events: { busy: boolean }[] }).events[0]).toMatchObject(
      { busy: true },
    );
  });

  it("treats a turn with no recorded asker role as a guest, never the owner", async () => {
    await setAsker("missing");
    await expect(call("read_memory")).rejects.toThrow(DENIED);
    const result = await call("list_calendar_events");
    expect(JSON.stringify(result)).not.toContain("Oncology");
  });

  it("lists and reads only rooms the asker is in", async () => {
    await setAsker("TEAMMATE");
    const { rooms } = (await call("list_chats")) as {
      rooms: { roomId: string }[];
    };
    expect(rooms.map((room) => room.roomId)).toEqual([sharedRoomId]);
    await expect(
      call("read_chat", { roomId: privateRoomId }),
    ).rejects.toThrow();
    await expect(
      call("read_chat", { roomId: sharedRoomId }),
    ).resolves.toBeTruthy();
  });

  it("leaves the owner's own turn whole", async () => {
    await setAsker("OWNER");
    await expect(call("read_memory")).resolves.toBeTruthy();
    const { rooms } = (await call("list_chats")) as {
      rooms: { roomId: string }[];
    };
    expect(rooms.map((room) => room.roomId).sort()).toEqual(
      [sharedRoomId, privateRoomId].sort(),
    );
    expect(JSON.stringify(await call("list_calendar_events"))).toContain(
      "Oncology follow-up",
    );
  });
});
