import { beforeEach, describe, expect, it, vi } from "vitest";

import { CusoEmailRetryLater } from "@/lib/cuso-email/failure";
import {
  MAILBOX_INBOUND_CAPS,
  MAILBOX_SENDER_LIMITS,
} from "@/lib/mailbox/limits";
import {
  dispatchMailboxInboundEmail,
  type MailboxInboundEvent,
  recordMailboxSentEmail,
  resetMailboxRouteCache,
} from "./mailbox-inbound.service";

const mocks = vi.hoisted(() => ({
  mailboxFindUnique: vi.fn(),
  lockUpdateMany: vi.fn(),
  createMany: vi.fn(),
  upgradeMany: vi.fn(),
  knownEmail: vi.fn(),
  knownThread: vi.fn(),
  getReceivedEmail: vi.fn(),
  downloadRaw: vi.fn(),
  dkim: vi.fn(),
  claimDelivery: vi.fn(),
  finishDelivery: vi.fn(),
  releaseDelivery: vi.fn(),
  invalidate: vi.fn(),
  alert: vi.fn(),
  counts: new Map<string, Set<string>>(),
  redisDown: false,
  windowCount: 0,
  windowLimit: 3,
  warnings: [] as unknown[],
  logged: [] as unknown[],
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    mailbox: { findUnique: mocks.mailboxFindUnique },
    mailboxEmail: { findFirst: mocks.knownEmail },
    mailboxThread: { findUnique: mocks.knownThread },
    $transaction: async (run: (tx: unknown) => unknown) =>
      run({
        $executeRaw: async () => 0,
        mailbox: {
          updateMany: mocks.lockUpdateMany,
          findFirst: mocks.mailboxFindUnique,
        },
        mailboxEmail: {
          createMany: mocks.createMany,
          updateMany: mocks.upgradeMany,
        },
      }),
  },
}));
vi.mock("resend", async () =>
  (await import("@/test-fixtures/mailbox-resend")).fakeResendSdk({
    getReceivedEmail: mocks.getReceivedEmail,
  }),
);
vi.mock("@sokosumi/net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/net")>()),
  ...(await import("@/test-fixtures/mailbox-resend")).fakeResendDownloads({
    raw: mocks.downloadRaw,
  }),
}));
vi.mock("@/lib/cuso-email/dkim", () => ({ verifyAlignedDkim: mocks.dkim }));
vi.mock("@/lib/cuso-email/redis", () => ({
  claimDelivery: mocks.claimDelivery,
  finishDelivery: mocks.finishDelivery,
  releaseDelivery: mocks.releaseDelivery,
  // Each stored `once` stands for one Redis key; over `cap` nothing is stored.
  countOnce: async ({
    key,
    once,
    cap,
  }: {
    key: string;
    once: string;
    cap?: number;
  }) => {
    if (mocks.redisDown) throw new CusoEmailRetryLater("Redis is down");
    const seen = mocks.counts.get(key) ?? new Set<string>();
    if (cap !== undefined && !seen.has(once) && seen.size >= cap)
      return cap + 1;
    seen.add(once);
    mocks.counts.set(key, seen);
    return seen.size;
  },
}));
vi.mock("@/lib/redis-rate-limit", () => ({
  incrementRedisRateLimit: async () => {
    if (mocks.redisDown) return undefined;
    mocks.windowCount += 1;
    // resend-window.ts compares the count with 3 a second; this stands for one second's count.
    return mocks.windowCount <= mocks.windowLimit ? 1 : 99;
  },
}));
vi.mock("@/lib/mailbox/cache", () => ({
  invalidateMailboxThreadCaches: mocks.invalidate,
}));
// Who hears is tested in `mailbox-thread.postgres.test.ts`.
vi.mock("./mailbox-notification.service", () => ({
  notifyMailboxNewMail: mocks.alert,
}));
vi.mock("@/lib/evlog", () => ({
  runAsBackgroundWork: (work: () => Promise<unknown>) => work(),
  recordCoreWarning: (...args: unknown[]) => mocks.warnings.push(args),
  tryUseLogger: () => ({ set: (fields: unknown) => mocks.logged.push(fields) }),
}));

const MAILBOX_ID = "0193a5b0-0000-7000-8000-0000000000a1";
const CANARY_SUBJECT = "canary-subject-5e1d";
const CANARY_ADDRESS = "canary-sender-77@customer.test";

