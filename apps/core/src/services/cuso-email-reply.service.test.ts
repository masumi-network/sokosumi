import { beforeEach, describe, expect, it, vi } from "vitest";

import { replyAddress } from "@/lib/cuso-email/reply-token";

import {
  CUSO_EMAIL_REPLIES_PER_HOUR,
  cusoEmailThreadForTurn,
  sendCusoEmailReply,
} from "./cuso-email-reply.service";

const REPLY_SECRET = "r".repeat(32);
const THREAD_ID = "019b0a6e-1d2c-7f00-8000-000000000001";
const DELIVERY_ID = "019b0a6f-0000-7000-8000-0000000000d1";
const ANSWER_ID = "019b0a6f-0000-7000-8000-0000000000a1";
const MENTION_MESSAGE_ID = "019b0a6f-0000-7000-8000-0000000000e1";

const m = vi.hoisted(() => ({
  env: {} as Record<string, string | undefined>,
  resendSend: vi.fn(),
  mention: vi.fn(),
  message: vi.fn(),
  sokoBot: vi.fn(),
  evalLane: vi.fn(),
  thread: vi.fn(),
  emailFind: vi.fn(),
  emailCount: vi.fn(),
  emailUpsert: vi.fn(),
}));

vi.mock("resend", () => ({
  Resend: function Resend() {
    return { emails: { send: m.resendSend } };
  },
}));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return { ...actual, getEnv: () => ({ ...actual.getEnv(), ...m.env }) };
});
vi.mock("@/lib/db/prisma", () => ({
  default: {
    chatRoomMention: { findUnique: m.mention },
    chatRoomMessage: { findUnique: m.message },
    sokoBot: { findUnique: m.sokoBot },
    evalLane: { findUnique: m.evalLane },
    cusoEmailThread: { findUnique: m.thread },
    cusoEmailMessage: {
      findFirst: m.emailFind,
      count: m.emailCount,
      upsert: m.emailUpsert,
    },
  },
}));

import prisma from "@/lib/db/prisma";

const turn = {
  workspaceId: "workspace-1",
  sokoBotId: "bot-1",
  chatMentionId: "mention-1",
};
const input = {
  deliveryId: DELIVERY_ID,
  threadId: THREAD_ID,
  answerMessageId: ANSWER_ID,
  turn,
};

const inbound = {
  messageIdHeader: "<CAF=m2@mail.gmail.com>",
  references: [
    "<CAF=m1@mail.gmail.com>",
    "<0102earlier@eu-west-1.amazonses.com>",
  ],
  fromAddress: "ada@acme.com",
};

function sentEmail() {
  const [payload, options] = m.resendSend.mock.calls[0] ?? [];
  return { payload, options };
}

beforeEach(() => {
  vi.resetAllMocks();
  m.env = {
    RESEND_API_KEY: "re_test_key",
    RESEND_INBOUND_WEBHOOK_SECRET: "whsec_test",
    CUSO_EMAIL_FROM: "cuso@sokosumi.com",
    CUSO_EMAIL_REPLY_DOMAIN: "reply.sokosumi.com",
    CUSO_EMAIL_REPLY_SECRET: REPLY_SECRET,
    CMO_APP_BASE_URL: "https://app.cmo.example",
  };
  m.resendSend.mockResolvedValue({ data: { id: "re_out_1" }, error: null });
  m.mention.mockResolvedValue({ messageId: MENTION_MESSAGE_ID });
  m.message.mockResolvedValue({
    content: "Here are next week's posts.",
    metadata: {},
    deletedAt: null,
  });
  m.sokoBot.mockResolvedValue({ projectId: "project-1" });
  m.evalLane.mockResolvedValue(null);
  m.thread.mockResolvedValue({ id: THREAD_ID, subject: "Next week's posts" });
  m.emailFind.mockImplementation(async ({ where }) =>
    where.direction === "IN" ? inbound : null,
  );
  m.emailCount.mockResolvedValue(0);
  m.emailUpsert.mockResolvedValue({});
});

