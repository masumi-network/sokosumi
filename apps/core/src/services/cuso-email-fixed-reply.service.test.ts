import { beforeEach, describe, expect, it, vi } from "vitest";

import { replyAddress } from "@/lib/cuso-email/reply-token";

import {
  askPendingBusinessChoices,
  CUSO_EMAIL_CHOICE_QUESTIONS,
  sendCusoFixedReply,
} from "./cuso-email-fixed-reply.service";

const REPLY_SECRET = "r".repeat(32);
const THREAD_ID = "019b0a6e-1d2c-7f00-8000-000000000001";
const INBOUND_ID = "019b0a6f-0000-7000-8000-0000000000c1";
const OUR_MESSAGE_ID = `<cuso-fixed.${INBOUND_ID}@reply.sokosumi.com>`;

const m = vi.hoisted(() => ({
  env: {} as Record<string, string | undefined>,
  resendSend: vi.fn(),
  emailFind: vi.fn(),
  emailCount: vi.fn(),
  emailUpsert: vi.fn(),
  threadFind: vi.fn(),
  threadFindMany: vi.fn(),
  listCusosForUser: vi.fn(),
  mayHireCusoEmail: vi.fn(),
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
    cusoEmailMessage: {
      findFirst: m.emailFind,
      count: m.emailCount,
      upsert: m.emailUpsert,
    },
    cusoEmailThread: {
      findUnique: m.threadFind,
      findMany: m.threadFindMany,
    },
  },
}));
vi.mock("@/services/cmo-cuso.service", () => ({
  listCusosForUser: m.listCusosForUser,
}));
vi.mock("@/services/cmo-hiring.service", () => ({
  mayHireCusoEmail: m.mayHireCusoEmail,
}));

const inbound = {
  id: INBOUND_ID,
  fromAddress: "ada@acme.com",
  subject: "Next week's posts",
  messageIdHeader: "<CAF=m1@mail.gmail.com>",
  references: ["<CAF=m0@mail.gmail.com>"],
};

const harbor = {
  sokoBotId: "bot-harbor",
  businessName: "Harbor Bikes",
  organizationName: "Harbor Bikes GmbH",
  websiteUrl: "https://harborbikes.com",
  createdAt: new Date("2026-11-01T00:00:00Z"),
};
const acme = {
  sokoBotId: "bot-acme",
  businessName: "Acme",
  organizationName: "Acme Inc.",
  websiteUrl: "https://acme.com",
  createdAt: new Date("2026-12-01T00:00:00Z"),
};

function sent(index = 0) {
  const [payload, options] = m.resendSend.mock.calls[index] ?? [];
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
  m.emailFind.mockResolvedValue(null);
  m.emailCount.mockResolvedValue(0);
  m.emailUpsert.mockResolvedValue({});
  m.threadFind.mockResolvedValue({ id: THREAD_ID, userId: "user-ada" });
  m.listCusosForUser.mockResolvedValue([acme, harbor]);
  m.mayHireCusoEmail.mockResolvedValue(true);
});

