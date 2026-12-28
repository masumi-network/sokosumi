import { beforeEach, describe, expect, it, vi } from "vitest";

import { CusoEmailRetryLater } from "@/lib/cuso-email/failure";

import {
  cusoEmailThreadForTurn,
  sendCusoEmailReply,
} from "./cuso-email-reply.service";

const INBOX_ID = "1d6d290f-2aca-4de9-86ea-e9e83c8e4964";
const RESEND_THREAD_ID = "e0b0cc02-0000-4000-8000-000000000001";
const EMAIL_ID = "c51fb4e1-e462-40ae-8908-6afe518f2b76";
const THREAD_ID = "019b0a6e-1d2c-7f00-8000-000000000001";
const DELIVERY_ID = "019b0a6f-0000-7000-8000-0000000000d1";
const ANSWER_ID = "019b0a6f-0000-7000-8000-0000000000a1";

const m = vi.hoisted(() => ({
  env: {} as Record<string, string | undefined>,
  reply: vi.fn(),
  mention: vi.fn(),
  message: vi.fn(),
  sokoBot: vi.fn(),
  evalLane: vi.fn(),
  thread: vi.fn(),
  claimEmailReply: vi.fn(),
}));

vi.mock("resend", () => ({
  Resend: function Resend() {
    return { inboxes: { threads: { emails: { reply: m.reply } } } };
  },
}));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return { ...actual, getEnv: () => ({ ...actual.getEnv(), ...m.env }) };
});
vi.mock("@/lib/cuso-email/limits", () => ({
  claimEmailReply: m.claimEmailReply,
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    chatRoomMention: { findUnique: m.mention },
    chatRoomMessage: { findUnique: m.message },
    sokoBot: { findUnique: m.sokoBot },
    evalLane: { findUnique: m.evalLane },
    cusoEmailThread: { findUnique: m.thread },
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

function sentEmail() {
  const [payload, options] = m.reply.mock.calls[0] ?? [];
  return { payload, options };
}

beforeEach(() => {
  vi.resetAllMocks();
  m.env = {
    RESEND_API_KEY: "re_test_key",
    RESEND_INBOUND_WEBHOOK_SECRET: "whsec_test",
    CUSO_EMAIL_FROM: "cuso@sandbox.cmo.xyz",
    CUSO_EMAIL_INBOX_ID: INBOX_ID,
    CMO_APP_BASE_URL: "https://app.cmo.example",
  };
  m.reply.mockResolvedValue({ data: { id: "re_out_1" }, error: null });
  m.mention.mockResolvedValue({
    message: {
      metadata: {
        source: "email",
        email_thread_id: THREAD_ID,
        resend_email_id: EMAIL_ID,
      },
    },
  });
  m.message.mockResolvedValue({
    content: "Here are next week's posts.",
    metadata: {},
    deletedAt: null,
  });
  m.sokoBot.mockResolvedValue({ projectId: "project-1" });
  m.evalLane.mockResolvedValue(null);
  m.thread.mockResolvedValue({
    resendInboxId: INBOX_ID,
    resendThreadId: RESEND_THREAD_ID,
  });
  m.claimEmailReply.mockResolvedValue(true);
});

describe("sendCusoEmailReply", () => {
  it("replies to the member's email in its Resend thread, keyed by the delivery", async () => {
    expect(await sendCusoEmailReply(input)).toEqual({ status: "sent" });

    const { payload, options } = sentEmail();
    expect(payload).toEqual({
      inboxId: INBOX_ID,
      threadId: RESEND_THREAD_ID,
      emailId: EMAIL_ID,
      html: expect.stringContaining(
        'href="https://app.cmo.example/chat?project=project-1"',
      ),
      text: expect.stringContaining("Here are next week's posts."),
      headers: {
        "Auto-Submitted": "auto-replied",
        "X-Auto-Response-Suppress": "OOF, AutoReply",
      },
    });
    expect(options).toEqual({ idempotencyKey: DELIVERY_ID });
    expect(m.claimEmailReply).toHaveBeenCalledWith(THREAD_ID, DELIVERY_ID);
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
    for (const part of [payload.html, payload.text]) {
      expect(part).not.toMatch(/sokosumi/i);
      expect(part).not.toContain("/social?");
    }
  });

  it("hands nothing to Resend in an eval lane", async () => {
    m.evalLane.mockResolvedValue({ lane: "cmo-email" });

    expect(await sendCusoEmailReply(input)).toEqual({ status: "sent" });
    expect(m.reply).not.toHaveBeenCalled();
    expect(m.evalLane).toHaveBeenCalledWith(
      expect.objectContaining({ where: { workspaceId: "workspace-1" } }),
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
    expect(m.reply).not.toHaveBeenCalled();
  });

  it.each([
    [
      "a mention from before ADR 0094",
      () =>
        m.mention.mockResolvedValue({
          message: {
            metadata: { source: "email", email_thread_id: THREAD_ID },
          },
        }),
    ],
    [
      "an ask nobody answered",
      () =>
        m.thread.mockResolvedValue({
          resendInboxId: INBOX_ID,
          resendThreadId: null,
        }),
    ],
  ])("sends nothing without an email to reply to: %s", async (_, arrange) => {
    arrange();

    expect(await sendCusoEmailReply(input)).toEqual({
      status: "suppressed",
      reason: "NO_INBOUND_EMAIL",
    });
    expect(m.reply).not.toHaveBeenCalled();
  });

  it("stops at the hourly reply cap for a thread", async () => {
    m.claimEmailReply.mockResolvedValue(false);

    expect(await sendCusoEmailReply(input)).toEqual({
      status: "suppressed",
      reason: "REPLY_CAP",
    });
    expect(m.reply).not.toHaveBeenCalled();
  });

  it("leaves the reply to the outbox's next attempt when Redis cannot count", async () => {
    m.claimEmailReply.mockRejectedValue(
      new CusoEmailRetryLater("Redis did not answer"),
    );

    await expect(sendCusoEmailReply(input)).rejects.toBeInstanceOf(
      CusoEmailRetryLater,
    );
    expect(m.reply).not.toHaveBeenCalled();
  });

  it("sends nothing while the email channel is off", async () => {
    m.env.CUSO_EMAIL_INBOX_ID = undefined;

    expect(await sendCusoEmailReply(input)).toEqual({
      status: "suppressed",
      reason: "CHANNEL_OFF",
    });
    expect(m.reply).not.toHaveBeenCalled();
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
