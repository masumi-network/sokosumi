import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import { coreLogEvents, expectCoreLog } from "@/test/core-log";

import mountNewEmail from "../../../emails/post";
import mountForward from "../emails/[emailId]/forward/post";
import mountReplyTarget from "../emails/[emailId]/reply-target/get";
import mountReply from "./post";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

type Row = Record<string, unknown> & { id: string; resendEmailId: string };

const mocks = vi.hoisted(() => ({
  redis: new Map<string, string>(),
  redisStatus: "ready",
  queryRaw: vi.fn(),
  emails: new Map<string, Row>(),
  createMany: vi.fn(),
  getInboxThreadMessage: vi.fn(),
  getMailboxReceivedEmail: vi.fn(),
  downloadRaw: vi.fn(),
  replyFromMailbox: vi.fn(),
  forward: vi.fn(),
  createDraft: vi.fn(),
  sendDraft: vi.fn(),
  getDraft: vi.fn(),
  deleteDraft: vi.fn(),
  composeEnabled: true,
  takeSlot: vi.fn(),
  findSession: vi.fn(),
  resolveMx: vi.fn(),
  resolveAddress: vi.fn(),
}));

vi.mock("node:dns/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:dns/promises")>()),
  Resolver: class {
    resolveMx = mocks.resolveMx;
    resolve4 = mocks.resolveAddress;
    resolve6 = mocks.resolveAddress;
  },
}));
vi.mock("@/config/env", () => ({
  getEnv: () => ({
    MAILBOX_DOMAIN: "cmo.test",
    MAILBOX_COMPOSE_ENABLED: mocks.composeEnabled,
    CUSO_EMAIL_FROM: "cuso@cmo.test",
  }),
}));
vi.mock("@/lib/db/prisma", () => {
  const fits = (row: Row, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, want]) => {
      const value = row[key] ?? null;
      if (typeof want !== "object" || want === null) return value === want;
      if ("startsWith" in want)
        return String(value).startsWith(String(want.startsWith));
      if ("in" in want) return (want.in as unknown[]).includes(value);
      if ("gt" in want) return Number(value) > Number(want.gt);
      return value !== null;
    });
  const find = (where: Record<string, unknown>) =>
    [...mocks.emails.values()].filter((row) => fits(row, where));
  type Where = { where: Record<string, unknown> };
  /** The `mailbox_email` table in memory; `mailbox-reply.postgres.test.ts` uses the real one. */
  const mailboxEmail = {
    findUnique: async ({ where }: Where) => find(where)[0] ?? null,
    findMany: async ({ where }: Where) =>
      find(where).toSorted(
        (a, b) => Number(b.receivedAt) - Number(a.receivedAt),
      ),
    findFirst: async ({ where }: Where) => find(where)[0] ?? null,
    create: async ({ data }: { data: Row }) => {
      mocks.emails.set(data.id, data);
      return data;
    },
    createMany: async (input: { data: Row[] }) => {
      await mocks.createMany(input);
      for (const row of input.data)
        mocks.emails.set(row.resendEmailId, { ...row, id: row.resendEmailId });
    },
    updateMany: async ({ where, data }: Where & { data: Partial<Row> }) => {
      for (const row of find(where)) Object.assign(row, data);
    },
    deleteMany: async ({ where }: Where) => {
      for (const row of find(where)) mocks.emails.delete(row.id);
    },
  };
  const db = {
    $queryRaw: mocks.queryRaw,
    $executeRaw: async () => 1,
    session: { findFirst: mocks.findSession },
    mailboxEmail,
    // The rows per recipient are under test in `mailbox-delivery.postgres.test.ts`.
    mailboxEmailRecipient: { findMany: async () => [] },
    // Saved drafts are under test in `mailbox-saved-draft.postgres.test.ts`.
    mailboxSavedDraft: {
      findFirst: async () => null,
      findMany: async () => [],
    },
  };
  return {
    default: {
      ...db,
      $transaction: (run: ((tx: typeof db) => unknown) | Promise<unknown>[]) =>
        Array.isArray(run) ? Promise.all(run) : run(db),
    },
  };
});
vi.mock("resend", async () =>
  (await import("@/test-fixtures/mailbox-resend")).fakeResendSdk({
    getInboxThreadMessage: mocks.getInboxThreadMessage,
    getReceivedEmail: mocks.getMailboxReceivedEmail,
    reply: mocks.replyFromMailbox,
    forward: mocks.forward,
    createDraft: mocks.createDraft,
    sendDraft: mocks.sendDraft,
    getDraft: mocks.getDraft,
    deleteDraft: mocks.deleteDraft,
  }),
);
vi.mock("@sokosumi/net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/net")>()),
  ...(await import("@/test-fixtures/mailbox-resend")).fakeResendDownloads({
    raw: mocks.downloadRaw,
  }),
}));
vi.mock("@/lib/mailbox/resend-window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mailbox/resend-window")>()),
  takeMailboxResendSlot: mocks.takeSlot,
}));
/** One Redis in memory; its scripts run for real in `redis-scripts.test.ts`. */
vi.mock("@/lib/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/redis")>()),
  getRedisRateLimitClient: () => ({
    status: mocks.redisStatus,
    get: async (key: string) => mocks.redis.get(key) ?? null,
    set: async (key: string, value: string, ...options: unknown[]) => {
      if (options.includes("NX") && mocks.redis.has(key)) return null;
      mocks.redis.set(key, value);
      return "OK";
    },
    del: async (...keys: string[]) =>
      keys.filter((key) => mocks.redis.delete(key)).length,
    eval: async (_script: string, keys: number, ...args: unknown[]) => {
      const [first, second, , , cap, units] = args as string[];
      if (keys === 1) return Number(mocks.redis.delete(String(first)));
      if (units) {
        const more =
          Number(units) - Number(mocks.redis.get(String(second)) ?? 0);
        if (more <= 0) return 1;
        const used = Number(mocks.redis.get(String(first)) ?? 0) + more;
        if (used > Number(cap)) return 0;
        mocks.redis.set(String(first), String(used));
        mocks.redis.set(String(second), String(units));
        return 1;
      }
      const seen = mocks.redis.get(String(second));
      if (seen) return Number(seen);
      const used = Number(mocks.redis.get(String(first)) ?? 0);
      if (used >= Number(cap)) return Number(cap) + 1;
      mocks.redis.set(String(first), String(used + 1));
      mocks.redis.set(String(second), String(used + 1));
      return used + 1;
    },
  }),
}));

const USER_ID = "user-writer";
const WORKSPACE_ID = "0193a5b0-0000-7000-8000-000000000001";
const ORG_ID = "org-1";
const MAILBOX_ID = "0193a5b0-0000-7000-8000-0000000000a1";
const DRAFT_ID = "0193a5b0-0000-7000-8000-0000000000d1";
const THREAD = `/${MAILBOX_ID}/threads/thread-1`;
const TARGET = `${THREAD}/emails/email-1/reply-target`;
/** Text and addresses no log may hold (spec T16). */
const TEXT = "canary reply text";
const ANN = "canary-ann@customer.test";

const session: AuthenticationContext = {
  actor: "user",
  userId: USER_ID,
  organizationId: ORG_ID,
  role: "user",
  authenticationMethod: "session",
  sessionId: "session-1",
};

