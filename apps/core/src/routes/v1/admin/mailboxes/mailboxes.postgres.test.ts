/**
 * Connecting an inbox on a real PostgreSQL with real credentials: who may,
 * and what is recorded.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core test src/routes/v1/admin/mailboxes/mailboxes.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import prisma from "@/lib/db/prisma";
import {
  type Credential,
  createAdminCredentials,
} from "@/test-fixtures/admin-credentials";
import {
  browserCookies,
  createCoreApp,
  createPasswordUser,
  ORIGIN,
  signIn,
} from "@/test-fixtures/core-session";
import { recheckOperator } from "./context";

const suffix = randomUUID();
const INBOX_ID = `inbox-${suffix}`;
const ADDRESS = `sales-${suffix}@cmo.test`;

/** Runs while a request waits on Resend. */
const resend = vi.hoisted(() => ({ onThreads: async () => {} }));

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      MAILBOX_ALLOWLIST: ["@example.test"],
      MAILBOX_DOMAIN: "cmo.test",
      CUSO_EMAIL_INBOX_ID: "cuso-inbox",
      CUSO_EMAIL_FROM: "cuso@cmo.test",
    }),
  };
});
vi.mock("@/clients/email.client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/email.client")>()),
  getInbox: async (id: string) => ({
    id,
    email_address: ADDRESS,
    name: "Sales",
    from_name: "Sales",
    receiving_address: null,
  }),
  getInboxAgent: async () => ({ instructions: null, tone: null, actions: [] }),
  listInboxThreads: async () => {
    await resend.onThreads();
    return { data: [{ id: "t" }], has_more: false };
  },
}));
vi.mock("@/lib/mailbox/limits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mailbox/limits")>()),
  waitForMailboxResendSlot: async () => true,
}));
vi.mock("@/helpers/background-email", () => ({
  sendEmailInBackground: vi.fn(),
}));
vi.mock("@/clients/stripe.client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/clients/stripe.client")>();
  return {
    ...actual,
    stripeClient: {
      ...actual.stripeClient,
      createUserCustomer: vi.fn().mockResolvedValue({}),
    },
  };
});
vi.mock("@/services/webhook.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/webhook.service")>();
  return {
    ...actual,
    webhookService: {
      ...actual.webhookService,
      callAccountCreated: vi.fn().mockResolvedValue(undefined),
      callUserWebhook: vi.fn().mockResolvedValue(undefined),
    },
  };
});

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

