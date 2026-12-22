/**
 * Connecting an inbox on a real PostgreSQL with real credentials: who may,
 * and what is recorded.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core test src/routes/v1/admin/mailboxes/mailboxes.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import prisma from "@/lib/db/prisma";
import {
  type Credential,
  createAdminCredentials,
} from "@/test-fixtures/admin-credentials";
import { createCoreApp, ORIGIN } from "@/test-fixtures/core-session";

const suffix = randomUUID();
const INBOX_ID = `inbox-${suffix}`;
const ADDRESS = `sales-${suffix}@cmo.test`;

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
  listInboxThreads: async () => ({ data: [{ id: "t" }], has_more: false }),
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
  const confirmed = { address: ADDRESS, hasHistory: true };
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

  it("refuses every credential but an admin's own session", async () => {
    for (const [holder, credential] of Object.entries(credentials.refused)) {
      for (const path of ["/check", ""]) {
        const response = await post(credential, path, { confirmed });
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
      data: { ...confirmed, isReserved: false, memberName: "Plain user" },
    });
    expect(await rows()).toBe(0);

    const both = await Promise.all([
      post(admin, "", { confirmed }),
      post(admin, "", { confirmed }),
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