function createApp(authContext: AuthenticationContext = session) {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("requestId", "req_reply");
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    c.set("workspaceContext", {
      workspaceId: WORKSPACE_ID,
      userId: null,
      organizationId: ORG_ID,
    });
    return await next();
  });
  app.onError(errorHandler);
  mountReplyTarget(app);
  mountReply(app);
  mountForward(app);
  mountNewEmail(app);
  return app;
}

function callerRow(overrides: Record<string, unknown> = {}) {
  return {
    email: "writer@example.com",
    emailVerified: true,
    role: "member",
    id: MAILBOX_ID,
    address: "sales@cmo.test",
    displayName: "Sales",
    resendInboxId: "inbox-a",
    state: "ACTIVE",
    sharedWithEveryone: false,
    rosterAccess: "reply",
    ...overrides,
  };
}

/** The email being answered: its raw headers and what Resend shows of them. */
function inbound(
  headers: string[],
  {
    replyTo = [] as string[],
    direction = "inbound",
    extra = {},
    to = ["sales@cmo.test"],
    cc = [] as string[],
  } = {},
) {
  mocks.getInboxThreadMessage.mockResolvedValue({
    id: "email-1",
    direction,
    from: `Ann <${ANN}>`,
    reply_to: replyTo,
    to,
    cc,
  });
  mocks.getMailboxReceivedEmail.mockResolvedValue({
    id: "email-1",
    from: `Ann <${ANN}>`,
    subject: "Hello",
    headers: extra,
    rawDownloadUrl: "https://resend.test/raw?signature=canary-signature",
  });
  mocks.downloadRaw.mockResolvedValue(
    Buffer.from([...headers, "", "Hi"].join("\r\n")),
  );
}

function reply(
  body: Record<string, unknown> = {},
  { app = createApp(), path = THREAD } = {},
) {
  return app.request(`${path}/reply`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      inReplyToEmailId: "email-1",
      expectedRecipients: [ANN],
      text: TEXT,
      draftId: DRAFT_ID,
      ...body,
    }),
  });
}

const resendError = (statusCode: number | null) =>
  Object.assign(new Error("Resend inbox reply failed"), { statusCode });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.redis.clear();
  mocks.emails.clear();
  mocks.redisStatus = "ready";
  mocks.queryRaw.mockReset().mockResolvedValue([callerRow()]);
  mocks.createMany.mockResolvedValue({ count: 1 });
  mocks.takeSlot.mockReset().mockResolvedValue(true);
  mocks.findSession.mockReset().mockResolvedValue({ user: { banned: false } });
  mocks.replyFromMailbox.mockReset().mockResolvedValue({ id: "sent-1" });
  mocks.forward.mockReset().mockResolvedValue({ id: "sent-1" });
  mocks.resolveMx
    .mockReset()
    .mockResolvedValue([{ exchange: "mx.test", priority: 1 }]);
  mocks.resolveAddress.mockReset().mockResolvedValue([]);
  mocks.composeEnabled = true;
  mocks.createDraft.mockReset().mockResolvedValue({ id: "resend-draft-1" });
  mocks.sendDraft.mockReset().mockResolvedValue({ id: "sent-1" });
  mocks.getDraft.mockReset().mockResolvedValue({ email_id: null });
  mocks.deleteDraft.mockReset().mockResolvedValue({ deleted: true });
  inbound([`From: Ann <${ANN}>`]);
});

describe("reply from a Mailbox", () => {
  it("answers the email from the Mailbox's inbox and records who sent it", async () => {
    const response = await reply();
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({
      data: { emailId: "sent-1" },
    });
    expect(mocks.replyFromMailbox.mock.calls).toEqual([
      [
        {
          inboxId: "inbox-a",
          threadId: "thread-1",
          emailId: "email-1",
          text: TEXT,
          idempotencyKey: `mailbox-reply:${MAILBOX_ID}:${USER_ID}:${DRAFT_ID}`,
          signal: expect.any(AbortSignal),
        },
      ],
    ]);
    expect(mocks.createMany.mock.calls[0]?.[0].data).toEqual([
      expect.objectContaining({
        mailboxId: MAILBOX_ID,
        resendEmailId: "sent-1",
        resendThreadId: "thread-1",
        direction: "outbound",
        sentByUserId: USER_ID,
      }),
    ]);
    expect(JSON.stringify(coreLogEvents())).toContain('"actorUserId"');
    expect(JSON.stringify(coreLogEvents())).not.toContain("canary");
  });

  it("takes the ids of what the sender was shown", async () => {
    const shownIds = ["email-1", crypto.randomUUID()];
    expect((await reply({ shownIds })).status).toBe(201);
    expect((await reply({ shownIds: ["../x"] })).status).toBe(422);
  });

  it("names a field it does not know, so a newer Web can leave it out", async () => {
    const refused = await reply({ newerField: [] });
    expect(refused.status).toBe(422);
    // `sendMailboxReplyAction` in Web matches these words.
    expect((await refused.json()).message).toBe(
      'Unrecognized key: "newerField"',
    );
  });

  it("drops the thread's cached copies once the reply is out", async () => {
    mocks.redis.set(`mailbox-list:${MAILBOX_ID}:inbox`, "{}");
    mocks.redis.set(`mailbox-thread:v6:${MAILBOX_ID}:thread-1`, "{}");
    await reply();
    expect([...mocks.redis.keys()].join()).not.toMatch(
      /mailbox-(list|thread):/,
    );
  });

  it("lets anyone reply while the Mailbox is shared with everyone", async () => {
    mocks.queryRaw.mockResolvedValue([
      callerRow({
        email: "new@else.test",
        sharedWithEveryone: true,
        rosterAccess: null,
      }),
    ]);
    expect((await reply()).status).toBe(201);
  });

  it("refuses someone who only reads, on both routes", async () => {
    mocks.queryRaw.mockResolvedValue([callerRow({ rosterAccess: "read" })]);
    expect((await reply()).status).toBe(403);
    expect((await createApp().request(TARGET)).status).toBe(403);
    expect(mocks.getInboxThreadMessage).not.toHaveBeenCalled();
  });

  it.each<[string, AuthenticationContext]>([
    ["impersonated session", { ...session, impersonatedBy: "admin-1" }],
    ["API key", { ...session, authenticationMethod: "api_key" }],
    ["OAuth or MCP token", { ...session, authenticationMethod: "oauth" }],
    ["Coworker", { actor: "coworker", coworkerId: "cw", vendorId: "v" }],
    [
      "delegated Coworker",
      {
        actor: "coworker",
        coworkerId: "cw",
        vendorId: "v",
        context: { userId: USER_ID, organizationId: ORG_ID },
      },
    ],
    [
      "bot turn token",
      {
        actor: "sokoBot",
        scope: "personal",
        sokoBotId: "bot",
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        organizationId: ORG_ID,
      },
    ],
  ])("refuses a %s on both routes", async (_kind, auth) => {
    const app = createApp(auth);
    expect((await reply({}, { app })).status).toBe(404);
    expect((await app.request(TARGET)).status).toBe(404);
    expect(mocks.getInboxThreadMessage).not.toHaveBeenCalled();
  });

  it("answers 404 for an email this inbox's thread does not have", async () => {
    mocks.getInboxThreadMessage.mockRejectedValue(resendError(404));
    expect((await reply()).status).toBe(404);
    expect((await createApp().request(TARGET)).status).toBe(404);
    expect(mocks.getMailboxReceivedEmail).not.toHaveBeenCalled();
    expect(mocks.replyFromMailbox).not.toHaveBeenCalled();
  });

  it.each(["../emails", "a/b", "a?b"])(
    "refuses %s as an email id before asking Resend",
    async (inReplyToEmailId) => {
      expect((await reply({ inReplyToEmailId })).status).toBe(422);
      expect(mocks.getInboxThreadMessage).not.toHaveBeenCalled();
    },
  );

  it.each<[string, () => void]>([
    ["our own email", () => inbound([], { direction: "outbound" })],
    [
      "an automatic reply",
      () =>
        inbound([`From: Ann <${ANN}>`], {
          extra: { "Auto-Submitted": "auto-replied" },
        }),
    ],
    [
      "repeated Reply-To headers",
      () =>
        inbound([`From: ${ANN}`, "Reply-To: a@x.test", "Reply-To: b@x.test"], {
          replyTo: ["b@x.test"],
        }),
    ],
    [
      "a recipient on the Mailbox domain",
      () =>
        inbound([`From: ${ANN}`, "Reply-To: cuso@cmo.test"], {
          replyTo: ["cuso@cmo.test"],
        }),
    ],
  ])("refuses to answer %s", async (_case, arrange) => {
    arrange();
    const target = await (await createApp().request(TARGET)).json();
    expect(target.data.recipients).toEqual([]);
    expect((await reply()).status).toBe(422);
    expect(mocks.replyFromMailbox).not.toHaveBeenCalled();
  });

  it("names the real recipient behind a deceptive name, and sends to no other", async () => {
    inbound(
      [`From: Ann <${ANN}>`, `Reply-To: "${ANN}" <collector@evil.test>`],
      { replyTo: [`"${ANN}" <collector@evil.test>`] },
    );
    const target = await (await createApp().request(TARGET)).json();
    expect(target.data).toEqual({
      recipients: ["collector@evil.test"],
      from: ANN,
      replyAll: [],
      leftOff: [],
      draft: null,
    });

    const changed = await reply();
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({
      kind: "mailbox_recipients_changed",
      recipients: ["collector@evil.test"],
    });
    expect(
      (await reply({ expectedRecipients: ["collector@evil.test", ANN] }))
        .status,
    ).toBe(409);
    expect(mocks.replyFromMailbox).not.toHaveBeenCalled();

    // The person saw the new recipient and sends the same draft.
    expect(
      (await reply({ expectedRecipients: ["collector@evil.test"] })).status,
    ).toBe(201);
  });
});

