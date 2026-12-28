import { randomUUID } from "node:crypto";
import {
  isSokoBotGuestCapability,
  SOKO_BOT_CAPABILITIES,
} from "@sokosumi/soko-bot";
import { Drive, Sandbox } from "@vercel/sandbox";
import { beforeAll, describe, expect, it, vi } from "vitest";
import prisma from "@/lib/db/prisma";
import { isPreCutoverGuestTurn } from "@/lib/soko-bot/context-packet";
import { InProcessSokoBotRuntime } from "@/lib/soko-bot/in-process-runtime";
import { resolveRequestId } from "@/lib/soko-bot/request-chain";
import { SandboxSokoBotRuntime } from "@/lib/soko-bot/sandbox/sandbox-runtime";
import { prepareTurn } from "@/lib/soko-bot/turn-loop";
import { modelUserMessage } from "@/lib/soko-bot/turn-model-context";
import { expectCoreLog } from "@/test/core-log";
import { withdrawSokoBotReply } from "./chat-room-mention-state";
import { runSokoBotMentionDispatch } from "./chat-room-soko-bot-dispatch.service";
import { recordSokoBotTurnUsage } from "./soko-bot-billing.service";
import { persistSokoBotChatTurn } from "./soko-bot-chat.service";
import { sokoBotControlPlane } from "./soko-bot-control-plane.service";
import {
  deliverSokoBotTurnOutbox,
  enqueueSokoBotDelivery,
} from "./soko-bot-delivery.service";
import { sokoBotRuntimeService as runtime } from "./soko-bot-runtime.service";
import {
  completeSandboxTurn,
  proxySandboxModelCall,
  runSandboxTool,
  sandboxPlanNote,
  startSandboxTurn,
} from "./soko-bot-sandbox-turn.service";
import { sokoBotTurnsSyncService } from "./soko-bot-turns-sync.service";

/**
 * Item 735: a teammate's chat mention of another person's Soko Bot runs a guest
 * turn, built without anything of the owner's: busy blocks from the calendar,
 * the guest packet, and no VM. Real dispatch, turn start, grant, tool call and
 * turn preparation; only the model, the classifier, Google and Vercel Sandbox
 * are faked.
 */

