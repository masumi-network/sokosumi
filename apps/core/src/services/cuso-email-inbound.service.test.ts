import { beforeEach, describe, expect, it, vi } from "vitest";

import { CusoEmailRetryLater } from "@/lib/cuso-email/failure";
import { expectCoreLog } from "@/test/core-log";
import {
  CUSO_INBOX_ID,
  RECEIVED_EMAIL_ID,
  RESEND_THREAD_ID,
} from "@/test/cuso-email";

import {
  type CusoInboundEvent,
  handleCusoInboundEmail,
} from "./cuso-email-inbound.service";

const USER_ID = "user-ada";
const BOT_A = "019b0a6e-0000-7000-8000-00000000000a";
const BOT_B = "019b0a6e-0000-7000-8000-00000000000b";
const CONFIG = {
  webhookSecret: "whsec_test",
  fromAddress: "cuso@sandbox.cmo.xyz",
  inboxId: CUSO_INBOX_ID,
};

interface ThreadRow {
  id: string;
  resendInboxId: string;
  resendThreadId: string | null;
  userId: string;
  sokoBotId: string | null;
  state: "ROUTED" | "NEEDS_CHOICE";
  askEmailId: string | null;
  choiceEmailId: string | null;
}

interface Email {
  id: string;
  from: string;
  subject: string;
  headers: Record<string, string>;
  text: string;
  html: string;
  rawDownloadUrl: string | null;
  authentication: null;
  attachmentCount: number;
  receivedAt: string;
  direction?: "inbound" | "outbound";
}

const m = vi.hoisted(() => ({
  threads: [] as ThreadRow[],
  emails: new Map<string, Email>(),
  posted: new Set<string>(),
  user: null as { id: string; emailVerified: boolean } | null,
  cusos: [] as ReturnType<typeof cuso>[],
  getReceivedEmail: vi.fn(),
  downloadRaw: vi.fn(),
  listThreadEmails: vi.fn(),
  verifyAlignedDkim: vi.fn(),
  inboundRateLimitScope: vi.fn(),
  claimFixedReply: vi.fn(),
  claimChoiceQuestion: vi.fn(),
  labelThread: vi.fn(),
  unlabelThread: vi.fn(),
  listCusosForUser: vi.fn(),
  post: vi.fn(),
  sendFixedReply: vi.fn(),
}));