function event(
  overrides: Partial<MailboxInboundEvent> = {},
): MailboxInboundEvent {
  return {
    inboxId: "inbox-a",
    threadId: "thread-1",
    emailId: `email-${Math.random()}`,
    from: `Ann <${CANARY_ADDRESS}>`,
    folder: "inbox",
    svixId: `msg_${Math.random()}`,
    createdAt: new Date("2026-12-20T10:00:00Z"),
    ...overrides,
  };
}

function receivedEmail(from = `Ann <${CANARY_ADDRESS}>`) {
  return {
    id: "email",
    from,
    subject: CANARY_SUBJECT,
    headers: {},
    text: "secret body",
    html: "",
    rawDownloadUrl: "https://resend.test/raw?sig=canary-url-31",
    authentication: null,
    attachmentCount: 0,
  };
}

function writtenCheck() {
  return mocks.createMany.mock.calls.at(-1)?.[0].data[0].senderCheck;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetMailboxRouteCache();
  mocks.counts.clear();
  mocks.redisDown = false;
  mocks.windowCount = 0;
  mocks.windowLimit = 100;
  mocks.warnings = [];
  mocks.mailboxFindUnique.mockResolvedValue({
    id: MAILBOX_ID,
    address: "sales@cmo.test",
    state: "ACTIVE",
    workspaceId: "ws",
  });
  mocks.knownEmail.mockResolvedValue(null);
  mocks.knownThread.mockResolvedValue(null);
  mocks.claimDelivery.mockResolvedValue("claimed");
  mocks.finishDelivery.mockResolvedValue(undefined);
  mocks.releaseDelivery.mockResolvedValue(undefined);
  mocks.invalidate.mockResolvedValue(undefined);
  mocks.lockUpdateMany.mockResolvedValue({ count: 1 });
  mocks.createMany.mockResolvedValue({ count: 1 });
  mocks.upgradeMany.mockResolvedValue({ count: 0 });
  mocks.getReceivedEmail.mockResolvedValue(receivedEmail());
  mocks.downloadRaw.mockResolvedValue(Buffer.from("raw"));
  mocks.dkim.mockResolvedValue({
    verdict: "PASS",
    from: CANARY_ADDRESS,
    signingDomains: ["customer.test"],
  });
});

describe("Mailbox webhook routing", () => {
  it("drops an inbox no Mailbox owns", async () => {
    mocks.mailboxFindUnique.mockResolvedValue(null);
    expect(await dispatchMailboxInboundEmail(event())).toBe("not_mailbox");
    expect(mocks.getReceivedEmail).not.toHaveBeenCalled();
  });

  it.each([
    ["closed", { state: "CLOSED", workspaceId: "ws" }],
    ["its Workspace deleted", { state: "ACTIVE", workspaceId: null }],
  ])("records nothing for a Mailbox %s", async (_case, row) => {
    mocks.mailboxFindUnique.mockResolvedValue({
      id: MAILBOX_ID,
      address: "a@b.c",
      ...row,
    });
    expect(await dispatchMailboxInboundEmail(event())).toBe("closed");
    expect(mocks.createMany).not.toHaveBeenCalled();
  });

  it("writes nothing when the Workspace is deleted mid-delivery", async () => {
    mocks.lockUpdateMany.mockResolvedValue({ count: 0 });
    expect(await dispatchMailboxInboundEmail(event())).toBe("closed");
    expect(mocks.createMany).not.toHaveBeenCalled();
  });

  it("skips a delivery Redis says is done", async () => {
    mocks.claimDelivery.mockResolvedValue("done");
    expect(await dispatchMailboxInboundEmail(event())).toBe("duplicate");
    expect(mocks.getReceivedEmail).not.toHaveBeenCalled();
  });

  it("throws only for Postgres, so the route answers 503", async () => {
    mocks.mailboxFindUnique.mockRejectedValue(new Error("connection refused"));
    await expect(dispatchMailboxInboundEmail(event())).rejects.toThrow();
  });

  it.each([
    ["claim", () => mocks.claimDelivery.mockRejectedValue(new Error("down"))],
    ["finish", () => mocks.finishDelivery.mockRejectedValue(new Error("down"))],
    [
      "invalidation",
      () => mocks.invalidate.mockRejectedValue(new Error("down")),
    ],
  ])("still records when the Redis %s fails", async (_step, arrange) => {
    arrange();
    expect(await dispatchMailboxInboundEmail(event())).toBe("recorded");
    expect(writtenCheck()).toBe("verified");
  });

  it("leaves a retry to Resend while another attempt of the delivery runs", async () => {
    mocks.claimDelivery.mockResolvedValue("running");
    expect(await dispatchMailboxInboundEmail(event())).toBe("running");
    expect(mocks.getReceivedEmail).not.toHaveBeenCalled();
    expect(mocks.createMany).not.toHaveBeenCalled();
  });

  it("releases its claim when Postgres fails, so the retry runs", async () => {
    mocks.lockUpdateMany.mockRejectedValue(new Error("connection refused"));
    const failing = event();
    await expect(dispatchMailboxInboundEmail(failing)).rejects.toThrow();
    expect(mocks.releaseDelivery).toHaveBeenCalledWith(failing.svixId);
    expect(mocks.finishDelivery).not.toHaveBeenCalled();
  });
});

