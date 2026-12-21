import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import type { WorkspaceContext } from "@/middleware/workspace";
import { expectCoreLog } from "@/test/core-log";

import mountThreadGet from "./[id]/threads/[threadId]/get";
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
    MAILBOX_ALLOWLIST: ["reader@example.com", "admin@example.com"],
    MAILBOX_DOMAIN: "cmo.test",
  } as { MAILBOX_ALLOWLIST: string[]; MAILBOX_DOMAIN: string | undefined },
  userFindUnique: vi.fn(),
  mailboxFindFirst: vi.fn(),
  mailboxFindMany: vi.fn(),
  mailboxEmailFindMany: vi.fn(),
  mailboxEmailGroupBy: vi.fn(),
  listInboxThreads: vi.fn(),
  listInboxThreadMessages: vi.fn(),
  takeSlot: vi.fn(),
  cache: new Map<string, string>(),
  zsets: new Map<string, Map<string, number>>(),
  captureException: vi.fn(),
}));

/** The Redis commands the thread cache uses, over `mocks.cache` and `mocks.zsets`. */
function fakeRedis() {
  const zset = (key: string) => {
    const members = mocks.zsets.get(key) ?? new Map<string, number>();
    mocks.zsets.set(key, members);
    return members;
  };
  return {
    status: "ready",
    multi() {
      const ops: (() => void)[] = [];
      const chain = {
        set: (key: string, value: string) => {
          ops.push(() => mocks.cache.set(key, value));
          return chain;
        },
        zadd: (key: string, score: number, member: string) => {
          ops.push(() => zset(key).set(member, score));
          return chain;
        },
        expire: () => chain,
        zrem: (key: string, ...members: string[]) => {
          ops.push(() => {
            for (const member of members) zset(key).delete(member);
          });
          return chain;
        },
        del: (...keys: string[]) => {
          ops.push(() => {
            for (const key of keys) mocks.cache.delete(key);
          });
          return chain;
        },
        exec: async () => {
          for (const op of ops) op();
          return [];
        },
      };
      return chain;
    },
    zrange: async (key: string, start: number, stop: number) => {
      const members = [...zset(key).entries()]
        .toSorted((a, b) => a[1] - b[1])
        .map(([member]) => member);
      const end = stop < 0 ? members.length + stop + 1 : stop + 1;
      return members.slice(start, Math.max(0, end));
    },
  };
}