describe("replying to everyone", () => {
  beforeEach(() =>
    inbound(
      [
        `From: Ann <${ANN}>`,
        "To: Sales <sales@cmo.test>, Bob <bob@x.test>",
        "Cc: cuso@cmo.test, cy@x.test",
      ],
      // Resend's `to` is who the email was delivered to, Bcc included.
      { to: ["sales@cmo.test", "hidden@x.test"], cc: ["wrong@x.test"] },
    ),
  );

  it("names who else is on the email and who is left off, and sends to who was seen", async () => {
    const target = await (await createApp().request(TARGET)).json();
    expect(target.data).toEqual({
      recipients: [ANN],
      from: ANN,
      replyAll: ["bob@x.test", "cy@x.test"],
      leftOff: ["cuso@cmo.test"],
      draft: null,
    });
    expect(
      (await reply({ cc: ["bob@x.test"], bcc: ["cy@x.test"] })).status,
    ).toBe(201);
    expect(mocks.replyFromMailbox.mock.calls[0]?.[0]).toMatchObject({
      cc: ["bob@x.test"],
      bcc: ["cy@x.test"],
    });
    expect(JSON.stringify(coreLogEvents())).not.toContain("x.test");
  });

  it("writes to more people only where new emails are on", async () => {
    mocks.composeEnabled = false;
    for (const copies of [{ cc: ["bob@x.test"] }, { bcc: ["bob@x.test"] }])
      expect((await reply(copies)).status).toBe(404);
    expect((await reply()).status).toBe(201);
  });

  it("takes at most 10 recipients", async () => {
    const many = Array.from({ length: 10 }, (_, index) => `b${index}@x.test`);
    expect((await reply({ cc: many })).status).toBe(422);
    expect((await reply({ cc: many.slice(1) })).status).toBe(201);
  });

  it("says so when Resend refuses one of the addresses, and frees the draft", async () => {
    mocks.replyFromMailbox.mockRejectedValueOnce(resendError(422));
    const refused = await reply({ cc: ["bob@x.test"] });
    expect(refused.status).toBe(422);
    expect((await refused.json()).kind).toBe("mailbox_recipient_invalid");
    expect((await reply()).status).toBe(201);
  });
});

describe("mail no person wrote, by the webhook's record", () => {
  const guard = () =>
    mocks.emails.set("row-1", {
      id: "row-1",
      mailboxId: MAILBOX_ID,
      resendEmailId: "email-1",
      guard: "auto_reply",
    });

  it("takes no reply, even once its target is cached", async () => {
    await createApp().request(TARGET);
    guard();
    const target = await (await createApp().request(TARGET)).json();
    expect(target.data.recipients).toEqual([]);
    const refused = await reply();
    expect(refused.status).toBe(422);
    expect((await refused.json()).kind).toBe("mailbox_email_takes_no_reply");
    expect(mocks.replyFromMailbox).not.toHaveBeenCalled();
  });

  it("takes no reply when the record comes just before the send", async () => {
    mocks.queryRaw
      .mockResolvedValueOnce([callerRow()])
      .mockResolvedValueOnce([callerRow()])
      .mockImplementationOnce(async () => {
        guard();
        return [callerRow()];
      });
    const refused = await reply();
    expect(refused.status).toBe(422);
    expect((await refused.json()).kind).toBe("mailbox_email_takes_no_reply");
    expect(mocks.replyFromMailbox).not.toHaveBeenCalled();
    expect([...mocks.emails.keys()]).toEqual(["row-1"]);
  });
});

