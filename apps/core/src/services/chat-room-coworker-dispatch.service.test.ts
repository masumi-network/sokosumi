import { beforeEach, describe, expect, it, vi } from "vitest";

import { buildCoworkerUsableInWorkspaceWhere } from "@/helpers/access-control";
import { coreLogEvents, expectCoreLog } from "@/test/core-log";

const {
  findUniqueMock,
  findManyMentionMock,
  updateManyMock,
  updateMock,
  findFirstMock,
  findManyMock,
  createMock,
  deleteMock,
  messageFindUniqueMock,
  messageFindFirstMock,
  updateMessageMock,
  streamTextMock,
  createCoworkerConversationMock,
  getSokosumiProviderMock,
  transactionUpdateManyMock,
  transactionRoomUpdateMock,
  coworkerMemberFindUniqueMock,
  workspaceFindUniqueMock,
  coworkerFindFirstMock,
  turnFindFirstMock,
  getCoworkerAuthorizationHeaderMock,
} = vi.hoisted(() => ({
  turnFindFirstMock: vi.fn(),
  getCoworkerAuthorizationHeaderMock: vi.fn(),
  findUniqueMock: vi.fn(),
  findManyMentionMock: vi.fn(),
  updateManyMock: vi.fn(),
  updateMock: vi.fn(),
  findFirstMock: vi.fn(),
  findManyMock: vi.fn(),
  createMock: vi.fn(),
  deleteMock: vi.fn(),
  messageFindUniqueMock: vi.fn(),
  messageFindFirstMock: vi.fn(),
  updateMessageMock: vi.fn(),
  streamTextMock: vi.fn(),
  createCoworkerConversationMock: vi.fn(),
  getSokosumiProviderMock: vi.fn(),
  transactionUpdateManyMock: vi.fn(),
  transactionRoomUpdateMock: vi.fn(),
  coworkerMemberFindUniqueMock: vi.fn(),
  workspaceFindUniqueMock: vi.fn(),
  coworkerFindFirstMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    chatRoomUserMember: {
      findMany: vi.fn().mockResolvedValue([{ userId: "reader" }]),
    },
    chatRoomMention: {
      findUnique: findUniqueMock,
      findMany: findManyMentionMock,
      updateMany: updateManyMock,
      update: updateMock,
      findFirst: findFirstMock,
    },
    chatRoomMessage: {
      findMany: findManyMock,
      findUnique: messageFindUniqueMock,
      findFirst: messageFindFirstMock,
      create: createMock,
      update: updateMessageMock,
      updateMany: async (args: unknown) => {
        await updateMessageMock(args);
        return { count: 1 };
      },
      delete: deleteMock,
      deleteMany: deleteMock,
    },
    chatRoomCoworkerMember: {
      findUnique: coworkerMemberFindUniqueMock,
    },
    chatRoom: {
      update: vi.fn(),
    },
    workspace: {
      findUnique: workspaceFindUniqueMock,
    },
    coworker: {
      findFirst: coworkerFindFirstMock,
    },
    sokoBotTurn: { findFirst: turnFindFirstMock },
    $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) =>
      callback({
        chatRoomMessage: {
          create: createMock,
          delete: deleteMock,
          findUnique: messageFindUniqueMock,
          update: updateMessageMock,
        },
        chatRoomMention: {
          updateMany: transactionUpdateManyMock,
          update: updateMock,
        },
        chatRoomCoworkerMember: { findUnique: coworkerMemberFindUniqueMock },
        chatRoom: { update: transactionRoomUpdateMock },
      }),
    ),
  },
}));

vi.mock("@/lib/sokosumi-ai-provider", () => ({
  getSokosumiProvider: getSokosumiProviderMock,
}));

vi.mock("@/lib/coworker-request-auth", () => ({
  getCoworkerAuthorizationHeader: (...args: unknown[]) =>
    getCoworkerAuthorizationHeaderMock(...args),
}));

vi.mock("@/routes/v1/chats/stream/coworker-conversation", () => ({
  createCoworkerConversation: createCoworkerConversationMock,
}));

vi.mock("ai", () => ({
  streamText: streamTextMock,
}));

const { withMessageSkillsMock } = vi.hoisted(() => ({
  withMessageSkillsMock: vi.fn(
    async (_messageId: string, text: string) => text,
  ),
}));
vi.mock("@/services/chat-message-skills.service", () => ({
  withMessageSkills: withMessageSkillsMock,
}));

vi.mock("@/helpers/chat-room-message-realtime", () => ({
  publishChatRoomMessageRealtimeById: vi.fn().mockResolvedValue(undefined),
}));

const { personalAgentOwnerOfMock } = vi.hoisted(() => ({
  personalAgentOwnerOfMock: vi.fn(),
}));
vi.mock("@/services/buzz-bridge.service", () => ({
  PERSONAL_AGENT_REFUSAL: "personalAgentRefusal",
  PERSONAL_AGENT_REFUSAL_NOTICE: "personalAgentRefusalNotice",
  personalAgentOwnerOf: personalAgentOwnerOfMock,
}));

vi.mock("@/lib/ably/publish", () => ({
  publishChatRoomsChanged: vi.fn().mockResolvedValue(undefined),
}));

// A Soko Bot mention leaves this service for its own dispatcher, which
// `chat-room-soko-bot-dispatch.service.test.ts` covers.
vi.mock("./chat-room-soko-bot-dispatch.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("./chat-room-soko-bot-dispatch.service")
  >()),
  runSokoBotMentionDispatch: vi.fn().mockResolvedValue(undefined),
}));

const { persistChatHumanMentionsMock, emitChatMessageNotificationsMock } =
  vi.hoisted(() => ({
    persistChatHumanMentionsMock: vi.fn().mockResolvedValue([]),
    emitChatMessageNotificationsMock: vi.fn().mockResolvedValue(undefined),
  }));