describe("sendCusoEmailReply", () => {
  it("sends Cuso's answer from his address as a reply in the member's thread", async () => {
    expect(await sendCusoEmailReply(input)).toEqual({ status: "sent" });

    const { payload, options } = sentEmail();
    expect(payload).toMatchObject({
      from: "Cuso <cuso@sokosumi.com>",
      to: "ada@acme.com",
      replyTo: replyAddress(THREAD_ID, {
        domain: "reply.sokosumi.com",
        secret: REPLY_SECRET,
      }),
      subject: "Re: Next week's posts",
      headers: {
        "In-Reply-To": "<CAF=m2@mail.gmail.com>",
        References:
          "<CAF=m1@mail.gmail.com> <0102earlier@eu-west-1.amazonses.com> <CAF=m2@mail.gmail.com>",
        "Auto-Submitted": "auto-replied",
        "X-Auto-Response-Suppress": "OOF, AutoReply",
      },
    });
    // Resend replaces it with its own, so Core never sets one.
    expect(payload.headers).not.toHaveProperty("Message-ID");
    expect(payload.text).toContain("Here are next week's posts.");
    expect(payload.html).toContain(
      'href="https://app.cmo.example/chat?project=project-1"',
    );
    expect(options).toEqual({ idempotencyKey: DELIVERY_ID });
    expect(m.emailFind).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          threadId: THREAD_ID,
          direction: "IN",
          chatMessageId: MENTION_MESSAGE_ID,
        }),
      }),
    );
    expect(m.emailUpsert).toHaveBeenCalledWith({
      where: { providerEmailId: "re_out_1" },
      create: {
        threadId: THREAD_ID,
        direction: "OUT",
        providerEmailId: "re_out_1",
        // Resend replaces any Message-ID Core sets, so none is stored.
        messageIdHeader: null,
        inReplyTo: "<CAF=m2@mail.gmail.com>",
        references: [
          "<CAF=m1@mail.gmail.com>",
          "<0102earlier@eu-west-1.amazonses.com>",
          "<CAF=m2@mail.gmail.com>",
        ],
        fromAddress: "cuso@sokosumi.com",
        chatMessageId: ANSWER_ID,
        status: "SENT",
      },
      update: {},
    });
  });

  it("keeps the thread's root when a long References chain is trimmed", async () => {
    const chain = Array.from({ length: 25 }, (_, i) => `<m${i}@mail.example>`);
    m.emailFind.mockImplementation(async ({ where }) =>
      where.direction === "IN"
        ? {
            ...inbound,
            references: chain,
            messageIdHeader: "<last@mail.example>",
          }
        : null,
    );

    await sendCusoEmailReply(input);

    const references = sentEmail().payload.headers.References.split(" ");
    expect(references).toHaveLength(20);
    expect(references[0]).toBe("<m0@mail.example>");
    expect(references.at(-1)).toBe("<last@mail.example>");
  });

  it("drops links into Sokosumi and names it nowhere in what it sends", async () => {
    m.message.mockResolvedValue({
      content:
        "Scheduled ([Open post](/social?post=1)). See https://app.sokosumi.com/tasks/42 for details.",
      metadata: {},
      deletedAt: null,
    });

    await sendCusoEmailReply(input);

    const { payload } = sentEmail();
    for (const part of [payload.subject, payload.html, payload.text]) {
      expect(part).not.toMatch(/sokosumi/i);
      expect(part).not.toContain("/social?");
    }
  });

  it("sends once when the same delivery is retried after its email left", async () => {
    m.emailFind.mockImplementation(async ({ where }) =>
      where.direction === "IN"
        ? inbound
        : where.direction === "OUT" && where.chatMessageId === ANSWER_ID
          ? { id: "out-row" }
          : null,
    );

    expect(await sendCusoEmailReply(input)).toEqual({ status: "sent" });
    expect(m.resendSend).not.toHaveBeenCalled();
    expect(m.emailUpsert).not.toHaveBeenCalled();
  });

  it("hands nothing to Resend in an eval lane", async () => {
    m.evalLane.mockResolvedValue({ lane: "cmo-email" });

    expect(await sendCusoEmailReply(input)).toEqual({ status: "sent" });
    expect(m.resendSend).not.toHaveBeenCalled();
    expect(m.evalLane).toHaveBeenCalledWith(
      expect.objectContaining({ where: { workspaceId: "workspace-1" } }),
    );
    expect(m.emailUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ status: "SENT" }),
      }),
    );
  });

  it.each([
    ["turn_cancelled", "The reply stopped before it finished."],
    ["ai_budget_exceeded", "Your assistant has reached its usage limit."],
    [null, "Something went wrong on our side."],
  ])(
    "sends the chat's words for a reply that failed (%s)",
    async (kind, words) => {
      m.message.mockResolvedValue({
        content: "",
        metadata: {
          mention_failed: true,
          ...(kind ? { mention_failure: { kind } } : {}),
        },
        deletedAt: null,
      });

      await sendCusoEmailReply(input);

      expect(sentEmail().payload.text).toContain(words);
    },
  );

  it("sends nothing for an answer the room withdrew", async () => {
    m.message.mockResolvedValue({
      content: "",
      metadata: {},
      deletedAt: new Date(),
    });

    expect(await sendCusoEmailReply(input)).toEqual({
      status: "suppressed",
      reason: "ANSWER_WITHDRAWN",
    });
    expect(m.resendSend).not.toHaveBeenCalled();
  });

  it("stops at the hourly reply cap for a thread", async () => {
    m.emailCount.mockResolvedValue(CUSO_EMAIL_REPLIES_PER_HOUR);

    expect(await sendCusoEmailReply(input)).toEqual({
      status: "suppressed",
      reason: "REPLY_CAP",
    });
    expect(m.resendSend).not.toHaveBeenCalled();
    expect(m.emailCount.mock.calls[0]?.[0]?.where).toMatchObject({
      threadId: THREAD_ID,
      direction: "OUT",
    });
  });

  it("sends nothing while the email channel is off", async () => {
    m.env.CUSO_EMAIL_FROM = undefined;

    expect(await sendCusoEmailReply(input)).toEqual({
      status: "suppressed",
      reason: "CHANNEL_OFF",
    });
    expect(m.resendSend).not.toHaveBeenCalled();
  });
});

describe("cusoEmailThreadForTurn", () => {
  it("names the thread of a chat turn whose mention came by email", async () => {
    m.mention.mockResolvedValue({
      message: { metadata: { source: "email", email_thread_id: THREAD_ID } },
    });

    expect(
      await cusoEmailThreadForTurn(prisma, {
        source: "CHAT",
        chatMentionId: "mention-1",
      }),
    ).toBe(THREAD_ID);
  });

  it.each([[{ source: "mcp" }], [{ source: "email" }], [{}]])(
    "names none for a mention from elsewhere (%j)",
    async (metadata) => {
      m.mention.mockResolvedValue({ message: { metadata } });

      expect(
        await cusoEmailThreadForTurn(prisma, {
          source: "CHAT",
          chatMentionId: "mention-1",
        }),
      ).toBeNull();
    },
  );

  it("names none for a turn that answers no mention", async () => {
    expect(
      await cusoEmailThreadForTurn(prisma, {
        source: "SCHEDULE",
        chatMentionId: null,
      }),
    ).toBeNull();
    expect(m.mention).not.toHaveBeenCalled();
  });
});