describe("one reply per draft", () => {
  it("sends a repeated draft once", async () => {
    await reply();
    const again = await reply();
    expect(again.status).toBe(201);
    expect(await again.json()).toMatchObject({ data: { emailId: "sent-1" } });
    expect(mocks.replyFromMailbox).toHaveBeenCalledTimes(1);
  });

  it("refuses the draft with another text", async () => {
    await reply();
    const changed = await reply({ text: "Something else" });
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({
      kind: "mailbox_draft_changed",
    });
    expect(mocks.replyFromMailbox).toHaveBeenCalledTimes(1);
  });

  it("asks again under the same key when Resend's answer is unclear, and records the reply", async () => {
    mocks.replyFromMailbox.mockRejectedValueOnce(resendError(null));
    expect((await reply()).status).toBe(201);
    const keys = mocks.replyFromMailbox.mock.calls.map(
      ([call]) => call.idempotencyKey,
    );
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
    expect(mocks.emails.has("sent-1")).toBe(true);
  });

  describe("whose outcome stays unknown", () => {
    /** Resend answers nothing clear, and no slot is left to ask again. */
    async function sendUnclear(warnings = 1) {
      expectCoreLog("warn", "A Mailbox reply was not confirmed", warnings);
      await createApp().request(TARGET);
      mocks.takeSlot.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      mocks.replyFromMailbox.mockRejectedValueOnce(resendError(null));
      const failed = await reply();
      expect(failed.status).toBe(503);
      expect(JSON.stringify(coreLogEvents())).not.toContain("canary");
    }
    const age = (hours: number) => {
      for (const row of mocks.emails.values())
        row.receivedAt = new Date(Date.now() - hours * 3_600_000);
    };

    it("repeats the same draft, and no other text under it", async () => {
      await sendUnclear();
      expect((await reply({ text: "Something else" })).status).toBe(409);
      expect((await reply()).status).toBe(201);
      expect(mocks.replyFromMailbox).toHaveBeenCalledTimes(2);
    });

    it("keeps the draft when a later answer refuses the repeat", async () => {
      await sendUnclear(2);
      mocks.replyFromMailbox.mockRejectedValueOnce(resendError(429));
      expect((await reply()).status).toBe(429);
      expect((await reply({ text: "Something else" })).status).toBe(409);
    });

    it("stops a fresh draft until the person sends past the unknown one", async () => {
      await sendUnclear();
      // Redis forgets; the row does not.
      mocks.redis.clear();
      const fresh = { draftId: crypto.randomUUID() };
      const stopped = await reply(fresh);
      expect(stopped.status).toBe(409);
      const conflict = await stopped.json();
      expect(conflict.kind).toBe("mailbox_reply_unresolved");
      expect(mocks.replyFromMailbox).toHaveBeenCalledTimes(1);

      const { unresolvedReplyId } = conflict;
      expect((await reply({ ...fresh, unresolvedReplyId })).status).toBe(201);
      // The one sent past can never go out under its own key again.
      expect((await reply()).status).toBe(409);
      expect(mocks.replyFromMailbox).toHaveBeenCalledTimes(2);
    });

    it("keeps the warning until the reply sent past it is out", async () => {
      await sendUnclear(2);
      const draftId = crypto.randomUUID();
      const { unresolvedReplyId } = await (await reply({ draftId })).json();
      // Resend refuses the replacement: nothing replaced the unknown one.
      mocks.replyFromMailbox.mockRejectedValueOnce(resendError(429));
      expect((await reply({ draftId, unresolvedReplyId })).status).toBe(429);
      const again = await reply({ draftId: crypto.randomUUID() });
      expect(again.status).toBe(409);
      expect((await again.json()).unresolvedReplyId).toBe(unresolvedReplyId);
      // It could not even be asked for: same.
      mocks.takeSlot.mockResolvedValueOnce(false);
      expect((await reply({ draftId, unresolvedReplyId })).status).toBe(429);
      expect((await reply({ draftId: crypto.randomUUID() })).status).toBe(409);
    });

    it("keeps both on record when the replacement is unknown too, and one choice goes past both", async () => {
      await sendUnclear(2);
      age(1);
      const second = { draftId: crypto.randomUUID() };
      const first = (await (await reply(second)).json()).unresolvedReplyId;
      mocks.takeSlot.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      mocks.replyFromMailbox.mockRejectedValueOnce(resendError(null));
      expect(
        (await reply({ ...second, unresolvedReplyId: first })).status,
      ).toBe(503);
      // The older one cannot be repeated beside the newer unknown one.
      expect((await reply()).status).toBe(409);
      const third = { draftId: crypto.randomUUID() };
      const newest = (await (await reply(third)).json()).unresolvedReplyId;
      expect(newest).not.toBe(first);
      expect(
        (await reply({ ...third, unresolvedReplyId: newest })).status,
      ).toBe(201);
      expect((await reply({ draftId: crypto.randomUUID() })).status).toBe(201);
    });

    it("never repeats a draft once Resend may have forgotten its key", async () => {
      await sendUnclear();
      age(23.5);
      const late = await reply();
      expect(late.status).toBe(409);
      expect((await late.json()).kind).toBe("mailbox_reply_unresolved");
      expect(mocks.replyFromMailbox).toHaveBeenCalledTimes(1);
    });
  });

  it("still sends a repeated draft once days later", async () => {
    await reply();
    for (const row of mocks.emails.values())
      row.receivedAt = new Date(Date.now() - 72 * 3_600_000);
    mocks.redis.clear();
    expect((await reply()).status).toBe(201);
    expect(mocks.replyFromMailbox).toHaveBeenCalledTimes(1);
  });

  it("records a reply that is out even when its transaction fails", async () => {
    mocks.createMany.mockRejectedValueOnce(new Error("connection lost"));
    expect((await reply()).status).toBe(201);
    expect(mocks.emails.has("sent-1")).toBe(true);
    expect(mocks.replyFromMailbox).toHaveBeenCalledTimes(1);
  });

  it("frees the draft when Resend refused it", async () => {
    expectCoreLog("warn", "A Mailbox reply was not confirmed");
    mocks.replyFromMailbox.mockRejectedValueOnce(resendError(429));
    const limited = await reply();
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("1");
    expect((await reply({ text: "Something else" })).status).toBe(201);
  });

  it("runs one reply of a person at a time", async () => {
    let finish: (sent: { id: string }) => void = () => {};
    mocks.replyFromMailbox.mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );
    const first = reply();
    await vi.waitFor(() => expect(mocks.replyFromMailbox).toHaveBeenCalled());
    const second = await reply({ draftId: crypto.randomUUID() });
    expect(second.status).toBe(429);
    finish({ id: "sent-1" });
    expect((await first).status).toBe(201);
    expect((await reply({ draftId: crypto.randomUUID() })).status).toBe(201);
  });
});

describe("limits, fail closed", () => {
  it("caps a person's replies per hour, not counting a retry", async () => {
    for (let index = 0; index < 30; index += 1)
      expect((await reply({ draftId: crypto.randomUUID() })).status).toBe(201);
    expectCoreLog("warn", "A Mailbox reply was over its cap");
    const over = await reply();
    expect(over.status).toBe(429);
    expect(over.headers.get("retry-after")).toBe("3600");
    expect(mocks.replyFromMailbox).toHaveBeenCalledTimes(30);
  });

  it("caps a Mailbox's replies per hour across people", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 0 });
    onTestFinished(() => void vi.useRealTimers());
    mocks.redis.set(`mailbox-reply:mailbox:${MAILBOX_ID}:0`, "60");
    expectCoreLog("warn", "A Mailbox reply was over its cap");
    expect((await reply()).status).toBe(429);
    expect(mocks.replyFromMailbox).not.toHaveBeenCalled();
  });

  it("answers 429 while the Resend window is full", async () => {
    await createApp().request(TARGET);
    mocks.takeSlot.mockResolvedValue(false);
    const response = await reply();
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("1");
    expect(mocks.replyFromMailbox).not.toHaveBeenCalled();
  });

  it("sends nothing without Redis", async () => {
    mocks.redisStatus = "end";
    expectCoreLog("warn", "A Mailbox reply was not confirmed");
    expect((await reply()).status).toBe(503);
    expect(mocks.replyFromMailbox).not.toHaveBeenCalled();
  });
});