vi.mock("@/helpers/chat-human-mentions", () => ({
  persistChatHumanMentions: persistChatHumanMentionsMock,
  emitChatMessageNotifications: emitChatMessageNotificationsMock,
}));

import { publishChatRoomMessageRealtimeById } from "@/helpers/chat-room-message-realtime";
import { publishChatRoomsChanged } from "@/lib/ably/publish";
import { dispatchChatRoomMention } from "./chat-room-coworker-dispatch.service";
import {
  ROOM_COWORKER_STREAM_TIMEOUT,
  ROOM_SENT_STALE_MS,
} from "./chat-room-mention-state";
import { runSokoBotMentionDispatch } from "./chat-room-soko-bot-dispatch.service";

const publishRealtimeMock = vi.mocked(publishChatRoomMessageRealtimeById);

function asyncStreamParts(
  parts: Array<{ type: string; text?: string; error?: unknown }>,
): AsyncIterable<{ type: string; text?: string; error?: unknown }> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const part of parts) {
        yield part;
      }
    },
  };
}

const MENTION_ID = "mention_1";
const ORG_WORKSPACE_ID = "ws_org_1";
/** The mention's own chat event, apart from any error event the test drains. */
function capturedChatEvents() {
  return coreLogEvents().filter((event) => event.chat !== undefined);
}

function pendingMention(
  overrides: {
    organizationId?: string | null;
    coworker?: Partial<{
      id: string;
      slug: string;
      name: string;
      baseURL: string | null;
    }>;
  } = {},
) {
  return {
    id: MENTION_ID,
    status: "pending",
    providerConversationId: null,
    responseMessageId: null,
    coworkerId: "cow_1",
    coworker: {
      id: "cow_1",
      slug: "hannah",
      name: "Hannah",
      baseURL: "https://coworker.example",
      ...overrides.coworker,
    },
    message: {
      id: "msg_1",
      roomId: "room_1",
      content: "@hannah hi",
      parentMessageId: null,
      senderUserId: "user_1",
      deletedAt: null,
      createdAt: new Date("2025-01-01T00:00:00.000Z"),
      senderUser: { id: "user_1", name: "Patrick" },
      room: {
        id: "room_1",
        name: "general",
        organizationId:
          "organizationId" in overrides ? overrides.organizationId : "org_1",
      },
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  getSokosumiProviderMock.mockReturnValue(() => "mock-model");
  createCoworkerConversationMock.mockResolvedValue({ id: "provider_conv_1" });
  findManyMock.mockResolvedValue([]);
  streamTextMock.mockReturnValue({
    text: Promise.resolve("Hello back"),
    reasoning: Promise.resolve([]),
  });
  createMock.mockResolvedValue({ id: "reply_1" });
  deleteMock.mockResolvedValue({ id: "reply_1" });
  updateMessageMock.mockResolvedValue({ id: "reply_1" });
  messageFindUniqueMock.mockResolvedValue({ deletedAt: null });
  messageFindFirstMock.mockResolvedValue(null);
  updateMock.mockResolvedValue({});
  updateManyMock.mockResolvedValue({ count: 1 });
  transactionUpdateManyMock.mockResolvedValue({ count: 1 });
  coworkerMemberFindUniqueMock.mockResolvedValue({ id: "membership_1" });
  workspaceFindUniqueMock.mockResolvedValue({ id: ORG_WORKSPACE_ID });
  coworkerFindFirstMock.mockResolvedValue({
    id: "cow_1",
    slug: "hannah",
    baseURL: "https://coworker.example",
  });
});

describe("a mention of someone else's personal agent via Buzz", () => {
  const buzzAgent = { baseURL: "buzz://relay.example", name: "Claude Code" };

  it("posts the refusal and finishes the mention while it is still claimed", async () => {
    findUniqueMock.mockResolvedValue(pendingMention({ coworker: buzzAgent }));
    updateManyMock.mockResolvedValue({ count: 1 });
    personalAgentOwnerOfMock.mockResolvedValue({
      userId: "owner",
      name: "Olivia",
    });
    transactionUpdateManyMock.mockResolvedValue({ count: 1 });
    createMock.mockResolvedValue({ id: "refusal" });

    await dispatchChatRoomMention(MENTION_ID);

    expect(transactionUpdateManyMock).toHaveBeenCalledWith({
      where: { id: MENTION_ID, status: "sent" },
      data: { status: "responded" },
    });
    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          content:
            "I'm Olivia's personal agent, so I only take requests from Olivia. Ask Olivia, or mention a shared Coworker instead.",
        }),
      }),
    );
  });

  it("posts nothing once the mention was cancelled meanwhile", async () => {
    findUniqueMock.mockResolvedValue(pendingMention({ coworker: buzzAgent }));
    updateManyMock.mockResolvedValue({ count: 1 });
    personalAgentOwnerOfMock.mockResolvedValue({
      userId: "owner",
      name: "Olivia",
    });
    // Failed by a deletion or removal after it was claimed.
    transactionUpdateManyMock.mockResolvedValue({ count: 0 });

    await dispatchChatRoomMention(MENTION_ID);

    expect(createMock).not.toHaveBeenCalled();
  });
});