describe.skipIf(!enabled)("connecting an inbox", () => {
  let app: ReturnType<typeof createCoreApp>;
  let credentials: Awaited<ReturnType<typeof createAdminCredentials>>;
  let organizationId: string;
  let workspaceId: string;

  function post(credential: Credential, path: string, fields: object = {}) {
    return app.request(`${ORIGIN}/v1/admin/mailboxes${path}`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
        ...("cookie" in credential
          ? { cookie: credential.cookie }
          : { authorization: `Bearer ${credential.bearer}` }),
      },
      body: JSON.stringify({
        inboxId: INBOX_ID,
        organizationId,
        memberUserId: credentials.userId,
        memberAccess: "read",
        reason: "Pilot",
        historyAuthorized: "Owner agreed",
        ...fields,
      }),
    });
  }
  async function confirm(credential: Credential): Promise<string> {
    const response = await post(credential, "/check");
    expect(response.status).toBe(200);
    const { data } = (await response.json()) as {
      data: { confirmation: string };
    };
    return data.confirmation;
  }
  const rows = () => prisma.mailbox.count({ where: { address: ADDRESS } });

  beforeAll(async () => {
    app = createCoreApp();
    credentials = await createAdminCredentials(app, "admin-mailbox");
    const organization = await prisma.organization.create({
      data: { name: "Mailbox org", slug: `admin-mailbox-${suffix}` },
    });
    organizationId = organization.id;
    const workspace = await prisma.workspace.create({
      data: { organizationId },
    });
    workspaceId = workspace.id;
    await prisma.member.create({
      data: { userId: credentials.userId, organizationId, role: "member" },
    });
  });

  afterAll(async () => {
    await prisma.mailbox.deleteMany({ where: { address: ADDRESS } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await credentials?.cleanup();
    await prisma.$disconnect();
  });

  /** Another admin in a browser that also keeps the 300 s session cache. */
  async function cachedAdmin() {
    const admin = await createPasswordUser("Cached admin", "admin");
    onTestFinished(async () => {
      await prisma.user.deleteMany({ where: { id: admin.id } });
    });
    const cookie = await signIn(app, admin.email, browserCookies);
    expect(cookie).toContain("session_data=");
    return { id: admin.id, cookie };
  }

  /** Everything that ends an admin's right, each on its own. */
  const revocations: [string, number, (userId: string) => Promise<unknown>][] =
    [
      [
        "the session is revoked",
        401,
        (userId) => prisma.session.deleteMany({ where: { userId } }),
      ],
      [
        "the admin role is gone",
        403,
        (id) => prisma.user.update({ where: { id }, data: { role: "user" } }),
      ],
      [
        "the email is unverified",
        404,
        (id) =>
          prisma.user.update({ where: { id }, data: { emailVerified: false } }),
      ],
      [
        "the email left the allowlist",
        404,
        (id) =>
          prisma.user.update({
            where: { id },
            data: { email: `${id}@other.test` },
          }),
      ],
    ];

  it.each(revocations)(
    "refuses a cached admin session at once when %s",
    async (_case, status, revoke) => {
      const { id, cookie } = await cachedAdmin();
      const confirmation = await confirm({ cookie });
      await revoke(id);
      // The cache still answers for the old session on another admin route.
      const elsewhere = await app.request(
        `${ORIGIN}/v1/admin/search/users?query=nobody`,
        { headers: { origin: ORIGIN, cookie } },
      );
      expect(elsewhere.status).toBe(200);
      for (const path of ["/check", ""])
        expect((await post({ cookie }, path, { confirmation })).status).toBe(
          status,
        );
      expect(await rows()).toBe(0);
    },
  );

  it.each(revocations)(
    "writes nothing when %s while Resend answers",
    async (_case, status, revoke) => {
      const { id, cookie } = await cachedAdmin();
      const confirmation = await confirm({ cookie });
      resend.onThreads = async () => {
        await revoke(id);
      };
      onTestFinished(() => {
        resend.onThreads = async () => {};
      });
      expect((await post({ cookie }, "", { confirmation })).status).toBe(
        status,
      );
      expect(await rows()).toBe(0);
    },
  );

  /** Runs once, inside the last inspection of a connect: after its plan. */
  function duringFinalInspection(change: () => Promise<unknown>) {
    let inspections = 0;
    resend.onThreads = async () => {
      inspections += 1;
      if (inspections === 2) await change();
    };
    onTestFinished(async () => {
      resend.onThreads = async () => {};
      await prisma.mailbox.deleteMany({ where: { address: ADDRESS } });
    });
  }

  it.each([
    ["on the allowlist", "example.test"],
    ["off the allowlist", "other.test"],
  ])(
    "writes nothing when the first member's verified email changes to one %s during the final inspection",
    async (_case, domain) => {
      const { cookie } = await cachedAdmin();
      const member = await createPasswordUser("First member");
      onTestFinished(async () => {
        await prisma.user.deleteMany({ where: { id: member.id } });
      });
      await prisma.member.create({
        data: { userId: member.id, organizationId, role: "member" },
      });
      const fields = { memberUserId: member.id };
      const check = await post({ cookie }, "/check", fields);
      const { data } = (await check.json()) as {
        data: { confirmation: string };
      };
      duringFinalInspection(() =>
        prisma.user.update({
          where: { id: member.id },
          data: {
            email: `changed-${member.id}@${domain}`,
            emailVerified: true,
          },
        }),
      );
      const response = await post({ cookie }, "", {
        ...fields,
        confirmation: data.confirmation,
      });
      expect(response.status).toBe(422);
      expect(await rows()).toBe(0);
    },
  );

  it("writes nothing when the confirmation expires during the final inspection", async () => {
    const { cookie } = await cachedAdmin();
    const confirmation = await confirm({ cookie });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    duringFinalInspection(async () => {
      vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ["Date"] });
    });
    expect((await post({ cookie }, "", { confirmation })).status).toBe(422);
    expect(await rows()).toBe(0);
  });

  it("holds the admin's session until the write commits", async () => {
    const { id } = await cachedAdmin();
    const session = await prisma.session.findFirstOrThrow({
      where: { userId: id },
    });
    const recheck = recheckOperator({
      actor: "user",
      userId: id,
      sessionId: session.id,
      organizationId: null,
      role: "admin",
      authenticationMethod: "session",
    });
    await prisma.$transaction(async (tx) => {
      await recheck(tx);
      await expect(
        prisma.$transaction(async (other) => {
          await other.$executeRaw`SET LOCAL lock_timeout = '200ms'`;
          await other.session.deleteMany({ where: { userId: id } });
        }),
      ).rejects.toThrow(/lock timeout/);
    });
  });

  it("refuses every credential but an admin's own session", async () => {
    const confirmation = await confirm({ cookie: credentials.adminCookie });
    for (const [holder, credential] of Object.entries(credentials.refused)) {
      for (const path of ["/check", ""]) {
        const response = await post(credential, path, { confirmation });
        expect([401, 403], `${holder} ${path}`).toContain(response.status);
      }
    }
    expect(await rows()).toBe(0);
  });

  it("asks for a reason for earlier mail, then lets one of two admins connect", async () => {
    const admin = { cookie: credentials.adminCookie };
    const unexplained = await post(admin, "/check", {
      historyAuthorized: undefined,
    });
    expect(unexplained.status).toBe(422);
    expect(await unexplained.json()).toMatchObject({
      kind: "mailbox_history_reason_required",
    });

    const check = await post(admin, "/check");
    expect(check.status).toBe(200);
    expect(await check.json()).toMatchObject({
      data: {
        address: ADDRESS,
        hasHistory: true,
        isReserved: false,
        memberName: "Plain user",
        memberCanOpen: true,
      },
    });
    const confirmation = await confirm(admin);
    expect(await rows()).toBe(0);

    const both = await Promise.all([
      post(admin, "", { confirmation }),
      post(admin, "", { confirmation }),
    ]);
    expect(both.map(({ status }) => status).toSorted()).toEqual([201, 422]);
    expect(
      await prisma.mailbox.findUniqueOrThrow({
        where: { address: ADDRESS },
        include: { members: true },
      }),
    ).toMatchObject({
      workspaceId,
      resendInboxId: INBOX_ID,
      state: "ACTIVE",
      createdByUserId: credentials.admin.id,
      registrationReason: "Pilot\nHistory authorized: Owner agreed",
      members: [
        {
          userId: credentials.userId,
          access: "read",
          addedByUserId: credentials.admin.id,
        },
      ],
    });
  });
});