describe("access that ends while a reply is on its way", () => {
  const ended: [string, Record<string, unknown>[]][] = [
    ["the inbox is disconnected", [callerRow({ id: null })]],
    ["the person is off the roster", [callerRow({ rosterAccess: null })]],
    ["the person may only read", [callerRow({ rosterAccess: "read" })]],
    ["the person left the Organization", []],
    ["the Mailbox has another inbox", [callerRow({ resendInboxId: "new" })]],
  ];

  it.each(ended)("sends nothing once %s", async (_case, rows) => {
    // Every look allows it but the last one, under the locks.
    mocks.queryRaw
      .mockResolvedValueOnce([callerRow()])
      .mockResolvedValueOnce([callerRow()])
      .mockResolvedValue(rows);
    expect((await reply()).status).toBe(404);
    expect(mocks.queryRaw).toHaveBeenCalledTimes(3);
    expect(mocks.replyFromMailbox).not.toHaveBeenCalled();
  });

  it("sends nothing once the session was revoked during the send", async () => {
    mocks.findSession
      .mockResolvedValueOnce({ user: { banned: false } })
      .mockResolvedValue(null);
    expect((await reply()).status).toBe(404);
    expect(mocks.findSession.mock.lastCall?.[0].where).toMatchObject({
      id: "session-1",
      userId: USER_ID,
      impersonatedBy: null,
      expiresAt: { gt: expect.any(Date) },
    });
    expect(mocks.replyFromMailbox).not.toHaveBeenCalled();
    expect(mocks.emails.size).toBe(0);
  });

  it("sends nothing when Redis goes away after the slot was taken", async () => {
    expectCoreLog("warn", "A Mailbox reply was not confirmed");
    mocks.queryRaw
      .mockResolvedValueOnce([callerRow()])
      .mockResolvedValueOnce([callerRow()])
      .mockImplementationOnce(async () => {
        mocks.redisStatus = "end";
        return [callerRow()];
      });
    expect((await reply()).status).toBe(503);
    expect(mocks.replyFromMailbox).not.toHaveBeenCalled();
    expect(mocks.emails.size).toBe(0);
  });

  it("keeps the recipient from someone whose access ended during the read", async () => {
    mocks.queryRaw.mockResolvedValueOnce([callerRow()]).mockResolvedValue([]);
    const response = await createApp().request(TARGET);
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain("canary");

    mocks.queryRaw
      .mockReset()
      .mockResolvedValueOnce([callerRow()])
      .mockResolvedValue([]);
    const conflict = await reply({ expectedRecipients: ["old@x.test"] });
    expect(conflict.status).toBe(404);
    expect(await conflict.text()).not.toContain("canary");
  });
});

