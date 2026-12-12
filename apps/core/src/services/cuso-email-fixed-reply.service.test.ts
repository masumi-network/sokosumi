import { beforeEach, describe, expect, it, vi } from "vitest";

import { sendCusoFixedReply } from "./cuso-email-fixed-reply.service";

const INBOX_ID = "1d6d290f-2aca-4de9-86ea-e9e83c8e4964";
const RESEND_THREAD_ID = "e0b0cc02-0000-4000-8000-000000000001";
const EMAIL_ID = "262786e1-25d5-461a-9325-a33d7a25a607";

const m = vi.hoisted(() => ({
  env: {} as Record<string, string | undefined>,
  reply: vi.fn(),
  listCusosForUser: vi.fn(),
  mayHireCusoEmail: vi.fn(),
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
vi.mock("@/services/cmo-cuso.service", () => ({
  listCusosForUser: m.listCusosForUser,
}));
vi.mock("@/services/cmo-hiring.service", () => ({
  mayHireCusoEmail: m.mayHireCusoEmail,
}));

const inbound = {
  inboxId: INBOX_ID,
  threadId: RESEND_THREAD_ID,
  emailId: EMAIL_ID,
  fromAddress: "ada@acme.com",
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
  const [payload, options] = m.reply.mock.calls[index] ?? [];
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
  m.listCusosForUser.mockResolvedValue([acme, harbor]);
  m.mayHireCusoEmail.mockResolvedValue(true);
});

describe("sendCusoFixedReply", () => {
  it("replies in the email's Resend thread as an auto-reply, once per email", async () => {
    await expect(
      sendCusoFixedReply({ kind: "unknown_sender" }, inbound),
    ).resolves.toBe("sent");

    const { payload, options } = sent();
    expect(payload).toEqual({
      inboxId: INBOX_ID,
      threadId: RESEND_THREAD_ID,
      emailId: EMAIL_ID,
      html: expect.stringContaining('href="https://app.cmo.example/"'),
      text: expect.stringContaining("Sign in to CMO.XYZ with this address"),
      headers: {
        "Auto-Submitted": "auto-replied",
        "X-Auto-Response-Suppress": "OOF, AutoReply",
      },
    });
    expect(options).toEqual({
      idempotencyKey: `cuso-fixed-reply:${EMAIL_ID}`,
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

  it("asks which business with the member's Cusos, oldest first", async () => {
    await expect(
      sendCusoFixedReply(
        { kind: "choose_business", userId: "user-ada" },
        inbound,
      ),
    ).resolves.toBe("sent");

    const { payload } = sent();
    expect(m.listCusosForUser).toHaveBeenCalledWith("user-ada");
    expect(payload.text).toContain("Which business is this about?");
    expect(payload.text).toMatch(
      /1\. Harbor Bikes \(harborbikes\.com\)[\s\S]*2\. Acme \(acme\.com\)/,
    );
  });

  it("asks nothing when the member has no Cuso left", async () => {
    m.listCusosForUser.mockResolvedValue([]);

    await expect(
      sendCusoFixedReply(
        { kind: "choose_business", userId: "user-ada" },
        inbound,
      ),
    ).resolves.toBe("suppressed");
    expect(m.reply).not.toHaveBeenCalled();
  });

  it("sends nothing while the channel is off", async () => {
    m.env.CUSO_EMAIL_INBOX_ID = undefined;

    await expect(
      sendCusoFixedReply({ kind: "unknown_sender" }, inbound),
    ).resolves.toBe("suppressed");
    expect(m.reply).not.toHaveBeenCalled();
  });

  it("throws Resend's status, so the caller can tell a retry from a refusal", async () => {
    m.reply.mockResolvedValue({
      data: null,
      error: {
        name: "rate_limit_exceeded",
        message: "Too many requests",
        statusCode: 429,
      },
    });

    await expect(
      sendCusoFixedReply({ kind: "unknown_sender" }, inbound),
    ).rejects.toMatchObject({ statusCode: 429 });
  });
});