describe("an email sent from a Mailbox's inbox", () => {
  const sent = {
    inboxId: "inbox-a",
    threadId: "thread-1",
    emailId: "sent-1",
    createdAt: new Date("2026-12-20T10:00:00Z"),
  };

  it("is recorded without spending the inbound cap or a Resend call", async () => {
    mocks.redisDown = true;
    mocks.windowLimit = 0;
    expect(await recordMailboxSentEmail(sent)).toBe("recorded");
    expect(mocks.counts.size).toBe(0);
    expect(mocks.windowCount).toBe(0);
    expect(mocks.getReceivedEmail).not.toHaveBeenCalled();
    expect(mocks.invalidate).toHaveBeenCalledExactlyOnceWith(
      MAILBOX_ID,
      "thread-1",
    );
  });

  it("is recorded although the caches cannot be cleared", async () => {
    mocks.invalidate.mockRejectedValue(new Error("down"));
    expect(await recordMailboxSentEmail(sent)).toBe("recorded");
  });

  it("is dropped when no live Mailbox owns the inbox", async () => {
    mocks.lockUpdateMany.mockResolvedValue({ count: 0 });
    expect(await recordMailboxSentEmail(sent)).toBe("not_mailbox");
    expect(mocks.createMany).not.toHaveBeenCalled();
    expect(mocks.invalidate).not.toHaveBeenCalled();
  });
});

describe("alerts about new mail", () => {
  it("asks for them once the email is recorded, also when Resend could not be read", async () => {
    await dispatchMailboxInboundEmail(event({ emailId: "email-1" }));
    expect(mocks.alert).toHaveBeenCalledExactlyOnceWith(
      { mailboxId: MAILBOX_ID, threadId: "thread-1" },
      "email-1",
    );
    mocks.getReceivedEmail.mockRejectedValue(
      Object.assign(new Error("x"), { statusCode: 500 }),
    );
    await dispatchMailboxInboundEmail(event());
    expect(mocks.alert).toHaveBeenCalledTimes(2);
  });

  it.each<[string, () => Partial<MailboxInboundEvent>]>([
    [
      "over the Mailbox cap",
      () => {
        mocks.knownThread.mockResolvedValue({ id: "row" });
        mocks.counts.set(
          `mailbox-inbound:mailbox:${MAILBOX_ID}`,
          new Set(
            Array.from({ length: MAILBOX_INBOUND_CAPS.mailbox }, (_, i) =>
              String(i),
            ),
          ),
        );
        return {};
      },
    ],
    [
      "over a sender limit",
      () => {
        mocks.counts.set(
          `mailbox-inbound:${MAILBOX_ID}:sender:${CANARY_ADDRESS}`,
          new Set(
            Array.from({ length: MAILBOX_SENDER_LIMITS.sender }, (_, i) =>
              String(i),
            ),
          ),
        );
        return {};
      },
    ],
    [
      "over a sender limit known only from the email",
      () => {
        mocks.counts.set(
          `mailbox-inbound:${MAILBOX_ID}:sender:${CANARY_ADDRESS}`,
          new Set(
            Array.from({ length: MAILBOX_SENDER_LIMITS.sender }, (_, i) =>
              String(i),
            ),
          ),
        );
        return { from: null };
      },
    ],
    [
      "with Redis down",
      () => {
        mocks.redisDown = true;
        return {};
      },
    ],
    [
      "that is automatic",
      () => {
        mocks.getReceivedEmail.mockResolvedValue({
          ...receivedEmail(),
          headers: { "Auto-Submitted": "auto-replied" },
        });
        return {};
      },
    ],
  ])("asks for none about mail %s", async (_case, arrange) => {
    expect(await dispatchMailboxInboundEmail(event(arrange()))).toBe(
      "recorded",
    );
    expect(mocks.alert).not.toHaveBeenCalled();
  });

  it("asks for none about mail we sent", async () => {
    await recordMailboxSentEmail({
      inboxId: "inbox-a",
      threadId: "thread-1",
      emailId: "sent-1",
      createdAt: new Date("2026-12-20T10:00:00Z"),
    });
    expect(mocks.alert).not.toHaveBeenCalled();
  });
});