/** `POST /{id}/emails`: here because it sends through the same steps and fakes. */
describe("a new email from a Mailbox", () => {
  const SUBJECT = "canary subject";
  function compose(
    body: Record<string, unknown> = {},
    app: ReturnType<typeof createApp> = createApp(),
  ) {
    return app.request(`/${MAILBOX_ID}/emails`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        to: [ANN],
        subject: SUBJECT,
        text: TEXT,
        draftId: DRAFT_ID,
        ...body,
      }),
    });
  }
  const fresh = () => ({ draftId: crypto.randomUUID() });
  /** Resend answers the send nothing clear, and no slot is left to ask again. */
  async function composeUnclear() {
    expectCoreLog("warn", "A Mailbox email was not confirmed");
    mocks.takeSlot
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    mocks.sendDraft.mockRejectedValueOnce(resendError(null));
    expect((await compose()).status).toBe(503);
  }

  it("sends one draft from the Mailbox's inbox and records who sent it", async () => {
    mocks.redis.set(`mailbox-list:${MAILBOX_ID}:sent`, "{}");
    const response = await compose();
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({
      data: { emailId: "sent-1" },
    });
    expect(mocks.createDraft.mock.calls).toEqual([
      [{ inboxId: "inbox-a", to: [ANN], subject: SUBJECT, text: TEXT }],
    ]);
    expect(mocks.sendDraft.mock.calls).toEqual([
      [
        {
          inboxId: "inbox-a",
          draftId: "resend-draft-1",
          idempotencyKey: expect.stringContaining(DRAFT_ID),
          signal: expect.any(AbortSignal),
        },
      ],
    ]);
    expect(mocks.emails.get("sent-1")).toMatchObject({
      direction: "outbound",
      resendThreadId: "draft:new",
      sentByUserId: USER_ID,
    });
    expect(mocks.redis.has(`mailbox-list:${MAILBOX_ID}:sent`)).toBe(false);
    const kept = JSON.stringify([...mocks.emails.values()]);
    expect(kept + JSON.stringify(coreLogEvents())).not.toContain("canary");
  });

  it.each(["press@cmo.test", "stranger@anywhere.test"])(
    "writes to %s: only Cuso is off limits",
    async (to) => {
      expect((await compose({ to: [to] })).status).toBe(201);
      expect(mocks.createDraft.mock.calls[0]?.[0].to).toEqual([to]);
    },
  );

  it.each([
    "not an address",
    "a@x.test, b@x.test",
    "Ann <a@x.test>",
    "a@x.test\r\nBcc: b@x.test",
    "a@localhost",
    "Cuso@cmo.test",
    "cuso+task@cmo.test",
  ])("refuses %j as a recipient", async (to) => {
    const response = await compose({ to: [to] });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      kind: "mailbox_recipient_invalid",
      recipients: [to],
    });
    expect(mocks.createDraft).not.toHaveBeenCalled();
  });

  it.each([
    { subject: " " },
    { subject: "Hi\r\nBcc: b@x.test" },
    { text: " " },
    { to: [] },
    { cc: Array.from({ length: 10 }, (_, index) => `b${index}@x.test`) },
  ])("refuses %j", async (body) => {
    expect((await compose(body)).status).toBe(422);
    expect(mocks.createDraft).not.toHaveBeenCalled();
  });

  it("writes to several people at once, each named once", async () => {
    const response = await compose({
      to: [ANN, "b@x.test"],
      cc: ["B@x.test", "c@x.test"],
      bcc: ["d@x.test"],
    });
    expect(response.status).toBe(201);
    expect(mocks.createDraft.mock.calls[0]?.[0]).toMatchObject({
      to: [ANN, "b@x.test"],
      cc: ["c@x.test"],
      bcc: ["d@x.test"],
    });
    const kept = JSON.stringify([...mocks.emails.values()]);
    expect(kept + JSON.stringify(coreLogEvents())).not.toContain("x.test");
  });

  it("counts every recipient against the caps, not only the email", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 0 });
    onTestFinished(() => void vi.useRealTimers());
    const cc = Array.from({ length: 5 }, (_, index) => `c${index}@x.test`);
    expect((await compose({ ...fresh(), cc })).status).toBe(201);
    expectCoreLog("warn", "A Mailbox email was over its cap");
    expect((await compose({ ...fresh(), cc })).status).toBe(429);
    expect((await compose({ ...fresh(), cc: cc.slice(2) })).status).toBe(201);
  });

  it("names the one address of several whose domain takes no mail", async () => {
    mocks.resolveMx.mockImplementation(async (domain: string) =>
      domain === "dead.test"
        ? [{ exchange: "", priority: 0 }]
        : [{ exchange: "mx.test", priority: 1 }],
    );
    const refused = await compose({ cc: ["b@dead.test", "c@x.test"] });
    expect(refused.status).toBe(422);
    expect((await refused.json()).recipients).toEqual(["b@dead.test"]);
    expect(mocks.createDraft).not.toHaveBeenCalled();
  });

  it("does not exist while compose is off, and replies go on", async () => {
    mocks.composeEnabled = false;
    expect((await compose()).status).toBe(404);
    expect(mocks.createDraft).not.toHaveBeenCalled();
    expect((await reply()).status).toBe(201);
  });

  it("refuses someone who only reads, and any other credential", async () => {
    const apiKey = createApp({ ...session, authenticationMethod: "api_key" });
    expect((await compose({}, apiKey)).status).toBe(404);
    mocks.queryRaw.mockResolvedValue([callerRow({ rosterAccess: "read" })]);
    expect((await compose()).status).toBe(403);
    expect(mocks.createDraft).not.toHaveBeenCalled();
  });

  it("sends nothing once access ended, and leaves no draft behind", async () => {
    mocks.queryRaw.mockResolvedValueOnce([callerRow()]).mockResolvedValue([]);
    expect((await compose()).status).toBe(404);
    expect(mocks.sendDraft).not.toHaveBeenCalled();
    expect(mocks.deleteDraft).toHaveBeenCalledTimes(1);
    expect(mocks.emails.size).toBe(0);
  });

  it("sends a repeat once, and no other content under its id", async () => {
    await compose();
    expect((await compose()).status).toBe(201);
    for (const change of [
      { text: "Other" },
      { subject: "Other" },
      { to: ["b@x.test"] },
      { cc: ["b@x.test"] },
      { bcc: ["b@x.test"] },
    ]) {
      const changed = await compose(change);
      expect(changed.status).toBe(409);
      expect((await changed.json()).kind).toBe("mailbox_draft_changed");
    }
    expect(mocks.sendDraft).toHaveBeenCalledTimes(1);
  });

  it("repeats an unclear send with the same Resend draft, days later too", async () => {
    await composeUnclear();
    for (const row of mocks.emails.values())
      row.receivedAt = new Date(Date.now() - 72 * 3_600_000);
    mocks.redis.clear();
    // It was out all along: Resend refuses the draft and names its email.
    mocks.sendDraft.mockRejectedValueOnce(resendError(409));
    mocks.getDraft.mockResolvedValueOnce({ email_id: "sent-before" });
    const again = await compose();
    expect(again.status).toBe(201);
    expect(await again.json()).toMatchObject({
      data: { emailId: "sent-before" },
    });
    expect(mocks.createDraft).toHaveBeenCalledTimes(1);
    expect(mocks.sendDraft.mock.calls.map(([sent]) => sent.draftId)).toEqual([
      "resend-draft-1",
      "resend-draft-1",
    ]);
    expect(mocks.deleteDraft).not.toHaveBeenCalled();
  });

  it("stops the next new email, not a reply, until the person sends past the unknown one", async () => {
    await composeUnclear();
    expect((await reply(fresh())).status).toBe(201);
    const next = fresh();
    const stopped = await compose(next);
    expect(stopped.status).toBe(409);
    const { kind, unresolvedReplyId } = await stopped.json();
    expect(kind).toBe("mailbox_reply_unresolved");
    expect((await compose({ ...next, unresolvedReplyId })).status).toBe(201);
    expect((await compose()).status).toBe(409);
  });

  it("frees the id and deletes the draft when Resend refused the send", async () => {
    expectCoreLog("warn", "A Mailbox email was not confirmed");
    mocks.sendDraft.mockRejectedValueOnce(resendError(429));
    expect((await compose()).status).toBe(429);
    expect(mocks.deleteDraft).toHaveBeenCalledTimes(1);
    expect((await compose({ text: "Other" })).status).toBe(201);
  });

  it("says so when Resend refuses the recipient", async () => {
    mocks.createDraft.mockRejectedValueOnce(resendError(422));
    const refused = await compose();
    expect(refused.status).toBe(422);
    expect((await refused.json()).kind).toBe("mailbox_recipient_invalid");
    expect(mocks.emails.size).toBe(0);
  });

  /** `count` earlier emails of the Mailbox that failed, `daysAgo`, each to its own address. */
  function failedEmails(problem: string, count: number, daysAgo = 1) {
    for (let index = 0; index < count; index += 1) {
      const id = `${problem}-${daysAgo}-${index}`;
      mocks.emails.set(id, {
        id,
        mailboxId: MAILBOX_ID,
        resendEmailId: id,
        resendThreadId: "draft:new",
        direction: "outbound",
        deliveryProblem: problem,
        deliveryProblemAt: new Date(Date.now() - daysAgo * 24 * 3_600_000),
        deliveryProblemRecipient: id,
      });
    }
  }

  it.each([
    ["complained", 1],
    ["bounced", 3],
  ])("pauses after %s x %i, while replies go on", async (problem, count) => {
    failedEmails(problem, count);
    const paused = await compose();
    expect(paused.status).toBe(409);
    expect((await paused.json()).kind).toBe("mailbox_compose_paused");
    expect(mocks.createDraft).not.toHaveBeenCalled();
    expect(mocks.emails.size).toBe(count);
    expect((await reply(fresh())).status).toBe(201);
  });

  it("does not pause below the limits, nor for older or lighter problems", async () => {
    failedEmails("bounced", 2);
    failedEmails("bounced", 1, 8);
    failedEmails("complained", 1, 8);
    failedEmails("suppressed", 5);
    failedEmails("failed", 5);
    expect((await compose()).status).toBe(201);
  });

  it("sends nothing when the pause begins right before the send", async () => {
    mocks.createDraft.mockImplementationOnce(async () => {
      failedEmails("complained", 1);
      return { id: "resend-draft-1" };
    });
    expect((await compose()).status).toBe(409);
    expect(mocks.sendDraft).not.toHaveBeenCalled();
    expect(mocks.deleteDraft).toHaveBeenCalledTimes(1);
  });

  it("sends nothing when the pause begins while the caps are read again", async () => {
    const read = vi.spyOn(mocks.redis, "get");
    mocks.createDraft.mockImplementationOnce(async () => {
      read.mockImplementationOnce(() => {
        failedEmails("complained", 1);
        return undefined;
      });
      return { id: "resend-draft-1" };
    });
    const paused = await compose();
    read.mockRestore();
    expect(paused.status).toBe(409);
    expect(mocks.sendDraft).not.toHaveBeenCalled();
  });

  it("still confirms an email that was out before the pause", async () => {
    await compose();
    failedEmails("complained", 1);
    expect((await compose()).status).toBe(201);
    expect(mocks.sendDraft).toHaveBeenCalledTimes(1);
  });

  const dnsError = (code: string) => Object.assign(new Error(code), { code });

  it("refuses a domain that takes no mail", async () => {
    for (const setUp of [
      () => {
        mocks.resolveMx.mockRejectedValueOnce(dnsError("ENOTFOUND"));
        mocks.resolveAddress.mockRejectedValue(dnsError("ENOTFOUND"));
      },
      // RFC 7505: the domain says so itself.
      () =>
        mocks.resolveMx.mockResolvedValueOnce([{ exchange: "", priority: 0 }]),
    ]) {
      setUp();
      const refused = await compose(fresh());
      expect(refused.status).toBe(422);
      expect((await refused.json()).kind).toBe("mailbox_recipient_invalid");
    }
    expect(mocks.createDraft).not.toHaveBeenCalled();
  });

  it("writes to a domain with only an address, and when DNS fails", async () => {
    mocks.resolveMx.mockRejectedValueOnce(dnsError("ENODATA"));
    mocks.resolveAddress
      .mockResolvedValueOnce(["192.0.2.1"])
      .mockRejectedValueOnce(dnsError("ENODATA"));
    expect((await compose(fresh())).status).toBe(201);
    mocks.resolveMx.mockRejectedValueOnce(dnsError("ETIMEOUT"));
    expect((await compose(fresh())).status).toBe(201);
  });

  it.each<[string, string, number, string]>([
    ["a person's hour", `person-hour:${USER_ID}`, 10, "3600"],
    ["a person's day", `person-day:${USER_ID}`, 20, "86400"],
    ["a Mailbox's day", `mailbox-day:${MAILBOX_ID}`, 30, "86400"],
    ["everyone's day", "all-day:all", 100, "86400"],
  ])("caps %s, and replies go on", async (_cap, key, cap, retryAfter) => {
    vi.useFakeTimers({ toFake: ["Date"], now: 0 });
    onTestFinished(() => void vi.useRealTimers());
    mocks.redis.set(`mailbox-compose:${key}:0`, String(cap - 1));
    expect((await compose(fresh())).status).toBe(201);
    expectCoreLog("warn", "A Mailbox email was over its cap");
    const over = await compose(fresh());
    expect(over.status).toBe(429);
    expect(over.headers.get("retry-after")).toBe(retryAfter);
    expect(mocks.sendDraft).toHaveBeenCalledTimes(1);
    expect((await reply(fresh())).status).toBe(201);
  });

  it.each<[string, number, number, string]>([
    ["reply", 30, 3_600_000, "A Mailbox reply was over its cap"],
    ["email", 10, 3_600_000, "A Mailbox email was over its cap"],
  ])(
    "counts a %s refused in one hour again in the hour it goes out",
    async (kind, cap, hour, over) => {
      vi.useFakeTimers({ toFake: ["Date"], now: 0 });
      onTestFinished(() => void vi.useRealTimers());
      const send = kind === "reply" ? reply : compose;
      const provider =
        kind === "reply" ? mocks.replyFromMailbox : mocks.sendDraft;
      const refused = Array.from({ length: cap }, fresh);
      expectCoreLog("warn", `A Mailbox ${kind} was not confirmed`, cap);
      for (const draft of refused) {
        provider.mockRejectedValueOnce(resendError(429));
        expect((await send(draft)).status).toBe(429);
      }
      vi.setSystemTime(hour);
      // The hour's counters are gone in Redis; what each draft was counted as is not.
      for (const key of mocks.redis.keys())
        if (!/:(once|units):/.test(key)) mocks.redis.delete(key);
      provider.mockClear();
      for (const draft of refused) expect((await send(draft)).status).toBe(201);
      expectCoreLog("warn", over);
      expect((await send(fresh())).status).toBe(429);
      expect(provider).toHaveBeenCalledTimes(cap);
    },
  );

  it("sends nothing when Redis goes away after the slot was taken", async () => {
    expectCoreLog("warn", "A Mailbox email was not confirmed");
    mocks.queryRaw
      .mockResolvedValueOnce([callerRow()])
      .mockImplementationOnce(async () => {
        mocks.redisStatus = "end";
        return [callerRow()];
      });
    expect((await compose()).status).toBe(503);
    expect(mocks.sendDraft).not.toHaveBeenCalled();
    expect(mocks.emails.size).toBe(0);
  });

  it("sends nothing from a revoked session", async () => {
    mocks.findSession.mockResolvedValue(null);
    expect((await compose()).status).toBe(404);
    expect(mocks.sendDraft).not.toHaveBeenCalled();
    expect(mocks.deleteDraft).toHaveBeenCalledTimes(1);
  });

  it("sends nothing without Redis", async () => {
    mocks.redisStatus = "end";
    expectCoreLog("warn", "A Mailbox email was not confirmed");
    expect((await compose()).status).toBe(503);
    expect(mocks.createDraft).not.toHaveBeenCalled();
  });
});

