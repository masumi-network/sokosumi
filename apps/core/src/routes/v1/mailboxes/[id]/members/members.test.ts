import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import mountPatch from "../patch";
import mountDelete from "./[userId]/delete";
import mountPut from "./[userId]/put";
import mountGet from "./get";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const mocks = vi.hoisted(() => ({
  env: { MAILBOX_ALLOWLIST: ["admin@example.com"], MAILBOX_DOMAIN: "cmo.test" },
  userFindUnique: vi.fn(),
  mailboxFindFirst: vi.fn(),
  mailboxUpdateMany: vi.fn(),
  memberFindMany: vi.fn(),
  memberUpsert: vi.fn(),
  memberFindUnique: vi.fn(),
  memberDeleteMany: vi.fn(),
  queryRaw: vi.fn(),
  log: vi.fn(),
}));
vi.mock("@/config/env", () => ({ getEnv: () => mocks.env }));
vi.mock("@/lib/evlog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/evlog")>()),
  createCoreLogger: (fields: unknown) => ({ emit: () => mocks.log(fields) }),
}));
vi.mock("@/lib/db/prisma", () => {
  const mailboxMember = {
    findMany: mocks.memberFindMany,
    upsert: mocks.memberUpsert,
    findUniqueOrThrow: mocks.memberFindUnique,
    deleteMany: mocks.memberDeleteMany,
  };
  return {
    default: {
      user: { findUnique: mocks.userFindUnique },
      mailbox: { findFirst: mocks.mailboxFindFirst },
      mailboxMember,
      $transaction: (run: (tx: unknown) => unknown) =>
        run({
          mailbox: { updateMany: mocks.mailboxUpdateMany },
          mailboxMember,
          $queryRaw: mocks.queryRaw,
        }),
    },
  };
});

const MAILBOX_ID = "0193a5b0-0000-7000-8000-0000000000a1";
const WORKSPACE_ID = "0193a5b0-0000-7000-8000-000000000001";
const session: AuthenticationContext = {
  actor: "user",
  userId: "admin",
  organizationId: "org-1",
  role: "user",
  authenticationMethod: "session",
};

function createApp(authContext: AuthenticationContext = session) {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("requestId", "req_members");
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    c.set("workspaceContext", {
      workspaceId: WORKSPACE_ID,
      userId: null,
      organizationId: "org-1",
    });
    return await next();
  });
  app.onError(errorHandler);
  mountGet(app);
  mountPut(app);
  mountDelete(app);
  mountPatch(app);
  return app;
}

function requests(app: ReturnType<typeof createApp>) {
  return [
    app.request(`/${MAILBOX_ID}/members`),
    put(app, { access: "read" }),
    app.request(`/${MAILBOX_ID}/members/ben`, { method: "DELETE" }),
    share(app, { sharedWithEveryone: true }),
  ];
}