describe("Mailbox sender check", () => {
  it("verifies aligned DKIM that signed exactly the From address", async () => {
    await dispatchMailboxInboundEmail(event());
    expect(writtenCheck()).toBe("verified");
    expect(mocks.createMany.mock.calls[0]?.[0]).toMatchObject({
      skipDuplicates: true,
    });
  });

  it("marks a DKIM From that differs from the shown From as mismatch", async () => {
    mocks.dkim.mockResolvedValue({
      verdict: "PASS",
      from: "boss@customer.test",
      signingDomains: ["customer.test"],
    });
    await dispatchMailboxInboundEmail(event());
    expect(writtenCheck()).toBe("mismatch");
  });

  it("marks failed DKIM unverified", async () => {
    mocks.dkim.mockResolvedValue({
      verdict: "FAIL",
      from: CANARY_ADDRESS,
      signingDomains: [],
    });
    await dispatchMailboxInboundEmail(event());
    expect(writtenCheck()).toBe("unverified");
  });

  it.each([
    ["auto_reply", { "Auto-Submitted": "auto-replied" }],
    ["bulk", { "List-Unsubscribe": "<mailto:u@x.test>" }],
  ])("records the %s loop guard", async (guard, headers) => {
    mocks.getReceivedEmail.mockResolvedValue({ ...receivedEmail(), headers });
    await dispatchMailboxInboundEmail(event());
    expect(mocks.createMany.mock.calls[0]?.[0].data[0].guard).toBe(guard);
  });

  it("records mail from the Mailbox itself as own_address", async () => {
    mocks.getReceivedEmail.mockResolvedValue(receivedEmail("sales@cmo.test"));
    await dispatchMailboxInboundEmail(event({ from: "sales@cmo.test" }));
    expect(mocks.createMany.mock.calls[0]?.[0].data[0].guard).toBe(
      "own_address",
    );
  });

  it("upgrades an unchecked row and never downgrades a checked one", async () => {
    await dispatchMailboxInboundEmail(event());
    expect(mocks.upgradeMany.mock.calls[0]?.[0].where).toMatchObject({
      senderCheck: "unchecked",
    });
    mocks.upgradeMany.mockClear();
    mocks.getReceivedEmail.mockRejectedValue(
      Object.assign(new Error("x"), { statusCode: 500 }),
    );
    await dispatchMailboxInboundEmail(event());
    expect(writtenCheck()).toBe("unchecked");
    expect(mocks.upgradeMany).not.toHaveBeenCalled();
  });
});

