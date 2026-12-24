import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import type { WorkspaceContext } from "@/middleware/workspace";
import { expectCoreLog } from "@/test/core-log";

import mountAttachmentGet from "./[id]/threads/[threadId]/emails/[emailId]/attachments/[attachmentId]/get";
import mountEmailHtmlGet from "./[id]/threads/[threadId]/emails/[emailId]/html/get";
import mountThreadGet from "./[id]/threads/[threadId]/get";
import mountReadPost from "./[id]/threads/[threadId]/read/post";
import mountThreadsGet from "./[id]/threads/get";
import mountAvailability from "./availability/get";
import mountGet from "./get";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const mocks = vi.hoisted(() => ({
  env: {
    BETTER_AUTH_SECRET: "test-secret",
    MAILBOX_DOMAIN: "cmo.test",
    MAILBOX_COMPOSE_ENABLED: true,
  } as {
    MAILBOX_DOMAIN?: string;
    MAILBOX_COMPOSE_ENABLED?: boolean;
  },
  person: vi.fn(),
  mailboxes: [] as Record<string, unknown>[],
  queryRaw: vi.fn(),
  mailboxEmailFindMany: vi.fn(),
  countUnread: vi.fn(),
  unreadThreads: vi.fn(),
  readUntil: vi.fn(),
  markRead: vi.fn(),
  getInbox: vi.fn(),
  listInboxThreads: vi.fn(),
  listInboxThreadMessages: vi.fn(),
  getInboxThreadMessage: vi.fn(),
  streamAttachment: vi.fn(),
  takeSlot: vi.fn(),
  cache: new Map<string, string>(),
  zsets: new Map<string, Map<string, number>>(),
  captureException: vi.fn(),
}));

/**
 * The thread cache's write script over `mocks.cache` and `mocks.zsets`; the
 * script itself runs against Redis in `src/lib/mailbox/redis-scripts.test.ts`.
 */
let clock = 0;
function fakeRedis() {
  return {
    status: "ready",
    eval: async (
      _script: string,
      _keys: number,
      threadKey: string,
      indexKey: string,
      value: string,
      _ttl: number,
      threadId: string,
      keep: number,
      prefix: string,
    ) => {
      mocks.cache.set(threadKey, value);
      const index = mocks.zsets.get(indexKey) ?? new Map<string, number>();
      mocks.zsets.set(indexKey, index);
      index.set(threadId, (clock += 1));
      const evicted = [...index.entries()]
        .toSorted((a, b) => a[1] - b[1])
        .slice(0, Math.max(0, index.size - keep));
      for (const [member] of evicted) {
        index.delete(member);
        mocks.cache.delete(prefix + member);
      }
      return evicted.length;
    },
  };
}

vi.mock("@/config/env", () => ({ getEnv: () => mocks.env }));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    $queryRaw: mocks.queryRaw,
    mailboxEmail: {
      findMany: mocks.mailboxEmailFindMany,
    },
    mailboxEmailRecipient: { findMany: async () => [] },
  },
}));
// Its rules run against PostgreSQL in `mailbox-unread.postgres.test.ts`.
vi.mock("@/services/mailbox-unread.service", () => ({
  countUnreadThreads: mocks.countUnread,
  unreadThreads: mocks.unreadThreads,
  threadReadUntil: mocks.readUntil,
  markMailboxThreadRead: mocks.markRead,
}));
vi.mock("resend", async () =>
  (await import("@/test-fixtures/mailbox-resend")).fakeResendSdk({
    getInbox: mocks.getInbox,
    listInboxThreads: mocks.listInboxThreads,
    listInboxThreadMessages: mocks.listInboxThreadMessages,
    getInboxThreadMessage: mocks.getInboxThreadMessage,
  }),
);
vi.mock("@sokosumi/net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/net")>()),
  ...(await import("@/test-fixtures/mailbox-resend")).fakeResendDownloads({
    attachment: mocks.streamAttachment,
  }),
}));
vi.mock("@/lib/mailbox/resend-window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mailbox/resend-window")>()),
  takeMailboxResendSlot: mocks.takeSlot,
}));
vi.mock("@/lib/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/redis")>()),
  getRedisRateLimitClient: () => fakeRedis(),
}));
vi.mock("@sentry/node", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sentry/node")>()),
  captureException: mocks.captureException,
}));
vi.mock("@/lib/cuso-email/redis", () => ({
  readCache: async (key: string) => mocks.cache.get(key) ?? null,
  writeCache: async (key: string, value: string) => {
    mocks.cache.set(key, value);
  },
}));

const USER_ID = "user-reader";
const WORKSPACE_ID = "0193a5b0-0000-7000-8000-000000000001";
const ORG_ID = "org-1";
const MAILBOX_ID = "0193a5b0-0000-7000-8000-0000000000a1";
const OTHER_MAILBOX_ID = "0193a5b0-0000-7000-8000-0000000000a2";
const INBOX_ID = "inbox-a";
const OTHER_INBOX_ID = "inbox-b";

const session: AuthenticationContext = {
  actor: "user",
  userId: USER_ID,
  organizationId: ORG_ID,
  role: "user",
  authenticationMethod: "session",
};
const orgWorkspace: WorkspaceContext = {
  workspaceId: WORKSPACE_ID,
  userId: null,
  organizationId: ORG_ID,
};

function createApp(
  authContext: AuthenticationContext,
  workspaceContext: WorkspaceContext | null = orgWorkspace,
) {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("requestId", "req_mailboxes");
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    c.set("workspaceContext", workspaceContext);
    return await next();
  });
  app.onError(errorHandler);
  mountAvailability(app);
  mountGet(app);
  mountThreadsGet(app);
  mountThreadGet(app);
  mountEmailHtmlGet(app);
  mountAttachmentGet(app);
  mountReadPost(app);
  return app;
}

function person(role = "member", overrides: Record<string, unknown> = {}) {
  return {
    emailVerified: true,
    members: [{ role }],
    ...overrides,
  };
}

/** Both live Mailboxes of the Workspace, with this caller's roster row; `shared` are open to everyone. */
function rosterLookup(
  rosterUserId: string,
  granted: string[] = [MAILBOX_ID, OTHER_MAILBOX_ID],
  shared: string[] = [],
) {
  mocks.mailboxes = [
    {
      id: MAILBOX_ID,
      address: "sales@cmo.test",
      displayName: "Sales",
      resendInboxId: INBOX_ID,
    },
    {
      id: OTHER_MAILBOX_ID,
      address: "press@cmo.test",
      displayName: "Press",
      resendInboxId: OTHER_INBOX_ID,
    },
  ].map((row) => ({
    ...row,
    state: "ACTIVE",
    sharedWithEveryone: shared.includes(row.id),
    rosterAccess:
      rosterUserId === USER_ID && granted.includes(row.id) ? "read" : null,
  }));
}

/** The guard's one statement: the person's row for each Mailbox of the Workspace. */
async function callerRows(_sql: unknown, ...values: unknown[]) {
  const { members, ...person } = await mocks.person();
  if (members.length === 0) return [];
  const row = { ...person, role: members[0].role };
  const mailboxes = values.includes(WORKSPACE_ID) ? mocks.mailboxes : [];
  return mailboxes.length > 0
    ? mailboxes.map((mailbox) => ({ ...row, ...mailbox }))
    : [{ ...row, id: null }];
}