function share(app: ReturnType<typeof createApp>, body: unknown) {
  return app.request(`/${MAILBOX_ID}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function put(app: ReturnType<typeof createApp>, body: unknown) {
  return app.request(`/${MAILBOX_ID}/members/ben`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function caller(role: string, email = "admin@example.com") {
  mocks.userFindUnique.mockResolvedValue({
    email,
    emailVerified: true,
    members: [{ role }],
  });
}

/** The three locking reads of a change, in their order: users, members, Mailbox. */
function locked({
  verified = true,
  member = true,
  callerRole = "admin",
  live = true,
} = {}) {
  mocks.queryRaw
    .mockResolvedValueOnce([
      { id: "admin", emailVerified: true },
      { id: "ben", emailVerified: verified },
    ])
    .mockResolvedValueOnce([
      { userId: "admin", role: callerRole },
      ...(member ? [{ userId: "ben", role: "member" }] : []),
    ])
    .mockResolvedValueOnce(live ? [{ id: MAILBOX_ID }] : []);
}

function row(access: string, email = "ben@example.com") {
  return {
    userId: "ben",
    access,
    user: { name: "Ben", email, emailVerified: true, image: null },
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  caller("admin");
  mocks.mailboxFindFirst.mockResolvedValue({ id: MAILBOX_ID });
  mocks.memberFindMany.mockResolvedValue([]);
  mocks.memberUpsert.mockImplementation(async ({ create }) => {
    mocks.memberFindUnique.mockResolvedValue(row(create.access));
  });
  mocks.memberDeleteMany.mockResolvedValue({ count: 1 });
  mocks.mailboxUpdateMany.mockResolvedValue({ count: 1 });
});

describe("Mailbox roster routes: who manages", () => {
  const refused: [string, () => AuthenticationContext][] = [
    [
      "a member who is not an owner or admin",
      () => {
        caller("member");
        return session;
      },
    ],
    [
      "a manager the gate does not cover",
      () => {
        caller("owner", "else@example.com");
        return session;
      },
    ],
    [
      "a manager of another Workspace's Mailbox",
      () => {
        mocks.mailboxFindFirst.mockResolvedValue(null);
        return session;
      },
    ],
    [
      "an owner off the allowlist who reads a shared Mailbox",
      () => {
        caller("owner", "else@example.com");
        mocks.mailboxFindFirst.mockResolvedValue({
          id: MAILBOX_ID,
          sharedWithEveryone: true,
        });
        return session;
      },
    ],
    [
      "an impersonated session",
      () => ({ ...session, impersonatedBy: "someone" }),
    ],
    ["an API key", () => ({ ...session, authenticationMethod: "api_key" })],
    ["an OAuth token", () => ({ ...session, authenticationMethod: "oauth" })],
    [
      "a Coworker",
      () => ({ actor: "coworker", coworkerId: "cw", vendorId: "v" }),
    ],
    [
      "a bot turn token",
      () => ({
        actor: "sokoBot",
        scope: "personal",
        sokoBotId: "bot",
        workspaceId: WORKSPACE_ID,
        userId: "admin",
        organizationId: "org-1",
      }),
    ],
  ];

  it.each(refused)("refuses %s on every route", async (_who, arrange) => {
    const app = createApp(arrange());
    for (const response of await Promise.all(requests(app)))
      expect(response.status).toBe(404);
    expect(mocks.memberUpsert).not.toHaveBeenCalled();
    expect(mocks.memberDeleteMany).not.toHaveBeenCalled();
    expect(mocks.mailboxUpdateMany).not.toHaveBeenCalled();
  });

  it("scopes the Mailbox to the active Workspace and to live ones", async () => {
    await createApp().request(`/${MAILBOX_ID}/members`);
    expect(mocks.mailboxFindFirst.mock.calls[0]?.[0].where).toMatchObject({
      id: MAILBOX_ID,
      state: "ACTIVE",
      workspaceId: WORKSPACE_ID,
    });
  });

  it.each([
    ["was demoted meanwhile", { callerRole: "member" }],
    ["changes a Mailbox that closed meanwhile", { live: false }],
  ])("writes nothing when the caller %s", async (_case, state) => {
    locked(state);
    expect((await put(createApp(), { access: "read" })).status).toBe(404);
    expect(mocks.memberUpsert).not.toHaveBeenCalled();
  });
});

describe("Mailbox roster routes: changes", () => {
  it("lists levels and who the gate covers, never the allowlist", async () => {
    mocks.memberFindMany.mockResolvedValue([
      { ...row("reply", "admin@example.com"), userId: "admin" },
      row("read"),
    ]);
    const response = await createApp().request(`/${MAILBOX_ID}/members`);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const { data } = await response.json();
    expect(data).toEqual([
      expect.objectContaining({
        userId: "admin",
        access: "reply",
        gateOpen: true,
      }),
      expect.objectContaining({
        userId: "ben",
        access: "read",
        gateOpen: false,
      }),
    ]);
  });

  it("adds a member, sets a level, and logs ids only", async () => {
    locked();
    const response = await put(createApp(), { access: "reply" });
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({
      userId: "ben",
      access: "reply",
      gateOpen: false,
    });
    expect(mocks.memberUpsert.mock.calls[0]?.[0]).toMatchObject({
      where: { mailboxId_userId: { mailboxId: MAILBOX_ID, userId: "ben" } },
      create: { access: "reply", addedByUserId: "admin" },
      update: { access: "reply" },
    });
    expect(mocks.log).toHaveBeenCalledExactlyOnceWith({
      operation: "mailbox_roster",
      mailboxId: MAILBOX_ID,
      workspaceId: WORKSPACE_ID,
      memberUserId: "ben",
      actorUserId: "admin",
      access: "reply",
    });
  });

  it.each([
    ["is not in the Organization", { member: false }],
    ["has no verified email", { verified: false }],
  ])("refuses a person who %s", async (_case, state) => {
    locked(state);
    expect((await put(createApp(), { access: "read" })).status).toBe(422);
    expect(mocks.memberUpsert).not.toHaveBeenCalled();
    expect(mocks.log).not.toHaveBeenCalled();
  });

  it("refuses an unknown level or key", async () => {
    const app = createApp();
    expect((await put(app, { access: "admin" })).status).toBe(422);
    expect((await put(app, { access: "read", role: "x" })).status).toBe(422);
  });

  it("removes a person, and again without a second log", async () => {
    locked();
    const app = createApp();
    const remove = () =>
      app.request(`/${MAILBOX_ID}/members/ben`, { method: "DELETE" });
    expect((await remove()).status).toBe(204);
    locked();
    mocks.memberDeleteMany.mockResolvedValue({ count: 0 });
    expect((await remove()).status).toBe(204);
    expect(mocks.log).toHaveBeenCalledTimes(1);
    expect(mocks.log.mock.calls[0]?.[0]).toMatchObject({
      memberUserId: "ben",
      actorUserId: "admin",
      access: "removed",
    });
  });
});

describe("Mailbox sharing with everyone", () => {
  it("switches it for the live Mailbox of the Workspace and logs ids only", async () => {
    locked();
    const response = await share(createApp(), { sharedWithEveryone: true });
    expect(response.status).toBe(204);
    expect(mocks.mailboxUpdateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: MAILBOX_ID, state: "ACTIVE", workspaceId: WORKSPACE_ID },
      data: { sharedWithEveryone: true },
    });
    expect(mocks.log).toHaveBeenCalledExactlyOnceWith({
      operation: "mailbox_roster",
      mailboxId: MAILBOX_ID,
      workspaceId: WORKSPACE_ID,
      actorUserId: "admin",
      sharedWithEveryone: true,
    });
  });

  it("changes nothing for a caller demoted meanwhile, or a closed Mailbox", async () => {
    locked({ callerRole: "member" });
    const app = createApp();
    expect((await share(app, { sharedWithEveryone: true })).status).toBe(404);
    expect(mocks.mailboxUpdateMany).not.toHaveBeenCalled();
    mocks.queryRaw.mockReset();
    locked();
    mocks.mailboxUpdateMany.mockResolvedValue({ count: 0 });
    expect((await share(app, { sharedWithEveryone: true })).status).toBe(404);
    expect(mocks.log).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { sharedWithEveryone: "yes" },
    { sharedWithEveryone: true, state: "CLOSED" },
  ])("refuses %j", async (body) => {
    expect((await share(createApp(), body)).status).toBe(422);
  });
});
