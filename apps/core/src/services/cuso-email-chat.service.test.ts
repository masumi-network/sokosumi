import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ReceivedEmail } from "@/clients/email.client";
import { expectCoreLog } from "@/test/core-log";
import { RECEIVED_EMAIL_ID } from "@/test/cuso-email";

import { postCusoInboundEmail } from "./cuso-email-chat.service";

const USER_ID = "user-ada";
const BOT_ID = "019b0a6e-0000-7000-8000-00000000000a";
const ROOM_ID = "room-cuso";
const THREAD_ID = "019b0a6e-1d2c-7f00-8000-000000000001";

interface ThreadRow {
  id: string;
  userId: string;
  sokoBotId: string | null;
  state: string;
  subject: string;
  roomId: string | null;
  rootChatMessageId: string | null;
}
interface MessageRow {
  id: string;
  providerEmailId: string;
  status: string;
  threadId: string | null;
  chatMessageId: string | null;
}

const m = vi.hoisted(() => ({
  thread: null as ThreadRow | null,
  message: null as MessageRow | null,
  post: vi.fn(),
  roomId: vi.fn(),
  listAttachments: vi.fn(),
  download: vi.fn(),
  upload: vi.fn(),
}));

vi.mock("@/services/cuso-room-message.service", () => ({
  cusoSharedRoomId: m.roomId,
  postCusoMemberMessage: m.post,
}));
vi.mock("@/clients/email.client", () => ({
  listReceivedEmailAttachments: m.listAttachments,
  downloadReceivedEmailFile: m.download,
}));
vi.mock("@/lib/blob", () => ({ uploadUserChatRoomFile: m.upload }));
vi.mock("@/lib/db/prisma", () => {
  const matches = (row: object, where: Record<string, unknown>) =>
    Object.entries(where).every(
      ([key, value]) => (row as Record<string, unknown>)[key] === value,
    );
  const client = {
    cusoEmailMessage: {
      findUnique: vi.fn(async () =>
        m.message ? { ...m.message, thread: m.thread } : null,
      ),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          if (!m.message || !matches(m.message, where)) return { count: 0 };
          Object.assign(m.message, data);
          return { count: 1 };
        },
      ),
    },
    cusoEmailThread: {
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          if (!m.thread || !matches(m.thread, where)) return { count: 0 };
          Object.assign(m.thread, data);
          return { count: 1 };
        },
      ),
    },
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

function email(overrides: Partial<ReceivedEmail> = {}): ReceivedEmail {
  return {
    id: RECEIVED_EMAIL_ID,
    from: "Ada Lovelace <ada@acme.com>",
    to: ["cuso@sokosumi.com"],
    receivedFor: ["cuso@reply.sokosumi.com"],
    subject: "Next week's posts",
    messageId: "<CAF=m1@mail.gmail.com>",
    headers: {},
    text: "Can you plan next week's posts?\n\nOn Mon, Bob wrote:\n> old",
    html: "",
    rawDownloadUrl: null,
    authentication: null,
    attachmentCount: 0,
    ...overrides,
  };
}

function file(overrides: Record<string, unknown> = {}) {
  return {
    id: "att-1",
    filename: "brief.pdf",
    size: 4,
    contentType: "application/pdf",
    inline: false,
    downloadUrl: "https://inbound.resend.example/att-1",
    ...overrides,
  };
}

beforeEach(() => {
  m.thread = {
    id: THREAD_ID,
    userId: USER_ID,
    sokoBotId: BOT_ID,
    state: "ROUTED",
    subject: "Next week's posts",
    roomId: null,
    rootChatMessageId: null,
  };
  m.message = {
    id: "message-1",
    providerEmailId: RECEIVED_EMAIL_ID,
    status: "RECEIVED",
    threadId: THREAD_ID,
    chatMessageId: null,
  };
  m.roomId.mockReset().mockResolvedValue(ROOM_ID);
  m.post.mockReset().mockResolvedValue({
    messageId: "chat-1",
    mentionId: "mention-1",
    roomId: ROOM_ID,
    createdAt: "2026-12-10T10:00:00.000Z",
    deduplicated: false,
  });
  m.listAttachments.mockReset().mockResolvedValue([]);
  m.download.mockReset().mockResolvedValue(Buffer.from("%PDF"));
  m.upload
    .mockReset()
    .mockImplementation(
      async (_user: string, _room: string, input: { filename: string }) =>
        `https://store.public.blob.vercel-storage.com/users/${USER_ID}/chats/${ROOM_ID}/${input.filename}`,
    );
});