/** One of the member's Cusos, as `listCusosForUser` lists it. */
function cuso(
  sokoBotId: string,
  businessName: string,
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

vi.mock("@/clients/email.client", () => ({
  getReceivedEmail: m.getReceivedEmail,
  downloadReceivedEmailRaw: m.downloadRaw,
  listInboxThreadEmails: m.listThreadEmails,
}));
vi.mock("@/lib/cuso-email/dkim", () => ({
  verifyAlignedDkim: m.verifyAlignedDkim,
}));
vi.mock("@/lib/cuso-email/limits", () => ({
  inboundRateLimitScope: m.inboundRateLimitScope,
  claimFixedReply: m.claimFixedReply,
  claimChoiceQuestion: m.claimChoiceQuestion,
}));
vi.mock("@/lib/cuso-email/labels", () => ({
  labelThread: m.labelThread,
  unlabelThread: m.unlabelThread,
}));
vi.mock("@/services/cmo-cuso.service", () => ({
  listCusosForUser: m.listCusosForUser,
}));
vi.mock("@/services/cuso-email-chat.service", () => ({
  postCusoInboundEmail: m.post,
}));
vi.mock("@/services/cuso-email-fixed-reply.service", () => ({
  sendCusoFixedReply: m.sendFixedReply,
}));
vi.mock("@/lib/db/prisma", () => {
  const select = (row: ThreadRow) => ({
    id: row.id,
    userId: row.userId,
    sokoBotId: row.sokoBotId,
    state: row.state,
    choiceEmailId: row.choiceEmailId,
    user: {
      email: row.userId === USER_ID ? "ada@acme.com" : `${row.userId}@acme.com`,
    },
  });
  const matches = (row: ThreadRow, where: Record<string, unknown>) =>
    Object.entries(where).every(
      ([key, value]) =>
        (row as unknown as Record<string, unknown>)[key] === value,
    );
  const byKey = (key: { resendInboxId: string; resendThreadId: string }) =>
    m.threads.find(
      (row) =>
        row.resendInboxId === key.resendInboxId &&
        row.resendThreadId === key.resendThreadId,
    );
  const unique = () => Object.assign(new Error("Unique"), { code: "P2002" });
  return {
    default: {
      user: {
        findUnique: vi.fn(async ({ where }: { where: { email: string } }) =>
          where.email === "ada@acme.com" ? m.user : null,
        ),
      },
      chatRoomMessage: {
        findMany: vi.fn(
          async ({ where }: { where: { clientMessageId: { in: string[] } } }) =>
            where.clientMessageId.in
              .filter((id) => m.posted.has(id))
              .map((clientMessageId) => ({ clientMessageId })),
        ),
      },
      cusoEmailThread: {
        findUnique: vi.fn(
          async ({
            where,
          }: {
            where: {
              resendInboxId_resendThreadId: {
                resendInboxId: string;
                resendThreadId: string;
              };
            };
          }) => {
            const row = byKey(where.resendInboxId_resendThreadId);
            return row ? select(row) : null;
          },
        ),
        findUniqueOrThrow: vi.fn(
          async ({ where }: { where: { id: string } }) => {
            const row = m.threads.find((thread) => thread.id === where.id);
            if (!row) throw new Error("No thread");
            return select(row);
          },
        ),
        findFirst: vi.fn(
          async ({ where }: { where: { askEmailId: { in: string[] } } }) =>
            m.threads.find(
              (row) =>
                row.askEmailId !== null &&
                where.askEmailId.in.includes(row.askEmailId),
            ) ?? null,
        ),
        create: vi.fn(
          async ({
            data,
          }: {
            data: Omit<ThreadRow, "id" | "askEmailId" | "choiceEmailId">;
          }) => {
            if (
              byKey({
                resendInboxId: data.resendInboxId,
                resendThreadId: data.resendThreadId ?? "",
              })
            )
              throw unique();
            const row: ThreadRow = {
              id: `thread-${m.threads.length + 1}`,
              askEmailId: null,
              choiceEmailId: null,
              ...data,
            };
            m.threads.push(row);
            return select(row);
          },
        ),
        updateMany: vi.fn(
          async ({
            where,
            data,
          }: {
            where: Record<string, unknown>;
            data: Partial<ThreadRow>;
          }) => {
            const rows = m.threads.filter((row) => matches(row, where));
            for (const row of rows) Object.assign(row, data);
            return { count: rows.length };
          },
        ),
      },
    },
  };
});

function email(id: string, overrides: Partial<Email> = {}): Email {
  return {
    id,
    from: "Ada Lovelace <ada@acme.com>",
    subject: "Next week's posts",
    headers: {},
    text: "Can you plan next week's posts?",
    html: "",
    rawDownloadUrl: `https://inbound.resend.example/raw/${id}`,
    authentication: null,
    attachmentCount: 0,
    receivedAt: `2026-12-11T10:00:0${m.emails.size}.000Z`,
    ...overrides,
  };
}

function receive(value: Email): CusoInboundEvent {
  m.emails.set(value.id, value);
  return {
    inboxId: CUSO_INBOX_ID,
    threadId: RESEND_THREAD_ID,
    emailId: value.id,
    lastAttempt: false,
  };
}

function thread(overrides: Partial<ThreadRow> = {}): ThreadRow {
  const row: ThreadRow = {
    id: "thread-existing",
    resendInboxId: CUSO_INBOX_ID,
    resendThreadId: RESEND_THREAD_ID,
    userId: USER_ID,
    sokoBotId: BOT_A,
    state: "ROUTED",
    askEmailId: null,
    choiceEmailId: null,
    ...overrides,
  };
  m.threads.push(row);
  return row;
}

const labels = () => m.labelThread.mock.calls.map((call) => call[2]);

beforeEach(() => {
  vi.clearAllMocks();
  m.threads = [];
  m.emails.clear();
  m.posted.clear();
  m.user = { id: USER_ID, emailVerified: true };
  m.cusos = [cuso(BOT_A, "Acme")];
  m.getReceivedEmail.mockImplementation(async (id: string) => {
    const found = m.emails.get(id);
    if (!found)
      throw Object.assign(new Error("Not found"), { statusCode: 404 });
    return found;
  });
  m.downloadRaw.mockResolvedValue(Buffer.from("raw"));
  m.listThreadEmails.mockImplementation(async () =>
    [...m.emails.values()].map((value) => ({
      id: value.id,
      direction: value.direction ?? "inbound",
      receivedAt: value.receivedAt,
    })),
  );
  m.verifyAlignedDkim.mockResolvedValue({
    verdict: "PASS",
    from: "ada@acme.com",
    signingDomains: ["acme.com"],
  });
  m.inboundRateLimitScope.mockResolvedValue(null);
  m.claimFixedReply.mockResolvedValue(true);
  m.claimChoiceQuestion.mockResolvedValue(true);
  m.labelThread.mockResolvedValue(undefined);
  m.unlabelThread.mockResolvedValue(undefined);
  m.listCusosForUser.mockImplementation(async () => m.cusos);
  m.post.mockImplementation(async (threadId: string, value: Email) => {
    m.posted.add(`email:${value.id}`);
    return { chatMessageId: `chat-${value.id}`, threadId };
  });
  m.sendFixedReply.mockResolvedValue("sent");
});

describe("an email from a member", () => {
  it("starts a thread for their one Cuso and posts it", async () => {
    await expect(
      handleCusoInboundEmail(receive(email(RECEIVED_EMAIL_ID)), CONFIG),
    ).resolves.toBe("done");

    expect(m.threads).toEqual([
      expect.objectContaining({
        resendInboxId: CUSO_INBOX_ID,
        resendThreadId: RESEND_THREAD_ID,
        userId: USER_ID,
        sokoBotId: BOT_A,
        state: "ROUTED",
      }),
    ]);
    expect(m.post).toHaveBeenCalledExactlyOnceWith(
      "thread-1",
      expect.objectContaining({ id: RECEIVED_EMAIL_ID }),
    );
    expect(m.labelThread).not.toHaveBeenCalled();
    expect(m.inboundRateLimitScope).toHaveBeenCalledWith({
      sender: "ada@acme.com",
      sokoBotId: BOT_A,
      emailId: RECEIVED_EMAIL_ID,
    });
  });

  it("continues a routed thread under its row", async () => {
    thread();

    await handleCusoInboundEmail(receive(email("e2")), CONFIG);

    expect(m.threads).toHaveLength(1);
    expect(m.post).toHaveBeenCalledWith("thread-existing", expect.anything());
  });

  it("routes a thread again when the member no longer works with its Cuso", async () => {
    thread({ sokoBotId: BOT_B });

    await handleCusoInboundEmail(receive(email("e2")), CONFIG);

    expect(m.threads[0]).toMatchObject({ sokoBotId: BOT_A, state: "ROUTED" });
    expect(m.post).toHaveBeenCalledOnce();
  });

  it("marks a stranger's reply-all in a member's thread, with no refusal", async () => {
    thread({ userId: "user-bob" });
    m.user = null;

    await handleCusoInboundEmail(receive(email("e2")), CONFIG);

    expect(labels()).toEqual([["other-sender"]]);
    expect(m.claimFixedReply).not.toHaveBeenCalled();
    expect(m.sendFixedReply).not.toHaveBeenCalled();
  });

  it("answers mail from anyone else in the thread with a label only", async () => {
    thread({ userId: "user-bob" });

    await handleCusoInboundEmail(receive(email("e2")), CONFIG);

    expect(labels()).toEqual([["other-sender"]]);
    expect(m.post).not.toHaveBeenCalled();
    expect(m.sendFixedReply).not.toHaveBeenCalled();
  });

  it("labels an email over an hourly budget and sends nothing", async () => {
    m.inboundRateLimitScope.mockResolvedValue("sender");

    await handleCusoInboundEmail(receive(email("e1")), CONFIG);

    expect(labels()).toEqual([["rate-limited"]]);
    expect(m.post).not.toHaveBeenCalled();
  });

  it("finds the thread of an ask from the member's first reply", async () => {
    thread({ id: "thread-ask", resendThreadId: null, askEmailId: "ask-out" });
    m.emails.set("ask-out", email("ask-out"));
    const event = receive(
      email("e2", { headers: { "In-Reply-To": "<ask@amazonses.com>" } }),
    );

    await handleCusoInboundEmail(event, CONFIG);

    expect(m.threads[0]?.resendThreadId).toBe(RESEND_THREAD_ID);
    expect(m.post).toHaveBeenCalledWith("thread-ask", expect.anything());
  });

  it("lists a new thread only when the email answers something", async () => {
    await handleCusoInboundEmail(receive(email("e1")), CONFIG);

    expect(m.listThreadEmails).not.toHaveBeenCalled();
  });
});

describe("an email Cuso does not answer", () => {
  it("drops an auto-reply before reading its raw MIME", async () => {
    await handleCusoInboundEmail(
      receive(email("e1", { headers: { "Auto-Submitted": "auto-replied" } })),
      CONFIG,
    );

    expect(labels()).toEqual([["dropped-auto-reply"]]);
    expect(m.downloadRaw).not.toHaveBeenCalled();
    expect(m.threads).toEqual([]);
  });

  it("tells an unknown sender how to sign in when DKIM passed", async () => {
    m.user = null;

    await handleCusoInboundEmail(receive(email("e1")), CONFIG);

    expect(labels()).toEqual([["unknown-sender"]]);
    expect(m.claimFixedReply).toHaveBeenCalledWith(
      "unknown_sender",
      "ada@acme.com",
      "e1",
    );
    expect(m.sendFixedReply).toHaveBeenCalledWith(
      { kind: "unknown_sender" },
      {
        inboxId: CUSO_INBOX_ID,
        threadId: RESEND_THREAD_ID,
        emailId: "e1",
        fromAddress: "ada@acme.com",
      },
    );
    expect(m.threads).toEqual([]);
  });

  it("stays silent to an unknown sender whose mail failed DKIM", async () => {
    m.user = null;
    m.verifyAlignedDkim.mockResolvedValue({
      verdict: "FAIL",
      from: null,
      signingDomains: [],
    });

    await handleCusoInboundEmail(receive(email("e1")), CONFIG);

    expect(labels()).toEqual([["unknown-sender"]]);
    expect(m.sendFixedReply).not.toHaveBeenCalled();
  });

  it("marks a reply the daily cap held back", async () => {
    m.user = { id: USER_ID, emailVerified: false };
    m.claimFixedReply.mockResolvedValue(false);

    await handleCusoInboundEmail(receive(email("e1")), CONFIG);

    expect(labels()).toEqual([["email-not-verified", "reply-capped"]]);
    expect(m.sendFixedReply).not.toHaveBeenCalled();
  });

  it("refuses a member's mail that failed DKIM", async () => {
    m.verifyAlignedDkim.mockResolvedValue({
      verdict: "FAIL",
      from: "ada@acme.com",
      signingDomains: ["mailer.example"],
    });

    await handleCusoInboundEmail(receive(email("e1")), CONFIG);

    expect(labels()).toEqual([["dkim-fail"]]);
    expect(m.sendFixedReply).toHaveBeenCalledWith(
      { kind: "unverified_mail" },
      expect.anything(),
    );
  });

  it("tells a verified person without a Cuso how to get one", async () => {
    m.cusos = [];

    await handleCusoInboundEmail(receive(email("e1")), CONFIG);

    expect(labels()).toEqual([["no-cuso"]]);
    expect(m.sendFixedReply).toHaveBeenCalledWith(
      { kind: "no_cuso" },
      expect.anything(),
    );
  });

  it("drops an email with no new text", async () => {
    await handleCusoInboundEmail(
      receive(email("e1", { text: "On Mon, Bob wrote:\n> old" })),
      CONFIG,
    );

    expect(labels()).toEqual([["dropped-empty"]]);
  });

  it("logs a refusal Resend will not send and answers done", async () => {
    expectCoreLog("warn", "Resend refused a fixed reply to an email to Cuso");
    m.user = null;
    m.sendFixedReply.mockRejectedValue(
      Object.assign(new Error("Invalid"), { statusCode: 422 }),
    );

    await expect(
      handleCusoInboundEmail(receive(email("e1")), CONFIG),
    ).resolves.toBe("done");
  });
});

describe("the business choice", () => {
  beforeEach(() => {
    m.cusos = [
      cuso(BOT_A, "Acme", new Date("2026-11-01T00:00:00Z")),
      cuso(BOT_B, "Harbor", new Date("2026-12-01T00:00:00Z")),
    ];
  });

  it("holds a new thread's first email and asks which business", async () => {
    await handleCusoInboundEmail(receive(email("e1")), CONFIG);

    expect(m.threads[0]).toMatchObject({
      state: "NEEDS_CHOICE",
      sokoBotId: null,
    });
    expect(labels()).toEqual([["needs-choice"]]);
    expect(m.claimChoiceQuestion).toHaveBeenCalledWith("thread-1", "e1");
    expect(m.sendFixedReply).toHaveBeenCalledWith(
      { kind: "choose_business", userId: USER_ID },
      expect.objectContaining({ emailId: "e1" }),
    );
    expect(m.post).not.toHaveBeenCalled();
  });

  it("routes the thread on an answer and posts what it held, never the answer", async () => {
    thread({ state: "NEEDS_CHOICE", sokoBotId: null });
    receive(email("e1"));
    receive(email("question", { direction: "outbound" }));
    receive(email("e2", { text: "And the newsletter?" }));
    m.posted.add("email:e2");
    const answer = receive(email("e3", { text: "2" }));

    await handleCusoInboundEmail(answer, CONFIG);

    expect(m.threads[0]).toMatchObject({
      state: "ROUTED",
      sokoBotId: BOT_B,
      choiceEmailId: "e3",
    });
    expect(m.unlabelThread).toHaveBeenCalledWith(
      CUSO_INBOX_ID,
      RESEND_THREAD_ID,
      "needs-choice",
    );
    expect(m.post.mock.calls.map(([, value]) => value.id)).toEqual(["e1"]);
    expect(m.sendFixedReply).not.toHaveBeenCalled();
    expect(m.listThreadEmails).toHaveBeenCalledOnce();
  });

  it("holds a retry of the thread's first email that names a business", async () => {
    thread({ state: "NEEDS_CHOICE", sokoBotId: null });

    await handleCusoInboundEmail(
      receive(email("e1", { text: "Acme" })),
      CONFIG,
    );

    expect(m.threads[0]).toMatchObject({
      state: "NEEDS_CHOICE",
      choiceEmailId: null,
    });
    expect(labels()).toEqual([["needs-choice"]]);
    expect(m.sendFixedReply).toHaveBeenCalledWith(
      { kind: "choose_business", userId: USER_ID },
      expect.objectContaining({ emailId: "e1" }),
    );
  });

  it("never posts again an email an earlier Cuso of the thread answered", async () => {
    // Routed again after its Cuso left: e1 was posted to that Cuso's room.
    thread({ state: "NEEDS_CHOICE", sokoBotId: null });
    receive(email("e1"));
    m.posted.add("email:e1");
    receive(email("question", { direction: "outbound" }));
    receive(email("e2", { text: "One more thing" }));
    const answer = receive(email("e3", { text: "2" }));

    await handleCusoInboundEmail(answer, CONFIG);

    expect(m.post.mock.calls.map(([, value]) => value.id)).toEqual(["e2"]);
  });

  it("runs the same list again on a retry of the answer", async () => {
    thread({ state: "ROUTED", sokoBotId: BOT_B, choiceEmailId: "e3" });
    receive(email("e1"));
    const answer = receive(email("e3", { text: "2" }));

    await handleCusoInboundEmail(answer, CONFIG);

    expect(m.post.mock.calls.map(([, value]) => value.id)).toEqual(["e1"]);
    expect(m.unlabelThread).toHaveBeenCalledWith(
      CUSO_INBOX_ID,
      RESEND_THREAD_ID,
      "needs-choice",
    );
  });

  it("skips a held email that no longer passes its checks", async () => {
    thread({ state: "NEEDS_CHOICE", sokoBotId: null });
    receive(email("e1", { headers: { Precedence: "bulk" } }));
    receive(email("question", { direction: "outbound" }));
    const answer = receive(email("e2", { text: "Acme" }));

    await handleCusoInboundEmail(answer, CONFIG);

    expect(m.post).not.toHaveBeenCalled();
    expect(m.labelThread).not.toHaveBeenCalled();
  });

  it("holds an unclear answer and asks again", async () => {
    thread({ state: "NEEDS_CHOICE", sokoBotId: null });

    await handleCusoInboundEmail(
      receive(email("e2", { text: "the bike one" })),
      CONFIG,
    );

    expect(m.threads[0]?.state).toBe("NEEDS_CHOICE");
    expect(m.labelThread).not.toHaveBeenCalled();
    expect(m.sendFixedReply).toHaveBeenCalledWith(
      { kind: "choose_business", userId: USER_ID },
      expect.objectContaining({ emailId: "e2" }),
    );
  });

  it("stops asking once the thread asked three times", async () => {
    thread({ state: "NEEDS_CHOICE", sokoBotId: null });
    m.claimChoiceQuestion.mockResolvedValue(false);

    await handleCusoInboundEmail(
      receive(email("e2", { text: "the bike one" })),
      CONFIG,
    );

    expect(m.sendFixedReply).not.toHaveBeenCalled();
  });

  it("posts a held email itself when an answer routed the thread meanwhile", async () => {
    const row = thread({ state: "NEEDS_CHOICE", sokoBotId: null });
    m.claimChoiceQuestion.mockImplementation(async () => {
      Object.assign(row, { state: "ROUTED", sokoBotId: BOT_A });
      return true;
    });

    await handleCusoInboundEmail(
      receive(email("e2", { text: "Here is more" })),
      CONFIG,
    );

    expect(m.post).toHaveBeenCalledWith("thread-existing", expect.anything());
  });

  it("asks for a retry when the question cannot be sent", async () => {
    expectCoreLog("warn", "Could not handle an email to Cuso yet");
    m.sendFixedReply.mockRejectedValue(
      Object.assign(new Error("Busy"), { statusCode: 429 }),
    );

    await expect(
      handleCusoInboundEmail(receive(email("e1")), CONFIG),
    ).resolves.toBe("retry");
  });
});

describe("failures", () => {
  it("retries while Resend has no raw MIME yet", async () => {
    expectCoreLog("warn", "Could not handle an email to Cuso yet");

    await expect(
      handleCusoInboundEmail(
        receive(email("e1", { rawDownloadUrl: null })),
        CONFIG,
      ),
    ).resolves.toBe("retry");
    expect(m.labelThread).not.toHaveBeenCalled();
  });

  it("treats missing raw MIME on the last attempt as unverified mail", async () => {
    const event = receive(email("e1", { rawDownloadUrl: null }));

    await expect(
      handleCusoInboundEmail({ ...event, lastAttempt: true }, CONFIG),
    ).resolves.toBe("done");
    expect(labels()).toEqual([["dkim-fail"]]);
  });

  it("retries when posting to the room fails", async () => {
    expectCoreLog("warn", "Could not handle an email to Cuso yet");
    m.post.mockRejectedValue(new Error("Room write failed"));

    await expect(
      handleCusoInboundEmail(receive(email("e1")), CONFIG),
    ).resolves.toBe("retry");
  });

  it("retries when Redis cannot count", async () => {
    expectCoreLog("warn", "Could not handle an email to Cuso yet");
    m.inboundRateLimitScope.mockRejectedValue(
      new CusoEmailRetryLater("Redis did not answer"),
    );

    await expect(
      handleCusoInboundEmail(receive(email("e1")), CONFIG),
    ).resolves.toBe("retry");
  });

  it("is done with an email Resend no longer has", async () => {
    expectCoreLog("warn", "An email to Cuso is no longer in Resend");

    await expect(
      handleCusoInboundEmail(
        {
          inboxId: CUSO_INBOX_ID,
          threadId: RESEND_THREAD_ID,
          emailId: "missing",
          lastAttempt: false,
        },
        CONFIG,
      ),
    ).resolves.toBe("done");
  });

  it("gives up on a failure a retry cannot fix, and labels it", async () => {
    expectCoreLog("error", "Gave up on an email to Cuso");
    m.listCusosForUser.mockRejectedValue(new TypeError("x is undefined"));

    await expect(
      handleCusoInboundEmail(receive(email("e1")), CONFIG),
    ).resolves.toBe("gave_up");
    expect(labels()).toEqual([["gave-up"]]);
  });

  it("gives up when the last attempt fails too", async () => {
    expectCoreLog("error", "Gave up on an email to Cuso");
    m.post.mockRejectedValue(new Error("Room write failed"));
    const event = receive(email("e1"));

    await expect(
      handleCusoInboundEmail({ ...event, lastAttempt: true }, CONFIG),
    ).resolves.toBe("gave_up");
  });
});