describe("dispatchChatRoomMention claim", () => {
  it("ends the Thought shell when provider setup loses to cancellation", async () => {
    findUniqueMock
      .mockResolvedValueOnce(pendingMention())
      .mockResolvedValueOnce({ status: "failed" });
    updateManyMock
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    await dispatchChatRoomMention(MENTION_ID);
    expect(streamTextMock).not.toHaveBeenCalled();
    expect(updateMessageMock).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "reply_1" }),
      data: {
        content: "",
        metadata: {
          in_reply_to_message_id: "msg_1",
          mention_id: MENTION_ID,
          mention_failed: true,
        },
      },
    });
  });

  it("stops late provider setup without advancing a completed mention", async () => {
    findUniqueMock.mockResolvedValue(pendingMention());
    updateManyMock
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    await dispatchChatRoomMention(MENTION_ID);
    expect(updateManyMock).toHaveBeenCalledWith({
      where: { id: MENTION_ID, status: "sent" },
      data: { providerConversationId: "provider_conv_1" },
    });
    expect(streamTextMock).not.toHaveBeenCalled();
    expect(transactionUpdateManyMock).not.toHaveBeenCalled();
  });

  it("exits without provider work when claim loses (updateMany count 0)", async () => {
    findUniqueMock.mockResolvedValue(pendingMention());
    updateManyMock.mockResolvedValue({ count: 0 });

    await dispatchChatRoomMention(MENTION_ID);

    expect(updateManyMock).toHaveBeenCalledWith({
      where: { id: MENTION_ID, status: "pending" },
      data: { status: "sent", error: null, updatedAt: expect.any(Date) },
    });
    expect(updateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: MENTION_ID,
          status: "sent",
          updatedAt: expect.objectContaining({ lt: expect.any(Date) }),
        }),
      }),
    );
    expect(streamTextMock).not.toHaveBeenCalled();
    expect(publishChatRoomsChanged).not.toHaveBeenCalled();
    expect(createCoworkerConversationMock).not.toHaveBeenCalled();
    expect(createMock).not.toHaveBeenCalled();
  });

  it("runs provider work when claim wins (updateMany count 1)", async () => {
    findUniqueMock.mockResolvedValue(pendingMention());
    updateManyMock.mockResolvedValue({ count: 1 });

    await dispatchChatRoomMention(MENTION_ID);

    expect(streamTextMock).toHaveBeenCalled();
    expect(streamTextMock).toHaveBeenCalledWith(
      expect.objectContaining({
        timeout: ROOM_COWORKER_STREAM_TIMEOUT,
        maxRetries: 0,
      }),
    );
    expect(streamTextMock.mock.calls[0]?.[0]).not.toHaveProperty("abortSignal");
    const sokosumiOpts = (
      streamTextMock.mock.calls[0]?.[0] as {
        providerOptions?: {
          sokosumi?: { getAuthorization?: () => Promise<string> };
        };
      }
    )?.providerOptions?.sokosumi;
    expect(sokosumiOpts?.getAuthorization).toEqual(expect.any(Function));
    getCoworkerAuthorizationHeaderMock.mockResolvedValueOnce(
      "Bearer signed-mention-token",
    );
    await expect(sokosumiOpts!.getAuthorization!()).resolves.toBe(
      "Bearer signed-mention-token",
    );
    expect(getCoworkerAuthorizationHeaderMock).toHaveBeenCalledWith({
      coworkerBaseUrl: "https://coworker.example",
      userId: "user_1",
      organizationId: "org_1",
      coworkerSlug: "hannah",
    });
    expect(createCoworkerConversationMock).toHaveBeenCalled();
    expect(createMock).toHaveBeenCalled();
    expect(createMock.mock.invocationCallOrder[0]).toBeLessThan(
      createCoworkerConversationMock.mock.invocationCallOrder[0],
    );
    expect(transactionUpdateManyMock).toHaveBeenCalledWith({
      where: { id: MENTION_ID, status: "sent" },
      data: expect.objectContaining({
        status: "responded",
        responseMessageId: "reply_1",
      }),
    });
    expect(deleteMock).not.toHaveBeenCalled();
    // A new Thought shell and its settled answer each change unread attention.
    expect(publishChatRoomsChanged).toHaveBeenCalledTimes(2);
    expect(publishChatRoomsChanged).toHaveBeenCalledWith({
      userIds: ["reader"],
      roomId: "room_1",
      collections: ["active"],
    });
  });

  it("hands the coworker the skills attached to the message", async () => {
    findUniqueMock.mockResolvedValue(pendingMention());
    updateManyMock.mockResolvedValue({ count: 1 });
    withMessageSkillsMock.mockImplementationOnce(
      async (_messageId: string, text: string) =>
        `${text}\n\n<skill name="grill-me">Ask.</skill>`,
    );

    await dispatchChatRoomMention(MENTION_ID);

    const prompt = streamTextMock.mock.calls[0]?.[0]?.messages?.[0]?.content;
    expect(prompt).toContain('<skill name="grill-me">Ask.</skill>');
    expect(withMessageSkillsMock).toHaveBeenCalledWith(
      pendingMention().message.id,
      expect.any(String),
    );
  });

  it("persists Thought metadata on the reply when provider returns reasoning", async () => {
    findUniqueMock.mockResolvedValue(pendingMention());
    updateManyMock.mockResolvedValue({ count: 1 });
    streamTextMock.mockReturnValue({
      text: Promise.resolve("Hello back"),
      reasoning: Promise.resolve([
        { type: "reasoning", text: "Looked up the room context." },
      ]),
    });

    await dispatchChatRoomMention(MENTION_ID);

    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          content: "",
          metadata: expect.objectContaining({
            mention_id: MENTION_ID,
            streaming: true,
            thought_timing_ms: expect.objectContaining({
              start: expect.any(Number),
            }),
          }),
        }),
      }),
    );
    expect(updateMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "reply_1" }),
        data: expect.objectContaining({
          content: "Hello back",
          metadata: expect.objectContaining({
            mention_id: MENTION_ID,
            reasoning: [
              { type: "reasoning", text: "Looked up the room context." },
            ],
            thought_timing_ms: expect.objectContaining({
              start: expect.any(Number),
              end: expect.any(Number),
            }),
          }),
        }),
      }),
    );
    const finalizeArg = updateMessageMock.mock.calls.find((call) => {
      const data = (call[0] as { data?: { content?: string } })?.data;
      return data?.content === "Hello back";
    })?.[0] as {
      data: { metadata: { thought_timing_ms: { start: number; end: number } } };
    };
    const timing = finalizeArg.data.metadata.thought_timing_ms;
    expect(timing.end).toBeGreaterThanOrEqual(timing.start);
  });

  it("does not overwrite the shared placeholder when finalize loses the claim", async () => {
    findUniqueMock.mockResolvedValue(pendingMention());
    updateManyMock.mockResolvedValue({ count: 1 });
    transactionUpdateManyMock.mockResolvedValue({ count: 0 });

    await dispatchChatRoomMention(MENTION_ID);

    expect(createMock).toHaveBeenCalled();
    expect(transactionUpdateManyMock).toHaveBeenCalledWith({
      where: { id: MENTION_ID, status: "sent" },
      data: expect.objectContaining({ status: "responded" }),
    });
    expect(updateMessageMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ content: "Hello back" }),
      }),
    );
    expect(deleteMock).not.toHaveBeenCalled();
    expect(publishRealtimeMock).not.toHaveBeenCalledWith("reply_1", "delete");
  });

  it("reclaims a stale sent mention and runs provider work", async () => {
    findUniqueMock.mockResolvedValue({
      ...pendingMention(),
      status: "sent",
      updatedAt: new Date(Date.now() - ROOM_SENT_STALE_MS - 1_000),
    });
    updateManyMock
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });

    await dispatchChatRoomMention(MENTION_ID);

    expect(updateManyMock).toHaveBeenNthCalledWith(1, {
      where: { id: MENTION_ID, status: "pending" },
      data: { status: "sent", error: null, updatedAt: expect.any(Date) },
    });
    expect(updateManyMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({
          id: MENTION_ID,
          status: "sent",
        }),
        data: { status: "sent", error: null, updatedAt: expect.any(Date) },
      }),
    );
    expect(streamTextMock).toHaveBeenCalled();
  });

  it("ends the assistant bubble when dispatch throws after opening one", async () => {
    expectCoreLog("error", "Could not mark a failed chat mention as failed");
    const dispatchErrors = expectCoreLog(
      "error",
      "Could not answer a chat mention",
    );
    // Marking the row failed unpins the poller but leaves the person watching
    // a spinner that never stops — the shape of the messages that never ended.
    findUniqueMock.mockResolvedValueOnce(pendingMention()).mockResolvedValue({
      responseMessageId: "reply_1",
      message: { id: "msg_1" },
    });
    updateManyMock.mockRejectedValue(new Error("database went away"));

    await dispatchChatRoomMention(MENTION_ID);

    expect(updateMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "reply_1" }),
        data: expect.objectContaining({
          metadata: expect.objectContaining({ mention_failed: true }),
        }),
      }),
    );
    // A provider's text can quote the message: only its shape is logged.
    expect(dispatchErrors[0]?.why).toBe(
      "The dispatch threw before the mention was answered",
    );
    expect(dispatchErrors[0]?.event).toMatchObject({
      operation: "chat_room_mention_dispatch",
      mention: { id: MENTION_ID },
      failure: { errorName: "Error" },
    });
    expect(JSON.stringify(dispatchErrors[0]?.event)).not.toContain(
      "database went away",
    );
  });

  it("gives up on a mention that keeps getting reclaimed", async () => {
    findUniqueMock.mockResolvedValue({
      ...pendingMention(),
      status: "sent",
      createdAt: new Date(Date.now() - 16 * 60_000),
      updatedAt: new Date(Date.now() - ROOM_SENT_STALE_MS - 1_000),
    });
    updateManyMock.mockResolvedValue({ count: 1 });

    await dispatchChatRoomMention(MENTION_ID);

    expect(streamTextMock).not.toHaveBeenCalled();
    expect(updateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: MENTION_ID, status: { not: "responded" } },
        data: expect.objectContaining({ status: "failed" }),
      }),
    );
  });

  it("does not reclaim a fresh sent mention still in flight", async () => {
    findUniqueMock.mockResolvedValue({
      ...pendingMention(),
      status: "sent",
      updatedAt: new Date(),
    });
    updateManyMock.mockResolvedValue({ count: 0 });

    await dispatchChatRoomMention(MENTION_ID);

    expect(streamTextMock).not.toHaveBeenCalled();
    expect(createCoworkerConversationMock).not.toHaveBeenCalled();
  });

  describe("a shared Soko Bot asking", () => {
    const TURN_ID = "01a0efbb-778c-7669-86b6-d50d81e74299";
    // The shape `post_chat` writes: the turn rides in the client key, and
    // the metadata carries only the chain counters.
    function askedBySharedBot(
      clientMessageId: string | null,
      metadata: unknown = {
        soko_bot_chain: {
          depth: 1,
          max_depth: 3,
          room_messages_this_hour: 1,
          room_messages_per_hour: 30,
        },
      },
    ) {
      const mention = pendingMention();
      return {
        ...mention,
        message: {
          ...mention.message,
          senderUserId: null,
          senderUser: null,
          clientMessageId,
          metadata,
          senderSokoBot: { id: "shared_bot", userId: null, archivedAt: null },
        },
      };
    }

    it("runs for the member whose turn wrote the message", async () => {
      findUniqueMock.mockResolvedValue(
        askedBySharedBot(`soko-bot-tool:${TURN_ID}:call_1`),
      );
      turnFindFirstMock.mockResolvedValue({ requestedByUserId: "member_1" });

      await dispatchChatRoomMention(MENTION_ID);

      expect(turnFindFirstMock).toHaveBeenCalledWith({
        where: { id: TURN_ID, sokoBotId: "shared_bot" },
        select: { requestedByUserId: true },
      });
      // The Coworker is told an assistant is asking, not "a teammate".
      expect(streamTextMock).toHaveBeenCalledWith(
        expect.objectContaining({
          messages: [
            {
              role: "user",
              content: expect.stringContaining("Soko Bot (personal assistant)"),
            },
          ],
        }),
      );
    });

    it.each([
      ["no turn of that bot", `soko-bot-tool:${TURN_ID}:call_1`],
      ["no turn id", null],
    ])("fails closed when the message carries %s", async (_label, key) => {
      findUniqueMock.mockResolvedValue(askedBySharedBot(key));
      turnFindFirstMock.mockResolvedValue(null);

      await dispatchChatRoomMention(MENTION_ID);

      expect(updateManyMock).toHaveBeenCalledWith({
        where: { id: MENTION_ID, status: { not: "responded" } },
        data: {
          status: "failed",
          error: "Mention sender is no longer available",
        },
      });
      expect(streamTextMock).not.toHaveBeenCalled();
    });
  });

  it("fails closed when the coworker is no longer a room member", async () => {
    findUniqueMock.mockResolvedValue(pendingMention());
    coworkerMemberFindUniqueMock.mockResolvedValue(null);

    await dispatchChatRoomMention(MENTION_ID);

    expect(updateManyMock).toHaveBeenCalledWith({
      where: { id: MENTION_ID, status: { not: "responded" } },
      data: {
        status: "failed",
        error: "Coworker is no longer a member of this room",
      },
    });
    expect(streamTextMock).not.toHaveBeenCalled();
    expect(createMock).toHaveBeenCalled();
    expect(updateMessageMock).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "reply_1" }),
      data: {
        content: "",
        metadata: {
          in_reply_to_message_id: "msg_1",
          mention_id: MENTION_ID,
          mention_failed: true,
        },
      },
    });
  });

  it("reuses the linked placeholder when pre-claim fail already has a shell", async () => {
    findUniqueMock.mockResolvedValue({
      ...pendingMention(),
      status: "sent",
      responseMessageId: "reply_existing",
    });
    coworkerMemberFindUniqueMock.mockResolvedValue(null);
    messageFindUniqueMock.mockResolvedValue({
      id: "reply_existing",
      deletedAt: null,
    });

    await dispatchChatRoomMention(MENTION_ID);

    expect(createMock).not.toHaveBeenCalled();
    expect(updateMessageMock).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "reply_existing" }),
      data: {
        content: "",
        metadata: {
          in_reply_to_message_id: "msg_1",
          mention_id: MENTION_ID,
          mention_failed: true,
        },
      },
    });
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it("fails closed when membership disappears during streamText", async () => {
    findUniqueMock.mockResolvedValue(pendingMention());
    updateManyMock.mockResolvedValue({ count: 1 });
    coworkerMemberFindUniqueMock
      .mockResolvedValueOnce({ id: "membership_1" })
      .mockResolvedValueOnce(null);

    await dispatchChatRoomMention(MENTION_ID);

    expect(streamTextMock).toHaveBeenCalled();
    expect(createMock).toHaveBeenCalled();
    expect(transactionUpdateManyMock).toHaveBeenCalledWith({
      where: {
        id: MENTION_ID,
        status: { in: ["pending", "sent"] },
      },
      data: {
        status: "failed",
        error: "Coworker is no longer a member of this room",
      },
    });
  });

  it("fails closed before claim when the source message is soft-deleted", async () => {
    findUniqueMock.mockResolvedValue({
      ...pendingMention(),
      message: {
        ...pendingMention().message,
        content: "",
        deletedAt: new Date("2026-08-02T00:00:00.000Z"),
      },
    });

    await dispatchChatRoomMention(MENTION_ID);

    expect(updateManyMock).toHaveBeenCalledWith({
      where: { id: MENTION_ID, status: { not: "responded" } },
      data: {
        status: "failed",
        error: "Source message was deleted",
      },
    });
    expect(streamTextMock).not.toHaveBeenCalled();
    expect(createMock).not.toHaveBeenCalled();
  });

  it("discards the reply when the source message is soft-deleted during streamText", async () => {
    findUniqueMock.mockResolvedValue(pendingMention());
    updateManyMock.mockResolvedValue({ count: 1 });
    messageFindUniqueMock.mockResolvedValue({
      deletedAt: new Date("2026-08-02T00:00:00.000Z"),
    });

    await dispatchChatRoomMention(MENTION_ID);

    expect(streamTextMock).toHaveBeenCalled();
    expect(createMock).toHaveBeenCalled();
    expect(transactionUpdateManyMock).toHaveBeenCalledWith({
      where: {
        id: MENTION_ID,
        status: { in: ["pending", "sent"] },
      },
      data: {
        status: "failed",
        error: "Source message was deleted",
      },
    });
  });

  it("dispatches when coworker is usable via workspace GRANTED access", async () => {
    findUniqueMock.mockResolvedValue(pendingMention());
    updateManyMock.mockResolvedValue({ count: 1 });
    coworkerFindFirstMock.mockResolvedValue({
      id: "cow_1",
      slug: "hannah",
      baseURL: "https://coworker.example",
    });

    await dispatchChatRoomMention(MENTION_ID);

    expect(workspaceFindUniqueMock).toHaveBeenCalledWith({
      where: { organizationId: "org_1" },
      select: { id: true },
    });
    expect(coworkerFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "cow_1",
          ...buildCoworkerUsableInWorkspaceWhere(ORG_WORKSPACE_ID),
          capabilities: { has: "chat" },
          AND: [{ baseURL: { not: null } }, { baseURL: { not: "" } }],
        }),
      }),
    );
    expect(streamTextMock).toHaveBeenCalled();
  });

  it("fails closed when coworker is not usable in room workspace", async () => {
    findUniqueMock.mockResolvedValue(pendingMention());
    coworkerFindFirstMock.mockResolvedValue(null);

    await dispatchChatRoomMention(MENTION_ID);

    expect(updateManyMock).toHaveBeenCalledWith({
      where: { id: MENTION_ID, status: { not: "responded" } },
      data: {
        status: "failed",
        error: "Coworker chat is not available",
      },
    });
    expect(streamTextMock).not.toHaveBeenCalled();
    expect(createMock).toHaveBeenCalled();
    expect(updateMessageMock).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "reply_1" }),
      data: {
        content: "",
        metadata: {
          in_reply_to_message_id: "msg_1",
          mention_id: MENTION_ID,
          mention_failed: true,
        },
      },
    });
  });

  it("resolves personal workspace for personal rooms via message sender", async () => {
    findUniqueMock.mockResolvedValue(pendingMention({ organizationId: null }));
    workspaceFindUniqueMock.mockResolvedValue({ id: "ws_personal_1" });
    updateManyMock.mockResolvedValue({ count: 1 });

    await dispatchChatRoomMention(MENTION_ID);

    expect(workspaceFindUniqueMock).toHaveBeenCalledWith({
      where: { userId: "user_1" },
      select: { id: true },
    });
    expect(coworkerFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining(
          buildCoworkerUsableInWorkspaceWhere("ws_personal_1"),
        ),
      }),
    );
    expect(streamTextMock).toHaveBeenCalled();
  });

  it("reuses an existing streaming placeholder for the same mention", async () => {
    findUniqueMock.mockResolvedValue({
      ...pendingMention(),
      responseMessageId: "reply_existing",
    });
    updateManyMock.mockResolvedValue({ count: 1 });
    updateMessageMock.mockResolvedValue({ id: "reply_existing" });
    streamTextMock.mockReturnValue({
      text: Promise.resolve("Hello back"),
      reasoning: Promise.resolve([
        { type: "reasoning", text: "Looked up the room context." },
      ]),
      fullStream: asyncStreamParts([
        {
          type: "reasoning-delta",
          text: "Looked up the room context.",
        },
        { type: "text-delta", text: "Hello back" },
      ]),
    });

    await dispatchChatRoomMention(MENTION_ID);

    expect(messageFindFirstMock).not.toHaveBeenCalled();
    expect(createMock).not.toHaveBeenCalled();
    expect(updateMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "reply_existing" },
      }),
    );
    expect(publishRealtimeMock).toHaveBeenCalledWith(
      "reply_existing",
      "update",
    );
    expect(transactionUpdateManyMock).toHaveBeenCalledWith({
      where: { id: MENTION_ID, status: "sent" },
      data: expect.objectContaining({
        status: "responded",
        responseMessageId: "reply_existing",
      }),
    });
  });

  it("creates a new Thought shell when the linked placeholder is soft-deleted", async () => {
    findUniqueMock.mockResolvedValue({
      ...pendingMention(),
      responseMessageId: "reply_existing",
    });
    updateManyMock.mockResolvedValue({ count: 1 });
    messageFindUniqueMock
      .mockResolvedValueOnce({
        id: "reply_existing",
        deletedAt: new Date("2026-08-02T00:00:00.000Z"),
      })
      .mockResolvedValue({ deletedAt: null });

    await dispatchChatRoomMention(MENTION_ID);

    expect(createMock).toHaveBeenCalled();
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: MENTION_ID, status: { not: "responded" } },
      data: { responseMessageId: "reply_1" },
    });
  });

  it("creates a streaming Thought placeholder and finalizes that row", async () => {
    findUniqueMock.mockResolvedValue(pendingMention());
    updateManyMock.mockResolvedValue({ count: 1 });
    streamTextMock.mockReturnValue({
      text: Promise.resolve("Hello back"),
      reasoning: Promise.resolve([
        { type: "reasoning", text: "Looked up the room context." },
      ]),
      fullStream: asyncStreamParts([
        {
          type: "reasoning-delta",
          text: "Looked up the room context.",
        },
        { type: "text-delta", text: "Hello back" },
      ]),
    });

    await dispatchChatRoomMention(MENTION_ID);

    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          content: "",
          senderCoworkerId: "cow_1",
          metadata: expect.objectContaining({
            mention_id: MENTION_ID,
            streaming: true,
            reasoning: [],
            thought_timing_ms: expect.objectContaining({
              start: expect.any(Number),
            }),
          }),
        }),
      }),
    );
    expect(updateMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "reply_1",
          content: "",
          mentionResponseFor: { status: { in: ["pending", "sent"] } },
        },
        data: expect.objectContaining({
          metadata: expect.objectContaining({
            streaming: true,
            reasoning: [
              { type: "reasoning", text: "Looked up the room context." },
            ],
            thought_timing_ms: expect.objectContaining({
              start: expect.any(Number),
            }),
          }),
        }),
      }),
    );
    expect(publishRealtimeMock).toHaveBeenCalledWith("reply_1", "create");
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: MENTION_ID, status: { not: "responded" } },
      data: { responseMessageId: "reply_1" },
    });
    // The placeholder counts toward unreadCount, so the room updatedAt must
    // move with it or the sidebar read overlay keeps the room painted read.
    // Two bumps: one with the placeholder create, one with the finalize.
    expect(transactionRoomUpdateMock).toHaveBeenCalledTimes(2);
    expect(transactionRoomUpdateMock).toHaveBeenCalledWith({
      where: { id: "room_1" },
      data: { updatedAt: expect.any(Date) },
    });
    expect(updateMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "reply_1" }),
        data: expect.objectContaining({
          content: "Hello back",
          metadata: expect.objectContaining({
            mention_id: MENTION_ID,
            reasoning: [
              { type: "reasoning", text: "Looked up the room context." },
            ],
            thought_timing_ms: expect.objectContaining({
              start: expect.any(Number),
              end: expect.any(Number),
            }),
          }),
        }),
      }),
    );
    const finalizeMeta = updateMessageMock.mock.calls.find((call) => {
      const data = (call[0] as { data?: { content?: string } })?.data;
      return data?.content === "Hello back";
    })?.[0] as { data: { metadata: Record<string, unknown> } };
    expect(finalizeMeta.data.metadata.streaming).toBeUndefined();
    expect(transactionUpdateManyMock).toHaveBeenCalledWith({
      where: { id: MENTION_ID, status: "sent" },
      data: expect.objectContaining({
        status: "responded",
        responseMessageId: "reply_1",
      }),
    });
    expect(publishRealtimeMock).toHaveBeenCalledWith("reply_1", "update");
    expect(publishRealtimeMock).toHaveBeenCalledWith("msg_1", "mention_status");
  });

  it("writes the human mention rows with the reply and notifies once published", async () => {
    findUniqueMock.mockResolvedValue(pendingMention());
    updateManyMock.mockResolvedValue({ count: 1 });
    persistChatHumanMentionsMock.mockResolvedValueOnce(["user_alice"]);

    await dispatchChatRoomMention(MENTION_ID);

    expect(persistChatHumanMentionsMock).toHaveBeenCalledWith(
      expect.anything(),
      { messageId: "reply_1", roomId: "room_1", content: "Hello back" },
    );
    expect(emitChatMessageNotificationsMock).toHaveBeenCalledWith({
      messageId: "reply_1",
      mentionedUserIds: ["user_alice"],
    });
    expect(publishRealtimeMock).toHaveBeenCalledWith("msg_1", "mention_status");
  });

  it("notifies the room when a dispatched reply names nobody", async () => {
    findUniqueMock.mockResolvedValue(pendingMention());
    updateManyMock.mockResolvedValue({ count: 1 });
    await dispatchChatRoomMention(MENTION_ID);
    expect(emitChatMessageNotificationsMock).toHaveBeenCalledWith({
      messageId: "reply_1",
      mentionedUserIds: [],
    });
  });

  it("notifies nobody of a mention when the reply names no member", async () => {
    findUniqueMock.mockResolvedValue(pendingMention());
    updateManyMock.mockResolvedValue({ count: 1 });

    await dispatchChatRoomMention(MENTION_ID);

    expect(persistChatHumanMentionsMock).toHaveBeenCalledOnce();
    expect(emitChatMessageNotificationsMock).toHaveBeenCalledWith(
      expect.objectContaining({ mentionedUserIds: [] }),
    );
  });

  it("keeps a failed Thought shell when mention dispatch fails after stream", async () => {
    findUniqueMock.mockResolvedValue(pendingMention());
    updateManyMock.mockResolvedValue({ count: 1 });
    coworkerMemberFindUniqueMock
      .mockResolvedValueOnce({ id: "membership_1" })
      .mockResolvedValueOnce(null);
    streamTextMock.mockReturnValue({
      text: Promise.resolve("Hello back"),
      reasoning: Promise.resolve([
        { type: "reasoning", text: "Looked up the room context." },
      ]),
      fullStream: asyncStreamParts([
        {
          type: "reasoning-delta",
          text: "Looked up the room context.",
        },
        { type: "text-delta", text: "Hello back" },
      ]),
    });

    await dispatchChatRoomMention(MENTION_ID);

    expect(createMock).toHaveBeenCalled();
    expect(deleteMock).not.toHaveBeenCalled();
    expect(publishRealtimeMock).not.toHaveBeenCalledWith("reply_1", "delete");
    expect(updateMessageMock).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "reply_1" }),
      data: {
        content: "",
        metadata: {
          in_reply_to_message_id: "msg_1",
          mention_id: MENTION_ID,
          mention_failed: true,
        },
      },
    });
    expect(publishRealtimeMock).toHaveBeenCalledWith("reply_1", "update");
    expect(transactionUpdateManyMock).toHaveBeenCalledWith({
      where: {
        id: MENTION_ID,
        status: { in: ["pending", "sent"] },
      },
      data: {
        status: "failed",
        error: "Coworker is no longer a member of this room",
      },
    });
  });

  it("keeps a failed Thought shell when the provider stream throws", async () => {
    expectCoreLog("error", "Could not answer a chat mention");
    findUniqueMock.mockResolvedValue(pendingMention());
    updateManyMock.mockResolvedValue({ count: 1 });
    streamTextMock.mockReturnValue({
      text: Promise.resolve("Hello back"),
      reasoning: Promise.resolve([
        { type: "reasoning", text: "Looked up the room context." },
      ]),
      fullStream: {
        async *[Symbol.asyncIterator]() {
          yield {
            type: "reasoning-delta",
            text: "Looked up the room context.",
          };
          throw new Error("stream aborted");
        },
      },
    });

    await dispatchChatRoomMention(MENTION_ID);

    expect(createMock).toHaveBeenCalled();
    expect(deleteMock).not.toHaveBeenCalled();
    expect(publishRealtimeMock).not.toHaveBeenCalledWith("reply_1", "delete");
    expect(updateMessageMock).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "reply_1" }),
      data: {
        content: "",
        metadata: {
          in_reply_to_message_id: "msg_1",
          mention_id: MENTION_ID,
          mention_failed: true,
        },
      },
    });
    expect(publishRealtimeMock).toHaveBeenCalledWith("reply_1", "update");
    expect(updateManyMock).toHaveBeenCalledWith({
      where: { id: MENTION_ID, status: { not: "responded" } },
      data: expect.objectContaining({
        status: "failed",
      }),
    });
    expect(capturedChatEvents()[0]?.chat).toMatchObject({
      kind: "coworker_channel_mention",
      mention: { id: MENTION_ID, claim: "claimed" },
    });
  });

  it("fails closed when fullStream emits an error part after Thought", async () => {
    expectCoreLog("error", "Could not answer a chat mention");
    findUniqueMock.mockResolvedValue(pendingMention());
    updateManyMock.mockResolvedValue({ count: 1 });
    streamTextMock.mockReturnValue({
      text: Promise.resolve("partial"),
      reasoning: Promise.resolve([
        { type: "reasoning", text: "Looked up the room context." },
      ]),
      fullStream: asyncStreamParts([
        {
          type: "reasoning-delta",
          text: "Looked up the room context.",
        },
        { type: "error", error: "stream aborted" },
        { type: "text-delta", text: "partial" },
      ]),
    });

    await dispatchChatRoomMention(MENTION_ID);

    expect(createMock).toHaveBeenCalled();
    expect(deleteMock).not.toHaveBeenCalled();
    expect(publishRealtimeMock).not.toHaveBeenCalledWith("reply_1", "delete");
    expect(updateMessageMock).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "reply_1" }),
      data: {
        content: "",
        metadata: {
          in_reply_to_message_id: "msg_1",
          mention_id: MENTION_ID,
          mention_failed: true,
        },
      },
    });
    expect(publishRealtimeMock).toHaveBeenCalledWith("reply_1", "update");
    expect(transactionUpdateManyMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "responded" }),
      }),
    );
  });

  it("does not discard a reused placeholder the winning worker already finalized", async () => {
    findUniqueMock
      .mockResolvedValueOnce({
        ...pendingMention(),
        responseMessageId: "reply_existing",
      })
      .mockResolvedValue({
        ...pendingMention(),
        status: "responded",
        responseMessageId: "reply_existing",
      });
    updateManyMock.mockResolvedValue({ count: 1 });
    transactionUpdateManyMock.mockResolvedValue({ count: 0 });
    updateMessageMock.mockResolvedValue({ id: "reply_existing" });
    streamTextMock.mockReturnValue({
      text: Promise.resolve("Hello back"),
      reasoning: Promise.resolve([
        { type: "reasoning", text: "Looked up the room context." },
      ]),
      fullStream: asyncStreamParts([
        {
          type: "reasoning-delta",
          text: "Looked up the room context.",
        },
        { type: "text-delta", text: "Hello back" },
      ]),
    });

    await dispatchChatRoomMention(MENTION_ID);

    expect(createMock).not.toHaveBeenCalled();
    expect(deleteMock).not.toHaveBeenCalled();
    expect(publishRealtimeMock).not.toHaveBeenCalledWith(
      "reply_existing",
      "delete",
    );
  });

  it("does not discard a streaming placeholder when finalize loses the claim", async () => {
    findUniqueMock.mockResolvedValue(pendingMention());
    updateManyMock.mockResolvedValue({ count: 1 });
    transactionUpdateManyMock.mockResolvedValue({ count: 0 });
    streamTextMock.mockReturnValue({
      text: Promise.resolve("Hello back"),
      reasoning: Promise.resolve([
        { type: "reasoning", text: "Looked up the room context." },
      ]),
      fullStream: asyncStreamParts([
        {
          type: "reasoning-delta",
          text: "Looked up the room context.",
        },
        { type: "text-delta", text: "Hello back" },
      ]),
    });

    await dispatchChatRoomMention(MENTION_ID);

    expect(createMock).toHaveBeenCalled();
    expect(updateMessageMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ content: "Hello back" }),
      }),
    );
    expect(publishRealtimeMock).not.toHaveBeenCalledWith("reply_1", "delete");
    expect(deleteMock).not.toHaveBeenCalled();
  });
});

