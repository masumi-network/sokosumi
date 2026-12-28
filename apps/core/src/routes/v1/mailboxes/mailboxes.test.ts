import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  openSearchCursor,
  sealSearchCursor,
} from "@/lib/mailbox/search-cursor";
import type { AuthenticationContext } from "@/middleware/auth";
import type { WorkspaceContext } from "@/middleware/workspace";
import { expectCoreLog } from "@/test/core-log";

import mountAssigneesGet from "./[id]/assignees/get";
import mountDraftDelete from "./[id]/drafts/[draftId]/delete";
import mountDraftGet from "./[id]/drafts/[draftId]/get";
import mountDraftPut from "./[id]/drafts/[draftId]/put";
import mountDraftTakeOver from "./[id]/drafts/[draftId]/take-over/post";
import mountDraftsGet from "./[id]/drafts/get";
import mountAttachmentGet from "./[id]/threads/[threadId]/emails/[emailId]/attachments/[attachmentId]/get";
import mountEmailHtmlGet from "./[id]/threads/[threadId]/emails/[emailId]/html/get";
import mountThreadGet from "./[id]/threads/[threadId]/get";
import mountNoteDelete from "./[id]/threads/[threadId]/notes/[noteId]/delete";
import mountNotePost from "./[id]/threads/[threadId]/notes/post";
import mountThreadPatch from "./[id]/threads/[threadId]/patch";
import mountReadPost from "./[id]/threads/[threadId]/read/post";
import mountUnreadPost from "./[id]/threads/[threadId]/unread/post";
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
  markUnread: vi.fn(),
  mailboxEmailFindFirst: vi.fn(),
  mailboxEmailFindUnique: vi.fn(),
  threadStates: vi.fn(),
  assignees: vi.fn(),
  setDone: vi.fn(),
  assign: vi.fn(),
  notes: vi.fn(),
  saveNote: vi.fn(),
  notifyNote: vi.fn(),
  clearAlerts: vi.fn(),
  deleteNote: vi.fn(),
  savedDrafts: vi.fn(),
  listDrafts: vi.fn(),
  openDraft: vi.fn(),
  saveDraft: vi.fn(),
  takeOverDraft: vi.fn(),
  discardDraft: vi.fn(),
  getInbox: vi.fn(),
  listInboxThreads: vi.fn(),
  searchInboxThreads: vi.fn(),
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
      findFirst: mocks.mailboxEmailFindFirst,
      findUnique: mocks.mailboxEmailFindUnique,
    },
    mailboxEmailRecipient: { findMany: async () => [] },
    mailboxSavedDraft: { findMany: mocks.savedDrafts },
    mailboxNewMailSubscription: { findMany: async () => [] },
  },
}));
// Its rules run against PostgreSQL in `mailbox-unread.postgres.test.ts`.
vi.mock("@/services/mailbox-unread.service", () => ({
  countUnreadThreads: mocks.countUnread,
  unreadThreads: mocks.unreadThreads,
  threadReadUntil: mocks.readUntil,
  markMailboxThreadRead: mocks.markRead,
  markMailboxThreadUnread: mocks.markUnread,
}));
// Its rules run against PostgreSQL in `mailbox-thread.postgres.test.ts`.
vi.mock("@/services/mailbox-thread.service", async (importOriginal) => ({
  OPEN_THREAD: (
    await importOriginal<typeof import("@/services/mailbox-thread.service")>()
  ).OPEN_THREAD,
  mailboxThreadStates: mocks.threadStates,
  listMailboxAssignees: mocks.assignees,
  setMailboxThreadDone: mocks.setDone,
  assignMailboxThread: mocks.assign,
}));
vi.mock("@/services/mailbox-notification.service", () => ({
  hasUnreadMailboxNotification: async () => false,
  clearMailboxNotifications: mocks.clearAlerts,
  notifyMailboxAssigned: vi.fn(),
  notifyMailboxNote: mocks.notifyNote,
}));
vi.mock("@/services/mailbox-note.service", () => ({
  listMailboxThreadNotes: mocks.notes,
  saveMailboxThreadNote: mocks.saveNote,
  deleteMailboxThreadNote: mocks.deleteNote,
}));
// Its rules run against PostgreSQL in `mailbox-saved-draft.postgres.test.ts`.
vi.mock("@/services/mailbox-saved-draft.service", () => ({
  openMailboxDraft: mocks.openDraft,
  saveMailboxDraft: mocks.saveDraft,
  takeOverMailboxDraft: mocks.takeOverDraft,
  discardMailboxDraft: mocks.discardDraft,
}));
vi.mock("resend", async () =>
  (await import("@/test-fixtures/mailbox-resend")).fakeResendSdk({
    getInbox: mocks.getInbox,
    listInboxThreads: mocks.listInboxThreads,
    searchInboxThreads: mocks.searchInboxThreads,
    listInboxThreadMessages: mocks.listInboxThreadMessages,
    getInboxThreadMessage: mocks.getInboxThreadMessage,
    listDrafts: mocks.listDrafts,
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
  mountUnreadPost(app);
  mountThreadPatch(app);
  mountNotePost(app);
  mountNoteDelete(app);
  mountAssigneesGet(app);
  mountDraftsGet(app);
  mountDraftGet(app);
  mountDraftPut(app);
  mountDraftDelete(app);
  mountDraftTakeOver(app);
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
  mocks.threadStates.mockResolvedValue(new Map());
  mocks.notes.mockResolvedValue([]);
  mocks.savedDrafts.mockResolvedValue([]);
  mocks.mailboxEmailFindFirst.mockResolvedValue(null);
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
        to: [],
        folder: "inbox",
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
          newMailAlerts: false,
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

const KEPT_FOLDERS = ["folder=archive", "folder=spam", "folder=trash"];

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
      assignee: null,
      done: false,
      draft: null,
      folder: null,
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
    expect(mocks.listInboxThreads.mock.calls).toEqual([
      [{ inboxId: INBOX_ID, limit: 100, folders: ["inbox"] }],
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

  it.each([
    "mailbox-thread",
    // Without the next page's start, a note would show on both pages.
    "mailbox-thread:v5",
  ])(
    "treats a thread cached by an earlier release as a miss (%s)",
    async (key) => {
      mocks.cache.set(
        `${key}:${MAILBOX_ID}:thread-1`,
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
    },
  );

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
    // The 1 is the open thread's folder: without it Core's own record is shown.
    expect(waits()).toEqual([2, 2, 1, 2]);

    // Stale copies are served at once and refreshed without waiting.
    mocks.takeSlot.mockClear();
    for (const [key, value] of mocks.cache)
      mocks.cache.set(
        key,
        JSON.stringify({ ...JSON.parse(value), at: Date.now() - 601_000 }),
      );
    for (const path of paths) await app.request(`/${MAILBOX_ID}${path}`);
    await vi.waitFor(() => expect(waits()).toEqual([0, 0, 1]));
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

describe("Mailbox search", () => {
  const found = (id: string, folder?: string) => ({
    id,
    folder,
    subject: "Offer",
    from: "Ann <ann@customer.test>",
    to: ["sales@cmo.test"],
    received_at: "2026-12-20T10:00:00Z",
    email_count: 1,
  });
  const answers = (data: unknown[], has_more = false) =>
    mocks.searchInboxThreads.mockResolvedValue({ data, has_more });
  const search = (query = "q=offer", auth: AuthenticationContext = session) =>
    createApp(auth).request(`/${MAILBOX_ID}/threads?${query}`);
  const ids = async (response: Response) =>
    (await response.json()).data.threads.map(({ id }: { id: string }) => id);
  const next = async (response: Response) =>
    (await response.json()).data.nextCursor as string | null;
  const cursorFor = (threadId: string) =>
    sealSearchCursor(MAILBOX_ID, threadId);
  /** Threads Core recorded an email in; the lookup must ask for received ones. */
  const recorded = (rows: { id: string; direction: string }[]) =>
    mocks.mailboxEmailFindMany.mockImplementation(async ({ where }) =>
      rows
        .filter(
          ({ id, direction }) =>
            where.mailboxId === MAILBOX_ID &&
            where.resendThreadId.in.includes(id) &&
            !where.senderCheck &&
            (where.direction ?? direction) === direction,
        )
        .map(({ id }) => ({ resendThreadId: id })),
    );

  beforeEach(() => {
    recorded([
      { id: "archived", direction: "inbound" },
      { id: "archived-sent-only", direction: "outbound" },
    ]);
    answers([
      found("received", "inbox"),
      found("sent-only", "sent"),
      found("archived", "archive"),
      found("archived-sent-only", "archive"),
      found("unknown", "elsewhere"),
      found("missing"),
    ]);
  });

  it("finds sent-only threads for those who write, with Core's state, never cached", async () => {
    rosterLookup(USER_ID, [], [MAILBOX_ID]);
    mocks.threadStates.mockResolvedValue(
      new Map([["received", { assignee: null, done: true }]]),
    );
    const response = await search(
      `q=%20offer%20&cursor=${await cursorFor("thread-9")}`,
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const { threads } = (await response.json()).data;
    expect(threads.map(({ id }: { id: string }) => id)).toEqual([
      "received",
      "sent-only",
      "archived",
      "archived-sent-only",
    ]);
    expect(threads[0]).toMatchObject({ id: "received", done: true });
    expect(mocks.searchInboxThreads).toHaveBeenCalledExactlyOnceWith({
      inboxId: INBOX_ID,
      query: "offer",
      limit: 20,
      folders: ["inbox", "archive", "sent"],
      after: "thread-9",
    });
    expect(mocks.takeSlot.mock.calls).toEqual([[2]]);
    expect(mocks.cache.size).toBe(0);
  });

  it("gives a reader an archived thread only when Core recorded mail received in it", async () => {
    expect(await ids(await search())).toEqual(["received", "archived"]);
  });

  it.each(["spam", "trash"])(
    "leaves out a thread Core knows to be in %s, whatever the search says",
    async (folder) => {
      rosterLookup(USER_ID, [], [MAILBOX_ID]);
      mocks.threadStates.mockResolvedValue(
        new Map([["received", { assignee: null, done: false, folder }]]),
      );
      expect(await ids(await search())).not.toContain("received");
    },
  );

  it("gives nobody sent-only threads while new emails are off", async () => {
    rosterLookup(USER_ID, [], [MAILBOX_ID]);
    mocks.env.MAILBOX_COMPOSE_ENABLED = false;
    onTestFinished(() => void (mocks.env.MAILBOX_COMPOSE_ENABLED = true));
    expect(await ids(await search())).toEqual(["received", "archived"]);
  });

  it("reads on past pages a reader may not see, up to three", async () => {
    mocks.searchInboxThreads
      .mockResolvedValueOnce({ data: [found("s-1", "sent")], has_more: true })
      .mockResolvedValueOnce({
        data: [found("shown", "inbox")],
        has_more: false,
      });
    const response = await search();
    expect((await response.json()).data).toMatchObject({
      threads: [{ id: "shown" }],
      nextCursor: null,
    });
    expect(mocks.searchInboxThreads.mock.calls[1]?.[0].after).toBe("s-1");
    expect(mocks.takeSlot.mock.calls).toEqual([[2], [2]]);
  });

  it("does not end on hidden threads, and hides their ids in the cursor", async () => {
    answers([found("sent-only", "sent")], true);
    const cursor = await next(await search());
    expect(mocks.searchInboxThreads).toHaveBeenCalledTimes(3);
    // The endpoint takes no longer one; Resend's ids are UUIDs.
    expect((await cursorFor(MAILBOX_ID)).length).toBeLessThanOrEqual(200);
    expect(cursor).not.toContain("sent-only");
    expect(cursor).not.toContain(Buffer.from("sent-only").toString("hex"));
    expect(await openSearchCursor(MAILBOX_ID, cursor ?? "")).toBe("sent-only");

    await search(`q=offer&cursor=${cursor}`);
    expect(mocks.searchInboxThreads.mock.calls[3]?.[0].after).toBe("sent-only");
  });

  it("goes on after the last thread shown when a page holds more", async () => {
    answers(Array.from({ length: 21 }, (_, n) => found(`t-${n}`, "inbox")));
    const cursor = await next(await search());
    expect(await openSearchCursor(MAILBOX_ID, cursor ?? "")).toBe("t-19");
  });

  it("takes no cursor but its own for this Mailbox", async () => {
    for (const cursor of [
      "thread-9",
      await sealSearchCursor(OTHER_MAILBOX_ID, "thread-9"),
    ])
      expect((await search(`q=offer&cursor=${cursor}`)).status).toBe(422);
    expect(mocks.searchInboxThreads).not.toHaveBeenCalled();
  });

  it.each([
    ["only reads by now", () => rosterLookup(USER_ID), 403],
    ["lost the Mailbox", () => rosterLookup("someone-else"), 404],
    [
      "has another inbox there",
      () => {
        mocks.mailboxes[0] = {
          ...mocks.mailboxes[0],
          resendInboxId: OTHER_INBOX_ID,
        };
      },
      404,
    ],
  ])(
    "asks Resend nothing for someone who %s after the wait",
    async (_case, change, status) => {
      rosterLookup(USER_ID, [], [MAILBOX_ID]);
      mocks.takeSlot.mockImplementationOnce(async () => {
        change();
        return true;
      });
      expect((await search()).status).toBe(status);
      expect(mocks.searchInboxThreads).not.toHaveBeenCalled();
    },
  );

  it("does not read on for someone who lost the Mailbox between pages", async () => {
    answers([found("sent-only", "sent")], true);
    mocks.takeSlot
      .mockResolvedValueOnce(true)
      .mockImplementationOnce(async () => {
        rosterLookup("someone-else");
        return true;
      });
    expect((await search()).status).toBe(404);
    expect(mocks.searchInboxThreads).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["only read by now", () => rosterLookup(USER_ID), 403],
    ["lost the Mailbox", () => rosterLookup("someone-else"), 404],
  ])(
    "shows nothing to someone who %s while Resend searched",
    async (_case, change, status) => {
      rosterLookup(USER_ID, [], [MAILBOX_ID]);
      mocks.searchInboxThreads.mockImplementationOnce(async () => {
        change();
        return { data: [found("sent-only", "sent")], has_more: false };
      });
      const response = await search();
      expect(response.status).toBe(status);
      expect(await response.text()).not.toContain("sent-only");
    },
  );

  it.each(refused)("does not exist for a %s", async (_kind, auth) => {
    expect((await search("q=offer", auth)).status).toBe(404);
    expect(mocks.searchInboxThreads).not.toHaveBeenCalled();
  });

  it("answers 404 for a Mailbox the caller does not read", async () => {
    rosterLookup("someone-else");
    expect((await search()).status).toBe(404);
    expect(mocks.searchInboxThreads).not.toHaveBeenCalled();
  });

  it.each([
    "q=",
    "q=%20%20",
    `q=${"a".repeat(257)}`,
    `q=${"a+".repeat(33)}`,
    "q=offer&view=done",
    "q=offer&folder=trash",
    "q=offer&folder=sent",
  ])("refuses %s without asking Resend", async (query) => {
    expect((await search(query)).status).toBe(422);
    expect(mocks.searchInboxThreads).not.toHaveBeenCalled();
  });

  it("answers 429 when busy, and 422 for words Resend refuses", async () => {
    mocks.takeSlot.mockResolvedValueOnce(false);
    expect((await search()).status).toBe(429);
    mocks.searchInboxThreads.mockRejectedValue(
      Object.assign(new Error("Invalid query"), { statusCode: 422 }),
    );
    expect((await search()).status).toBe(422);
  });

  it("calls no inbox deleted for a dead cursor", async () => {
    expectCoreLog("warn", "Could not refresh a Mailbox from Resend");
    mocks.searchInboxThreads.mockRejectedValue(
      Object.assign(new Error("Not found"), { statusCode: 404 }),
    );
    expect(
      (await search(`q=offer&cursor=${await cursorFor("moved")}`)).status,
    ).toBe(503);
    expect(mocks.captureException).not.toHaveBeenCalled();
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
      where.resendThreadId?.in
        ? [{ resendThreadId: "thread-1" }]
        : "OR" in where || where.resendEmailId.in.includes("email-1")
          ? [sent]
          : [],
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
    for (const query of ["folder=sent", "view=done", ...KEPT_FOLDERS])
      expect(
        (await app.request(`/${MAILBOX_ID}/threads?${query}`)).status,
      ).toBe(200);
    mocks.listDrafts.mockResolvedValue({ has_more: false, data: [] });
    expect((await app.request(`/${MAILBOX_ID}/drafts`)).status).toBe(200);
    for (let index = 0; index < 25; index += 1)
      expect(
        (await app.request(`/${MAILBOX_ID}/threads/thread-${index}`)).status,
      ).toBe(200);
    const cachedPages = [...mocks.cache.keys()].filter((key) =>
      key.includes(MAILBOX_ID),
    );
    expect(cachedPages).toHaveLength(20);
    expect(mocks.cache.has(`mailbox-thread:v6:${MAILBOX_ID}:thread-24`)).toBe(
      true,
    );
    expect(mocks.cache.has(`mailbox-thread:v6:${MAILBOX_ID}:thread-0`)).toBe(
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
            to: [],
            folder: "inbox",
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
  const threadHasReceivedMail = () =>
    mocks.mailboxEmailFindMany.mockImplementation(async ({ where }) =>
      where.resendThreadId?.in ? [{ resendThreadId: "thread-1" }] : [],
    );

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
    threadHasReceivedMail();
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
    // Core knows of an answer, so a reader may open the thread.
    threadHasReceivedMail();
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
    expect(await thread()).toMatchObject({
      unreadThrough: null,
      canMarkUnread: false,
    });

    // From the cache now: the unread state is never cached with the mail.
    mocks.unreadThreads.mockResolvedValue(
      new Map([["thread-1", new Date(THROUGH)]]),
    );
    expect((await list()).threads).toMatchObject([{ unread: true }]);
    expect(mocks.unreadThreads).toHaveBeenLastCalledWith(USER_ID, MAILBOX_ID, [
      "thread-1",
    ]);
    mocks.readUntil.mockResolvedValue({
      readUntil: new Date("2026-12-20T09:00:00.000Z"),
      canMarkUnread: true,
    });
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
      canMarkUnread: true,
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

  it("marks a thread unread for its reader only, without asking Resend", async () => {
    const markUnread = (auth: AuthenticationContext) =>
      createApp(auth).request(`/${MAILBOX_ID}/threads/thread-1/unread`, {
        method: "POST",
      });
    expect((await markUnread(session)).status).toBe(204);
    expect(mocks.markUnread).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      MAILBOX_ID,
      "thread-1",
    );
    expect(mocks.listInboxThreadMessages).not.toHaveBeenCalled();
    mocks.markUnread.mockClear();
    for (const [, auth] of refused)
      expect((await markUnread(auth)).status).toBe(404);
    rosterLookup(USER_ID, [OTHER_MAILBOX_ID]);
    expect((await markUnread(session)).status).toBe(404);
    expect(mocks.markUnread).not.toHaveBeenCalled();
  });

  it("refuses a time that is not one", async () => {
    const app = createApp(session);
    for (const body of [{}, { through: "yesterday" }])
      expect((await markRead(app, MAILBOX_ID, body)).status).toBe(422);
    expect(mocks.markRead).not.toHaveBeenCalled();
  });
});

describe("Mailbox thread state", () => {
  const ANN = { id: USER_ID, name: "Ann", image: null };
  const PATH = `/${MAILBOX_ID}/threads/thread-1`;
  const DONE_AT = new Date("2026-12-20T10:00:00.000Z");
  /** Shared with everyone, so the caller may reply. */
  const mayReply = () => rosterLookup(USER_ID, [], [MAILBOX_ID]);

  function patch(
    body: unknown,
    auth: AuthenticationContext = session,
    path = PATH,
  ) {
    return createApp(auth).request(path, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  /** Resend holds threads t0, t1, … and pages them as asked. */
  function resendHolds(count: number, archived: number[] = []) {
    mocks.listInboxThreads.mockImplementation(
      async ({
        limit,
        after,
        folders,
      }: {
        limit: number;
        after?: string;
        folders: string[];
      }) => {
        const folder = (n: number) =>
          archived.includes(n) ? "archive" : "inbox";
        const all = Array.from({ length: count }, (_, n) => n).filter(
          (n) => !archived.length || folders.includes(folder(n)),
        );
        const from = after ? all.indexOf(Number(after.slice(1))) + 1 : 0;
        // Resend refuses a cursor that is not in the list asked for.
        if (after && !from)
          throw Object.assign(new Error("No"), { statusCode: 422 });
        const held = all.slice(from, from + limit);
        return {
          has_more: from + limit < all.length,
          data: held.map((n) => ({
            id: `t${n}`,
            subject: "Hello",
            from: "ann@customer.test",
            received_at: "2026-12-20T10:00:00Z",
            to: [],
            folder: folder(n),
            email_count: 1,
          })),
        };
      },
    );
  }
  const states = (
    entries: Record<string, { assignee?: typeof ANN; done?: boolean }>,
  ) =>
    mocks.threadStates.mockResolvedValue(
      new Map(
        Object.entries(entries).map(([id, state]) => [
          id,
          { assignee: null, done: false, folder: null, ...state },
        ]),
      ),
    );
  async function view(name: string, cursor?: string) {
    const response = await createApp(session).request(
      `/${MAILBOX_ID}/threads?view=${name}${cursor ? `&cursor=${cursor}` : ""}`,
    );
    expect(response.status).toBe(200);
    const { threads, nextCursor } = (await response.json()).data;
    return {
      ids: threads.map(({ id }: { id: string }) => id) as string[],
      nextCursor,
    };
  }

  /** A cursor on a thread hidden from the caller does not give away its id. */
  const standsOn = (cursor: string) => openSearchCursor(MAILBOX_ID, cursor);

  it("shows who has a thread and whether it is done, never from the cache", async () => {
    const app = createApp(session);
    const list = async () =>
      (await (await app.request(`/${MAILBOX_ID}/threads`)).json()).data
        .threads[0];
    const thread = async () => (await (await app.request(PATH)).json()).data;
    expect(await list()).toMatchObject({ assignee: null, done: false });
    expect(await thread()).toMatchObject({
      assignee: null,
      done: false,
      doneThrough: "email-a",
    });
    states({ "thread-1": { assignee: ANN, done: true } });
    expect(await list()).toMatchObject({ assignee: ANN, done: true });
    expect(await thread()).toMatchObject({ assignee: ANN, done: true });
    expect(mocks.listInboxThreads).toHaveBeenCalledOnce();
    expect(mocks.listInboxThreadMessages).toHaveBeenCalledOnce();
  });

  it("goes on after the last thread it examined, skipping and repeating none", async () => {
    resendHolds(50);
    states(
      Object.fromEntries(
        Array.from({ length: 25 }, (_, index) => [
          `t${index * 2}`,
          { done: true },
        ]),
      ),
    );
    const first = await view("open");
    expect(first.ids).toHaveLength(20);
    expect(first.nextCursor).toBe("t39");
    const second = await view("open", "t39");
    expect(second).toEqual({
      ids: ["t41", "t43", "t45", "t47", "t49"],
      nextCursor: null,
    });
    const done = await view("done");
    const rest = await view("done", done.nextCursor);
    expect([...done.ids, ...rest.ids]).toEqual(
      Array.from({ length: 25 }, (_, index) => `t${index * 2}`),
    );
  });

  it("ends a full answer at the end of a Resend page on that page's cursor", async () => {
    resendHolds(100);
    states(
      Object.fromEntries(
        Array.from({ length: 20 }, (_, index) => [
          `t${80 + index}`,
          { done: true },
        ]),
      ),
    );
    expect((await view("done")).nextCursor).toBeNull();
    resendHolds(101);
    mocks.cache.clear();
    expect((await view("done")).nextCursor).toBe("t99");
  });

  it("asks Resend three times at most: an empty answer still goes on", async () => {
    resendHolds(450);
    states({ t120: { done: true }, t420: { done: true } });
    const first = await view("done");
    expect(first.ids).toEqual(["t120"]);
    expect(first.nextCursor).toBe("t299");
    expect(mocks.listInboxThreads.mock.calls.map(([call]) => call)).toEqual([
      { inboxId: INBOX_ID, limit: 100, folders: ["inbox", "archive"] },
      expect.objectContaining({ after: "t99" }),
      expect.objectContaining({ after: "t199" }),
    ]);
    expect(await view("done", first.nextCursor)).toEqual({
      ids: ["t420"],
      nextCursor: null,
    });
    states({});
    const empty = await view("done");
    expect(empty.ids).toEqual([]);
    expect(empty.nextCursor).toBe("t299");
  });

  it.each(["done", "mine"])(
    "goes on in %s from the cursors of every release",
    async (name) => {
      resendHolds(150);
      states({ t120: { assignee: ANN, done: true } });
      const rest = { ids: ["t120"], nextCursor: null };
      expect(await view(name, "t99")).toEqual(rest);
      const sealed = await sealSearchCursor(MAILBOX_ID, "t99");
      expect(await view(name, sealed)).toEqual(rest);
    },
  );

  it.each(["view=open", "folder=inbox"])(
    "goes on in %s after a thread in the archive, and lists none of it",
    async (query) => {
      // t19 ended a page of an earlier release, or was archived since.
      resendHolds(150, [19, 30]);
      const page = async (cursor?: string) => {
        const response = await createApp(session).request(
          `/${MAILBOX_ID}/threads?${query}${cursor ? `&cursor=${cursor}` : ""}`,
        );
        expect(response.status).toBe(200);
        const { threads, nextCursor } = (await response.json()).data;
        return { ids: threads.map(({ id }: { id: string }) => id), nextCursor };
      };
      expect((await page()).ids).not.toContain("t19");
      const { ids, nextCursor } = await page("t19");
      expect(ids[0]).toBe("t20");
      expect(ids).not.toContain("t30");
      expect((await page(nextCursor)).ids).not.toEqual([]);
    },
  );

  it("seals a cursor on an archived thread with sent mail only", async () => {
    resendHolds(350, [299]);
    const hidden = (await view("done")).nextCursor;
    expect(hidden).not.toBe("t299");
    expect(await standsOn(hidden)).toBe("t299");
    expect((await view("done", hidden)).nextCursor).toBeNull();
    mocks.mailboxEmailFindMany.mockResolvedValue([{ resendThreadId: "t299" }]);
    mocks.cache.clear();
    expect((await view("done")).nextCursor).toBe("t299");
  });

  it("goes on looking for mine to the end: one assigned meanwhile may be older", async () => {
    resendHolds(250);
    states({
      t3: { assignee: ANN },
      t4: { assignee: { ...ANN, id: "someone-else" } },
      t150: { assignee: ANN, done: true },
    });
    expect(await view("mine")).toEqual({
      ids: ["t3", "t150"],
      nextCursor: null,
    });
    expect(mocks.listInboxThreads).toHaveBeenCalledTimes(3);
  });

  it("keeps what it found when a later Resend call fails", async () => {
    expectCoreLog("warn", "Could not refresh a Mailbox from Resend");
    resendHolds(450);
    const page = mocks.listInboxThreads.getMockImplementation();
    mocks.listInboxThreads.mockImplementation(async (call) => {
      if (call.after)
        throw Object.assign(new Error("Resend is down"), { statusCode: 500 });
      return await page?.(call);
    });
    states({ t5: { done: true } });
    const { ids, nextCursor } = await view("done");
    expect(ids).toEqual(["t5"]);
    expect(nextCursor).toBe("t99");
  });

  it.each(["folder=sent", ...KEPT_FOLDERS])(
    "has no view of %s",
    async (query) => {
      mayReply();
      const response = await createApp(session).request(
        `/${MAILBOX_ID}/threads?${query}&view=open`,
      );
      expect(response.status).toBe(422);
      expect(mocks.listInboxThreads).not.toHaveBeenCalled();
    },
  );

  it("hides from a reader the ids of the threads it leaves out", async () => {
    resendHolds(450);
    const read = async (cursor = "") => {
      const response = await createApp(session).request(
        `/${MAILBOX_ID}/threads?folder=archive${cursor && `&cursor=${cursor}`}`,
      );
      return { status: response.status, data: (await response.json()).data };
    };
    const { data } = await read();
    expect(data.threads).toEqual([]);
    expect(await standsOn(data.nextCursor)).toBe("t299");
    expect((await read("t299")).status).toBe(422);
    expect((await read(data.nextCursor)).data.nextCursor).toBeNull();
  });

  /** What Core recorded of the email a done mark names. */
  const recorded = (row: { direction: string; resendThreadId?: string }) =>
    mocks.mailboxEmailFindUnique.mockResolvedValue({
      resendThreadId: "thread-1",
      receivedAt: DONE_AT,
      ...row,
    });

  it("saves done, open again and an assignee, each on its own", async () => {
    mayReply();
    mocks.mailboxEmailFindFirst.mockResolvedValue({ id: "row" });
    recorded({ direction: "inbound" });
    const caller = expect.objectContaining({ userId: USER_ID });
    const thread = { mailboxId: MAILBOX_ID, threadId: "thread-1" };
    for (const [doneThrough, doneAt] of [
      ["email-1", DONE_AT],
      [null, null],
    ]) {
      const response = await patch({ doneThrough });
      expect(response.status).toBe(204);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(mocks.setDone).toHaveBeenLastCalledWith(caller, thread, doneAt);
    }
    expect(mocks.assign).not.toHaveBeenCalled();
    const change = { assigneeUserId: "ben", expectedAssigneeUserId: null };
    expect((await patch(change)).status).toBe(204);
    expect(mocks.assign).toHaveBeenCalledExactlyOnceWith(
      caller,
      thread,
      change,
    );
    expect(mocks.listInboxThreadMessages).not.toHaveBeenCalled();
    expect(mocks.getInboxThreadMessage).not.toHaveBeenCalled();
  });

  it("marks done only through an email the thread received", async () => {
    mayReply();
    mocks.mailboxEmailFindFirst.mockResolvedValue({ id: "row" });
    for (const row of [
      { direction: "outbound" },
      { direction: "inbound", resendThreadId: "another" },
    ]) {
      recorded(row);
      expect((await patch({ doneThrough: "email-1" })).status).toBe(422);
    }
    expect(mocks.getInboxThreadMessage).not.toHaveBeenCalled();

    // Without a row, Resend says.
    mocks.mailboxEmailFindUnique.mockResolvedValue(null);
    const email = { received_at: DONE_AT.toISOString() };
    mocks.getInboxThreadMessage.mockResolvedValue({
      ...email,
      direction: "outbound",
    });
    expect((await patch({ doneThrough: "email-1" })).status).toBe(422);
    expect(mocks.setDone).not.toHaveBeenCalled();
    mocks.getInboxThreadMessage.mockResolvedValue({
      ...email,
      direction: "inbound",
    });
    expect((await patch({ doneThrough: "email-1" })).status).toBe(204);
    expect(mocks.getInboxThreadMessage).toHaveBeenLastCalledWith({
      inboxId: INBOX_ID,
      threadId: "thread-1",
      emailId: "email-1",
    });
    expect(mocks.setDone).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.anything(),
      DONE_AT,
    );
  });

  it("answers 404 for a thread neither Core nor Resend has", async () => {
    mayReply();
    const gone = Object.assign(new Error("Not found"), { statusCode: 404 });
    mocks.getInboxThreadMessage.mockRejectedValue(gone);
    mocks.listInboxThreadMessages.mockRejectedValue(gone);
    for (const doneThrough of ["email-1", null])
      expect((await patch({ doneThrough })).status).toBe(404);
    expect(mocks.setDone).not.toHaveBeenCalled();
  });

  it("refuses a time, a missing expectation and mixed changes", async () => {
    mayReply();
    for (const body of [
      {},
      { doneThrough: DONE_AT.toISOString() },
      { assigneeUserId: "ben" },
      {
        assigneeUserId: "ben",
        expectedAssigneeUserId: null,
        doneThrough: "email-1",
      },
    ])
      expect((await patch(body)).status).toBe(422);
    expect(mocks.setDone).not.toHaveBeenCalled();
    expect(mocks.assign).not.toHaveBeenCalled();
  });

  it("lists who a thread can be assigned to", async () => {
    mayReply();
    mocks.assignees.mockResolvedValue([ANN]);
    const response = await createApp(session).request(
      `/${MAILBOX_ID}/assignees`,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect((await response.json()).data).toEqual([ANN]);
    // Removed after the first check: the roster query found no caller.
    mocks.assignees.mockResolvedValue([]);
    expect(
      (await createApp(session).request(`/${MAILBOX_ID}/assignees`)).status,
    ).toBe(404);
  });

  /** The status of each change and of the list of assignees. */
  const attempts = async (auth: AuthenticationContext = session) => [
    (await patch({ doneThrough: null }, auth)).status,
    (await patch({ assigneeUserId: null, expectedAssigneeUserId: null }, auth))
      .status,
    (await createApp(auth).request(`/${MAILBOX_ID}/assignees`)).status,
  ];

  it("is only for people who may reply: 403 for readers, 404 for a manager without access", async () => {
    expect(await attempts()).toEqual([403, 403, 403]);
    mocks.person.mockResolvedValue(person("admin"));
    rosterLookup(USER_ID, [OTHER_MAILBOX_ID]);
    expect(await attempts()).toEqual([404, 404, 404]);
    expect(mocks.setDone).not.toHaveBeenCalled();
    expect(mocks.assign).not.toHaveBeenCalled();
    expect(mocks.assignees).not.toHaveBeenCalled();
  });

  it.each(refused)("does not exist for a %s", async (_kind, auth) => {
    mayReply();
    expect(await attempts(auth)).toEqual([404, 404, 404]);
  });
});

describe("Mailbox internal notes", () => {
  const NOTE_ID = "0f8f4a5e-7a0c-4f0e-9a55-3f3f0f6f2c11";
  const PATH = `/${MAILBOX_ID}/threads/thread-1/notes`;
  const note = {
    id: NOTE_ID,
    author: { id: USER_ID, name: "Ann", image: null },
    text: "Call them first",
    createdAt: "2026-12-20T11:00:00.000Z",
    mine: true,
  };
  const save = (body: unknown, auth: AuthenticationContext = session) =>
    createApp(auth).request(PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const remove = (auth: AuthenticationContext = session) =>
    createApp(auth).request(`${PATH}/${NOTE_ID}`, { method: "DELETE" });
  const attempts = async (auth?: AuthenticationContext) => [
    (await save({ id: NOTE_ID, text: "Hi" }, auth)).status,
    (await remove(auth)).status,
  ];
  beforeEach(() => {
    rosterLookup(USER_ID, [], [MAILBOX_ID]);
    mocks.mailboxEmailFindFirst.mockResolvedValue({ id: "row" });
    mocks.saveNote.mockResolvedValue({ note, isNew: true });
  });

  it("saves and deletes, never stored", async () => {
    const thread = { mailboxId: MAILBOX_ID, threadId: "thread-1" };
    const caller = expect.objectContaining({ userId: USER_ID });
    const saved = await save({ id: NOTE_ID, text: "  Call them first\n" });
    expect(saved.status).toBe(201);
    expect(saved.headers.get("cache-control")).toBe("private, no-store");
    expect((await saved.json()).data).toEqual(note);
    expect(mocks.saveNote).toHaveBeenCalledExactlyOnceWith(caller, thread, {
      id: NOTE_ID,
      text: "Call them first",
    });
    await vi.waitFor(() =>
      expect(mocks.notifyNote).toHaveBeenCalledExactlyOnceWith(
        caller,
        thread,
        note,
      ),
    );
    const deleted = await remove();
    expect(deleted.status).toBe(204);
    expect(deleted.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.deleteNote).toHaveBeenCalledExactlyOnceWith(
      caller,
      thread,
      NOTE_ID,
    );
  });

  it("come fresh with a cached thread and never enter the cache", async () => {
    const thread = async () =>
      (
        await (
          await createApp(session).request(`/${MAILBOX_ID}/threads/thread-1`)
        ).json()
      ).data;
    expect(await thread()).toMatchObject({ notes: [] });
    mocks.notes.mockResolvedValue([note]);
    expect(await thread()).toMatchObject({ notes: [note] });
    expect(mocks.listInboxThreadMessages).toHaveBeenCalledOnce();
    expect(JSON.stringify([...mocks.cache])).not.toContain(note.text);
  });

  it("refuses an empty or too long text, a null character and an id that is no UUID", async () => {
    for (const body of [
      { id: NOTE_ID, text: " \n" },
      { id: NOTE_ID, text: "a".repeat(2_001) },
      { id: NOTE_ID, text: "a\0b" },
      { id: "1", text: "Hi" },
    ])
      expect((await save(body)).status).toBe(422);
    expect(mocks.saveNote).not.toHaveBeenCalled();
  });

  it("answers 404 for a thread neither Core nor Resend has", async () => {
    mocks.mailboxEmailFindFirst.mockResolvedValue(null);
    mocks.listInboxThreadMessages.mockRejectedValue(
      Object.assign(new Error("Not found"), { statusCode: 404 }),
    );
    expect((await save({ id: NOTE_ID, text: "Hi" })).status).toBe(404);
    expect(mocks.saveNote).not.toHaveBeenCalled();
  });

  it("is written only by people who may reply: 403 for readers, 404 for a manager without access", async () => {
    rosterLookup(USER_ID);
    expect(await attempts()).toEqual([403, 403]);
    mocks.person.mockResolvedValue(person("admin"));
    rosterLookup(USER_ID, [OTHER_MAILBOX_ID]);
    expect(await attempts()).toEqual([404, 404]);
    expect(mocks.saveNote).not.toHaveBeenCalled();
    expect(mocks.deleteNote).not.toHaveBeenCalled();
  });

  it.each(refused)("does not exist for a %s", async (_kind, auth) => {
    expect(await attempts(auth)).toEqual([404, 404]);
    expect(mocks.saveNote).not.toHaveBeenCalled();
    expect(mocks.deleteNote).not.toHaveBeenCalled();
  });
});

describe("Mailbox saved drafts", () => {
  const DRAFT_ID = "0f8f4a5e-7a0c-4f0e-9a55-3f3f0f6f2c12";
  const PATH = `/${MAILBOX_ID}/drafts/${DRAFT_ID}`;
  const info = {
    id: DRAFT_ID,
    emailId: "email-a",
    editor: { id: USER_ID, name: "Ann" },
    revision: 1,
    savedAt: "2026-12-20T11:00:00.000Z",
  };
  const content = {
    ...info,
    threadId: "thread-1",
    to: ["ann@customer.test"],
    cc: [],
    bcc: [],
    subject: "Re: Hello",
    text: "Dear Ann",
    truncated: false,
    formatted: false,
    files: [],
  };
  const FORM = {
    revision: 0,
    reply: { threadId: "thread-1", emailId: "email-a" },
    text: "Dear Ann",
  };
  const call = (
    method: string,
    path: string,
    body?: unknown,
    auth: AuthenticationContext = session,
  ) =>
    createApp(auth).request(path, {
      method,
      ...(body instanceof FormData
        ? { body }
        : body !== undefined && {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
    });
  const every = (auth?: AuthenticationContext) =>
    Promise.all([
      call("GET", PATH, undefined, auth),
      call("PUT", PATH, FORM, auth),
      call("POST", `${PATH}/take-over`, undefined, auth),
      call("DELETE", `${PATH}?revision=1`, undefined, auth),
    ]);
  const statuses = async (auth?: AuthenticationContext) =>
    (await every(auth)).map(({ status }) => status);
  const nothingWritten = () => {
    expect(mocks.saveDraft).not.toHaveBeenCalled();
    expect(mocks.takeOverDraft).not.toHaveBeenCalled();
    expect(mocks.discardDraft).not.toHaveBeenCalled();
  };
  beforeEach(() => {
    rosterLookup(USER_ID, [], [MAILBOX_ID]);
    mocks.openDraft.mockResolvedValue(content);
    mocks.saveDraft.mockResolvedValue(info);
    mocks.takeOverDraft.mockResolvedValue(content);
  });

  it("opens, saves, takes over and discards, never stored", async () => {
    const answers = await every();
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200, 204]);
    for (const { headers } of answers)
      expect(headers.get("cache-control")).toBe("private, no-store");
    expect((await answers[0]?.json()).data).toEqual(content);
    expect((await answers[1]?.json()).data).toEqual(info);
    expect(mocks.discardDraft).toHaveBeenCalledWith(
      expect.objectContaining({ draftId: DRAFT_ID, revision: 1 }),
    );
  });

  // Its rules run against PostgreSQL in `mailbox-saved-draft.postgres.test.ts`.
  it("lists for those who may reply, never stored", async () => {
    mocks.savedDrafts.mockResolvedValue([
      {
        id: DRAFT_ID,
        resendDraftId: "resend-draft-1",
        resendThreadId: "thread-1",
        repliedEmailId: "email-a",
        editor: { id: USER_ID, name: "Ann" },
        editorUserId: USER_ID,
        revision: 1,
        updatedAt: new Date(info.savedAt),
      },
    ]);
    mocks.listDrafts.mockResolvedValue({
      object: "list",
      has_more: false,
      data: [
        {
          id: "resend-draft-1",
          to: ["ann@customer.test"],
          subject: "Re: Hello",
          snippet: "Dear Ann",
          attachments: [],
          updated_at: info.savedAt,
        },
      ],
    });
    const LIST = `/${MAILBOX_ID}/drafts`;
    const answer = await call("GET", LIST);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("private, no-store");
    expect((await answer.json()).data).toEqual({
      drafts: [
        {
          ...info,
          threadId: "thread-1",
          to: ["ann@customer.test"],
          subject: "Re: Hello",
          snippet: "Dear Ann",
        },
      ],
      hasMore: false,
    });

    rosterLookup(USER_ID);
    expect((await call("GET", LIST)).status).toBe(403);
    mocks.env.MAILBOX_COMPOSE_ENABLED = false;
    onTestFinished(() => void (mocks.env.MAILBOX_COMPOSE_ENABLED = true));
    expect((await call("GET", LIST)).status).toBe(404);
    expect(mocks.listDrafts).toHaveBeenCalledOnce();
  });

  it("is only read by readers: 403 for every write", async () => {
    rosterLookup(USER_ID);
    expect(await statuses()).toEqual([200, 403, 403, 403]);
    nothingWritten();
  });

  it("does not exist while composing is off", async () => {
    mocks.env.MAILBOX_COMPOSE_ENABLED = false;
    onTestFinished(() => void (mocks.env.MAILBOX_COMPOSE_ENABLED = true));
    expect(await statuses()).toEqual([404, 404, 404, 404]);
    // Nor for a member who only reads.
    rosterLookup(USER_ID);
    expect(await statuses()).toEqual([404, 404, 404, 404]);
    nothingWritten();
  });

  it.each(refused)("does not exist for a %s", async (_kind, auth) => {
    expect(await statuses(auth)).toEqual([404, 404, 404, 404]);
    nothingWritten();
  });

  it("takes files only to replace the draft's", async () => {
    const save = (message: unknown) => {
      const form = new FormData();
      form.set("message", JSON.stringify(message));
      form.append("files", new File(["a"], "a.txt", { type: "text/plain" }));
      return call("PUT", PATH, form);
    };
    expect((await save(FORM)).status).toBe(422);
    expect(mocks.saveDraft).not.toHaveBeenCalled();
    expect((await save({ ...FORM, replaceFiles: true })).status).toBe(200);
    expect(mocks.saveDraft).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        replaceFiles: true,
        files: [expect.objectContaining({ filename: "a.txt" })],
      }),
    );
  });

  it("refuses a reply that names its recipient or subject", async () => {
    for (const more of [{ to: ["eve@x.test"] }, { subject: "Other" }])
      expect((await call("PUT", PATH, { ...FORM, ...more })).status).toBe(422);
    nothingWritten();
  });

  it("shows on its thread, fresh with a cached one and never in the cache", async () => {
    const thread = async () =>
      (await (await call("GET", `/${MAILBOX_ID}/threads/thread-1`)).json())
        .data;
    expect(await thread()).toMatchObject({ drafts: [] });
    mocks.savedDrafts.mockResolvedValue([
      {
        id: DRAFT_ID,
        resendThreadId: "thread-1",
        repliedEmailId: "email-a",
        revision: 1,
        updatedAt: new Date(info.savedAt),
        editor: info.editor,
      },
    ]);
    expect(await thread()).toMatchObject({ drafts: [info] });
    expect(mocks.listInboxThreadMessages).toHaveBeenCalledOnce();
    expect(JSON.stringify([...mocks.cache])).not.toContain(DRAFT_ID);
    const list = await (await call("GET", `/${MAILBOX_ID}/threads`)).json();
    expect(list.data.threads).toMatchObject([{ id: "thread-1", draft: info }]);
  });
});