vi.mock("@/config/env", () => ({ getEnv: () => mocks.env }));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    user: { findUnique: mocks.userFindUnique },
    mailbox: {
      findFirst: mocks.mailboxFindFirst,
      findMany: mocks.mailboxFindMany,
    },
    mailboxEmail: {
      findMany: mocks.mailboxEmailFindMany,
      groupBy: mocks.mailboxEmailGroupBy,
    },
  },
}));
vi.mock("@/clients/email.client", () => ({
  listInboxThreads: mocks.listInboxThreads,
  listInboxThreadMessages: mocks.listInboxThreadMessages,
}));
vi.mock("@/lib/mailbox/limits", () => ({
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
  return app;
}

function person(role = "member", overrides: Record<string, unknown> = {}) {
  return {
    email: "reader@example.com",
    emailVerified: true,
    members: [{ role }],
    ...overrides,
  };
}

/** The predicate's query decides: a row only for the roster member's own live Mailbox. */
function rosterLookup(
  rosterUserId: string,
  granted: string[] = [MAILBOX_ID, OTHER_MAILBOX_ID],
) {
  mocks.mailboxFindFirst.mockImplementation(
    async ({ where }: { where: Record<string, unknown> }) => {
      const onRoster =
        (where.members as { some: { userId: string } }).some.userId ===
          rosterUserId && granted.includes(where.id as string);
      const ownWorkspace = where.workspaceId === WORKSPACE_ID;
      const live = where.state === "ACTIVE";
      if (!onRoster || !ownWorkspace || !live) return null;
      if (where.id === MAILBOX_ID)
        return {
          id: MAILBOX_ID,
          address: "sales@cmo.test",
          displayName: "Sales",
          resendInboxId: INBOX_ID,
        };
      if (where.id === OTHER_MAILBOX_ID)
        return {
          id: OTHER_MAILBOX_ID,
          address: "press@cmo.test",
          displayName: "Press",
          resendInboxId: OTHER_INBOX_ID,
        };
      return null;
    },
  );
}

const ROUTES = [
  "/availability",
  "/",
  `/${MAILBOX_ID}/threads`,
  `/${MAILBOX_ID}/threads/thread-1`,
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cache.clear();
  mocks.zsets.clear();
  mocks.env.MAILBOX_ALLOWLIST = ["reader@example.com", "admin@example.com"];
  mocks.env.MAILBOX_DOMAIN = "cmo.test";
  mocks.userFindUnique.mockResolvedValue(person());
  rosterLookup(USER_ID);
  mocks.mailboxFindMany.mockResolvedValue([]);
  mocks.mailboxEmailFindMany.mockResolvedValue([]);
  mocks.mailboxEmailGroupBy.mockResolvedValue([]);
  mocks.takeSlot.mockResolvedValue(true);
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

describe("Mailbox routes: who gets in", () => {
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
    [
      "the gate is closed (no domain)",
      () => (mocks.env.MAILBOX_DOMAIN = undefined),
    ],
    ["the allowlist is empty", () => (mocks.env.MAILBOX_ALLOWLIST = [])],
    [
      "the email is not on the list",
      () =>
        mocks.userFindUnique.mockResolvedValue(
          person("member", { email: "else@example.com" }),
        ),
    ],
    [
      "the email is unverified",
      () =>
        mocks.userFindUnique.mockResolvedValue(
          person("member", { emailVerified: false }),
        ),
    ],
    [
      "the caller left the Organization",
      () =>
        mocks.userFindUnique.mockResolvedValue(
          person("member", { members: [] }),
        ),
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
    mocks.userFindUnique.mockResolvedValue(person("admin"));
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

  it("gives a member without a roster row a 404", async () => {
    rosterLookup("someone-else");
    const app = createApp(session);
    expect((await app.request(`/${MAILBOX_ID}/threads`)).status).toBe(404);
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
    mocks.mailboxFindMany.mockResolvedValue([
      {
        id: MAILBOX_ID,
        address: "sales@cmo.test",
        displayName: "Sales",
        state: "ACTIVE",
        members: [{ access: "reply" }],
      },
      {
        id: OTHER_MAILBOX_ID,
        address: "press@cmo.test",
        displayName: "Press",
        state: "ACTIVE",
        members: [],
      },
    ]);
    const member = await (await createApp(session).request("/")).json();
    expect(member.data).toEqual({
      mailboxes: [
        {
          id: MAILBOX_ID,
          address: "sales@cmo.test",
          displayName: "Sales",
          access: "reply",
        },
      ],
    });
    mocks.userFindUnique.mockResolvedValue(person("owner"));
    const manager = await (await createApp(session).request("/")).json();
    expect(
      manager.data.mailboxes.map((m: { access: unknown }) => m.access),
    ).toEqual(["reply", null]);
    expect(manager.data).toMatchObject({ cap: 3, count: 2 });
  });
});

describe("Mailbox threads", () => {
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

  it("shows HTML-only mail as text that loads nothing, marked not checked without a row", async () => {
    const body = await (
      await createApp(session).request(`/${MAILBOX_ID}/threads/thread-1`)
    ).json();
    const [email] = body.data.emails;
    expect(email.text).toContain("Hi");
    expect(email.text).not.toContain("<img");
    expect(email.senderCheck).toBe("unchecked");
  });

  function recorded(
    rows: {
      senderCheck: string;
      guard?: string | null;
      count?: number;
      at: string;
    }[],
  ) {
    // Both shapes, so the old latest-row join would read the same rows.
    mocks.mailboxEmailFindMany.mockResolvedValue(
      rows
        .toSorted((a, b) => b.at.localeCompare(a.at))
        .map((row) => ({
          resendThreadId: "thread-1",
          senderCheck: row.senderCheck,
          guard: row.guard ?? null,
        })),
    );
    mocks.mailboxEmailGroupBy.mockResolvedValue(
      rows.map((row) => ({
        resendThreadId: "thread-1",
        direction: "inbound",
        senderCheck: row.senderCheck,
        guard: row.guard ?? null,
        _count: { _all: row.count ?? 1 },
        _max: { receivedAt: new Date(row.at) },
      })),
    );
  }

  async function listedThread() {
    const body = await (
      await createApp(session).request(`/${MAILBOX_ID}/threads`)
    ).json();
    return body.data.threads[0];
  }

  it("marks a thread verified and folds it when Core checked every email it counts", async () => {
    recorded([
      {
        senderCheck: "verified",
        guard: "auto_reply",
        count: 2,
        at: "2026-12-20T10:00:00Z",
      },
    ]);
    expect(await listedThread()).toMatchObject({
      id: "thread-1",
      from: "Ann <ann@customer.test>",
      senderCheck: "verified",
      automated: true,
    });
  });

  it("does not lend an earlier email's verified mark to a later unrecorded one", async () => {
    // A was verified; B (shown in the summary, count 2) was capped or is pending.
    recorded([
      {
        senderCheck: "verified",
        guard: "auto_reply",
        at: "2026-12-20T09:00:00Z",
      },
    ]);
    expect(await listedThread()).toMatchObject({
      senderCheck: "unchecked",
      automated: false,
    });
  });

  it("does not lend a newer verdict to a summary cached before it", async () => {
    // The cached summary shows A (count 1, no row yet); B's verified row came after.
    await createApp(session).request(`/${MAILBOX_ID}/threads`);
    mocks.listInboxThreads.mockClear();
    mocks.listInboxThreads.mockResolvedValue({
      object: "list",
      has_more: false,
      data: [
        {
          id: "thread-1",
          subject: "Hello",
          from: "Mallory <ann@customer.test>",
          received_at: "2026-12-20T10:00:00Z",
          email_count: 2,
        },
      ],
    });
    recorded([
      {
        senderCheck: "verified",
        at: new Date(Date.now() + 60_000).toISOString(),
      },
      { senderCheck: "verified", at: "2026-12-20T09:00:00Z" },
    ]);
    expect(await listedThread()).toMatchObject({ senderCheck: "unchecked" });
    expect(mocks.listInboxThreads).not.toHaveBeenCalled();
  });

  it("shows the worst check and folds only when every inbound email hit a guard", async () => {
    recorded([
      {
        senderCheck: "verified",
        guard: "auto_reply",
        at: "2026-12-20T09:00:00Z",
      },
      { senderCheck: "mismatch", at: "2026-12-20T10:00:00Z" },
    ]);
    expect(await listedThread()).toMatchObject({
      senderCheck: "mismatch",
      automated: false,
    });
  });

  it("answers 429 without calling Resend when the window is full and nothing is cached", async () => {
    mocks.takeSlot.mockResolvedValue(false);
    const response = await createApp(session).request(`/${MAILBOX_ID}/threads`);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("1");
    expect(mocks.listInboxThreads).not.toHaveBeenCalled();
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
    const app = createApp(session);
    await app.request(`/${MAILBOX_ID}/threads`);
    for (let index = 0; index < 25; index += 1)
      expect(
        (await app.request(`/${MAILBOX_ID}/threads/thread-${index}`)).status,
      ).toBe(200);
    const cachedPages = [...mocks.cache.keys()].filter((key) =>
      key.includes(MAILBOX_ID),
    );
    expect(cachedPages).toHaveLength(20);
    expect(mocks.cache.has(`mailbox-thread:${MAILBOX_ID}:thread-24`)).toBe(
      true,
    );
    expect(mocks.cache.has(`mailbox-thread:${MAILBOX_ID}:thread-0`)).toBe(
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