describe("coworker mention chat log fields", () => {
  it("emits room, coworker, mention, and already-in-flight when claim loses", async () => {
    findUniqueMock.mockResolvedValue(pendingMention());
    updateManyMock.mockResolvedValue({ count: 0 });

    await dispatchChatRoomMention(MENTION_ID);

    expect(capturedChatEvents()).toHaveLength(1);
    expect(capturedChatEvents()[0]?.chat).toEqual({
      kind: "coworker_channel_mention",
      room: { id: "room_1" },
      coworker: { id: "cow_1", slug: "hannah" },
      mention: { id: MENTION_ID, claim: "already_in_flight" },
    });
    expect(capturedChatEvents()[0]?.coworker).toBeUndefined();
    expect(JSON.stringify(capturedChatEvents()[0]?.chat)).not.toContain(
      "@hannah hi",
    );
  });

  it("records claimed when dispatch wins the mention slot", async () => {
    findUniqueMock.mockResolvedValue(pendingMention());
    updateManyMock.mockResolvedValue({ count: 1 });

    await dispatchChatRoomMention(MENTION_ID);

    expect(capturedChatEvents()[0]?.chat).toMatchObject({
      kind: "coworker_channel_mention",
      mention: { id: MENTION_ID, claim: "claimed" },
    });
  });

  it("includes thread parent when the source message is a thread reply", async () => {
    findUniqueMock.mockResolvedValue({
      ...pendingMention(),
      message: {
        ...pendingMention().message,
        parentMessageId: "parent_1",
      },
    });
    updateManyMock.mockResolvedValue({ count: 0 });

    await dispatchChatRoomMention(MENTION_ID);

    expect(capturedChatEvents()[0]?.chat).toMatchObject({
      thread: { parentMessageId: "parent_1" },
      mention: { claim: "already_in_flight" },
    });
  });

  it("still emits room and mention id when the coworker row is gone", async () => {
    findUniqueMock.mockResolvedValue({
      ...pendingMention(),
      coworker: null,
    });

    await dispatchChatRoomMention(MENTION_ID);

    expect(capturedChatEvents()[0]?.chat).toEqual({
      kind: "coworker_channel_mention",
      room: { id: "room_1" },
      coworker: { id: "cow_1" },
      mention: { id: MENTION_ID },
    });
  });

  it("does not emit coworker chat fields for a Soko Bot mention", async () => {
    findUniqueMock.mockResolvedValue({
      ...pendingMention(),
      coworkerId: null,
      coworker: null,
      sokoBotId: "bot_1",
      sokoBot: {
        id: "bot_1",
        userId: "user_1",
        archivedAt: new Date("2025-01-01T00:00:00.000Z"),
      },
    });

    await dispatchChatRoomMention(MENTION_ID);

    expect(runSokoBotMentionDispatch).toHaveBeenCalledWith(
      expect.objectContaining({ mentionId: MENTION_ID }),
    );
    expect(capturedChatEvents()).toHaveLength(0);
  });
});