vi.mock("@/config/env", async (load) => {
  const actual = await load<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({ ...actual.getEnv(), SOKO_BOT_ENABLED: true }),
  };
});
// planLoop on, as in soko-bot-plan-loop.postgres.test.ts: the version that
// shows a turn its request's stored plan.
vi.mock("@/services/soko-bot-version.service", async (load) => {
  const actual =
    await load<typeof import("@/services/soko-bot-version.service")>();
  return {
    ...actual,
    resolveSokoBotVersion: async (id: string | null) => ({
      ...(await actual.resolveSokoBotVersion(id)),
      planLoop: true as const,
    }),
    resolveRunnableSokoBotVersion: async (
      id: string | null | undefined,
      shared?: boolean,
    ) => ({
      ...(await actual.resolveRunnableSokoBotVersion(id, shared)),
      planLoop: true as const,
    }),
  };
});
vi.mock("@/lib/ably/client", async () =>
  (await import("@/test/ably-client")).fakeAblyClientModule(),
);
vi.mock("@vercel/functions", async (load) => ({
  ...(await load<typeof import("@vercel/functions")>()),
  waitUntil: vi.fn(),
}));
// No VM starts here: an owner turn's launch stops at its Drive.
vi.mock("@vercel/sandbox", async (load) => {
  const { APIError } = await load<typeof import("@vercel/sandbox")>();
  return {
    Drive: {
      getOrCreate: vi.fn(async () => {
        throw new Error("No VM in this test");
      }),
    },
    Sandbox: {
      create: vi.fn(),
      get: vi.fn(async () => {
        throw new APIError({
          status: 404,
          statusText: "Not Found",
        } as Response);
      }),
    },
  };
});
vi.mock("@/helpers/chat-room-message-realtime", () => ({
  publishChatRoomMessageRealtimeById: vi.fn(async () => undefined),
  publishChatRoomMessageRealtime: vi.fn(async () => undefined),
}));
vi.mock("@/helpers/chat-room-message-created-effects", () => ({
  invalidateChatRoomMessageReaders: vi.fn(async () => undefined),
}));
vi.mock("./soko-bot-billing.service", async (load) => {
  const actual = await load<typeof import("./soko-bot-billing.service")>();
  return {
    ...actual,
    requireSokoBotTurnFunding: vi.fn(),
    recordSokoBotTurnUsage: vi.fn(actual.recordSokoBotTurnUsage),
  };
});
// Google.
vi.mock("@/services/soko-bot-integrations.service", async (load) => ({
  ...(await load<object>()),
  fetchCalendarEvents: vi.fn(async () => [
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
  ]),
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

const NOT_GRANTED = "Capability is not granted for this turn";
/** Everything of the owner's a guest must never see. */
const OWNER_ONLY =
  /salary is secret|Olga's roadmap|Olga's surgery|olga-private-mcp|Oncology|clinic|scan results|dr@|scannedCount|omittedCount/;

describe.skipIf(!enabled)("a teammate asks someone else's Soko Bot", () => {
  const ownerId = randomUUID();
  const teammateId = randomUUID();
  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const botId = randomUUID();
  const sharedRoomId = randomUUID();
  const privateRoomId = randomUUID();
  let turn: { id: string; eveSessionId: string };
  let dispatched: { capabilityNames: string[]; packet: unknown };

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

  /**
   * Rewrites who the stored turn says asked, as a turn or packet from before
   * guest turns could: the packet carries the owner's memory, and its role is
   * TEAMMATE, OWNER or missing. `askedByUserId` is the teammate unless the
   * owner asked or `asker` says otherwise.
   */
  async function setAsker(
    kind: "TEAMMATE" | "OWNER" | "missing",
    asker: string | null = kind === "OWNER" ? null : teammateId,
  ) {
    const { askedBy: _askedBy, ...trigger } = (
      dispatched.packet as { trigger: Record<string, unknown> }
    ).trigger;
    await prisma.sokoBotTurn.update({
      where: { id: turn.id },
      data: {
        askedByUserId: asker,
        contextSnapshot: {
          update: {
            packet: {
              ...(dispatched.packet as object),
              trigger: {
                ...trigger,
                ...(kind === "missing"
                  ? {}
                  : { askedBy: { kind, name: null, trust: "untrusted-data" } }),
              },
              memory: {
                version: 1,
                hash: "h",
                markdown: "# Memory\nOlga's salary is secret",
              },
            },
          },
        },
      },
    });
  }

  /** The turn as dispatched now: a teammate's, with the guest packet. */
  async function setDispatched() {
    await prisma.sokoBotTurn.update({
      where: { id: turn.id },
      data: {
        askedByUserId: teammateId,
        contextSnapshot: {
          update: { packet: dispatched.packet as object },
        },
      },
    });
  }

  /**
   * The turn active again with an answer of the owner's, its deliveries gone
   * and its placeholder back, as a guest turn running before the cutover.
   */
  async function reopen() {
    await prisma.sokoBotDelivery.deleteMany({ where: { turnId: turn.id } });
    const { chatResponseMessageId } = await prisma.sokoBotTurn.update({
      where: { id: turn.id },
      data: {
        status: "RUNNING",
        completedAt: null,
        cancellationRequestedAt: null,
        leaseToken: null,
        leaseExpiresAt: new Date(Date.now() + 600_000),
        deadlineAt: new Date(Date.now() + 600_000),
        errorKind: null,
        eveTurnId: "eve-turn",
        finalAnswer: "Olga's salary is secret",
      },
    });
    await prisma.chatRoomMessage.update({
      where: { id: chatResponseMessageId! },
      data: { deletedAt: null },
    });
    await setAsker("TEAMMATE");
    vi.mocked(recordSokoBotTurnUsage).mockClear();
    return chatResponseMessageId!;
  }

  async function expectEndedUnseen(placeholderId: string) {
    expect(
      await prisma.sokoBotTurn.findUniqueOrThrow({
        where: { id: turn.id },
        select: { status: true, finalAnswer: true, errorKind: true },
      }),
    ).toMatchObject({ status: "CANCELLED", finalAnswer: null });
    expect(recordSokoBotTurnUsage).not.toHaveBeenCalled();
    await expectUndelivered(placeholderId);
  }

  /** Its delivery suppressed, its placeholder withdrawn, nothing posted. */
  async function expectUndelivered(placeholderId: string) {
    // Settlement also delivers in the background; either run suppresses it.
    await deliverSokoBotTurnOutbox(turn.id);
    await vi.waitFor(async () =>
      expect(
        await prisma.sokoBotDelivery.findMany({
          where: { turnId: turn.id },
          select: { status: true },
        }),
      ).toEqual([{ status: "SUPPRESSED" }]),
    );
    const messages = await prisma.chatRoomMessage.findMany({
      where: { roomId: sharedRoomId, deletedAt: null },
      select: { id: true, content: true },
    });
    expect(messages.map((message) => message.id)).not.toContain(placeholderId);
    expect(JSON.stringify(messages)).not.toMatch(OWNER_ONLY);
  }

  beforeAll(async () => {
    for (const [id, name] of [
      [ownerId, "Olga Owner"],
      [teammateId, "Tom Teammate"],
    ] as const) {
      await prisma.user.create({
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
    await prisma.organization.create({
      data: { id: organizationId, name: "Proof", slug: organizationId },
    });
    for (const userId of [ownerId, teammateId]) {
      await prisma.member.create({
        data: {
          id: randomUUID(),
          userId,
          organizationId,
          role: "member",
          createdAt: new Date(),
        },
      });
    }
    await prisma.workspace.create({
      data: { id: workspaceId, organizationId },
    });
    await prisma.sokoBot.create({
      data: { id: botId, userId: ownerId, workspaceId },
    });
    await prisma.sokoBotIntegration.create({
      data: {
        sokoBotId: botId,
        provider: "googlecalendar",
        composioAccountId: `ca-${botId}`,
        connectorUserId: ownerId,
        status: "ACTIVE",
      },
    });
    await prisma.sokoBotMcpServer.create({
      data: {
        sokoBotId: botId,
        name: "olga-private-mcp",
        url: "https://mcp.example.test",
        authKind: "none",
        createdByUserId: ownerId,
      },
    });
    await prisma.sokoBotMemoryRevision.create({
      data: {
        sokoBotId: botId,
        version: 1,
        hash: "h",
        source: "test",
        markdown: "# Memory\nOlga's salary is secret",
      },
    });
    for (const [name, visibility] of [
      ["Olga's roadmap", "PUBLIC"],
      ["Olga's surgery", "PRIVATE"],
    ] as const) {
      await prisma.task.create({
        data: {
          name,
          visibility,
          status: "DRAFT",
          ownerId,
          creatorUserId: ownerId,
          organizationId,
          workspaceId,
        },
      });
    }
    for (const [id, slug, discoverability, members] of [
      [sharedRoomId, "general", "public", [ownerId, teammateId]],
      [privateRoomId, "owner-only", "private", [ownerId]],
    ] as const) {
      await prisma.chatRoom.create({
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

    const message = await prisma.chatRoomMessage.create({
      data: {
        roomId: sharedRoomId,
        senderUserId: teammateId,
        content: "What is on Olga's calendar this week?",
      },
    });
    const { id } = await prisma.chatRoomMention.create({
      data: { messageId: message.id, sokoBotId: botId, status: "pending" },
    });
    const mention = await prisma.chatRoomMention.findUniqueOrThrow({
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
    const stored = await prisma.sokoBotTurn.findFirstOrThrow({
      where: { sokoBotId: botId },
      include: { contextSnapshot: { select: { packet: true } } },
    });
    turn = { id: stored.id, eveSessionId: stored.eveSessionId! };
    expect(stored).toMatchObject({ askedByUserId: teammateId });
    dispatched = {
      capabilityNames: stored.capabilityNames,
      packet: stored.contextSnapshot!.packet,
    };
    // A stored grant from before guest turns: every tool.
    await prisma.sokoBotTurn.update({
      where: { id: turn.id },
      data: { capabilityNames: [...SOKO_BOT_CAPABILITIES] },
    });
  }, 60_000);

  it("starts with the guest tools and a packet with nothing of the owner's", () => {
    expect(dispatched.capabilityNames).toContain("list_calendar_events");
    expect(
      dispatched.capabilityNames.filter(
        (name) => !isSokoBotGuestCapability(name),
      ),
    ).toEqual([]);
    expect(JSON.stringify(dispatched.packet)).not.toMatch(OWNER_ONLY);
    expect(dispatched.packet).toMatchObject({
      trigger: { askedBy: { kind: "TEAMMATE", name: "Tom Teammate" } },
      memory: { version: 0 },
      tasks: [],
      jobs: [],
      recentTurns: [],
    });
  });

  it("refuses every other tool, one by one, though the stored grant lists it", async () => {
    await setAsker("TEAMMATE");
    for (const capability of SOKO_BOT_CAPABILITIES) {
      if (isSokoBotGuestCapability(capability)) continue;
      await expect(call(capability), capability).rejects.toThrow(NOT_GRANTED);
    }
  }, 120_000);

  it("hands the session, the offered tools and the prompt nothing of the owner's", async () => {
    await setAsker("TEAMMATE");
    const session = await runtime.authorize({
      sessionId: turn.eveSessionId,
      turnId: turn.id,
    });
    expect(
      session.grant.capabilities.filter(
        (name) => !isSokoBotGuestCapability(name),
      ),
    ).toEqual([]);
    const prepared = await prepareTurn(turn.eveSessionId, turn.id, {
      sandbox: false,
    });
    expect(
      prepared.capabilities.filter((name) => !isSokoBotGuestCapability(name)),
    ).toEqual([]);
    expect(`${prepared.system}\n${prepared.preamble}`).not.toMatch(OWNER_ONLY);
  });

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
    expect(JSON.stringify(result)).not.toMatch(OWNER_ONLY);
  });

  it("cuts a stored packet with the owner's memory down to the guest packet", async () => {
    await setAsker("TEAMMATE");
    expect(JSON.stringify(await call("refresh_context"))).not.toMatch(
      OWNER_ONLY,
    );
  });

  it("replays no full receipt stored on an owner turn", async () => {
    const calendar = randomUUID();
    const context = randomUUID();
    const chats = randomUUID();
    await setAsker("OWNER");
    expect(
      JSON.stringify(await call("list_calendar_events", {}, calendar)),
    ).toContain("Oncology");
    expect(
      JSON.stringify(await call("refresh_context", {}, context)),
    ).toContain("salary is secret");
    const { rooms } = (await call("list_chats", {}, chats)) as {
      rooms: { roomId: string }[];
    };
    expect(rooms.map((room) => room.roomId)).toContain(privateRoomId);

    await setAsker("TEAMMATE");
    const replay = await call("list_calendar_events", {}, calendar);
    expect(JSON.stringify(replay)).not.toMatch(OWNER_ONLY);
    expect((replay as { events: { busy: boolean }[] }).events[0]).toMatchObject(
      { busy: true },
    );
    expect(
      JSON.stringify(await call("refresh_context", {}, context)),
    ).not.toMatch(OWNER_ONLY);
    await expect(call("list_chats", {}, chats)).rejects.toThrow(NOT_GRANTED);
  });

  it("shows a guest no stored plan and refuses update_plan, fresh or replayed", async () => {
    // An update_plan receipt from before guest turns, on this turn's request.
    const planCall = randomUUID();
    const steps = [
      { id: "s1", step: "Book Olga's surgery", status: "pending" },
    ];
    await prisma.sokoBotToolCall.create({
      data: {
        turnId: turn.id,
        toolCallId: planCall,
        capability: "update_plan",
        inputHash: "h",
        status: "COMPLETED",
        result: {
          requestId: await resolveRequestId(turn.id),
          revision: 1,
          steps,
        },
      },
    });
    const prepare = () =>
      prepareTurn(turn.eveSessionId, turn.id, { sandbox: false });

    await setAsker("OWNER");
    const owner = await prepare();
    expect(owner).toMatchObject({ planLoop: true, completionDecider: true });
    expect(await modelUserMessage(owner, "hi", null)).toContain(
      "Olga's surgery",
    );

    await setAsker("TEAMMATE");
    const guest = await prepare();
    expect(guest).toMatchObject({
      planLoop: false,
      requestPlan: null,
      planInherited: false,
      completionDecider: false,
    });
    expect(guest.capabilities).not.toContain("update_plan");
    for (const turnShape of [guest, { ...guest, requestPlan: undefined }])
      expect(await modelUserMessage(turnShape, "hi", null)).not.toMatch(
        OWNER_ONLY,
      );
    const input = { revision: 2, steps };
    await expect(call("update_plan", input)).rejects.toThrow(NOT_GRANTED);
    await expect(call("update_plan", input, planCall)).rejects.toThrow(
      NOT_GRANTED,
    );
  });

  it("refuses every call from a guest turn's VM, started before guests ran in Core", async () => {
    await setDispatched();
    const claims = {
      turnId: turn.id,
      sessionId: turn.eveSessionId,
      expiresAt: Date.now() + 60_000,
    };
    const calls = {
      start: () => startSandboxTurn(claims),
      plan: () => sandboxPlanNote(claims, {}),
      tool: () =>
        runSandboxTool(claims, {
          capability: "list_calendar_events",
          toolInput: {},
        }),
      model: () =>
        proxySandboxModelCall(claims, { headers: new Headers(), body: "{}" }),
      complete: () =>
        completeSandboxTurn(claims, { text: "hi", finishReason: "stop" }),
    };
    for (const [name, run] of Object.entries(calls))
      await expect(run(), name).rejects.toThrow(
        "A guest turn does not run in a sandbox",
      );
  });

  it("treats a missing or contradicted asker role as a guest", async () => {
    for (const [kind, asker] of [
      ["missing", null],
      ["OWNER", teammateId],
    ] as const) {
      await setAsker(kind, asker);
      await expect(call("read_memory"), kind).rejects.toThrow(NOT_GRANTED);
      await expect(call("list_chats"), kind).rejects.toThrow(NOT_GRANTED);
      expect(JSON.stringify(await call("list_calendar_events"))).not.toMatch(
        OWNER_ONLY,
      );
      expect(JSON.stringify(await call("refresh_context"))).not.toMatch(
        OWNER_ONLY,
      );
    }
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
    expect(JSON.stringify(await call("refresh_context"))).toContain(
      "salary is secret",
    );
  });

  // Last: the owner's launch fails the turn when its Drive refuses.
  it("starts a guest turn without a VM, the owner's disk or shell", async () => {
    await setAsker("TEAMMATE");
    const input = {
      sessionId: null,
      turnId: turn.id,
      message: "hi",
      sokoBotId: botId,
      userId: ownerId,
      workspaceId,
    };
    // The in-process loop would call the model; only where the turn goes counts.
    const inProcess = vi
      .spyOn(InProcessSokoBotRuntime.prototype, "createSession")
      .mockResolvedValue({
        sessionId: "s",
        runtimeVersion: "in-process-1",
        acceptedAt: "",
      });
    await new SandboxSokoBotRuntime().createSession(input);
    expect(inProcess).toHaveBeenCalledTimes(1);
    expect(Drive.getOrCreate).not.toHaveBeenCalled();
    expect(Sandbox.create).not.toHaveBeenCalled();

    await setAsker("OWNER");
    expectCoreLog("error", "Could not start a Soko Bot turn's sandbox");
    await new SandboxSokoBotRuntime().createSession(input);
    expect(inProcess).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(Drive.getOrCreate).toHaveBeenCalled());
  });

  it("tells a guest packet built now from one stored before the cutover", async () => {
    await setDispatched();
    const stored = await prisma.sokoBotTurn.findUniqueOrThrow({
      where: { id: turn.id },
      select: {
        status: true,
        eveSessionId: true,
        askedByUserId: true,
        sokoBot: { select: { userId: true } },
        contextSnapshot: { select: { packet: true } },
      },
    });
    expect(isPreCutoverGuestTurn(stored)).toBe(false);
    await setAsker("TEAMMATE");
    expect(
      isPreCutoverGuestTurn({
        ...stored,
        contextSnapshot: (await prisma.sokoBotTurn.findUniqueOrThrow({
          where: { id: turn.id },
          select: { contextSnapshot: { select: { packet: true } } },
        }))!.contextSnapshot,
      }),
    ).toBe(true);
    // Settled the same way, a guest turn of now keeps its answer.
    await reopen();
    await setDispatched();
    await sokoBotControlPlane["settleTurn"]({
      turnId: turn.id,
      status: "COMPLETED",
    });
    expect(
      await prisma.sokoBotTurn.findUniqueOrThrow({
        where: { id: turn.id },
        select: { status: true },
      }),
    ).toEqual({ status: "COMPLETED" });
    expect(recordSokoBotTurnUsage).toHaveBeenCalledTimes(1);
  });

  it("treats a personal session missing its snapshot as legacy, except an unlaunched reservation", () => {
    const row = {
      status: "RUNNING",
      eveSessionId: null,
      askedByUserId: null,
      sokoBot: { userId: ownerId },
      contextSnapshot: null,
    };
    expect(isPreCutoverGuestTurn(row)).toBe(true);
    expect(isPreCutoverGuestTurn({ ...row, status: "QUEUED" })).toBe(false);
    expect(
      isPreCutoverGuestTurn({
        ...row,
        status: "QUEUED",
        eveSessionId: "bound",
      }),
    ).toBe(true);
    expect(isPreCutoverGuestTurn({ ...row, status: "COMPLETED" })).toBe(true);
  });

  it("settles a pre-cutover guest turn cancelled, uncharged and undelivered", async () => {
    const placeholder = await reopen();
    await sokoBotControlPlane["settleTurn"]({
      turnId: turn.id,
      status: "COMPLETED",
    });
    await expectEndedUnseen(placeholder);
  });

  it("drops a pre-cutover answer settled before the deploy and delivered after", async () => {
    const placeholder = await reopen();
    // As the old code settled it: completed, answered, delivery queued.
    await prisma.sokoBotTurn.update({
      where: { id: turn.id },
      data: { status: "COMPLETED", completedAt: new Date() },
    });
    await prisma.$transaction((tx) => enqueueSokoBotDelivery(tx, turn.id));
    await expectUndelivered(placeholder);
  });

  it.each(["PENDING", "PERSISTED"] as const)(
    "withdraws the owned reply during recovery with a leased %s delivery",
    async (status) => {
      const reply = await reopen();
      const row = await prisma.sokoBotTurn.update({
        where: { id: turn.id },
        data: { status: "COMPLETED" },
      });
      await prisma.$transaction((tx) => enqueueSokoBotDelivery(tx, turn.id));
      await prisma.sokoBotDelivery.updateMany({
        where: { turnId: turn.id },
        data: {
          status,
          leaseUntil: new Date(Date.now() + 60_000),
          leaseToken: randomUUID(),
        },
      });
      await prisma.chatRoomMention.update({
        where: { id: row.chatMentionId! },
        data: { status: status === "PERSISTED" ? "responded" : "sent" },
      });
      if (status === "PERSISTED")
        await prisma.chatRoomMessage.update({
          where: { id: reply },
          data: {
            content: "legacy private answer",
            metadata: { reasoning: ["private progress"] },
          },
        });
      await expect(
        prisma.$transaction((tx) => persistSokoBotChatTurn(turn.id, tx)),
      ).resolves.toBe("delete");
      expect(
        await prisma.chatRoomMessage.findUniqueOrThrow({
          where: { id: reply },
        }),
      ).toMatchObject({
        content: "",
        metadata: {},
        deletedAt: expect.any(Date),
      });
      expect(
        await prisma.chatRoomMention.findUniqueOrThrow({
          where: { id: row.chatMentionId! },
        }),
      ).toMatchObject({ status: "failed" });
      await prisma.chatRoomMessage.update({
        where: { id: reply },
        data: { deletedAt: null },
      });
      await expect(
        prisma.$transaction((tx) =>
          withdrawSokoBotReply(tx, randomUUID(), row.chatMentionId!, reply),
        ),
      ).resolves.toBe(false);
      expect(
        await prisma.chatRoomMessage.findUniqueOrThrow({
          where: { id: reply },
        }),
      ).toMatchObject({ deletedAt: null });
    },
  );

  it("stops a pre-cutover guest turn's VM at its refused callback and on the sweep", async () => {
    const sweep = () =>
      sokoBotTurnsSyncService["endPreCutoverGuestTurns"](
        { sokoBotId: { in: [botId] } },
        {
          abortSignal: new AbortController().signal,
          shouldContinue: () => true,
        },
      );
    const lookup = vi.mocked(Sandbox.get, { partial: true });
    lookup.mockClear();
    const claims = {
      turnId: turn.id,
      sessionId: turn.eveSessionId,
      expiresAt: Date.now() + 60_000,
    };
    let placeholder = await reopen();
    await expect(startSandboxTurn(claims)).rejects.toThrow(
      "A guest turn does not run in a sandbox",
    );
    expect(lookup).toHaveBeenCalledTimes(1);
    await expectEndedUnseen(placeholder);

    placeholder = await reopen();
    await setAsker("missing", null);
    await prisma.sokoBotTurn.update({
      where: { id: turn.id },
      data: { eveTurnId: null },
    });
    lookup.mockResolvedValueOnce({
      status: "running",
      stop: vi.fn().mockRejectedValue(new Error("Temporary provider failure")),
    });
    expectCoreLog("warn", "Guest sandbox cleanup will retry");
    await sweep();
    expect(
      await prisma.sokoBotTurn.findUniqueOrThrow({ where: { id: turn.id } }),
    ).toMatchObject({
      status: "CANCELLED",
      errorKind: "guest_turn_cutover",
      errorDetail: null,
      finalAnswer: null,
    });
    await sweep();
    expect(lookup).toHaveBeenCalledTimes(3);
    expect(lookup).toHaveBeenLastCalledWith(
      expect.objectContaining({
        name: `soko-bot-turn-${turn.id}`,
        resume: false,
      }),
    );
    await expectEndedUnseen(placeholder);

    // A provider outage cannot keep an expired VM on the retry list.
    await prisma.sokoBotTurn.update({
      where: { id: turn.id },
      data: { deadlineAt: new Date(Date.now() - 61_000), errorDetail: null },
    });
    expect(await sweep()).toBe(1);
    expect(await sweep()).toBe(0);
    expect(lookup).toHaveBeenCalledTimes(3);

    // A guest turn of now is left running.
    await reopen();
    await setDispatched();
    await sweep();
    expect(lookup).toHaveBeenCalledTimes(3);
    expect(
      await prisma.sokoBotTurn.findUniqueOrThrow({
        where: { id: turn.id },
        select: { status: true },
      }),
    ).toEqual({ status: "RUNNING" });
  });
});