/** Read from Resend on a click, never cached. */
const CLICK_ROUTES = [
  `/${MAILBOX_ID}/threads/thread-1/emails/email-a/html`,
  `/${MAILBOX_ID}/threads/thread-1/emails/email-a/attachments/att-pdf`,
];

const ROUTES = [
  "/availability",
  "/",
  `/${MAILBOX_ID}/threads`,
  `/${MAILBOX_ID}/threads/thread-1`,
  ...CLICK_ROUTES,
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cache.clear();
  mocks.zsets.clear();
  mocks.env.MAILBOX_DOMAIN = "cmo.test";
  mocks.person.mockResolvedValue(person());
  rosterLookup(USER_ID);
  mocks.queryRaw.mockImplementation(callerRows);
  mocks.mailboxEmailFindMany.mockResolvedValue([]);
  mocks.countUnread.mockImplementation(
    async (_userId: string, ids: string[]) => new Map(ids.map((id) => [id, 0])),
  );
  mocks.unreadThreads.mockResolvedValue(new Map());
  mocks.readUntil.mockResolvedValue(null);
  mocks.takeSlot.mockResolvedValue(true);
  mocks.getInbox.mockResolvedValue({ id: INBOX_ID });
  mocks.listInboxThreads.mockResolvedValue({
    object: "list",
    has_more: false,
    data: [
      {
        id: "thread-1",
        subject: "Hello",
        from: "Ann <ann@customer.test>",
        received_at: "2026-12-20T10:00:00Z",
        email_count: 2,
      },
    ],
  });
  mocks.listInboxThreadMessages.mockImplementation(
    async ({ inboxId }: { inboxId: string }) => ({
      object: "list",
      has_more: false,
      data: [
        {
          id: inboxId === INBOX_ID ? "email-a" : "email-b",
          direction: "inbound",
          from: "Ann <ann@customer.test>",
          to: ["sales@cmo.test"],
          cc: [],
          bcc: [],
          reply_to: [],
          subject: "Hello",
          text: "",
          html: "<p>Hi <img src=https://tracker.test/x.gif></p>",
          message_id: null,
          attachments: [],
          read: false,
          received_at: "2026-12-20T10:00:00Z",
        },
      ],
    }),
  );
});

/** What Resend holds: an email is found only under its own inbox and thread. */
const inboxEmail = {
  id: "email-a",
  direction: "inbound",
  html: "<p>Hi <img src=https://tracker.test/x.gif></p>",
  attachments: [] as {
    id: string;
    filename: string | null;
    size: number | null;
  }[],
};

beforeEach(() => {
  inboxEmail.direction = "inbound";
  inboxEmail.html = "<p>Hi <img src=https://tracker.test/x.gif></p>";
  inboxEmail.attachments = [
    { id: "att-pdf", filename: "offer.pdf", size: 1_000 },
  ];
  mocks.getInboxThreadMessage.mockImplementation(
    async (at: { inboxId: string; threadId: string; emailId: string }) => {
      if (
        at.inboxId === INBOX_ID &&
        at.threadId === "thread-1" &&
        at.emailId === inboxEmail.id
      )
        return inboxEmail;
      throw Object.assign(new Error("Resend inbox thread email get failed"), {
        statusCode: 404,
      });
    },
  );
  mocks.streamAttachment.mockImplementation(
    async () =>
      new Response("file bytes", {
        headers: { "x-provider": "https://files.resend.test/signed" },
      }),
  );
});

const refused: [string, AuthenticationContext][] = [
  ["impersonated session", { ...session, impersonatedBy: "admin-1" }],
  ["API key", { ...session, authenticationMethod: "api_key" }],
  ["OAuth or MCP token", { ...session, authenticationMethod: "oauth" }],
  [
    "first-party OAuth token",
    { ...session, authenticationMethod: "oauth", firstPartyClient: true },
  ],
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
];

