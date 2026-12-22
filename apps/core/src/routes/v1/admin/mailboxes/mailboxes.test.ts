import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import { MailboxRegistrationRefused } from "@/services/mailbox-register.service";

import mailboxesRouter from "./index";

const mocks = vi.hoisted(() => ({
  env: {} as {
    BETTER_AUTH_SECRET: string;
    MAILBOX_DOMAIN?: string;
  },
  auth: {} as unknown,
  sessionFindFirst: vi.fn(),
  workspaceFindUnique: vi.fn(),
  list: vi.fn(),
  plan: vi.fn(),
  register: vi.fn(),
  create: vi.fn(),
  connected: vi.fn(),
  disconnect: vi.fn(),
  close: vi.fn(),
}));

vi.mock("@/middleware/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/middleware/auth")>()),
  authMiddleware: async (
    c: { set: (key: string, value: unknown) => void },
    next: () => Promise<unknown>,
  ) => {
    c.set("isAuthenticated", true);
    c.set("authContext", mocks.auth);
    return await next();
  },
}));
vi.mock("@/config/env", () => ({ getEnv: () => mocks.env }));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    session: { findFirst: mocks.sessionFindFirst },
    workspace: { findUnique: mocks.workspaceFindUnique },
  },
}));
vi.mock("@/services/mailbox-register.service", async (importOriginal) => ({
  MailboxRegistrationRefused: (
    await importOriginal<typeof import("@/services/mailbox-register.service")>()
  ).MailboxRegistrationRefused,
  listConnectableInboxes: mocks.list,
  planMailboxRegistration: mocks.plan,
  registerMailbox: mocks.register,
}));

vi.mock("@/services/mailbox-create.service", () => ({
  createMailbox: mocks.create,
}));
vi.mock("@/services/mailbox-disconnect.service", () => ({
  listConnectedMailboxes: mocks.connected,
  disconnectMailbox: mocks.disconnect,
}));

vi.mock("@/services/mailbox-close.service", () => ({
  closeMailbox: mocks.close,
}));

const MAILBOX_ID = "0193a5b0-0000-7000-8000-000000000002";
const ADMIN = {
  actor: "user",
  userId: "admin-1",
  organizationId: null,
  role: "admin",
  authenticationMethod: "session",
  sessionId: "session-1",
} as AuthenticationContext;
/** The admin's row, as the database holds it now. */
const LIVE_ADMIN = {
  role: "admin",
  emailVerified: true,
  banned: false,
  banExpires: null,
};
const BODY = {
  inboxId: "inbox-a",
  organizationId: "org-1",
  memberUserId: "user-1",
  memberAccess: "reply",
  reason: " Pilot ",
};
const CREATE_BODY = {
  localPart: " Sales ",
  displayName: "Acme Sales",
  organizationId: "org-1",
  memberUserId: "user-1",
  memberAccess: "reply",
  reason: " Pilot ",
};
const PLAN = {
  address: "sales@cmo.test",
  displayName: "Sales",
  organizationName: "Acme",
  organizationSlug: "acme",
  memberName: "Ada",
  memberEmail: "ada@example.com",
  hasHistory: false,
  isReserved: false,
};

const app = new OpenAPIHonoWithAuth();
app.onError(errorHandler);
app.route("/", mailboxesRouter);

const ENV = {
  BETTER_AUTH_SECRET: "test-secret",
  MAILBOX_DOMAIN: "cmo.test",
};

function post(path: string, body: unknown) {
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** The plan as the service answers it: with the input it was made for. */
function planFor(input: object) {
  return { input, ...PLAN };
}

/** Checks the body and answers the confirmation to connect it with. */
async function check(body: object = BODY): Promise<string> {
  const response = await post("/check", body);
  expect(response.status).toBe(200);
  const { data } = (await response.json()) as {
    data: { confirmation: string };
  };
  return data.confirmation;
}

/** Every route once, with a body it accepts or, for the writes, with none. */
async function statuses() {
  const responses = [
    await app.request("/inboxes"),
    await post("/check", BODY),
    await post("/", { ...BODY, confirmation: "x" }),
    await post("/check", {}),
    await post("/", {}),
    await app.request("/"),
    await post(`/${MAILBOX_ID}/disconnect`, { reason: "Pilot over" }),
    await post("/not-an-id/disconnect", {}),
    await post("/create", CREATE_BODY),
    await post("/create", {}),
    await post(`/${MAILBOX_ID}/close`, { reason: "Pilot over" }),
    await post("/not-an-id/close", {}),
  ];
  return responses.map(({ status }) => status);
}
const everyRoute = (status: number) => Array(12).fill(status);

function expectNothingRan() {
  for (const mock of Object.values({
    ...mocks,
    env: vi.fn(),
    auth: vi.fn(),
    sessionFindFirst: vi.fn(),
  }))
    expect(mock).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.env = ENV;
  mocks.auth = ADMIN;
  mocks.sessionFindFirst.mockResolvedValue({ user: LIVE_ADMIN });
  mocks.workspaceFindUnique.mockResolvedValue({ id: "ws-1" });
  mocks.list.mockResolvedValue([]);
  mocks.plan.mockImplementation(async (input) => planFor(input));
  mocks.register.mockResolvedValue({ mailboxId: MAILBOX_ID });
});

