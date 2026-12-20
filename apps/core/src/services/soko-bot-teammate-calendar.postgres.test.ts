import { randomUUID } from "node:crypto";
import { isSokoBotOwnerAccountCapability } from "@sokosumi/soko-bot";
import { beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Item 735: a teammate's chat mention of another person's Soko Bot gets busy
 * blocks from that person's calendar and none of their mail or accounts.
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

describe.skipIf(!enabled)("a teammate asks someone else's Soko Bot", () => {
  const ownerId = randomUUID();
  const teammateId = randomUUID();
  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const botId = randomUUID();
  const roomId = randomUUID();
  let db: typeof import("@/lib/db/prisma").default;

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
    // A channel the owner added their bot to.
    await db.chatRoom.create({
      data: {
        id: roomId,
        name: "general",
        slug: "general",
        kind: "channel",
        discoverability: "public",
        organizationId,
        createdByUserId: ownerId,
        userMembers: {
          create: [{ userId: ownerId }, { userId: teammateId }],
        },
        sokoBotMembers: { create: { sokoBotId: botId } },
      },
    });
  }, 60_000);

  it("gets free/busy blocks and no owner account tools", async () => {
    const { runSokoBotMentionDispatch } = await import(
      "./chat-room-soko-bot-dispatch.service"
    );
    const { sokoBotRuntimeService } = await import(
      "./soko-bot-runtime.service"
    );
    const message = await db.chatRoomMessage.create({
      data: {
        roomId,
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

    console.log(await db.chatRoomMention.findUnique({ where: { id } }));
    const turn = await db.sokoBotTurn.findFirstOrThrow({
      where: { sokoBotId: botId },
    });
    // The turn runs as the owner; the teammate is only recorded as asker.
    expect(turn).toMatchObject({
      requestedByUserId: ownerId,
      askedByUserId: teammateId,
    });
    expect(turn.capabilityNames).toContain("list_calendar_events");
    expect(
      turn.capabilityNames.filter(isSokoBotOwnerAccountCapability),
    ).toEqual([]);

    const result = await sokoBotRuntimeService.executeTool({
      sessionId: turn.eveSessionId!,
      turnId: turn.id,
      capability: "list_calendar_events",
      toolCallId: randomUUID(),
      input: {},
    });
    const [event] = (result as { events: Record<string, unknown>[] }).events;
    expect(event).toMatchObject({ busy: true });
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

    // A grant stored before this rule still cannot open the owner's mail.
    await db.sokoBotTurn.update({
      where: { id: turn.id },
      data: { capabilityNames: [...turn.capabilityNames, "search_inbox"] },
    });
    await expect(
      sokoBotRuntimeService.executeTool({
        sessionId: turn.eveSessionId!,
        turnId: turn.id,
        capability: "search_inbox",
        toolCallId: randomUUID(),
        input: {},
      }),
    ).rejects.toThrow("not available when someone else asks");
  }, 60_000);
});