describe("sendCusoFixedReply", () => {
  it("sends a refusal from Cuso as an auto-reply in the sender's thread", async () => {
    await expect(
      sendCusoFixedReply({ kind: "unknown_sender" }, inbound),
    ).resolves.toBe("sent");

    const { payload, options } = sent();
    expect(payload).toMatchObject({
      from: "Cuso <cuso@sokosumi.com>",
      to: "ada@acme.com",
      subject: "Re: Next week's posts",
      headers: {
        "Message-ID": OUR_MESSAGE_ID,
        "In-Reply-To": "<CAF=m1@mail.gmail.com>",
        References: "<CAF=m0@mail.gmail.com> <CAF=m1@mail.gmail.com>",
        "Auto-Submitted": "auto-replied",
      },
    });
    // A reply to a refusal goes to Cuso's address and starts over.
    expect(payload.replyTo).toBeUndefined();
    expect(payload.text).toContain("Sign in to CMO.XYZ with this address");
    expect(payload.html).toContain('href="https://app.cmo.example/"');
    expect(options).toEqual({
      idempotencyKey: `cuso-fixed-reply:${INBOUND_ID}`,
    });
    expect(m.emailUpsert).toHaveBeenCalledWith({
      where: { providerEmailId: "re_out_1" },
      create: expect.objectContaining({
        threadId: null,
        direction: "OUT",
        messageIdHeader: OUR_MESSAGE_ID,
        fromAddress: "cuso@sokosumi.com",
        status: "SENT",
      }),
      update: {},
    });
  });

  it("says the email could not be verified", async () => {
    await sendCusoFixedReply({ kind: "unverified_mail" }, inbound);

    expect(sent().payload.text).toContain("couldn't verify");
  });

  it("words a member with no Cuso by whether they may hire one", async () => {
    await sendCusoFixedReply({ kind: "no_cuso" }, inbound);
    m.mayHireCusoEmail.mockResolvedValue(false);
    await sendCusoFixedReply({ kind: "no_cuso" }, inbound);

    expect(m.mayHireCusoEmail).toHaveBeenCalledWith("ada@acme.com");
    expect(sent(0).payload.text).toContain("Hire Cuso");
    expect(sent(1).payload.text).toContain("invite-only");
  });

  it("asks which business with the member's Cusos, oldest first, and a reply address for the thread", async () => {
    await expect(
      sendCusoFixedReply(
        { kind: "choose_business", threadId: THREAD_ID },
        inbound,
      ),
    ).resolves.toBe("sent");

    const { payload } = sent();
    expect(m.listCusosForUser).toHaveBeenCalledWith("user-ada");
    expect(payload.replyTo).toBe(
      replyAddress(THREAD_ID, {
        domain: "reply.sokosumi.com",
        secret: REPLY_SECRET,
      }),
    );
    expect(payload.text).toContain("Which business is this about?");
    expect(payload.text).toMatch(
      /1\. Harbor Bikes \(harborbikes\.com\)[\s\S]*2\. Acme \(acme\.com\)/,
    );
    expect(m.emailUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ threadId: THREAD_ID }),
      }),
    );
  });

  it(`stops asking after ${CUSO_EMAIL_CHOICE_QUESTIONS} questions in a thread`, async () => {
    m.emailCount.mockResolvedValue(CUSO_EMAIL_CHOICE_QUESTIONS);

    await expect(
      sendCusoFixedReply(
        { kind: "choose_business", threadId: THREAD_ID },
        inbound,
      ),
    ).resolves.toBe("suppressed");
    expect(m.resendSend).not.toHaveBeenCalled();
  });

  it("sends nothing twice for one email", async () => {
    m.emailFind.mockResolvedValue({ id: "out-1" });

    await expect(
      sendCusoFixedReply({ kind: "unknown_sender" }, inbound),
    ).resolves.toBe("sent");
    expect(m.emailFind).toHaveBeenCalledWith({
      where: { direction: "OUT", messageIdHeader: OUR_MESSAGE_ID },
      select: { id: true },
    });
    expect(m.resendSend).not.toHaveBeenCalled();
  });

  it("sends nothing while the channel is off", async () => {
    m.env.CUSO_EMAIL_FROM = undefined;

    await expect(
      sendCusoFixedReply({ kind: "unknown_sender" }, inbound),
    ).resolves.toBe("suppressed");
    expect(m.resendSend).not.toHaveBeenCalled();
  });

  it("throws when Resend refuses, so the caller can retry", async () => {
    m.resendSend.mockResolvedValue({
      data: null,
      error: { name: "application_error", message: "Down" },
    });

    await expect(
      sendCusoFixedReply({ kind: "unknown_sender" }, inbound),
    ).rejects.toThrow();
    expect(m.emailUpsert).not.toHaveBeenCalled();
  });
});

describe("askPendingBusinessChoices", () => {
  it("asks again in threads whose question never went out", async () => {
    const now = new Date("2026-12-10T12:00:00Z");
    m.threadFindMany.mockResolvedValue([
      {
        id: THREAD_ID,
        subject: "Next week's posts",
        messages: [
          {
            id: INBOUND_ID,
            fromAddress: "ada@acme.com",
            messageIdHeader: "<CAF=m1@mail.gmail.com>",
            references: [],
          },
        ],
      },
    ]);

    await expect(
      askPendingBusinessChoices({ shouldContinue: () => true, now }),
    ).resolves.toEqual({ asked: 1, failed: 0 });
    expect(m.threadFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          state: "NEEDS_CHOICE",
          createdAt: {
            lt: new Date("2026-12-10T11:58:00Z"),
            gte: new Date("2026-12-09T12:00:00Z"),
          },
          messages: { none: { direction: "OUT" } },
        },
      }),
    );
    expect(sent().payload.text).toContain("Which business is this about?");
  });
});