describe("Mailbox routes: who gets in", () => {
  it.each(refused)("refuses a %s on every route", async (_kind, auth) => {
    const app = createApp(auth);
    const availability = await app.request("/availability");
    expect(await availability.json()).toMatchObject({
      data: { enabled: false, canManage: false },
    });
    for (const path of ROUTES.slice(1))
      expect((await app.request(path)).status).toBe(404);
    expect(mocks.listInboxThreads).not.toHaveBeenCalled();
    expect(mocks.listInboxThreadMessages).not.toHaveBeenCalled();
    expect(mocks.getInboxThreadMessage).not.toHaveBeenCalled();
    expect(mocks.streamAttachment).not.toHaveBeenCalled();
  });

  it("lets a roster member's session through every route, never stored", async () => {
    const app = createApp(session);
    for (const path of ROUTES) {
      const response = await app.request(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    }
  });

  it.each([
    ["the domain is unset", () => (mocks.env.MAILBOX_DOMAIN = undefined)],
    [
      "the member is on no roster and nothing is shared",
      () => rosterLookup("someone-else"),
    ],
    [
      "an owner's Workspace has no Mailbox",
      () => {
        mocks.person.mockResolvedValue(person("owner"));
        mocks.mailboxes = [];
      },
    ],
    [
      "the email is unverified",
      () =>
        mocks.person.mockResolvedValue(
          person("member", { emailVerified: false }),
        ),
    ],
    [
      "the caller left the Organization",
      () => mocks.person.mockResolvedValue(person("member", { members: [] })),
    ],
  ])(
    "answers as if Mailboxes did not exist when %s",
    async (_case, arrange) => {
      arrange();
      const app = createApp(session);
      expect(await (await app.request("/availability")).json()).toMatchObject({
        data: { enabled: false },
      });
      for (const path of ROUTES.slice(1))
        expect((await app.request(path)).status).toBe(404);
    },
  );

  it("has no Mailboxes in a personal workspace", async () => {
    const app = createApp(session, {
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      organizationId: null,
    });
    expect((await app.request("/")).status).toBe(404);
  });
});

describe("Mailbox routes: the roster is the only read grant", () => {
  it("gives an admin without a roster row no threads", async () => {
    mocks.person.mockResolvedValue(person("admin"));
    rosterLookup("someone-else");
    const app = createApp(session);
    expect(await (await app.request("/availability")).json()).toMatchObject({
      data: { enabled: true, canManage: true },
    });
    expect((await app.request(`/${MAILBOX_ID}/threads`)).status).toBe(404);
    expect((await app.request(`/${MAILBOX_ID}/threads/thread-1`)).status).toBe(
      404,
    );
    expect(mocks.listInboxThreads).not.toHaveBeenCalled();
  });

  it("answers 404 for another Workspace's Mailbox", async () => {
    const app = createApp(session, {
      ...orgWorkspace,
      workspaceId: "0193a5b0-0000-7000-8000-000000000009",
    });
    expect((await app.request(`/${MAILBOX_ID}/threads`)).status).toBe(404);
  });

  it("answers 404 for a thread Resend does not know in this inbox", async () => {
    mocks.listInboxThreadMessages.mockRejectedValue(
      Object.assign(new Error("Resend inbox thread email list failed"), {
        statusCode: 404,
      }),
    );
    const app = createApp(session);
    expect(
      (await app.request(`/${MAILBOX_ID}/threads/foreign-thread`)).status,
    ).toBe(404);
  });

  it("lists only the caller's Mailboxes; a manager also sees the others without read", async () => {
    mocks.mailboxes = [
      {
        id: MAILBOX_ID,
        address: "sales@cmo.test",
        displayName: "Sales",
        state: "ACTIVE",
        sharedWithEveryone: false,
        rosterAccess: "reply",
      },
      {
        id: OTHER_MAILBOX_ID,
        address: "press@cmo.test",
        displayName: "Press",
        state: "ACTIVE",
        sharedWithEveryone: false,
        rosterAccess: null,
      },
    ];
    mocks.countUnread.mockResolvedValue(new Map([[MAILBOX_ID, 2]]));
    const member = await (await createApp(session).request("/")).json();
    expect(member.data).toEqual({
      mailboxes: [
        {
          id: MAILBOX_ID,
          address: "sales@cmo.test",
          displayName: "Sales",
          access: "reply",
          sharedWithEveryone: false,
          unreadThreadCount: 2,
          canCompose: true,
          canAttach: true,
          composePause: null,
        },
      ],
    });
    const reportedAt = new Date();
    mocks.mailboxEmailFindMany.mockResolvedValueOnce([
      {
        mailboxId: MAILBOX_ID,
        deliveryProblem: "complained",
        deliveryProblemAt: reportedAt,
      },
    ]);
    const paused = await (await createApp(session).request("/")).json();
    expect(paused.data.mailboxes[0]).toMatchObject({
      canCompose: true,
      composePause: {
        reason: "complained",
        until: new Date(
          reportedAt.getTime() + 7 * 24 * 3_600_000,
        ).toISOString(),
      },
    });
    mocks.person.mockResolvedValue(person("owner"));
    const manager = await (await createApp(session).request("/")).json();
    expect(
      manager.data.mailboxes.map((m: { access: unknown }) => m.access),
    ).toEqual(["reply", null]);
    expect(
      manager.data.mailboxes.map(
        (m: { unreadThreadCount: unknown }) => m.unreadThreadCount,
      ),
    ).toEqual([2, null]);
    expect(manager.data).toMatchObject({ cap: 3, count: 2 });
  });
});

describe("Mailbox threads", () => {
  it.each([
    ["the Mailbox was disconnected", () => (mocks.mailboxes = [])],
    [
      "the Mailbox holds another inbox",
      () =>
        (mocks.mailboxes = mocks.mailboxes.map((mailbox) => ({
          ...mailbox,
          resendInboxId: "inbox-c",
        }))),
    ],
    ["the reader left the roster", () => rosterLookup("someone-else")],
    [
      "the reader left the Organization",
      () => mocks.person.mockResolvedValue(person("member", { members: [] })),
    ],
  ])(
    "answers 404 when %s while the read ran, also from the cache",
    async (_case, change) => {
      const app = createApp(session);
      for (const path of ROUTES.slice(2, 4)) {
        // Cold, then warm: the change lands in the last read before the answer.
        for (let round = 0; round < 2; round += 1) {
          mocks.person.mockResolvedValue(person());
          rosterLookup(USER_ID);
          mocks.mailboxEmailFindMany.mockImplementationOnce(async () => {
            change();
            return [];
          });
          const response = await app.request(path);
          expect(response.status).toBe(404);
          expect(await response.text()).not.toContain("customer.test");
        }
      }
      expect(mocks.listInboxThreads).toHaveBeenCalledOnce();
      expect(mocks.listInboxThreadMessages).toHaveBeenCalledOnce();
    },
  );

  it("reads one thread id in two Mailboxes through each one's own inbox", async () => {
    rosterLookup(USER_ID);
    const app = createApp(session);
    const first = await (
      await app.request(`/${MAILBOX_ID}/threads/thread-1`)
    ).json();
    const second = await (
      await app.request(`/${OTHER_MAILBOX_ID}/threads/thread-1`)
    ).json();
    expect(first.data.emails.map((e: { id: string }) => e.id)).toEqual([
      "email-a",
    ]);
    expect(second.data.emails.map((e: { id: string }) => e.id)).toEqual([
      "email-b",
    ]);
    // Warm caches answer each Mailbox with its own email id.
    const again = await (
      await app.request(`/${MAILBOX_ID}/threads/thread-1`)
    ).json();
    expect(again.data.emails.map((e: { id: string }) => e.id)).toEqual([
      "email-a",
    ]);
    expect(mocks.listInboxThreadMessages).toHaveBeenCalledTimes(2);
    for (const call of mocks.mailboxEmailFindMany.mock.calls)
      expect(call[0].where.mailboxId).toBeDefined();
  });

  it("shows HTML-only mail as text that loads nothing", async () => {
    const body = await (
      await createApp(session).request(`/${MAILBOX_ID}/threads/thread-1`)
    ).json();
    const [email] = body.data.emails;
    expect(email.text).toContain("Hi");
    expect(email.text).not.toContain("<img");
  });

  it("never marks a sender in the list, whatever Core recorded", async () => {
    mocks.mailboxEmailFindMany.mockResolvedValue([]);
    const body = await (
      await createApp(session).request(`/${MAILBOX_ID}/threads`)
    ).json();
    const [thread] = body.data.threads;
    expect(thread).toEqual({
      id: "thread-1",
      subject: "Hello",
      from: "Ann <ann@customer.test>",
      to: [],
      receivedAt: "2026-12-20T10:00:00Z",
      emailCount: 2,
      caution: false,
      unread: false,
    });
    expect(JSON.stringify(body)).not.toContain("verified");
  });

  it("shows sent threads only to those who may write new emails", async () => {
    const sent = async () =>
      (await createApp(session).request(`/${MAILBOX_ID}/threads?folder=sent`))
        .status;
    expect(await sent()).toBe(403);
    rosterLookup(USER_ID, [], [MAILBOX_ID]);
    expect(await sent()).toBe(200);
    mocks.listInboxThreads.mockClear();
    mocks.env.MAILBOX_COMPOSE_ENABLED = false;
    onTestFinished(() => void (mocks.env.MAILBOX_COMPOSE_ENABLED = true));
    expect(await sent()).toBe(404);
    expect(mocks.listInboxThreads).not.toHaveBeenCalled();
  });

  it("lists sent threads by recipient, cached apart from the received ones", async () => {
    rosterLookup(USER_ID, [], [MAILBOX_ID]);
    const app = createApp(session);
    await app.request(`/${MAILBOX_ID}/threads`);
    // Archived in Resend stays visible (owner decision).
    expect(mocks.listInboxThreads.mock.calls).toEqual([
      [{ inboxId: INBOX_ID, limit: 20, folders: ["inbox", "archive"] }],
    ]);
    const [received] = (await mocks.listInboxThreads()).data;
    mocks.listInboxThreads.mockClear().mockResolvedValue({
      data: [{ ...received, id: "sent-1", to: ["bob@customer.test"] }],
      has_more: false,
    });
    for (let read = 0; read < 2; read += 1) {
      const sent = await app.request(`/${MAILBOX_ID}/threads?folder=sent`);
      expect((await sent.json()).data.threads).toMatchObject([
        { id: "sent-1", to: ["bob@customer.test"] },
      ]);
    }
    expect(mocks.listInboxThreads.mock.calls).toEqual([
      [{ inboxId: INBOX_ID, limit: 20, folders: ["sent"] }],
    ]);
    const inbox = await app.request(`/${MAILBOX_ID}/threads`);
    expect((await inbox.json()).data.threads[0].id).toBe(received.id);
  });

  it("flags caution from failed checks of this Mailbox only", async () => {
    mocks.mailboxEmailFindMany.mockResolvedValue([
      { resendThreadId: "thread-1" },
    ]);
    const body = await (
      await createApp(session).request(`/${MAILBOX_ID}/threads`)
    ).json();
    expect(body.data.threads[0].caution).toBe(true);
    expect(mocks.mailboxEmailFindMany.mock.calls[0]?.[0].where).toMatchObject({
      mailboxId: MAILBOX_ID,
      direction: "inbound",
      senderCheck: { in: ["mismatch", "unverified"] },
    });
  });

  it.each(["verified", "mismatch", "unverified", "unchecked"])(
    "says nothing about one email's sender when Core recorded %s",
    async (senderCheck) => {
      mocks.mailboxEmailFindMany.mockResolvedValue([
        {
          resendEmailId: "email-a",
          senderCheck,
          guard: null,
          recipients: [],
          receivedAt: new Date("2026-12-20T10:00:00.000Z"),
        },
      ]);
      const body = await (
        await createApp(session).request(`/${MAILBOX_ID}/threads/thread-1`)
      ).json();
      expect(body.data.emails[0].from).toBe("Ann <ann@customer.test>");
      expect(body.data.emails[0]).not.toHaveProperty("senderCheck");
      expect(JSON.stringify(body)).not.toMatch(/verified|mismatch|unchecked/);
    },
  );

  it.each([
    "..%2F..%2Femails",
    "a%2Fb",
    "..",
    "a%3Fx",
    "a%23x",
    "a.b",
    "%252e",
  ])("never sends the thread id %s to Resend", async (threadId) => {
    const response = await createApp(session).request(
      `/${MAILBOX_ID}/threads/${threadId}`,
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(mocks.listInboxThreadMessages).not.toHaveBeenCalled();
  });

  it("treats a thread cached by an earlier release as a miss", async () => {
    mocks.cache.set(
      `mailbox-thread:${MAILBOX_ID}:thread-1`,
      JSON.stringify({
        at: Date.now(),
        value: { emails: [{ id: "email-old", text: "x".repeat(5_000_000) }] },
      }),
    );
    const response = await createApp(session).request(
      `/${MAILBOX_ID}/threads/thread-1`,
    );
    expect(response.status).toBe(200);
    expect(
      (await response.json()).data.emails.map((e: { id: string }) => e.id),
    ).toEqual(["email-a"]);
  });

  it.each(["", "?folder=sent"])(
    "says the inbox was deleted in Resend, asking again each time (%s)",
    async (query) => {
      rosterLookup(USER_ID);
      for (const mailbox of mocks.mailboxes) mailbox.rosterAccess = "reply";
      const app = createApp(session);
      const read = async () => {
        const response = await app.request(`/${MAILBOX_ID}/threads${query}`);
        expect(response.status).toBe(200);
        return (await response.json()).data;
      };
      mocks.listInboxThreads.mockRejectedValueOnce(
        Object.assign(new Error("Not found"), { statusCode: 404 }),
      );
      mocks.getInbox.mockRejectedValueOnce(
        Object.assign(new Error("Inbox not found"), { statusCode: 404 }),
      );
      expect(await read()).toEqual({
        threads: [],
        nextCursor: null,
        inboxDeleted: true,
      });
      expect(mocks.captureException).not.toHaveBeenCalled();
      const next = await read();
      expect(next.threads).toHaveLength(1);
      expect(next.inboxDeleted).toBeUndefined();
    },
  );

  it.each([
    ["still has the inbox", () => {}, 503],
    [
      "does not say whether it has the inbox",
      () =>
        mocks.getInbox.mockRejectedValue(
          Object.assign(new Error("Internal error"), { statusCode: 500 }),
        ),
      503,
    ],
    [
      "cannot be asked for the inbox",
      () => mocks.takeSlot.mockResolvedValueOnce(true).mockResolvedValue(false),
      429,
    ],
  ])(
    "calls no inbox deleted for a list 404 when Resend %s",
    async (_case, arrange, status) => {
      if (status === 503)
        expectCoreLog("warn", "Could not refresh a Mailbox from Resend");
      mocks.listInboxThreads.mockRejectedValue(
        Object.assign(new Error("Not found"), { statusCode: 404 }),
      );
      arrange();
      const response = await createApp(session).request(
        `/${MAILBOX_ID}/threads`,
      );
      expect(response.status).toBe(status);
      expect(mocks.captureException).not.toHaveBeenCalled();
    },
  );

  it("answers a dead cursor 503 while Resend still has the inbox", async () => {
    expectCoreLog("warn", "Could not refresh a Mailbox from Resend");
    mocks.listInboxThreads.mockRejectedValue(
      Object.assign(new Error("Not found"), { statusCode: 404 }),
    );
    const response = await createApp(session).request(
      `/${MAILBOX_ID}/threads?cursor=thread-moved`,
    );
    expect(response.status).toBe(503);
    expect(mocks.getInbox).toHaveBeenCalledExactlyOnceWith(INBOX_ID);
    expect(mocks.listInboxThreads).toHaveBeenCalledOnce();
    expect(mocks.captureException).not.toHaveBeenCalled();
  });

  it("says the inbox was deleted behind a dead cursor, whatever is cached", async () => {
    const app = createApp(session);
    await app.request(`/${MAILBOX_ID}/threads`);
    const gone = Object.assign(new Error("Not found"), { statusCode: 404 });
    mocks.listInboxThreads.mockRejectedValue(gone);
    mocks.getInbox.mockRejectedValue(gone);
    const response = await app.request(
      `/${MAILBOX_ID}/threads?cursor=thread-1`,
    );
    expect((await response.json()).data).toMatchObject({ inboxDeleted: true });
    expect(mocks.getInbox).toHaveBeenCalledWith(INBOX_ID);
  });

  it("answers 429 without calling Resend when the window is full and nothing is cached", async () => {
    mocks.takeSlot.mockResolvedValue(false);
    const response = await createApp(session).request(`/${MAILBOX_ID}/threads`);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("1");
    expect(mocks.listInboxThreads).not.toHaveBeenCalled();
  });

  it("waits for the window only when there is nothing to show", async () => {
    const app = createApp(session);
    const paths = ["/threads", "/threads/thread-1"];
    const waits = () => mocks.takeSlot.mock.calls.map(([seconds]) => seconds);
    for (const path of [...paths, "/threads?cursor=thread-1"])
      await app.request(`/${MAILBOX_ID}${path}`);
    expect(waits()).toEqual([2, 2, 2]);

    // Stale copies are served at once and refreshed without waiting.
    mocks.takeSlot.mockClear();
    for (const [key, value] of mocks.cache)
      mocks.cache.set(
        key,
        JSON.stringify({ ...JSON.parse(value), at: Date.now() - 601_000 }),
      );
    for (const path of paths) await app.request(`/${MAILBOX_ID}${path}`);
    await vi.waitFor(() => expect(waits()).toEqual([0, 0]));
  });

  it("serves the cached first page without asking Resend again", async () => {
    const app = createApp(session);
    await app.request(`/${MAILBOX_ID}/threads`);
    await app.request(`/${MAILBOX_ID}/threads`);
    expect(mocks.listInboxThreads).toHaveBeenCalledTimes(1);
    expect(mocks.listInboxThreads.mock.calls[0]?.[0]).toMatchObject({
      inboxId: INBOX_ID,
    });
  });
});

describe("Mailbox reads: bounds and failures", () => {
  /** Vercel refuses a larger function response. */
  const VERCEL_RESPONSE_BYTES = 4_500_000;

  /** A Resend thread of `emails`, oldest first, paged by `after` and `limit`. */
  function resendThread(emails: Record<string, unknown>[]) {
    const all = emails.map((email, index) => ({
      id: `email-${index}`,
      direction: "inbound",
      from: "Ann <ann@customer.test>",
      to: ["sales@cmo.test"],
      cc: [],
      reply_to: [],
      subject: "Hello",
      text: "Hi",
      html: "",
      received_at: new Date(Date.UTC(2026, 11, 20) + index).toISOString(),
      ...email,
    }));
    mocks.listInboxThreadMessages.mockImplementation(
      async ({ after, limit }: { after?: string; limit: number }) => {
        const start = after ? all.findIndex(({ id }) => id === after) + 1 : 0;
        const data = all.slice(start, start + limit);
        return {
          object: "list",
          has_more: start + limit < all.length,
          data,
        };
      },
    );
  }

  async function readPage(cursor?: string) {
    const response = await createApp(session).request(
      `/${MAILBOX_ID}/threads/thread-1${cursor ? `?cursor=${cursor}` : ""}`,
    );
    const body = await response.text();
    return { response, bytes: Buffer.byteLength(body), body: JSON.parse(body) };
  }

  it("pages a large thread within Vercel's response limit, losing no email", async () => {
    resendThread(
      Array.from({ length: 120 }, () => ({ text: "ä".repeat(60_000) })),
    );
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const { response, bytes, body } = await readPage(cursor);
      expect(response.status).toBe(200);
      expect(bytes).toBeLessThan(VERCEL_RESPONSE_BYTES);
      ids.push(...body.data.emails.map((email: { id: string }) => email.id));
      cursor = body.data.nextCursor ?? undefined;
    } while (cursor);
    expect(ids).toEqual(Array.from({ length: 120 }, (_, i) => `email-${i}`));
    for (const value of mocks.cache.values())
      expect(Buffer.byteLength(value)).toBeLessThan(VERCEL_RESPONSE_BYTES);
  });

  it("keeps the first page when the window fills before the next one", async () => {
    resendThread(Array.from({ length: 120 }, () => ({})));
    mocks.takeSlot.mockResolvedValueOnce(true).mockResolvedValue(false);
    const first = await readPage();
    expect(first.response.status).toBe(200);
    expect(first.body.data.emails[0].id).toBe("email-0");
    const next = await readPage(first.body.data.nextCursor);
    expect(next.response.status).toBe(429);
    // The first page still answers, from the cache.
    expect((await readPage()).body).toMatchObject({ data: first.body.data });
  });

  it("shortens one oversized email in every field and says so", async () => {
    // The worst case for JSON: each control character takes six bytes.
    const huge = "\u0001".repeat(5_000_000);
    resendThread([
      {
        from: huge,
        subject: huge,
        text: huge,
        to: Array.from({ length: 5_000 }, () => huge.slice(0, 5_000)),
        cc: Array.from({ length: 5_000 }, () => huge.slice(0, 5_000)),
        reply_to: Array.from({ length: 5_000 }, () => huge.slice(0, 5_000)),
      },
      { text: "short" },
    ]);
    const { bytes, body } = await readPage();
    expect(bytes).toBeLessThan(VERCEL_RESPONSE_BYTES);
    expect(body.data.emails[0].truncated).toBe(true);
    const next = await readPage(body.data.nextCursor);
    expect(next.body.data.emails).toMatchObject([
      { id: "email-1", text: "short", truncated: false },
    ]);
  });

  it("asks again for a cached thread that misses a sent reply, and says so until it shows", async () => {
    resendThread([{}]);
    await readPage();
    const sentAt = new Date();
    const sent = {
      id: "row-1",
      resendEmailId: "email-1",
      guard: null,
      deliveryProblem: "bounced",
      deliveredAt: null,
      recipients: [],
      receivedAt: sentAt,
      sentBy: { id: "bea", name: "Bea", members: [{ id: "m1" }] },
    };
    // The list by thread names the reply; the lookup by page ids comes second.
    mocks.mailboxEmailFindMany.mockImplementation(async ({ where }) =>
      "OR" in where || where.resendEmailId.in.includes("email-1") ? [sent] : [],
    );
    const waiting = [
      { sentByName: "Bea", sentAt: sentAt.toISOString(), confirmed: true },
    ];
    expect((await readPage()).body.data.unlisted).toMatchObject(waiting);
    // A copy read seconds ago is not asked for again.
    expect(mocks.listInboxThreadMessages).toHaveBeenCalledTimes(1);

    for (const [key, value] of mocks.cache)
      mocks.cache.set(
        key,
        JSON.stringify({ ...JSON.parse(value), at: Date.now() - 11_000 }),
      );
    // Resend down: the old copy, still with the notice.
    mocks.takeSlot.mockResolvedValueOnce(false);
    expect((await readPage()).body.data.unlisted).toMatchObject(waiting);

    resendThread([{}, { direction: "outbound" }]);
    expect((await readPage()).body.data).toMatchObject({
      emails: [
        { id: "email-0", deliveryProblem: null, delivered: false },
        {
          id: "email-1",
          sentByName: "Bea",
          sentByUserId: "bea",
          deliveryProblem: "bounced",
          delivered: false,
        },
      ],
      unlisted: [],
    });
  });

  it("says an email was delivered unless a problem is known", async () => {
    resendThread([{ direction: "outbound" }, { direction: "outbound" }]);
    mocks.mailboxEmailFindMany.mockResolvedValue(
      [null, "complained"].map((deliveryProblem, index) => ({
        resendEmailId: `email-${index}`,
        deliveredAt: new Date(),
        deliveryProblem,
        recipients: [],
        receivedAt: new Date(),
        sentBy: null,
      })),
    );
    expect((await readPage()).body.data.emails).toMatchObject([
      { id: "email-0", delivered: true },
      { id: "email-1", delivered: false },
    ]);
  });

  it("serves a thread that Resend did not know a moment ago", async () => {
    mocks.listInboxThreadMessages.mockRejectedValueOnce(
      Object.assign(new Error("Resend inbox thread email list failed"), {
        statusCode: 404,
      }),
    );
    const app = createApp(session);
    expect((await app.request(`/${MAILBOX_ID}/threads/thread-1`)).status).toBe(
      404,
    );
    expect((await app.request(`/${MAILBOX_ID}/threads/thread-1`)).status).toBe(
      200,
    );
    expect(
      [...mocks.cache.keys()].filter((key) => key.includes("thread-1")),
    ).toHaveLength(1);
  });

  it("keeps at most 20 cached pages per Mailbox, however many threads are opened", async () => {
    rosterLookup(USER_ID, [], [MAILBOX_ID]);
    const app = createApp(session);
    await app.request(`/${MAILBOX_ID}/threads`);
    await app.request(`/${MAILBOX_ID}/threads?folder=sent`);
    for (let index = 0; index < 25; index += 1)
      expect(
        (await app.request(`/${MAILBOX_ID}/threads/thread-${index}`)).status,
      ).toBe(200);
    const cachedPages = [...mocks.cache.keys()].filter((key) =>
      key.includes(MAILBOX_ID),
    );
    expect(cachedPages).toHaveLength(20);
    expect(mocks.cache.has(`mailbox-thread:v5:${MAILBOX_ID}:thread-24`)).toBe(
      true,
    );
    expect(mocks.cache.has(`mailbox-thread:v5:${MAILBOX_ID}:thread-0`)).toBe(
      false,
    );
  });

  it("answers a cold Resend failure 503 without Sentry or mail content", async () => {
    const canary = "canary-reader-19@customer.test";
    const logged = expectCoreLog("warn", "Could not refresh a Mailbox", 3);
    mocks.listInboxThreads.mockRejectedValue(
      Object.assign(new Error(`Resend failed for ${canary}`), {
        statusCode: 500,
      }),
    );
    mocks.listInboxThreadMessages.mockRejectedValue(
      Object.assign(new Error(`Resend failed for ${canary}`), {
        statusCode: 502,
      }),
    );
    const app = createApp(session);
    for (const path of [
      `/${MAILBOX_ID}/threads`,
      `/${MAILBOX_ID}/threads?cursor=thread-0`,
      `/${MAILBOX_ID}/threads/thread-1`,
    ]) {
      const response = await app.request(path);
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain(canary);
    }
    expect(mocks.captureException).not.toHaveBeenCalled();
    expect(JSON.stringify(logged)).not.toContain(canary);
  });
});

describe("Mailbox routes: a roster row grants one Mailbox", () => {
  it("reads the granted Mailbox and answers 404 for the other one in the same Workspace", async () => {
    rosterLookup(USER_ID, [MAILBOX_ID]);
    const app = createApp(session);
    expect((await app.request(`/${MAILBOX_ID}/threads`)).status).toBe(200);
    expect((await app.request(`/${MAILBOX_ID}/threads/thread-1`)).status).toBe(
      200,
    );
    expect((await app.request(`/${OTHER_MAILBOX_ID}/threads`)).status).toBe(
      404,
    );
    expect(
      (await app.request(`/${OTHER_MAILBOX_ID}/threads/thread-1`)).status,
    ).toBe(404);
    for (const call of [
      ...mocks.listInboxThreads.mock.calls,
      ...mocks.listInboxThreadMessages.mock.calls,
    ])
      expect(call[0].inboxId).toBe(INBOX_ID);
  });
});

describe("Mailbox routes: reviewer gap cases", () => {
  it("keeps two Mailboxes' warm thread lists apart", async () => {
    mocks.listInboxThreads.mockImplementation(
      async ({ inboxId }: { inboxId: string }) => ({
        object: "list",
        has_more: false,
        data: [
          {
            id: `thread-of-${inboxId}`,
            subject: "Hello",
            from: "Ann <ann@customer.test>",
            received_at: "2026-12-20T10:00:00Z",
            email_count: 1,
          },
        ],
      }),
    );
    const app = createApp(session);
    const ids = async (mailboxId: string) =>
      (
        await (await app.request(`/${mailboxId}/threads`)).json()
      ).data.threads.map((thread: { id: string }) => thread.id);
    for (let round = 0; round < 2; round += 1) {
      expect(await ids(MAILBOX_ID)).toEqual([`thread-of-${INBOX_ID}`]);
      expect(await ids(OTHER_MAILBOX_ID)).toEqual([
        `thread-of-${OTHER_INBOX_ID}`,
      ]);
    }
    expect(mocks.listInboxThreads).toHaveBeenCalledTimes(2);
  });

  it("answers as if Mailboxes did not exist without a Workspace", async () => {
    const app = createApp(session, null);
    expect(await (await app.request("/availability")).json()).toMatchObject({
      data: { enabled: false },
    });
    for (const path of ROUTES.slice(1))
      expect((await app.request(path)).status).toBe(404);
  });

  describe("shared with everyone", () => {
    beforeEach(() => {
      rosterLookup("someone-else", [], [MAILBOX_ID]);
    });

    it("opens that Mailbox, and no other, to a member on no roster", async () => {
      const app = createApp(session);
      for (const path of ROUTES)
        expect((await app.request(path)).status).toBe(200);
      expect(await (await app.request("/availability")).json()).toMatchObject({
        data: { enabled: true, canManage: false },
      });
      expect((await (await app.request("/")).json()).data).toEqual({
        mailboxes: [
          expect.objectContaining({ id: MAILBOX_ID, access: "reply" }),
        ],
      });
      for (const path of ["threads", "threads/thread-1"])
        expect((await app.request(`/${OTHER_MAILBOX_ID}/${path}`)).status).toBe(
          404,
        );
    });

    it.each(refused)("still refuses a %s", async (_kind, auth) => {
      const app = createApp(auth);
      expect(await (await app.request("/availability")).json()).toMatchObject({
        data: { enabled: false },
      });
      for (const path of ROUTES.slice(1))
        expect((await app.request(path)).status).toBe(404);
    });

    it.each([
      ["the domain is unset", () => (mocks.env.MAILBOX_DOMAIN = undefined)],
      [
        "the email is unverified",
        () =>
          mocks.person.mockResolvedValue(
            person("member", { emailVerified: false }),
          ),
      ],
      [
        "the person left the Organization",
        () => mocks.person.mockResolvedValue(person("member", { members: [] })),
      ],
      ["sharing was switched off", () => rosterLookup("someone-else")],
    ])("closes at once when %s", async (_case, arrange) => {
      const app = createApp(session);
      expect((await app.request(`/${MAILBOX_ID}/threads`)).status).toBe(200);
      arrange();
      expect(await (await app.request("/availability")).json()).toMatchObject({
        data: { enabled: false },
      });
      for (const path of ROUTES.slice(1))
        expect((await app.request(path)).status).toBe(404);
    });
  });

  it("finds a Mailbox by its id in any letter case, as PostgreSQL does", async () => {
    const app = createApp(session);
    for (const path of ["threads", "threads/thread-1"])
      expect(
        (await app.request(`/${MAILBOX_ID.toUpperCase()}/${path}`)).status,
      ).toBe(200);
  });

  it("decides every route in one statement, repeated whole after a mail read", async () => {
    const app = createApp(session);
    for (const path of ROUTES) {
      mocks.queryRaw.mockClear();
      await app.request(path);
      expect(mocks.queryRaw).toHaveBeenCalledTimes(
        path.includes("/threads") ? 2 : 1,
      );
    }
  });

  it.each(["PROVISIONING", "CLOSING"])(
    "answers 404 for a %s Mailbox, on the roster or shared",
    async (state) => {
      for (const shared of [[], [MAILBOX_ID]]) {
        rosterLookup(USER_ID, [MAILBOX_ID], shared);
        mocks.mailboxes = mocks.mailboxes.map((row) => ({ ...row, state }));
        const app = createApp(session);
        expect((await app.request(`/${MAILBOX_ID}/threads`)).status).toBe(404);
        expect((await app.request("/")).status).toBe(404);
      }
    },
  );
});

describe("Mailbox email: HTML and attachments", () => {
  const EMAIL = `/${MAILBOX_ID}/threads/thread-1/emails/email-a`;
  const get = (path: string) => createApp(session).request(path);

  async function listed() {
    mocks.listInboxThreadMessages.mockResolvedValue({
      object: "list",
      has_more: false,
      data: [
        {
          from: "Ann <ann@customer.test>",
          to: [],
          cc: [],
          reply_to: [],
          subject: "Hello",
          text: "Hi",
          received_at: "2026-12-20T10:00:00Z",
          ...inboxEmail,
        },
      ],
    });
    const response = await get(`/${MAILBOX_ID}/threads/thread-1`);
    return (await response.json()).data.emails[0];
  }

  it("reads the raw HTML through the Mailbox's own inbox, and cuts a huge one", async () => {
    expect(await (await get(`${EMAIL}/html`)).json()).toMatchObject({
      data: { html: inboxEmail.html, truncated: false },
    });
    expect(mocks.getInboxThreadMessage).toHaveBeenCalledWith({
      inboxId: INBOX_ID,
      threadId: "thread-1",
      emailId: "email-a",
    });
    inboxEmail.html = "\u0001".repeat(2_000_000);
    const body = await (await get(`${EMAIL}/html`)).text();
    expect(Buffer.byteLength(body)).toBeLessThan(4_500_000);
    expect(JSON.parse(body).data.truncated).toBe(true);
  });

  it("streams a listed file as a download that is never stored", async () => {
    const response = await get(`${EMAIL}/attachments/att-pdf`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("file bytes");
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": "application/pdf",
      "content-disposition":
        "attachment; filename=\"offer.pdf\"; filename*=UTF-8''offer.pdf",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'",
      "cache-control": "private, no-store",
    });
    expect(JSON.stringify([...response.headers])).not.toContain("resend");
    expect(mocks.streamAttachment).toHaveBeenCalledWith({
      emailId: "email-a",
      attachmentId: "att-pdf",
      maxBytes: 10 * 1024 * 1024,
      signal: expect.any(AbortSignal),
    });
    expect(mocks.cache.size).toBe(0);
    // Both Resend calls count against the Mailbox window.
    expect(mocks.takeSlot).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      "another Mailbox's email",
      `/${OTHER_MAILBOX_ID}/threads/thread-1/emails/email-a`,
      "att-pdf",
    ],
    [
      "an email of another thread",
      `/${MAILBOX_ID}/threads/thread-2/emails/email-a`,
      "att-pdf",
    ],
    [
      "an email the thread does not have",
      `/${MAILBOX_ID}/threads/thread-1/emails/email-b`,
      "att-pdf",
    ],
    ["a file the email does not have", EMAIL, "att-other"],
    ["a file the rules leave out", EMAIL, "att-exe"],
  ])("answers 404 for %s", async (_case, email, attachmentId) => {
    inboxEmail.attachments.push({
      id: "att-exe",
      filename: "setup.exe",
      size: 1,
    });
    const response = await get(`${email}/attachments/${attachmentId}`);
    expect(response.status).toBe(404);
    if (email !== EMAIL) expect((await get(`${email}/html`)).status).toBe(404);
    expect(mocks.streamAttachment).not.toHaveBeenCalled();
  });

  it.each([
    ["the reader left the roster", () => rosterLookup("someone-else")],
    ["the Mailbox was disconnected", () => (mocks.mailboxes = [])],
    [
      "the Mailbox holds another inbox",
      () =>
        (mocks.mailboxes = mocks.mailboxes.map((mailbox) => ({
          ...mailbox,
          resendInboxId: "inbox-c",
        }))),
    ],
  ])("serves nothing when %s while Resend answered", async (_case, change) => {
    mocks.getInboxThreadMessage.mockImplementationOnce(async () => {
      change();
      return inboxEmail;
    });
    const html = await get(`${EMAIL}/html`);
    expect(html.status).toBe(404);
    expect(await html.text()).not.toContain("tracker.test");

    rosterLookup(USER_ID);
    mocks.streamAttachment.mockImplementationOnce(async () => {
      change();
      return new Response("file bytes");
    });
    const file = await get(`${EMAIL}/attachments/att-pdf`);
    expect(file.status).toBe(404);
    expect(await file.text()).not.toContain("file bytes");
    // The open download is closed, not left running.
    expect(mocks.streamAttachment.mock.calls[0]?.[0].signal.aborted).toBe(true);
  });

  it("breaks off a file that grows past the cap", async () => {
    mocks.streamAttachment.mockResolvedValue(
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(new Error("Response body exceeds the cap"));
          },
        }),
      ),
    );
    const response = await get(`${EMAIL}/attachments/att-pdf`);
    await expect(response.arrayBuffer()).rejects.toThrow("exceeds the cap");
  });

  it("answers 429 when the window stays full and 503 without mail content when Resend fails", async () => {
    mocks.takeSlot.mockResolvedValue(false);
    for (const path of CLICK_ROUTES) expect((await get(path)).status).toBe(429);
    expect(mocks.getInboxThreadMessage).not.toHaveBeenCalled();

    mocks.takeSlot.mockResolvedValue(true);
    const canary = "https://files.resend.test/canary-signature";
    const logged = expectCoreLog("warn", "Could not refresh a Mailbox");
    mocks.streamAttachment.mockRejectedValue(
      Object.assign(new Error(canary), { statusCode: 403 }),
    );
    const response = await get(`${EMAIL}/attachments/att-pdf`);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain(canary);
    expect(JSON.stringify(logged)).not.toContain("canary");
    expect(mocks.captureException).not.toHaveBeenCalled();
  });

  it("lists what can be downloaded, inline images included, and names the rest", async () => {
    inboxEmail.attachments = [
      { id: "a1", filename: "offer.pdf", size: 1_000 },
      { id: "a2", filename: "image001.png", size: null },
      { id: "a3", filename: "page.html", size: 10 },
      { id: "a4", filename: "setup.exe", size: 10 },
      { id: "a5", filename: "big.zip", size: 10 * 1024 * 1024 + 1 },
      { id: "a6", filename: null, size: 10 },
      { id: "a7", filename: "logo.svg", size: 10 },
      { id: "a8", filename: "notes.txt", size: 10 },
      { id: "a9", filename: "sixth.pdf", size: 10 },
    ];
    expect(await listed()).toMatchObject({
      hasHtml: true,
      attachments: [
        { id: "a1", filename: "offer.pdf", contentType: "application/pdf" },
        { id: "a2", filename: "image001.png", size: null },
        { id: "a3", filename: "page.html.txt", contentType: "text/plain" },
        { id: "a7", filename: "logo.svg.txt", contentType: "text/plain" },
        { id: "a8", filename: "notes.txt", contentType: "text/plain" },
      ],
      attachmentsLeftOut: [
        "setup.exe",
        "big.zip",
        "a file (application/octet-stream)",
        "sixth.pdf",
      ],
      // Only the type counts: a forward sends the others too.
      forwardFiles: inboxEmail.attachments.map(({ filename }) => ({
        filename: filename ?? "attachment",
        allowed: filename !== null && filename !== "setup.exe",
      })),
    });
    const active = await get(`${EMAIL}/attachments/a3`);
    expect(active.headers.get("content-type")).toMatch(/^text\/plain/);
    expect(active.headers.get("content-disposition")).toContain(
      'filename="page.html.txt"',
    );
  });

  it("offers no file of an email the Mailbox sent", async () => {
    inboxEmail.direction = "outbound";
    expect(await listed()).toMatchObject({
      attachments: [],
      attachmentsLeftOut: ["offer.pdf"],
    });
    expect((await get(`${EMAIL}/attachments/att-pdf`)).status).toBe(404);
  });

  it.each([
    ["../../etc/offer.pdf", "offer.pdf"],
    ["C:\\Users\\ann\\offer.pdf", "offer.pdf"],
    ["of\u0000fer\r\nSet-Cookie: a=b.pdf", "offerSet-Cookie_ a=b.pdf"],
    ["offer\u202Efdp.pdf", "offerfdp.pdf"],
    [`${"a".repeat(300)}.pdf`, `${"a".repeat(106)}.pdf`],
  ])("saves %j under a safe name", async (filename, saved) => {
    inboxEmail.attachments = [{ id: "att-pdf", filename, size: 1 }];
    const response = await get(`${EMAIL}/attachments/att-pdf`);
    expect(response.headers.get("content-disposition")).toContain(
      `attachment; filename="${saved}"; filename*=UTF-8''${encodeURIComponent(saved)}`,
    );
  });

  it.each([
    "setup.exe.",
    "setup.exe ",
    "setup.exe\u200B",
    "report.pdf.exe",
    "run.bat",
    "noextension",
    `${"a".repeat(300)}.exe`,
  ])("leaves out %j", async (filename) => {
    inboxEmail.attachments = [{ id: "att-pdf", filename, size: 1 }];
    expect((await get(`${EMAIL}/attachments/att-pdf`)).status).toBe(404);
  });

  it("cannot be cut down to an executable's name", async () => {
    // The header helper cuts at 120 characters and 240 encoded bytes.
    for (const filename of [
      `${"a".repeat(116)}.exe.pdf`,
      `${"語".repeat(26)}aa.exe.pdf`,
    ]) {
      inboxEmail.attachments = [{ id: "att-pdf", filename, size: 1 }];
      const response = await get(`${EMAIL}/attachments/att-pdf`);
      expect(response.headers.get("content-disposition")).toMatch(
        /\.pdf"; filename\*=UTF-8''.*\.pdf$/,
      );
    }
  });

  it("bounds an email with thousands of files", async () => {
    inboxEmail.attachments = Array.from({ length: 5_000 }, (_, index) => ({
      id: `a${index}`,
      filename: `${"x".repeat(5_000)}.exe`,
      size: 1,
    }));
    const email = await listed();
    expect(email.attachmentsLeftOut).toHaveLength(50);
    expect(email.forwardFiles).toHaveLength(51);
    expect(email.truncated).toBe(true);
  });
});