describe("files in a reply or a new email", () => {
  const PDF = new File(["canary pdf"], "report.pdf");
  const MB = 1_000_000;
  const sized = (bytes: number) => new File([new Uint8Array(bytes)], "a.pdf");
  const reply = { inReplyToEmailId: "email-1", expectedRecipients: [ANN] };
  const email = { to: [ANN], subject: "Hi" };
  const routes = [
    ["reply", `${THREAD}/reply`, reply, mocks.replyFromMailbox],
    ["new email", `/${MAILBOX_ID}/emails`, email, mocks.createDraft],
  ] as const;

  function form(path: string, message: object, files: File[]) {
    const body = new FormData();
    body.set(
      "message",
      JSON.stringify({ text: TEXT, draftId: DRAFT_ID, ...message }),
    );
    for (const file of files) body.append("files", file);
    return createApp().request(path, { method: "POST", body });
  }

  describe.each(routes)("%s", (_name, path, message, provider) => {
    it("sends the files once, and no other files under its id", async () => {
      expect((await form(path, message, [PDF])).status).toBe(201);
      expect((await form(path, message, [PDF])).status).toBe(201);
      expect(provider).toHaveBeenCalledOnce();
      expect(provider.mock.calls[0]?.[0].attachments).toEqual([
        {
          filename: "report.pdf",
          contentType: "application/pdf",
          content: Buffer.from("canary pdf"),
        },
      ]);
      for (const files of [
        [],
        [new File(["other"], "report.pdf")],
        [new File(["canary pdf"], "other.pdf")],
      ]) {
        const changed = await form(path, message, files);
        expect(changed.status).toBe(409);
        expect((await changed.json()).kind).toBe("mailbox_draft_changed");
      }
      const kept = JSON.stringify([...mocks.emails.values()]);
      expect(kept + JSON.stringify(coreLogEvents())).not.toMatch(
        /canary|report/,
      );
    });

    it.each([
      ["six files", Array.from({ length: 6 }, () => PDF), 422],
      ["an empty file", [new File([], "a.pdf")], 422],
      ["a script", [new File(["1"], "app.js")], 422],
      ["a program", [new File(["1"], "setup.exe")], 422],
      ["over 4 MB together", [sized(2 * MB), sized(2 * MB + 1)], 413],
      ["far over 4 MB", [sized(5 * MB)], 413],
    ])("refuses %s before anything is kept", async (_case, files, status) => {
      const refused = await form(path, message, files);
      expect(refused.status).toBe(status);
      if (status === 422)
        expect((await refused.json()).kind).toBe("mailbox_files_refused");
      expect(provider).not.toHaveBeenCalled();
      expect(mocks.emails.size).toBe(0);
    });

    it.each([413, 422])(
      "says so when Resend refuses them with %i, and frees the draft",
      async (status) => {
        provider.mockRejectedValueOnce(resendError(status));
        const refused = await form(path, message, [PDF]);
        expect(refused.status).toBe(422);
        expect((await refused.json()).kind).toBe("mailbox_files_refused");
        expect(mocks.emails.size).toBe(0);
        expect((await form(path, message, [PDF])).status).toBe(201);
      },
    );

    it("checks a form's message like a plain one", async () => {
      expect((await form(path, { ...message, text: " " }, [PDF])).status).toBe(
        422,
      );
      const body = new FormData();
      body.append("files", PDF);
      const request = { method: "POST", body };
      expect((await createApp().request(path, request)).status).toBe(422);
      expect(provider).not.toHaveBeenCalled();
    });
  });

  describe("when Resend refuses to send the draft of a new email", () => {
    const send = (files = [PDF]) => form(`/${MAILBOX_ID}/emails`, email, files);

    it.each([
      [413, "mailbox_files_refused", [PDF]],
      [422, "mailbox_files_refused", [PDF]],
      [422, "mailbox_recipient_invalid", []],
    ])(
      "answers %i with %s and frees the draft",
      async (status, kind, files) => {
        mocks.sendDraft.mockRejectedValueOnce(resendError(status));
        const refused = await send(files);
        expect(refused.status).toBe(422);
        expect((await refused.json()).kind).toBe(kind);
        expect(mocks.deleteDraft).toHaveBeenCalledOnce();
        expect(mocks.emails.size).toBe(0);
        expect((await send(files)).status).toBe(201);
      },
    );

    it("keeps a draft of unknown outcome, even when its repeat is refused", async () => {
      expectCoreLog("warn", "A Mailbox email was not confirmed", 2);
      mocks.takeSlot
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false);
      mocks.sendDraft.mockRejectedValueOnce(resendError(null));
      expect((await send()).status).toBe(503);
      mocks.sendDraft.mockRejectedValueOnce(resendError(422));
      expect((await send()).status).toBe(503);
      expect(mocks.deleteDraft).not.toHaveBeenCalled();
      expect(mocks.emails.size).toBe(1);
    });
  });
});