describe("a routed email in Cuso's room", () => {
  it("posts the thread's first email as the sender's top-level message", async () => {
    await expect(postCusoInboundEmail("message-1", email())).resolves.toEqual({
      threadId: THREAD_ID,
      chatMessageId: "chat-1",
    });

    expect(m.post).toHaveBeenCalledExactlyOnceWith({
      sokoBotId: BOT_ID,
      userId: USER_ID,
      content: "Subject: Next week's posts\n\nCan you plan next week's posts?",
      source: "email",
      clientMessageId: `email:${RECEIVED_EMAIL_ID}`,
      metadata: { email_thread_id: THREAD_ID },
      parentMessageId: null,
    });
    expect(m.thread).toMatchObject({
      roomId: ROOM_ID,
      rootChatMessageId: "chat-1",
    });
    expect(m.message).toMatchObject({
      status: "POSTED",
      chatMessageId: "chat-1",
    });
  });

  it("replies under the thread's first message for a later email", async () => {
    Object.assign(m.thread ?? {}, {
      roomId: ROOM_ID,
      rootChatMessageId: "chat-root",
    });

    await postCusoInboundEmail("message-1", email());

    expect(m.post).toHaveBeenCalledWith(
      expect.objectContaining({
        content: "Can you plan next week's posts?",
        parentMessageId: "chat-root",
      }),
    );
    expect(m.thread?.rootChatMessageId).toBe("chat-root");
  });

  it("starts the thread again at the top when Cuso's room changed", async () => {
    Object.assign(m.thread ?? {}, {
      roomId: "old-room",
      rootChatMessageId: "chat-root",
    });

    await postCusoInboundEmail("message-1", email());

    expect(m.post).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringMatching(/^Subject: /),
        parentMessageId: null,
      }),
    );
    expect(m.thread).toMatchObject({
      roomId: ROOM_ID,
      rootChatMessageId: "chat-1",
    });
  });

  it("links the files it keeps and names the ones it left out", async () => {
    m.listAttachments.mockResolvedValue([
      file(),
      file({
        id: "att-2",
        filename: "logo.png",
        contentType: "image/png",
        inline: true,
      }),
      file({
        id: "att-3",
        filename: "setup.exe",
        contentType: "application/x-msdownload",
      }),
    ]);

    await postCusoInboundEmail("message-1", email({ attachmentCount: 3 }));

    expect(m.listAttachments).toHaveBeenCalledWith(RECEIVED_EMAIL_ID);
    expect(m.upload).toHaveBeenCalledExactlyOnceWith(USER_ID, ROOM_ID, {
      filename: "brief.pdf",
      contentType: "application/pdf",
      bytes: Buffer.from("%PDF"),
    });
    const [{ content }] = m.post.mock.calls[0] ?? [{}];
    expect(content).toBe(
      [
        "Subject: Next week's posts",
        "Can you plan next week's posts?",
        `[brief.pdf](https://store.public.blob.vercel-storage.com/users/${USER_ID}/chats/${ROOM_ID}/brief.pdf)`,
        "Not attached: setup.exe",
      ].join("\n\n"),
    );
  });

  it("asks Resend for files only when the email has some", async () => {
    await postCusoInboundEmail("message-1", email());

    expect(m.listAttachments).not.toHaveBeenCalled();
  });

  it("names a file it could not store and still posts the email", async () => {
    expectCoreLog("warn", "Could not attach a file from an email to Cuso");
    m.listAttachments.mockResolvedValue([file()]);
    m.upload.mockRejectedValue(new Error("Blob storage is not configured"));

    await postCusoInboundEmail("message-1", email({ attachmentCount: 1 }));

    const [{ content }] = m.post.mock.calls[0] ?? [{}];
    expect(content).toMatch(/Not attached: brief\.pdf$/);
    expect(m.message?.status).toBe("POSTED");
  });

  it("posts nothing for an email that is not waiting to be posted", async () => {
    Object.assign(m.message ?? {}, { status: "POSTED" });

    await expect(
      postCusoInboundEmail("message-1", email()),
    ).resolves.toBeNull();
    expect(m.post).not.toHaveBeenCalled();
  });

  it("posts nothing while the thread waits for the sender's choice", async () => {
    Object.assign(m.thread ?? {}, { state: "NEEDS_CHOICE", sokoBotId: null });

    await expect(
      postCusoInboundEmail("message-1", email()),
    ).resolves.toBeNull();
    expect(m.post).not.toHaveBeenCalled();
  });
});
