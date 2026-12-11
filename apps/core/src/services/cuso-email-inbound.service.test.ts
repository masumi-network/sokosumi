import { beforeEach, describe, expect, it, vi } from "vitest";

import { replyAddress } from "@/lib/cuso-email/reply-token";
import { expectCoreLog } from "@/test/core-log";
import { RECEIVED_EMAIL_ID, receivedEmail } from "@/test/cuso-email";

import {
  processCusoInboundEmail,
  retryCusoInboundEmails,
} from "./cuso-email-inbound.service";

const REPLY_SECRET = "r".repeat(32);
const USER_ID = "user-ada";
const BOT_A = "019b0a6e-0000-7000-8000-00000000000a";
const BOT_B = "019b0a6e-0000-7000-8000-00000000000b";
const THREAD_ID = "019b0a6e-1d2c-7f00-8000-000000000001";

interface MessageRow {
  id: string;
  providerEmailId: string;
  threadId: string | null;
  messageIdHeader: string | null;
  status: string;
  createdAt: Date;
  [field: string]: unknown;
}
interface ThreadRow {
  id: string;
  userId: string;
  sokoBotId: string | null;
  state: string;
  subject?: string;
}

const m = vi.hoisted(() => ({
  env: {} as Record<string, string | undefined>,
  messages: [] as MessageRow[],
  threads: [] as ThreadRow[],
  user: null as { id: string; emailVerified: boolean } | null,
  cusos: [] as ReturnType<typeof cuso>[],
  dkim: { verdict: "PASS", from: "ada@acme.com", signingDomains: ["acme.com"] },
  limited: null as string | null,
  fixedReply: true,
  getReceivedEmail: vi.fn(),
  downloadRaw: vi.fn(),
  verifyAlignedDkim: vi.fn(),
  inboundRateLimitScope: vi.fn(),
  claimFixedReply: vi.fn(),
  listCusosForUser: vi.fn(),
  postCusoInboundEmail: vi.fn(),
  sendCusoFixedReply: vi.fn(),
}));

