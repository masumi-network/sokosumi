import { beforeEach, describe, expect, it, vi } from "vitest";

import { CmoConflictError, CmoNotFoundError } from "./cmo-cuso.service";
import { postCusoMemberMessage } from "./cuso-room-message.service";

const BOT_ID = "019b0a6e-0000-7000-8000-00000000000a";
const ROOM_ID = "019b0a6e-0000-7000-8000-0000000000r1";
const USER_ID = "user-ada";

interface MessageRow {
  id: string;
  roomId: string;
  senderUserId: string;
  content: string;
  parentMessageId: string | null;
  clientMessageId?: string;
  metadata: Record<string, unknown>;
  createdAt: Date;
  mentionsAsSource: { id: string; sokoBotId: string }[];
}

const m = vi.hoisted(() => ({
  sharedRoomId: null as string | null,
  messages: [] as MessageRow[],
  dispatch: vi.fn(),
  publish: vi.fn(),
  waitUntil: vi.fn(),
}));

vi.mock("@vercel/functions", () => ({ waitUntil: m.waitUntil }));
vi.mock("@/lib/evlog", () => ({
  runAsBackgroundWork: (work: () => unknown) => work(),
}));
vi.mock("@/helpers/preprod-control", () => ({
  networkStamp: async () => ({ network: "mainnet" }),
}));
vi.mock("@/helpers/chat-room-message-realtime", () => ({
  publishChatRoomMessageRealtime: m.publish,
}));
vi.mock("@/routes/v1/chats/rooms/helpers", () => ({
  chatRoomMessageInclude: {},
}));
vi.mock("@/services/chat-room-coworker-dispatch.service", () => ({
  dispatchChatRoomMention: m.dispatch,
}));
vi.mock("@/lib/db/prisma", () => {
  const client = {
    sokoBot: {
      findUnique: vi.fn(async () =>
        m.sharedRoomId === null ? null : { sharedRoomId: m.sharedRoomId },
      ),
    },
    chatRoomMessage: {
      findUnique: vi.fn(
        async ({
          where,
        }: {
          where: {
            roomId_clientMessageId: { roomId: string; clientMessageId: string };
          };
        }) =>
          m.messages.find(
            (row) =>
              row.roomId === where.roomId_clientMessageId.roomId &&
              row.clientMessageId ===
                where.roomId_clientMessageId.clientMessageId,
          ) ?? null,
      ),
      create: vi.fn(
        async ({
          data,
        }: {
          data: Omit<MessageRow, "id" | "createdAt" | "mentionsAsSource"> & {
            mentionsAsSource: { create: { sokoBotId: string }[] };
          };
        }) => {
          const id = `message-${m.messages.length + 1}`;
          const row: MessageRow = {
            ...data,
            parentMessageId: data.parentMessageId ?? null,
            id,
            createdAt: new Date("2026-12-10T10:00:00.000Z"),
            mentionsAsSource: data.mentionsAsSource.create.map(
              (mention, index) => ({
                id: `mention-${id}-${index + 1}`,
                sokoBotId: mention.sokoBotId,
              }),
            ),
          };
          m.messages.push(row);
          return row;
        },
      ),
    },
    chatRoomMention: {
      findFirst: vi.fn(
        async ({ where }: { where: { messageId: string } }) =>
          m.messages
            .find((row) => row.id === where.messageId)
            ?.mentionsAsSource.map(({ id }) => ({ id }))[0] ?? null,
      ),
    },
    chatRoom: { update: vi.fn(async () => ({})) },
  };
  return {
    default: {
      ...client,
      $transaction: vi.fn(async (callback: (tx: typeof client) => unknown) =>
        callback(client),
      ),
    },
  };
});

beforeEach(() => {
  m.sharedRoomId = ROOM_ID;
  m.messages = [];
  m.dispatch.mockReset().mockResolvedValue(undefined);
  m.publish.mockReset().mockResolvedValue(undefined);
  m.waitUntil.mockReset();
});

describe("a member message to Cuso from outside the app", () => {
  it("posts one message that mentions Cuso and dispatches its turn", async () => {
    const sent = await postCusoMemberMessage({
      sokoBotId: BOT_ID,
      userId: USER_ID,
      content: "Plan next week",
      source: "cmo_cli",
    });

    expect(m.messages).toHaveLength(1);
    expect(m.messages[0]).toMatchObject({
      roomId: ROOM_ID,
      senderUserId: USER_ID,
      content: "Plan next week",
      parentMessageId: null,
      metadata: { source: "cmo_cli" },
    });
    expect(sent).toEqual({
      messageId: "message-1",
      mentionId: "mention-message-1-1",
      roomId: ROOM_ID,
      createdAt: "2026-12-10T10:00:00.000Z",
      deduplicated: false,
    });
    expect(m.dispatch).toHaveBeenCalledExactlyOnceWith("mention-message-1-1");
    expect(m.publish).toHaveBeenCalledOnce();
  });

  it("keeps the email's provenance and replies under the thread's first message", async () => {
    await postCusoMemberMessage({
      sokoBotId: BOT_ID,
      userId: USER_ID,
      content: "And the week after?",
      source: "email",
      clientMessageId: "email:4ef9a417",
      metadata: { email_thread_id: "thread-1" },
      parentMessageId: "root-message",
    });

    expect(m.messages[0]).toMatchObject({
      parentMessageId: "root-message",
      clientMessageId: "email:4ef9a417",
      metadata: {
        source: "email",
        client_message_id: "email:4ef9a417",
        email_thread_id: "thread-1",
      },
    });
  });

  it("answers a repeated clientMessageId with the first message and no second turn", async () => {
    const input = {
      sokoBotId: BOT_ID,
      userId: USER_ID,
      content: "Plan next week",
      source: "email",
      clientMessageId: "email:4ef9a417",
    } as const;
    await postCusoMemberMessage(input);
    const again = await postCusoMemberMessage(input);

    expect(m.messages).toHaveLength(1);
    expect(again).toMatchObject({
      messageId: "message-1",
      mentionId: "mention-message-1-1",
      deduplicated: true,
    });
    expect(m.dispatch).toHaveBeenCalledOnce();
  });

  it("refuses a clientMessageId another member already used", async () => {
    await postCusoMemberMessage({
      sokoBotId: BOT_ID,
      userId: "user-bob",
      content: "Hi",
      source: "mcp",
      clientMessageId: "same",
    });

    await expect(
      postCusoMemberMessage({
        sokoBotId: BOT_ID,
        userId: USER_ID,
        content: "Hi",
        source: "mcp",
        clientMessageId: "same",
      }),
    ).rejects.toBeInstanceOf(CmoConflictError);
  });

  it("refuses a Cuso whose room is not ready", async () => {
    m.sharedRoomId = null;

    await expect(
      postCusoMemberMessage({
        sokoBotId: BOT_ID,
        userId: USER_ID,
        content: "Hi",
        source: "mcp",
      }),
    ).rejects.toBeInstanceOf(CmoNotFoundError);
    expect(m.messages).toHaveLength(0);
  });
});
