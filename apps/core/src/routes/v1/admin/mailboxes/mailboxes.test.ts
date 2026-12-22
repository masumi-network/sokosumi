import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import { MailboxRegistrationRefused } from "@/services/mailbox-register.service";

import mailboxesRouter from "./index";

const mocks = vi.hoisted(() => ({
  env: {} as { MAILBOX_ALLOWLIST: string[]; MAILBOX_DOMAIN?: string },
  auth: {} as unknown,
  workspaceFindUnique: vi.fn(),
  list: vi.fn(),
  plan: vi.fn(),
  register: vi.fn(),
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
  default: { workspace: { findUnique: mocks.workspaceFindUnique } },
}));
vi.mock("@/services/mailbox-register.service", async (importOriginal) => ({
  MailboxRegistrationRefused: (
    await importOriginal<typeof import("@/services/mailbox-register.service")>()
  ).MailboxRegistrationRefused,
  listConnectableInboxes: mocks.list,
  planMailboxRegistration: mocks.plan,
  registerMailbox: mocks.register,
}));

const MAILBOX_ID = "0193a5b0-0000-7000-8000-000000000002";
const ADMIN = {
  actor: "user",
  userId: "admin-1",
  organizationId: null,
  role: "admin",
  authenticationMethod: "session",
} as AuthenticationContext;
const BODY = {
  inboxId: "inbox-a",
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
const CONFIRMED = { address: PLAN.address, hasHistory: false };

const app = new OpenAPIHonoWithAuth();
app.onError(errorHandler);
app.route("/", mailboxesRouter);

function post(path: string, body: unknown) {
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Every route once, with a body it accepts. */
async function statuses() {
  const responses = [
    await app.request("/inboxes"),
    await post("/check", BODY),
    await post("/", { ...BODY, confirmed: CONFIRMED }),
  ];
  return responses.map(({ status }) => status);
}

function expectNothingRan() {
  for (const mock of [mocks.list, mocks.plan, mocks.register])
    expect(mock).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.env = {
    MAILBOX_ALLOWLIST: ["@example.com"],
    MAILBOX_DOMAIN: "cmo.test",
  };
  mocks.auth = ADMIN;
  mocks.workspaceFindUnique.mockResolvedValue({ id: "ws-1" });
  mocks.list.mockResolvedValue([]);
  mocks.plan.mockResolvedValue(PLAN);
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
    expect(await statuses()).toEqual([403, 403, 403]);
    expectNothingRan();
  });

  it.each([
    ["no domain", { MAILBOX_ALLOWLIST: ["@example.com"] }],
    ["an empty allowlist", { MAILBOX_ALLOWLIST: [], MAILBOX_DOMAIN: "x.test" }],
  ])("answer 404 with %s", async (_case, env) => {
    mocks.env = env;
    expect(await statuses()).toEqual([404, 404, 404]);
    expectNothingRan();
  });

  it("check answers the plan and writes nothing", async () => {
    const response = await post("/check", BODY);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(((await response.json()) as { data: unknown }).data).toEqual(PLAN);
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
    ["address", { ...CONFIRMED, address: "other@cmo.test" }],
    ["earlier mail", { ...CONFIRMED, hasHistory: true }],
  ])(
    "connects nothing when the confirmed %s differs",
    async (_case, confirmed) => {
      const response = await post("/", { ...BODY, confirmed });
      expect(response.status).toBe(422);
      expect(mocks.register).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["no confirmation", {}],
    ["a blank reason", { reason: "  ", confirmed: CONFIRMED }],
    ["an inbox id with a path", { inboxId: "a/b", confirmed: CONFIRMED }],
  ])("refuses %s", async (_case, fields) => {
    expect((await post("/", { ...BODY, ...fields })).status).toBe(422);
    expectNothingRan();
  });

  it("connects a confirmed plan", async () => {
    const response = await post("/", { ...BODY, confirmed: CONFIRMED });
    expect(response.status).toBe(201);
    expect(mocks.register).toHaveBeenCalledWith(PLAN, mocks.env);
  });
});