describe("Mailbox limits and the Resend budget", () => {
  it.each([
    ["a thread with an email", "recorded", () => mocks.knownEmail],
    ["a thread with a decision", "recorded", () => mocks.knownThread],
    ["a thread Core does not know", "capped", null],
  ])(
    "over the per-Mailbox cap calls nothing: %s is %s",
    async (_thread, outcome, known) => {
      for (let i = 0; i < MAILBOX_INBOUND_CAPS.mailbox; i += 1)
        await dispatchMailboxInboundEmail(event({ from: `s${i}@x${i}.test` }));
      vi.clearAllMocks();
      known?.().mockResolvedValue({ id: "known" });
      expect(await dispatchMailboxInboundEmail(event())).toBe(outcome);
      expect(mocks.createMany).toHaveBeenCalledTimes(known ? 1 : 0);
      if (known) expect(writtenCheck()).toBe("unchecked");
      expect(mocks.claimDelivery).not.toHaveBeenCalled();
      expect(mocks.getReceivedEmail).not.toHaveBeenCalled();
    },
  );

  it("stores no key per event over the caps, however many arrive", async () => {
    const over = 25;
    for (let i = 0; i < MAILBOX_INBOUND_CAPS.mailbox + over; i += 1)
      await dispatchMailboxInboundEmail(event({ from: `s${i}@x${i}.test` }));
    expect(
      mocks.counts.get(`mailbox-inbound:mailbox:${MAILBOX_ID}`)?.size,
    ).toBe(MAILBOX_INBOUND_CAPS.mailbox);
    // Capped events claim no delivery, so no 48-hour marker either.
    expect(mocks.claimDelivery).toHaveBeenCalledTimes(
      MAILBOX_INBOUND_CAPS.mailbox,
    );
    expect(mocks.finishDelivery).toHaveBeenCalledTimes(
      MAILBOX_INBOUND_CAPS.mailbox,
    );
  });

  it("stores no key per event over a sender limit", async () => {
    for (let i = 0; i < MAILBOX_SENDER_LIMITS.sender + 10; i += 1)
      await dispatchMailboxInboundEmail(event());
    expect(
      mocks.counts.get(`mailbox-inbound:${MAILBOX_ID}:sender:${CANARY_ADDRESS}`)
        ?.size,
    ).toBe(MAILBOX_SENDER_LIMITS.sender);
  });

  it("records any email unchecked, without a Resend call, when Redis is down", async () => {
    mocks.redisDown = true;
    expect(await dispatchMailboxInboundEmail(event())).toBe("recorded");
    expect(mocks.createMany).toHaveBeenCalledTimes(1);
    expect(writtenCheck()).toBe("unchecked");
    expect(mocks.getReceivedEmail).not.toHaveBeenCalled();
  });

  it("over a sender limit with from in the event: unchecked, zero Resend calls", async () => {
    for (let i = 0; i < MAILBOX_SENDER_LIMITS.sender; i += 1)
      await dispatchMailboxInboundEmail(event());
    vi.clearAllMocks();
    await dispatchMailboxInboundEmail(
      event({ from: `"Someone Else" <${CANARY_ADDRESS.toUpperCase()}>` }),
    );
    expect(writtenCheck()).toBe("unchecked");
    expect(mocks.getReceivedEmail).not.toHaveBeenCalled();
  });

  it("over a sender limit without from in the event: one Resend call, then unchecked", async () => {
    for (let i = 0; i < MAILBOX_SENDER_LIMITS.sender; i += 1)
      await dispatchMailboxInboundEmail(event());
    vi.clearAllMocks();
    await dispatchMailboxInboundEmail(event({ from: null }));
    expect(mocks.getReceivedEmail).toHaveBeenCalledTimes(1);
    expect(mocks.downloadRaw).not.toHaveBeenCalled();
    expect(writtenCheck()).toBe("unchecked");
  });

  it.each([
    ["malformed", "not an address"],
    ["multi-address", "a@x.test, b@y.test"],
    ["extra unquoted address", "a@x.test <b@y.test>"],
    ["path after the domain", "alice@customer.test/other"],
  ])(
    "counts a %s From in invalid-sender and never verifies it",
    async (_case, from) => {
      mocks.getReceivedEmail.mockResolvedValue(receivedEmail(from));
      await dispatchMailboxInboundEmail(event({ from }));
      expect(
        mocks.counts.has(`mailbox-inbound:${MAILBOX_ID}:invalid-sender`),
      ).toBe(true);
      expect(writtenCheck()).not.toBe("verified");
    },
  );

  it("puts display-name variants of one address in one bucket", async () => {
    await dispatchMailboxInboundEmail(
      event({ from: `Ann <${CANARY_ADDRESS}>` }),
    );
    await dispatchMailboxInboundEmail(
      event({ from: `"ANN B." <${CANARY_ADDRESS.toUpperCase()}>` }),
    );
    expect(
      mocks.counts.get(`mailbox-inbound:${MAILBOX_ID}:sender:${CANARY_ADDRESS}`)
        ?.size,
    ).toBe(2);
  });

  it("records unchecked when the Mailbox Resend window is full", async () => {
    mocks.windowLimit = 0;
    expect(await dispatchMailboxInboundEmail(event())).toBe("recorded");
    expect(writtenCheck()).toBe("unchecked");
    expect(mocks.getReceivedEmail).not.toHaveBeenCalled();
  });

  it("records unchecked when Resend answers 429", async () => {
    mocks.getReceivedEmail.mockRejectedValue(
      Object.assign(new Error("Resend received email get failed"), {
        name: "rate_limit_exceeded",
        statusCode: 429,
      }),
    );
    expect(await dispatchMailboxInboundEmail(event())).toBe("recorded");
    expect(writtenCheck()).toBe("unchecked");
  });

  it("logs no mail content on failure paths", async () => {
    mocks.downloadRaw.mockRejectedValue(
      new Error(
        `download of https://resend.test/raw?sig=canary-url-31 for ${CANARY_ADDRESS} failed`,
      ),
    );
    await dispatchMailboxInboundEmail(event());
    const logged = JSON.stringify(mocks.warnings);
    expect(logged).not.toContain(CANARY_ADDRESS);
    expect(logged).not.toContain(CANARY_SUBJECT);
    expect(logged).not.toContain("canary-url-31");
    expect(writtenCheck()).toBe("unchecked");
  });
});