/** One of the member's Cusos, as `listCusosForUser` lists it. */
function cuso(
  sokoBotId: string,
  businessName = "Acme",
  createdAt = new Date("2026-11-01T00:00:00Z"),
) {
  return {
    sokoBotId,
    businessName,
    organizationName: `${businessName} Inc.`,
    websiteUrl: "",
    createdAt,
  };
}

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return { ...actual, getEnv: () => ({ ...actual.getEnv(), ...m.env }) };
});
vi.mock("@/clients/email.client", () => ({
  getReceivedEmail: m.getReceivedEmail,
  downloadReceivedEmailRaw: m.downloadRaw,
}));
vi.mock("@/lib/cuso-email/dkim", () => ({
  verifyAlignedDkim: m.verifyAlignedDkim,
}));
vi.mock("@/lib/cuso-email/limits", () => ({
  inboundRateLimitScope: m.inboundRateLimitScope,
  claimFixedReply: m.claimFixedReply,
}));
vi.mock("@/services/cmo-cuso.service", () => ({
  listCusosForUser: m.listCusosForUser,
}));
vi.mock("@/services/cuso-email-chat.service", () => ({
  postCusoInboundEmail: m.postCusoInboundEmail,
}));
vi.mock("@/services/cuso-email-fixed-reply.service", () => ({
  sendCusoFixedReply: m.sendCusoFixedReply,
}));
vi.mock("@/lib/db/prisma", () => {
  const matches = (
    row: Record<string, unknown>,
    where: Record<string, unknown>,
  ) => Object.entries(where).every(([key, value]) => row[key] === value);
  const cusoEmailMessage = {
    findMany: vi.fn(
      async ({
        where: { createdAt, ...where },
        take,
      }: {
        where: Record<string, unknown> & { createdAt?: { lt: Date } };
        take?: number;
      }) =>
        m.messages
          .filter(
            (row) =>
              matches(row, where) &&
              (!createdAt || row.createdAt < createdAt.lt),
          )
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
          .slice(0, take),
    ),
    findUnique: vi.fn(
      async ({ where }: { where: { providerEmailId: string } }) =>
        m.messages.find(
          (row) => row.providerEmailId === where.providerEmailId,
        ) ?? null,
    ),
    findFirst: vi.fn(
      async ({
        where,
      }: {
        where: {
          messageIdHeader: { in: string[] };
          thread: { userId: string };
        };
      }) =>
        m.messages
          .filter(
            (row) =>
              row.threadId !== null &&
              row.messageIdHeader !== null &&
              where.messageIdHeader.in.includes(row.messageIdHeader) &&
              m.threads.find((thread) => thread.id === row.threadId)?.userId ===
                where.thread.userId,
          )
          .map((row) => ({ threadId: row.threadId }))[0] ?? null,
    ),
    update: vi.fn(
      async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => {
        const row = m.messages.find((message) => message.id === where.id);
        if (!row) throw new Error("No such message");
        return Object.assign(row, data);
      },
    ),
    updateMany: vi.fn(
      async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        const rows = m.messages.filter((row) => matches(row, where));
        for (const row of rows) Object.assign(row, data);
        return { count: rows.length };
      },
    ),
  };
  const cusoEmailThread = {
    findUnique: vi.fn(
      async ({ where }: { where: { id: string } }) =>
        m.threads.find((thread) => thread.id === where.id) ?? null,
    ),
    create: vi.fn(async ({ data }: { data: Omit<ThreadRow, "id"> }) => {
      const thread = { id: `thread-${m.threads.length + 1}`, ...data };
      m.threads.push(thread);
      return thread;
    }),
    updateMany: vi.fn(
      async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        const rows = m.threads.filter((row) =>
          matches(row as unknown as Record<string, unknown>, where),
        );
        for (const row of rows) Object.assign(row, data);
        return { count: rows.length };
      },
    ),
  };
  const client = {
    cusoEmailMessage,
    cusoEmailThread,
    user: {
      findUnique: vi.fn(async ({ where }: { where: { email: string } }) =>
        where.email === "ada@acme.com" ? m.user : null,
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

function storedMessage(overrides: Partial<MessageRow> = {}): MessageRow {
  const row = {
    id: `message-${m.messages.length + 1}`,
    providerEmailId: RECEIVED_EMAIL_ID,
    threadId: null,
    direction: "IN",
    messageIdHeader: "<CAF=m1@mail.gmail.com>",
    status: "RECEIVED",
    createdAt: new Date(),
    ...overrides,
  };
  m.messages.push(row);
  return row;
}

beforeEach(() => {
  m.env = {
    RESEND_INBOUND_WEBHOOK_SECRET: "whsec_x",
    CUSO_EMAIL_FROM: "cuso@sokosumi.com",
    CUSO_EMAIL_REPLY_DOMAIN: "reply.sokosumi.com",
    CUSO_EMAIL_REPLY_SECRET: REPLY_SECRET,
  };
  m.messages = [];
  m.threads = [];
  m.user = { id: USER_ID, emailVerified: true };
  m.cusos = [cuso(BOT_A)];
  m.dkim = {
    verdict: "PASS",
    from: "ada@acme.com",
    signingDomains: ["acme.com"],
  };
  m.limited = null;
  m.fixedReply = true;
  m.getReceivedEmail.mockResolvedValue(mapped(receivedEmail()));
  m.downloadRaw.mockResolvedValue(Buffer.from("raw mime"));
  m.verifyAlignedDkim.mockImplementation(async () => m.dkim);
  m.inboundRateLimitScope.mockImplementation(async () => m.limited);
  m.claimFixedReply.mockImplementation(async () => m.fixedReply);
  m.listCusosForUser.mockImplementation(async () => m.cusos);
  m.sendCusoFixedReply.mockReset().mockResolvedValue("sent");
  m.postCusoInboundEmail.mockReset().mockImplementation(async (id: string) => {
    const row = m.messages.find((message) => message.id === id);
    if (!row?.threadId) return null;
    Object.assign(row, { status: "POSTED", chatMessageId: "chat-1" });
    return { threadId: row.threadId, chatMessageId: "chat-1" };
  });
});

/** `getReceivedEmail`'s result for a Resend fixture. */
function mapped(email: ReturnType<typeof receivedEmail>) {
  return {
    id: email.id,
    from: email.from,
    to: email.to,
    receivedFor: email.received_for,
    subject: email.subject,
    messageId: email.message_id,
    headers: email.headers ?? {},
    text: email.text ?? "",
    html: email.html ?? "",
    rawDownloadUrl: email.raw?.download_url ?? null,
    authentication: email.authentication,
    attachmentCount: email.attachments.length,
  };
}

describe("processing an inbound email", () => {
  it("starts a routed thread for a verified member with one Cuso and posts the email there", async () => {
    const row = storedMessage();

    await expect(processCusoInboundEmail(RECEIVED_EMAIL_ID)).resolves.toEqual({
      outcome: "posted",
      threadId: "thread-1",
      chatMessageId: "chat-1",
      fixedReply: null,
    });
    expect(m.threads).toEqual([
      expect.objectContaining({
        userId: USER_ID,
        sokoBotId: BOT_A,
        state: "ROUTED",
        subject: "Next week's posts",
      }),
    ]);
    expect(row).toMatchObject({
      status: "POSTED",
      threadId: "thread-1",
      authVerdict: "PASS",
      fromAddress: "ada@acme.com",
      reason: null,
    });
    expect(m.postCusoInboundEmail).toHaveBeenCalledExactlyOnceWith(
      row.id,
      mapped(receivedEmail()),
    );
  });

  it("posts a routed email an earlier attempt could not post", async () => {
    const row = storedMessage({ threadId: THREAD_ID });

    await expect(processCusoInboundEmail(RECEIVED_EMAIL_ID)).resolves.toEqual({
      outcome: "posted",
      threadId: THREAD_ID,
      chatMessageId: "chat-1",
      fixedReply: null,
    });
    expect(m.postCusoInboundEmail).toHaveBeenCalledExactlyOnceWith(
      row.id,
      mapped(receivedEmail()),
    );
    expect(m.verifyAlignedDkim).not.toHaveBeenCalled();
  });

  it("leaves a routed email for a retry when posting it fails", async () => {
    const row = storedMessage();
    m.postCusoInboundEmail.mockRejectedValue(new Error("Database is down"));
    expectCoreLog("warn", "Could not process an inbound Cuso email");

    await expect(processCusoInboundEmail(RECEIVED_EMAIL_ID)).resolves.toEqual({
      outcome: "retry",
    });
    expect(row).toMatchObject({ status: "RECEIVED", threadId: "thread-1" });
  });

  it("gives up posting a routed email on the last attempt", async () => {
    const row = storedMessage({ threadId: THREAD_ID });
    m.postCusoInboundEmail.mockRejectedValue(new Error("Database is down"));
    expectCoreLog("error", "Gave up on an inbound Cuso email");

    await expect(
      processCusoInboundEmail(RECEIVED_EMAIL_ID, { lastAttempt: true }),
    ).resolves.toMatchObject({ outcome: "dropped", reason: "retry_exhausted" });
    expect(row.status).toBe("DROPPED");
  });

  it("asks which business when the member has several Cusos", async () => {
    m.cusos = [cuso(BOT_A), cuso(BOT_B, "Harbor Bikes")];
    const row = storedMessage();

    await processCusoInboundEmail(RECEIVED_EMAIL_ID);

    expect(m.threads).toEqual([
      expect.objectContaining({ sokoBotId: null, state: "NEEDS_CHOICE" }),
    ]);
    expect(row).toMatchObject({
      status: "AWAITING_CHOICE",
      threadId: "thread-1",
    });
    expect(m.postCusoInboundEmail).not.toHaveBeenCalled();
  });

  it("does nothing for an email it already handled", async () => {
    storedMessage({ status: "DROPPED" });
    storedMessage({
      providerEmailId: "posted",
      threadId: THREAD_ID,
      status: "POSTED",
    });

    await expect(processCusoInboundEmail(RECEIVED_EMAIL_ID)).resolves.toEqual({
      outcome: "skipped",
    });
    await expect(processCusoInboundEmail("posted")).resolves.toEqual({
      outcome: "skipped",
    });
    expect(m.getReceivedEmail).not.toHaveBeenCalled();
    expect(m.postCusoInboundEmail).not.toHaveBeenCalled();
  });

  it.each([
    [
      "an auto-reply",
      { headers: { "auto-submitted": "auto-replied" } },
      "auto_reply",
    ],
    ["bulk mail", { headers: { precedence: "bulk" } }, "bulk"],
    ["Cuso's own mail", { from: "Cuso <cuso@sokosumi.com>" }, "own_address"],
  ])("drops %s without a reply", async (_name, overrides, reason) => {
    const row = storedMessage();
    m.getReceivedEmail.mockResolvedValue(mapped(receivedEmail(overrides)));

    await expect(processCusoInboundEmail(RECEIVED_EMAIL_ID)).resolves.toEqual({
      outcome: "dropped",
      reason,
      fixedReply: null,
    });
    expect(row).toMatchObject({ status: "DROPPED", reason });
    expect(m.downloadRaw).not.toHaveBeenCalled();
  });

  it("refuses a known member whose mail fails aligned DKIM, with the fixed reply", async () => {
    m.dkim = { verdict: "FAIL", from: "ada@acme.com", signingDomains: [] };
    const row = storedMessage();

    await expect(processCusoInboundEmail(RECEIVED_EMAIL_ID)).resolves.toEqual({
      outcome: "dropped",
      reason: "dkim_fail",
      fixedReply: "unverified_mail",
    });
    expect(row).toMatchObject({
      status: "REFUSED",
      reason: "dkim_fail",
      authVerdict: "FAIL",
      threadId: null,
    });
    expect(m.threads).toEqual([]);
  });

  it("refuses an unknown sender, replying only when DKIM passed", async () => {
    m.user = null;
    storedMessage();

    await expect(processCusoInboundEmail(RECEIVED_EMAIL_ID)).resolves.toEqual({
      outcome: "dropped",
      reason: "unknown_sender",
      fixedReply: "unknown_sender",
    });

    m.dkim = { verdict: "FAIL", from: "ada@acme.com", signingDomains: [] };
    storedMessage({ providerEmailId: "second" });
    await expect(processCusoInboundEmail("second")).resolves.toMatchObject({
      reason: "unknown_sender",
      fixedReply: null,
    });
  });

  it("refuses an unverified account and a non-member", async () => {
    m.user = { id: USER_ID, emailVerified: false };
    storedMessage();
    await expect(
      processCusoInboundEmail(RECEIVED_EMAIL_ID),
    ).resolves.toMatchObject({
      reason: "unverified_sender",
    });

    m.user = { id: USER_ID, emailVerified: true };
    m.cusos = [];
    storedMessage({ providerEmailId: "second" });
    await expect(processCusoInboundEmail("second")).resolves.toMatchObject({
      reason: "not_member",
      fixedReply: "no_cuso",
    });
  });

  it("records a reply the daily cap held back apart from one it never earned", async () => {
    m.user = null;
    m.fixedReply = false;
    const capped = storedMessage();

    await expect(
      processCusoInboundEmail(RECEIVED_EMAIL_ID),
    ).resolves.toMatchObject({
      reason: "unknown_sender_reply_capped",
      fixedReply: null,
    });
    expect(capped).toMatchObject({
      status: "DROPPED",
      reason: "unknown_sender_reply_capped",
      authVerdict: "PASS",
    });

    m.dkim = { verdict: "FAIL", from: "ada@acme.com", signingDomains: [] };
    const untrusted = storedMessage({ providerEmailId: "second" });
    await expect(processCusoInboundEmail("second")).resolves.toMatchObject({
      reason: "unknown_sender",
      fixedReply: null,
    });
    expect(untrusted).toMatchObject({
      status: "DROPPED",
      reason: "unknown_sender",
      authVerdict: "FAIL",
    });
    expect(m.claimFixedReply).toHaveBeenCalledOnce();
  });

  it("names the cause of a capped could-not-verify reply", async () => {
    m.dkim = { verdict: "FAIL", from: "ada@acme.com", signingDomains: [] };
    m.fixedReply = false;
    const row = storedMessage();

    await processCusoInboundEmail(RECEIVED_EMAIL_ID);

    expect(row).toMatchObject({
      status: "DROPPED",
      reason: "dkim_fail_reply_capped",
    });
  });

  it("drops mail whose signed From is Cuso's own address", async () => {
    m.dkim = {
      verdict: "PASS",
      from: "cuso@sokosumi.com",
      signingDomains: ["sokosumi.com"],
    };
    const row = storedMessage();

    await expect(
      processCusoInboundEmail(RECEIVED_EMAIL_ID),
    ).resolves.toMatchObject({ reason: "own_address" });
    expect(row).toMatchObject({
      status: "DROPPED",
      fromAddress: "cuso@sokosumi.com",
    });
  });

  it("marks the email as waiting for the rate limiter, once per attempt, until it can count", async () => {
    m.limited = "unavailable";
    const row = storedMessage();
    const logs = expectCoreLog(
      "warn",
      "An inbound Cuso email waits for the rate limiter",
      2,
    );

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(processCusoInboundEmail(RECEIVED_EMAIL_ID)).resolves.toEqual(
        { outcome: "retry" },
      );
    }
    expect(row).toMatchObject({
      status: "RECEIVED",
      threadId: null,
      reason: "rate_limit_unavailable",
    });
    expect(logs).toHaveLength(2);
    expect(logs[0]?.event.cusoEmail).toMatchObject({
      providerEmailId: RECEIVED_EMAIL_ID,
      reason: "rate_limit_unavailable",
    });

    m.limited = null;
    await expect(
      processCusoInboundEmail(RECEIVED_EMAIL_ID),
    ).resolves.toMatchObject({ outcome: "posted" });
    expect(row).toMatchObject({ threadId: "thread-1", reason: null });
  });

  it("drops the email as rate_limit_unavailable when the limiter still cannot count on the last attempt", async () => {
    m.limited = "unavailable";
    const row = storedMessage();
    expectCoreLog("error", "Gave up on an inbound Cuso email");

    await expect(
      processCusoInboundEmail(RECEIVED_EMAIL_ID, { lastAttempt: true }),
    ).resolves.toEqual({
      outcome: "dropped",
      reason: "rate_limit_unavailable",
      fixedReply: null,
    });
    expect(row).toMatchObject({
      status: "DROPPED",
      reason: "rate_limit_unavailable",
    });
  });

  it("fills a Message-ID the webhook lacked from Resend's copy, so replies thread", async () => {
    const first = storedMessage({ messageIdHeader: null });
    m.getReceivedEmail.mockResolvedValue(
      mapped(
        receivedEmail({
          message_id: null,
          headers: { "Message-ID": "<CAF=h1@mail.gmail.com>" },
        }),
      ),
    );

    await processCusoInboundEmail(RECEIVED_EMAIL_ID);
    expect(first.messageIdHeader).toBe("<CAF=h1@mail.gmail.com>");

    const second = storedMessage({
      providerEmailId: "second",
      messageIdHeader: null,
    });
    m.getReceivedEmail.mockResolvedValue(
      mapped(receivedEmail({ id: "second", message_id: "<CAF=m2@x>" })),
    );
    await processCusoInboundEmail("second");
    expect(second.messageIdHeader).toBe("<CAF=m2@x>");

    // The member's next email answers the first one and lands in its thread.
    storedMessage({ providerEmailId: "third" });
    m.getReceivedEmail.mockResolvedValue(
      mapped(
        receivedEmail({
          id: "third",
          headers: { "in-reply-to": "<CAF=h1@mail.gmail.com>" },
        }),
      ),
    );
    await expect(processCusoInboundEmail("third")).resolves.toMatchObject({
      threadId: first.threadId,
    });
  });

  it("keeps the webhook's Message-ID", async () => {
    const row = storedMessage();
    m.getReceivedEmail.mockResolvedValue(
      mapped(receivedEmail({ message_id: "<other@x>" })),
    );

    await processCusoInboundEmail(RECEIVED_EMAIL_ID);
    expect(row.messageIdHeader).toBe("<CAF=m1@mail.gmail.com>");
  });

  it("drops mail over a rate limit", async () => {
    m.limited = "sender";
    const row = storedMessage();

    await expect(
      processCusoInboundEmail(RECEIVED_EMAIL_ID),
    ).resolves.toMatchObject({
      outcome: "dropped",
      reason: "rate_limited_sender",
    });
    expect(row.status).toBe("DROPPED");
  });

  it("follows the signed Reply-To token to the member's thread", async () => {
    m.threads.push({
      id: THREAD_ID,
      userId: USER_ID,
      sokoBotId: BOT_A,
      state: "ROUTED",
    });
    const token = replyAddress(THREAD_ID, {
      domain: "reply.sokosumi.com",
      secret: REPLY_SECRET,
    });
    storedMessage();
    m.getReceivedEmail.mockResolvedValue(
      mapped(receivedEmail({ to: [token], received_for: [token] })),
    );

    await expect(
      processCusoInboundEmail(RECEIVED_EMAIL_ID),
    ).resolves.toMatchObject({
      outcome: "posted",
      threadId: THREAD_ID,
    });
    expect(m.threads).toHaveLength(1);
  });

  it("follows In-Reply-To to the member's thread", async () => {
    m.threads.push({
      id: THREAD_ID,
      userId: USER_ID,
      sokoBotId: BOT_A,
      state: "ROUTED",
    });
    storedMessage({
      providerEmailId: "sent-earlier",
      threadId: THREAD_ID,
      messageIdHeader: "<cuso-1@sokosumi.com>",
      status: "SENT",
    });
    storedMessage();
    m.getReceivedEmail.mockResolvedValue(
      mapped(
        receivedEmail({
          headers: {
            "in-reply-to": "<cuso-1@sokosumi.com>",
            references: "<CAF=m0@mail.gmail.com> <cuso-1@sokosumi.com>",
          },
        }),
      ),
    );

    await expect(
      processCusoInboundEmail(RECEIVED_EMAIL_ID),
    ).resolves.toMatchObject({
      threadId: THREAD_ID,
    });
    expect(m.messages[1]).toMatchObject({
      inReplyTo: "<cuso-1@sokosumi.com>",
      references: ["<CAF=m0@mail.gmail.com>", "<cuso-1@sokosumi.com>"],
    });
  });

  it("starts a new thread when the token names another person's thread or a Cuso they left", async () => {
    m.threads.push({
      id: THREAD_ID,
      userId: "someone-else",
      sokoBotId: BOT_A,
      state: "ROUTED",
    });
    const token = replyAddress(THREAD_ID, {
      domain: "reply.sokosumi.com",
      secret: REPLY_SECRET,
    });
    storedMessage();
    m.getReceivedEmail.mockResolvedValue(
      mapped(receivedEmail({ to: [token], received_for: [token] })),
    );

    await expect(
      processCusoInboundEmail(RECEIVED_EMAIL_ID),
    ).resolves.toMatchObject({
      threadId: "thread-2",
    });

    m.threads[0]!.userId = USER_ID;
    m.cusos = [cuso(BOT_B)];
    storedMessage({ providerEmailId: "second" });
    m.getReceivedEmail.mockResolvedValue(
      mapped(
        receivedEmail({ id: "second", to: [token], received_for: [token] }),
      ),
    );
    await expect(processCusoInboundEmail("second")).resolves.toMatchObject({
      threadId: "thread-3",
    });
  });

  it("drops an email with no new text", async () => {
    storedMessage();
    m.getReceivedEmail.mockResolvedValue(
      mapped(
        receivedEmail({
          text: "On Mon, Cuso <cuso@sokosumi.com> wrote:\n> hi",
        }),
      ),
    );

    await expect(
      processCusoInboundEmail(RECEIVED_EMAIL_ID),
    ).resolves.toMatchObject({
      reason: "empty",
    });
  });

  it("leaves the email for a retry when Resend or the raw MIME is not there yet", async () => {
    const row = storedMessage();
    const logs = expectCoreLog(
      "warn",
      "Could not process an inbound Cuso email",
      2,
    );
    m.getReceivedEmail.mockResolvedValue(mapped(receivedEmail({ raw: null })));

    await expect(processCusoInboundEmail(RECEIVED_EMAIL_ID)).resolves.toEqual({
      outcome: "retry",
    });
    m.getReceivedEmail.mockRejectedValue(
      Object.assign(new Error("Resend says no"), {
        name: "internal_server_error",
      }),
    );
    await expect(processCusoInboundEmail(RECEIVED_EMAIL_ID)).resolves.toEqual({
      outcome: "retry",
    });

    expect(row.status).toBe("RECEIVED");
    expect(logs).toHaveLength(2);
    for (const log of logs) {
      expect(log.event.cusoEmail).toMatchObject({
        providerEmailId: RECEIVED_EMAIL_ID,
      });
    }
  });

  it("treats mail without raw MIME as unverified on the last attempt", async () => {
    storedMessage();
    m.getReceivedEmail.mockResolvedValue(mapped(receivedEmail({ raw: null })));

    await expect(
      processCusoInboundEmail(RECEIVED_EMAIL_ID, { lastAttempt: true }),
    ).resolves.toMatchObject({ reason: "dkim_fail" });
  });

  it("treats a failed raw download as unverified on the last attempt", async () => {
    const row = storedMessage();
    m.downloadRaw.mockRejectedValue(
      new Error("Resend raw email download failed"),
    );

    await expect(
      processCusoInboundEmail(RECEIVED_EMAIL_ID, { lastAttempt: true }),
    ).resolves.toEqual({
      outcome: "dropped",
      reason: "dkim_fail",
      fixedReply: "unverified_mail",
    });
    expect(row).toMatchObject({ status: "REFUSED", authVerdict: "FAIL" });
  });

  it("gives up on the last attempt", async () => {
    const row = storedMessage();
    m.getReceivedEmail.mockRejectedValue(new Error("Resend says no"));
    expectCoreLog("error", "Gave up on an inbound Cuso email");

    await expect(
      processCusoInboundEmail(RECEIVED_EMAIL_ID, { lastAttempt: true }),
    ).resolves.toMatchObject({ outcome: "dropped", reason: "retry_exhausted" });
    expect(row.status).toBe("DROPPED");
  });
});

/** The member's answer to "which business?", replying in the thread. */
function answerEmail(text: string) {
  return receivedEmail({
    id: "answer",
    message_id: "<CAF=m2@mail.gmail.com>",
    subject: "Re: Next week's posts",
    text: `${text}\n\nOn Wed, Cuso <cuso@sokosumi.com> wrote:\n> Which business is this about?`,
    html: "",
    headers: {
      "in-reply-to": "<cuso-fixed.message-1@reply.sokosumi.com>",
      references:
        "<CAF=m1@mail.gmail.com> <cuso-fixed.message-1@reply.sokosumi.com>",
    },
  });
}

/** The inbound email as a fixed reply answers it. */
function answering(row: MessageRow, email = receivedEmail()) {
  return {
    id: row.id,
    fromAddress: "ada@acme.com",
    subject: email.subject,
    messageIdHeader: email.message_id,
    references: expect.any(Array),
  };
}

describe("asking which business", () => {
  beforeEach(() => {
    // Listed newest first, as `listCusosForUser` does; asked oldest first.
    m.cusos = [
      cuso(BOT_B, "Acme", new Date("2026-12-01T00:00:00Z")),
      cuso(BOT_A, "Harbor Bikes", new Date("2026-11-01T00:00:00Z")),
    ];
    m.getReceivedEmail.mockImplementation(async (id: string) =>
      mapped(id === "answer" ? answerEmail("2") : receivedEmail()),
    );
  });

  it("asks a member with two Cusos once, and their answer routes the original email", async () => {
    const original = storedMessage();

    await expect(processCusoInboundEmail(RECEIVED_EMAIL_ID)).resolves.toEqual({
      outcome: "awaiting_choice",
      threadId: "thread-1",
      fixedReply: null,
    });
    expect(m.sendCusoFixedReply).toHaveBeenCalledExactlyOnceWith(
      { kind: "choose_business", threadId: "thread-1" },
      { ...answering(original), references: [] },
    );
    expect(m.postCusoInboundEmail).not.toHaveBeenCalled();

    const answer = storedMessage({
      providerEmailId: "answer",
      messageIdHeader: "<CAF=m2@mail.gmail.com>",
    });
    await expect(processCusoInboundEmail("answer")).resolves.toEqual({
      outcome: "posted",
      threadId: "thread-1",
      chatMessageId: "chat-1",
      fixedReply: null,
    });

    expect(m.threads).toEqual([
      expect.objectContaining({ state: "ROUTED", sokoBotId: BOT_B }),
    ]);
    expect(answer).toMatchObject({
      status: "DROPPED",
      reason: "business_chosen",
      threadId: "thread-1",
      authVerdict: "PASS",
    });
    expect(original).toMatchObject({ status: "POSTED", threadId: "thread-1" });
    expect(m.postCusoInboundEmail).toHaveBeenCalledExactlyOnceWith(
      original.id,
      mapped(receivedEmail()),
    );
    expect(m.sendCusoFixedReply).toHaveBeenCalledOnce();
  });

  it("holds an email that names no business, asks again, and posts it with the first once chosen", async () => {
    m.threads.push({
      id: "thread-1",
      userId: USER_ID,
      sokoBotId: null,
      state: "NEEDS_CHOICE",
    });
    const original = storedMessage({
      threadId: "thread-1",
      status: "AWAITING_CHOICE",
    });
    const answer = storedMessage({ providerEmailId: "answer" });
    m.getReceivedEmail.mockResolvedValue(mapped(answerEmail("the bike one")));

    await expect(processCusoInboundEmail("answer")).resolves.toEqual({
      outcome: "awaiting_choice",
      threadId: "thread-1",
      fixedReply: null,
    });
    expect(m.threads[0]).toMatchObject({ state: "NEEDS_CHOICE" });
    expect(answer).toMatchObject({
      status: "AWAITING_CHOICE",
      reason: "choice_unclear",
      threadId: "thread-1",
    });
    expect(original.status).toBe("AWAITING_CHOICE");
    expect(m.sendCusoFixedReply).toHaveBeenCalledExactlyOnceWith(
      { kind: "choose_business", threadId: "thread-1" },
      answering(answer, answerEmail("the bike one")),
    );
    expect(m.postCusoInboundEmail).not.toHaveBeenCalled();

    storedMessage({ providerEmailId: "choice" });
    m.getReceivedEmail.mockImplementation(async (id: string) =>
      mapped(
        id === "choice"
          ? { ...answerEmail("1"), id: "choice" }
          : id === "answer"
            ? answerEmail("the bike one")
            : receivedEmail(),
      ),
    );
    await processCusoInboundEmail("choice");

    expect(m.threads[0]).toMatchObject({ state: "ROUTED", sokoBotId: BOT_A });
    expect(m.postCusoInboundEmail.mock.calls.map(([id]) => id)).toEqual([
      original.id,
      answer.id,
    ]);
    expect(answer).toMatchObject({ status: "POSTED", reason: null });
  });

  it("routes nothing on an answer that fails aligned DKIM", async () => {
    m.threads.push({
      id: "thread-1",
      userId: USER_ID,
      sokoBotId: null,
      state: "NEEDS_CHOICE",
    });
    storedMessage({ threadId: "thread-1", status: "AWAITING_CHOICE" });
    storedMessage({ providerEmailId: "answer" });
    m.dkim = { verdict: "FAIL", from: "ada@acme.com", signingDomains: [] };

    await expect(processCusoInboundEmail("answer")).resolves.toMatchObject({
      reason: "dkim_fail",
    });
    expect(m.threads[0]).toMatchObject({ state: "NEEDS_CHOICE" });
    expect(m.postCusoInboundEmail).not.toHaveBeenCalled();
  });

  it("keeps the thread waiting when the question could not go out", async () => {
    storedMessage();
    m.sendCusoFixedReply.mockRejectedValue(new Error("Resend is down"));
    expectCoreLog("warn", "Could not send a fixed reply to an email to Cuso");

    await expect(
      processCusoInboundEmail(RECEIVED_EMAIL_ID),
    ).resolves.toMatchObject({ outcome: "awaiting_choice" });
    expect(m.threads[0]).toMatchObject({ state: "NEEDS_CHOICE" });
  });
});

describe("sending fixed replies", () => {
  it("answers an unknown sender at most once a day", async () => {
    m.user = null;
    const claimed = new Set<string>();
    m.claimFixedReply.mockImplementation(
      async (kind: string, address: string) => {
        const key = `${kind}:${address}`;
        if (claimed.has(key)) return false;
        claimed.add(key);
        return true;
      },
    );
    const first = storedMessage();
    const second = storedMessage({ providerEmailId: "second" });

    await processCusoInboundEmail(RECEIVED_EMAIL_ID);
    await processCusoInboundEmail("second");

    expect(first).toMatchObject({
      status: "REFUSED",
      reason: "unknown_sender",
    });
    expect(second).toMatchObject({
      status: "DROPPED",
      reason: "unknown_sender_reply_capped",
    });
    expect(m.sendCusoFixedReply).toHaveBeenCalledExactlyOnceWith(
      { kind: "unknown_sender" },
      answering(first),
    );
  });

  it.each([
    [
      "could-not-verify to a member whose mail fails DKIM",
      () => {
        m.dkim = { verdict: "FAIL", from: "ada@acme.com", signingDomains: [] };
      },
      "unverified_mail",
    ],
    [
      "no-Cuso-yet to a verified person with no Cuso",
      () => {
        m.cusos = [];
      },
      "no_cuso",
    ],
  ])("sends the %s", async (_name, arrange, kind) => {
    arrange();
    const row = storedMessage();

    await processCusoInboundEmail(RECEIVED_EMAIL_ID);

    expect(m.sendCusoFixedReply).toHaveBeenCalledExactlyOnceWith(
      { kind },
      answering(row),
    );
  });

  it("sends nothing when DKIM failed for an unknown sender, or the day's reply is taken", async () => {
    m.user = null;
    m.dkim = { verdict: "FAIL", from: "ada@acme.com", signingDomains: [] };
    storedMessage();
    await processCusoInboundEmail(RECEIVED_EMAIL_ID);

    m.dkim = { verdict: "PASS", from: "ada@acme.com", signingDomains: [] };
    m.fixedReply = false;
    storedMessage({ providerEmailId: "second" });
    await processCusoInboundEmail("second");

    expect(m.sendCusoFixedReply).not.toHaveBeenCalled();
  });

  it("keeps the refusal recorded when sending it fails", async () => {
    m.user = null;
    const row = storedMessage();
    m.sendCusoFixedReply.mockRejectedValue(new Error("Resend is down"));
    expectCoreLog("warn", "Could not send a fixed reply to an email to Cuso");

    await expect(
      processCusoInboundEmail(RECEIVED_EMAIL_ID),
    ).resolves.toMatchObject({ fixedReply: "unknown_sender" });
    expect(row.status).toBe("REFUSED");
  });
});

describe("retrying stored emails", () => {
  const NOW = new Date("2026-12-10T12:00:00.000Z");
  const minutesAgo = (minutes: number) =>
    new Date(NOW.getTime() - minutes * 60_000);

  it("runs emails the webhook left, and gives each one a day", async () => {
    storedMessage({ providerEmailId: "fresh", createdAt: minutesAgo(1) });
    storedMessage({ providerEmailId: "stuck", createdAt: minutesAgo(30) });
    storedMessage({ providerEmailId: "old", createdAt: minutesAgo(25 * 60) });
    storedMessage({
      providerEmailId: "done",
      threadId: THREAD_ID,
      status: "POSTED",
      createdAt: minutesAgo(30),
    });
    m.getReceivedEmail.mockRejectedValue(new Error("Resend is down"));
    expectCoreLog("warn", "Could not process an inbound Cuso email");
    expectCoreLog("error", "Gave up on an inbound Cuso email");

    await expect(
      retryCusoInboundEmails({ shouldContinue: () => true, now: NOW }),
    ).resolves.toEqual({
      skipped: 0,
      retry: 1,
      dropped: 1,
      awaiting_choice: 0,
      posted: 0,
    });
    expect(m.getReceivedEmail.mock.calls.map(([id]) => id)).toEqual([
      "old",
      "stuck",
    ]);
    expect(m.messages.map((row) => [row.providerEmailId, row.status])).toEqual([
      ["fresh", "RECEIVED"],
      ["stuck", "RECEIVED"],
      ["old", "DROPPED"],
      ["done", "POSTED"],
    ]);
  });

  it("posts a routed email the webhook's attempt could not post", async () => {
    storedMessage({
      providerEmailId: "routed",
      threadId: THREAD_ID,
      createdAt: minutesAgo(30),
    });

    await expect(
      retryCusoInboundEmails({ shouldContinue: () => true, now: NOW }),
    ).resolves.toMatchObject({ posted: 1 });
    expect(m.postCusoInboundEmail).toHaveBeenCalledOnce();
  });

  it("picks up an email still waiting for the rate limiter", async () => {
    m.limited = "unavailable";
    const row = storedMessage({ createdAt: minutesAgo(30) });
    expectCoreLog("warn", "An inbound Cuso email waits for the rate limiter");
    await processCusoInboundEmail(RECEIVED_EMAIL_ID);
    expect(row.reason).toBe("rate_limit_unavailable");

    m.limited = null;
    await expect(
      retryCusoInboundEmails({ shouldContinue: () => true, now: NOW }),
    ).resolves.toMatchObject({ retry: 0, dropped: 0, posted: 1 });
    expect(row).toMatchObject({ threadId: "thread-1", reason: null });
  });

  it("stops when the cron's time is up and does nothing while email is off", async () => {
    storedMessage({ createdAt: minutesAgo(30) });

    await expect(
      retryCusoInboundEmails({ shouldContinue: () => false, now: NOW }),
    ).resolves.toEqual({
      skipped: 0,
      retry: 0,
      dropped: 0,
      awaiting_choice: 0,
      posted: 0,
    });

    m.env.CUSO_EMAIL_FROM = undefined;
    await expect(
      retryCusoInboundEmails({ shouldContinue: () => true, now: NOW }),
    ).resolves.toEqual({
      skipped: 0,
      retry: 0,
      dropped: 0,
      awaiting_choice: 0,
      posted: 0,
    });
    expect(m.getReceivedEmail).not.toHaveBeenCalled();
  });
});