describe("admin Mailbox routes", () => {
  it.each([
    ["a user's session", { role: "user" }],
    ["an API key", { authenticationMethod: "api_key" }],
    ["an OAuth token", { authenticationMethod: "oauth" }],
    ["an impersonated admin session", { impersonatedBy: "admin-2" }],
  ])("refuse %s", async (_case, fields) => {
    mocks.auth = { ...ADMIN, ...fields };
    expect(await statuses()).toEqual(everyRoute(403));
    expectNothingRan();
  });

  it("answer 404 without a domain, whatever the body", async () => {
    mocks.env = { ...ENV, MAILBOX_DOMAIN: undefined };
    expect(await statuses()).toEqual(everyRoute(404));
    expectNothingRan();
  });

  it.each([
    ["the session is gone", null, 401],
    ["the admin is banned", { banned: true }, 401],
    ["the admin role is gone", { role: "user" }, 403],
    ["the email is unverified", { emailVerified: false }, 404],
  ])("refuse a cached admin session once %s", async (_case, fields, status) => {
    mocks.sessionFindFirst.mockResolvedValue(
      fields && { user: { ...LIVE_ADMIN, ...fields } },
    );
    expect(await statuses()).toEqual(everyRoute(status));
    expectNothingRan();
  });

  it("read this session only while it is live, the admin's and no impersonation", async () => {
    await check();
    expect(mocks.sessionFindFirst.mock.calls[0]?.[0].where).toEqual({
      id: "session-1",
      userId: "admin-1",
      impersonatedBy: null,
      expiresAt: { gt: expect.any(Date) },
    });
  });

  it("refuse a session without an id, which would match any row", async () => {
    mocks.auth = { ...ADMIN, sessionId: undefined };
    expect(await statuses()).toEqual(everyRoute(401));
    expect(mocks.sessionFindFirst).not.toHaveBeenCalled();
  });

  it("check answers the plan and writes nothing", async () => {
    const response = await post("/check", BODY);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(((await response.json()) as { data: unknown }).data).toEqual({
      ...PLAN,
      confirmation: expect.any(String),
    });
    expect(mocks.plan.mock.calls[0]?.[0]).toEqual({
      inboxId: "inbox-a",
      workspaceId: "ws-1",
      memberUserId: "user-1",
      memberAccess: "reply",
      reason: "Pilot",
      allowReserved: null,
      historyAuthorized: null,
      operatorUserId: "admin-1",
    });
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it("answers a refusal as 422 with its message and kind", async () => {
    mocks.plan.mockRejectedValue(
      new MailboxRegistrationRefused("reserved", "some_kind"),
    );
    const response = await post("/check", BODY);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      message: "reserved",
      kind: "some_kind",
    });
  });

  it.each([
    ["inbox", { inboxId: "inbox-b" }],
    ["organization", { organizationId: "org-2" }],
    ["first member", { memberUserId: "user-2" }],
    ["access", { memberAccess: "read" }],
    ["reason", { reason: "Other" }],
    ["reserved reason", { allowReserved: "Other" }],
    ["history reason", { historyAuthorized: "Other" }],
  ])("connects nothing when the %s was not checked", async (_case, fields) => {
    const confirmation = await check();
    mocks.workspaceFindUnique.mockImplementation(
      async ({ where }: { where: { organizationId: string } }) => ({
        id: where.organizationId === "org-1" ? "ws-1" : "ws-2",
      }),
    );
    const response = await post("/", { ...BODY, ...fields, confirmation });
    expect(response.status).toBe(422);
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it.each([
    ["address", { address: "other@cmo.test" }],
    ["display name", { displayName: "Other" }],
    ["earlier mail", { hasHistory: true }],
    ["first member's email", { memberEmail: "eve@example.com" }],
  ])("connects nothing when the %s changed", async (_case, fields) => {
    const confirmation = await check();
    mocks.plan.mockImplementation(async (input) => ({
      ...planFor(input),
      ...fields,
    }));
    const response = await post("/", { ...BODY, confirmation });
    expect(response.status).toBe(422);
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it("connects nothing with a forged, expired or another admin's confirmation", async () => {
    const confirmation = await check();
    const [payload, signature] = confirmation.split(".");
    const forged = Buffer.from(
      Buffer.from(payload ?? "", "base64url")
        .toString()
        .replace("Pilot", "Other"),
    ).toString("base64url");
    const refused = async (body: object) => {
      expect((await post("/", body)).status).toBe(422);
      expect(mocks.register).not.toHaveBeenCalled();
    };
    await refused({
      ...BODY,
      reason: "Other",
      confirmation: `${forged}.${signature}`,
    });

    mocks.auth = { ...ADMIN, userId: "admin-2" };
    await refused({ ...BODY, confirmation });
    mocks.auth = ADMIN;

    vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ["Date"] });
    try {
      await refused({ ...BODY, confirmation });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["no confirmation", {}],
    ["a blank reason", { reason: "  ", confirmation: "x" }],
    ["an inbox id with a path", { inboxId: "a/b", confirmation: "x" }],
  ])("refuses %s", async (_case, fields) => {
    expect((await post("/", { ...BODY, ...fields })).status).toBe(422);
    expectNothingRan();
  });

  it.each([
    ["no reason", {}],
    ["a blank reason", { reason: "  " }],
    ["an unknown field", { reason: "Over", deleteInbox: true }],
  ])("disconnects and closes nothing with %s", async (_case, body) => {
    for (const path of ["disconnect", "close"])
      expect((await post(`/${MAILBOX_ID}/${path}`, body)).status).toBe(422);
    expect(mocks.disconnect).not.toHaveBeenCalled();
    expect(mocks.close).not.toHaveBeenCalled();
  });

  it("closes as the admin, whom the service checks again, and says when it did not finish", async () => {
    mocks.close.mockResolvedValue({ closed: false });
    const response = await post(`/${MAILBOX_ID}/close`, { reason: " Over " });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { data: unknown }).data).toEqual({
      closed: false,
    });
    expect(mocks.close).toHaveBeenCalledWith(
      { mailboxId: MAILBOX_ID, reason: "Over", operatorUserId: "admin-1" },
      mocks.env,
      expect.any(Function),
    );
  });

  it("disconnects as the admin, whom the write checks again", async () => {
    const response = await post(`/${MAILBOX_ID}/disconnect`, {
      reason: " Pilot over ",
    });
    expect(response.status).toBe(204);
    expect(mocks.disconnect).toHaveBeenCalledWith(
      {
        mailboxId: MAILBOX_ID,
        reason: "Pilot over",
        operatorUserId: "admin-1",
      },
      expect.any(Function),
    );
  });

  it.each([
    ["an address", { localPart: "sales@cmo.test" }],
    ["a plus tag", { localPart: "sales+x" }],
    ["two dots in a row", { localPart: "sales..team" }],
    ["a look-alike letter", { localPart: "s\u0430les" }],
    ["a letter that lower-cases to ASCII", { localPart: "\u212Aites" }],
    ["a line break in the name", { displayName: "Sales\nBcc" }],
    ["an address as the name", { displayName: "ceo@bank.test" }],
    ["a blank reason", { reason: " " }],
    ["an inbox id", { inboxId: "inbox-a" }],
  ])("creates nothing with %s", async (_case, fields) => {
    const response = await post("/create", { ...CREATE_BODY, ...fields });
    expect(response.status).toBe(422);
    expectNothingRan();
  });

  it("creates as the admin, whom the write checks again", async () => {
    mocks.create.mockResolvedValue({
      id: MAILBOX_ID,
      address: "sales@cmo.test",
    });
    const response = await post("/create", CREATE_BODY);
    expect(response.status).toBe(201);
    expect(((await response.json()) as { data: unknown }).data).toEqual({
      id: MAILBOX_ID,
      address: "sales@cmo.test",
    });
    expect(mocks.create).toHaveBeenCalledWith(
      {
        localPart: "sales",
        displayName: "Acme Sales",
        workspaceId: "ws-1",
        memberUserId: "user-1",
        memberAccess: "reply",
        reason: "Pilot",
        allowReserved: null,
        operatorUserId: "admin-1",
      },
      mocks.env,
      expect.any(Function),
    );
    const tx = {
      $executeRaw: vi.fn(),
      session: { findFirst: vi.fn().mockResolvedValue(null) },
    };
    await expect(mocks.create.mock.calls[0]?.[2](tx)).rejects.toMatchObject({
      status: 401,
    });
  });

  it("connects what was checked and checks the admin again in the write", async () => {
    const response = await post("/", { ...BODY, confirmation: await check() });
    expect(response.status).toBe(201);
    expect(mocks.register).toHaveBeenCalledWith(
      expect.objectContaining(PLAN),
      mocks.env,
      expect.any(Function),
    );
    const tx = {
      $executeRaw: vi.fn(),
      session: { findFirst: vi.fn().mockResolvedValue(null) },
    };
    await expect(mocks.register.mock.calls[0]?.[2](tx)).rejects.toMatchObject({
      status: 401,
    });
  });
});