describe("Mailbox unread state", () => {
  const THROUGH = "2026-12-20T10:00:00.000Z";

  function markRead(
    app: ReturnType<typeof createApp>,
    mailboxId = MAILBOX_ID,
    body: unknown = { through: THROUGH },
  ) {
    return app.request(`/${mailboxId}/threads/thread-1/read`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  it("says which threads are unread, and reading one changes nothing", async () => {
    const app = createApp(session);
    const list = async () =>
      (await (await app.request(`/${MAILBOX_ID}/threads`)).json()).data;
    const thread = async () =>
      (await (await app.request(`/${MAILBOX_ID}/threads/thread-1`)).json())
        .data;
    expect((await list()).threads).toMatchObject([{ unread: false }]);
    expect(await thread()).toMatchObject({ unreadThrough: null });

    // From the cache now: the unread state is never cached with the mail.
    mocks.unreadThreads.mockResolvedValue(
      new Map([["thread-1", new Date(THROUGH)]]),
    );
    expect((await list()).threads).toMatchObject([{ unread: true }]);
    expect(mocks.unreadThreads).toHaveBeenLastCalledWith(USER_ID, MAILBOX_ID, [
      "thread-1",
    ]);
    mocks.readUntil.mockResolvedValue(new Date("2026-12-20T09:00:00.000Z"));
    mocks.mailboxEmailFindMany.mockImplementation(async ({ where }) =>
      "OR" in where || !where.resendEmailId
        ? []
        : [
            {
              resendEmailId: "email-a",
              direction: "inbound",
              guard: null,
              recipients: [],
              receivedAt: new Date(THROUGH),
              sentBy: null,
            },
          ],
    );
    expect(await thread()).toMatchObject({
      unreadThrough: THROUGH,
      emails: [{ unread: true }],
    });
    expect(mocks.readUntil).toHaveBeenLastCalledWith(
      USER_ID,
      MAILBOX_ID,
      "thread-1",
    );
    // A cached page without the newest mail marks only what it shows.
    mocks.unreadThreads.mockResolvedValue(
      new Map([["thread-1", new Date("2026-12-20T11:00:00.000Z")]]),
    );
    expect(await thread()).toMatchObject({ unreadThrough: THROUGH });
    expect(mocks.listInboxThreads).toHaveBeenCalledOnce();
    expect(mocks.markRead).not.toHaveBeenCalled();
  });

  it("marks a thread read for the caller, without asking Resend", async () => {
    const response = await markRead(createApp(session));
    expect(response.status).toBe(204);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.markRead).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      MAILBOX_ID,
      "thread-1",
      THROUGH,
    );
    expect(mocks.listInboxThreadMessages).not.toHaveBeenCalled();
  });

  it.each(refused)("lets no %s mark one read", async (_kind, auth) => {
    expect((await markRead(createApp(auth))).status).toBe(404);
    expect(mocks.markRead).not.toHaveBeenCalled();
  });

  it("answers 404 to anyone who does not read the Mailbox, a manager included", async () => {
    mocks.person.mockResolvedValue(person("admin"));
    rosterLookup(USER_ID, [OTHER_MAILBOX_ID]);
    expect((await markRead(createApp(session))).status).toBe(404);
    expect(mocks.markRead).not.toHaveBeenCalled();
  });

  it("refuses a time that is not one", async () => {
    const app = createApp(session);
    for (const body of [{}, { through: "yesterday" }])
      expect((await markRead(app, MAILBOX_ID, body)).status).toBe(422);
    expect(mocks.markRead).not.toHaveBeenCalled();
  });
});