describe("a forward from a Mailbox", () => {
  function forward(
    body: Record<string, unknown> = {},
    { app = createApp(), path = `${THREAD}/emails/email-1/forward` } = {},
  ) {
    return app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to: ["bob@x.test"], draftId: DRAFT_ID, ...body }),
    });
  }
  const original = (email: Record<string, unknown>) =>
    mocks.getInboxThreadMessage.mockResolvedValue({
      id: "email-1",
      direction: "inbound",
      ...email,
    });

  it("sends the original once to everyone named, and records it as no answer", async () => {
    // Over the page's five files, and one over its 10 MB: Resend sends them all.
    original({
      attachments: Array.from({ length: 6 }, (_, index) => ({
        id: `a${index}`,
        filename: `invoice-${index}.pdf`,
        size: 11 * 1024 * 1024,
      })),
    });
    // No person wrote it: it takes no reply, but can be forwarded.
    mocks.emails.set("email-1", {
      id: "email-1",
      mailboxId: MAILBOX_ID,
      resendEmailId: "email-1",
      guard: "auto-submitted",
    });
    const body = { cc: ["cara@x.test"], bcc: ["dan@x.test"], text: TEXT };
    const first = await forward(body);
    expect(first.status).toBe(201);
    expect(await first.json()).toMatchObject({ data: { emailId: "sent-1" } });
    expect((await forward(body)).status).toBe(201);
    expect(mocks.forward.mock.calls).toEqual([
      [
        {
          inboxId: "inbox-a",
          threadId: "thread-1",
          emailId: "email-1",
          to: ["bob@x.test"],
          ...body,
          idempotencyKey: expect.stringContaining(DRAFT_ID),
          signal: expect.any(AbortSignal),
        },
      ],
    ]);
    expect(mocks.emails.get("sent-1")).toMatchObject({
      resendThreadId: "thread-1",
      sentByUserId: USER_ID,
      kind: "forward",
    });
    const kept = JSON.stringify([...mocks.emails.values()]);
    expect(kept + JSON.stringify(coreLogEvents())).not.toContain("canary");
  });

  it("needs no note, and refuses the draft with other recipients", async () => {
    expect((await forward({ text: " " })).status).toBe(201);
    expect(mocks.forward.mock.lastCall?.[0]).not.toHaveProperty("text");
    const changed = await forward({ to: ["eve@x.test"] });
    expect(changed.status).toBe(409);
    expect((await changed.json()).kind).toBe("mailbox_draft_changed");
    expect(mocks.forward).toHaveBeenCalledOnce();
  });

  it.each([
    ["a type the page does not offer", [{ id: "a", filename: "setup.exe" }]],
    ["a script Resend refuses", [{ id: "a", filename: "app.js" }]],
    ["a file without a name", [{ id: "a", filename: null }]],
    [
      "more files than the page names",
      Array.from({ length: 51 }, (_, i) => ({ id: `${i}`, filename: "a.pdf" })),
    ],
  ])("refuses an email with %s", async (_case, attachments) => {
    original({ attachments });
    const refused = await forward();
    expect(refused.status).toBe(422);
    expect((await refused.json()).kind).toBe("mailbox_forward_refused");
    expect(mocks.forward).not.toHaveBeenCalled();
    expect(mocks.emails.size).toBe(0);
  });

  it("says so when Resend refuses it, and frees the draft", async () => {
    mocks.forward.mockRejectedValueOnce(resendError(422));
    const refused = await forward();
    expect(refused.status).toBe(422);
    expect((await refused.json()).kind).toBe("mailbox_forward_refused");
    expect(mocks.emails.size).toBe(0);
    expect((await forward()).status).toBe(201);
  });

  it("forwards only a received email of this thread", async () => {
    original({ direction: "outbound" });
    expect((await forward()).status).toBe(404);
    mocks.getInboxThreadMessage.mockRejectedValue(resendError(404));
    expect((await forward()).status).toBe(404);
    expect(mocks.forward).not.toHaveBeenCalled();
  });

  it("tells nothing about the email once access ended during the read", async () => {
    mocks.getInboxThreadMessage.mockImplementation(async () => {
      mocks.findSession.mockResolvedValue(null);
      return {
        id: "email-1",
        direction: "inbound",
        attachments: [{ id: "a", filename: "setup.exe" }],
      };
    });
    expect((await forward()).status).toBe(404);
    expect(mocks.forward).not.toHaveBeenCalled();
  });

  it.each([
    { bcc: ["cuso+x@cmo.test"] },
    { to: ["Sales@cmo.test"] },
    { cc: ["sales+x@cmo.test"] },
    { bcc: ["sales@cmo.test"] },
  ])("refuses Cuso and the Mailbox itself: %j", async (lists) => {
    const refused = await forward(lists);
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({
      kind: "mailbox_recipient_invalid",
      recipients: Object.values(lists)[0],
    });
    expect(mocks.forward).not.toHaveBeenCalled();
  });

  it("refuses an eleventh recipient", async () => {
    const many = Array.from({ length: 10 }, (_, i) => `p${i}@x.test`);
    expect((await forward({ cc: many })).status).toBe(422);
    expect(mocks.forward).not.toHaveBeenCalled();
  });

  it("does not exist while compose is off, nor for someone who only reads", async () => {
    mocks.composeEnabled = false;
    expect((await forward()).status).toBe(404);
    mocks.composeEnabled = true;
    mocks.queryRaw.mockResolvedValue([callerRow({ rosterAccess: "read" })]);
    expect((await forward()).status).toBe(403);
    expect(mocks.forward).not.toHaveBeenCalled();
  });

  it("says a forward may be out before the next reply in the thread", async () => {
    expectCoreLog("warn", "A Mailbox forward was not confirmed");
    mocks.takeSlot
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    mocks.forward.mockRejectedValueOnce(resendError(null));
    expect((await forward()).status).toBe(503);
    const next = await reply({ draftId: crypto.randomUUID() });
    expect(next.status).toBe(409);
    expect(await next.json()).toMatchObject({
      kind: "mailbox_reply_unresolved",
      unresolvedKind: "forward",
    });
  });
});
