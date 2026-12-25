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
/** What Resend answers for the inbox: the new team's mail after a reconnect. */
const MAIL = "Mail of the inbox";
const ADDRESS = `sales-${suffix}@cmo.test`;

/** Runs while a request waits on Resend. */
const resend = vi.hoisted(() => ({ onThreads: async () => {} }));

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      MAILBOX_DOMAIN: "cmo.test",
      CUSO_EMAIL_INBOX_ID: "cuso-inbox",
      CUSO_EMAIL_FROM: "cuso@cmo.test",
    }),
  };
});
vi.mock("resend", async () =>
  (await import("@/test-fixtures/mailbox-resend")).fakeResendSdk({
    getInbox: async (id: string) => ({
      id,
      email_address: ADDRESS,
      name: "Sales",
      from_name: "Sales",
      receiving_address: null,
    }),
    getInboxAgent: async () => ({
      instructions: null,
      tone: null,
      actions: [],
    }),
    listInboxThreads: async () => {
      await resend.onThreads();
      return {
        data: [
          {
            id: "t",
            subject: MAIL,
            from: "ann@customer.test",
            received_at: "2026-12-22T10:00:00Z",
            to: [],
            folder: "inbox",
            email_count: 1,
          },
        ],
        has_more: false,
      };
    },
    listInboxThreadMessages: async () => {
      await resend.onThreads();
      return {
        data: [
          {
            id: "email",
            direction: "inbound",
            from: "ann@customer.test",
            to: [],
            cc: [],
            reply_to: [],
            subject: MAIL,
            text: MAIL,
            html: "",
            received_at: "2026-12-22T10:00:00Z",
          },
        ],
        has_more: false,
      };
    },
  }),
);
vi.mock("@/lib/mailbox/resend-window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mailbox/resend-window")>()),
  takeMailboxResendSlot: async () => true,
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
    return send(credential, path, {
      inboxId: INBOX_ID,
      organizationId,
      memberUserId: credentials.userId,
      memberAccess: "read",
      reason: "Pilot",
      historyAuthorized: "Owner agreed",
      ...fields,
    });
  }
  function send(credential: Credential, path: string, body: object) {
    return app.request(`${ORIGIN}/v1/admin/mailboxes${path}`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
        ...("cookie" in credential
          ? { cookie: credential.cookie }
          : { authorization: `Bearer ${credential.bearer}` }),
      },
      body: JSON.stringify(body),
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
    // A disconnected row keeps the address inside a longer text.
    await prisma.mailbox.deleteMany({
      where: { address: { contains: ADDRESS } },
    });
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

  it("writes nothing when the first member's verified email changes during the final inspection", async () => {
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
          email: `changed-${member.id}@example.test`,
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
  });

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

  /** Another Organization workspace whose member is the plain user. */
  async function otherOrganization() {
    const other = await prisma.organization.create({
      data: {
        name: "Other org",
        slug: `admin-mailbox-other-${randomUUID()}`,
        members: { create: { userId: credentials.userId, role: "member" } },
      },
      select: { id: true },
    });
    await prisma.workspace.create({ data: { organizationId: other.id } });
    onTestFinished(async () => {
      await prisma.workspace.deleteMany({
        where: { organizationId: other.id },
      });
      await prisma.organization.deleteMany({ where: { id: other.id } });
    });
    return other.id;
  }

  /** A connected Mailbox, written directly. */
  async function connected(fields: object = {}) {
    const mailbox = await prisma.mailbox.create({
      data: {
        workspaceId,
        address: ADDRESS,
        displayName: "Sales",
        resendInboxId: INBOX_ID,
        state: "ACTIVE",
        registrationReason: "Pilot",
        members: { create: { userId: credentials.userId, access: "read" } },
        ...fields,
      },
    });
    onTestFinished(async () => {
      await prisma.mailbox.deleteMany({
        where: { address: { contains: ADDRESS } },
      });
    });
    return mailbox.id;
  }
  const disconnect = (credential: Credential, id: string) =>
    send(credential, `/${id}/disconnect`, { reason: "Pilot over" });

  it("lets nobody but an admin's own session disconnect or close", async () => {
    const id = await connected();
    for (const [holder, credential] of Object.entries(credentials.refused)) {
      for (const path of ["disconnect", "close"]) {
        const response = await send(credential, `/${id}/${path}`, {
          reason: "Pilot over",
        });
        expect([401, 403], `${holder} ${path}`).toContain(response.status);
      }
    }
    expect(await prisma.mailboxMember.count({ where: { mailboxId: id } })).toBe(
      1,
    );
  });

  it("disconnects nothing for an admin demoted while the write waits", async () => {
    const id = await connected();
    const { id: userId, cookie } = await cachedAdmin();
    let pending: Promise<Response> | undefined;
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { role: "user" } });
      pending = Promise.resolve(disconnect({ cookie }, id));
      // The guard still reads the committed role; the write waits for the row.
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    });
    expect((await pending)?.status).toBe(403);
    expect(await rows()).toBe(1);
  });

  it("disconnects once, frees the inbox for another workspace and brings no reader back", async () => {
    const admin = { cookie: credentials.adminCookie };
    const id = await connected({ sharedWithEveryone: true });

    const both = await Promise.all([
      disconnect(admin, id),
      disconnect(admin, id),
    ]);
    expect(both.map(({ status }) => status).toSorted()).toEqual([204, 404]);
    const closed = await prisma.mailbox.findUniqueOrThrow({
      where: { id },
      include: { members: true },
    });
    expect(closed).toMatchObject({
      workspaceId,
      state: "CLOSED",
      resendInboxId: null,
      sharedWithEveryone: false,
      closedAt: expect.any(Date),
      members: [],
    });
    expect(closed.registrationReason).toBe(
      `Pilot\nDisconnected from inbox ${INBOX_ID} by ${credentials.admin.id}: Pilot over`,
    );

    const organizationId = await otherOrganization();
    const unexplained = await post(admin, "/check", {
      organizationId,
      historyAuthorized: undefined,
    });
    expect(await unexplained.json()).toMatchObject({
      kind: "mailbox_history_reason_required",
    });
    const check = await post(admin, "/check", { organizationId });
    const { data } = (await check.json()) as { data: { confirmation: string } };
    const again = await post(admin, "", {
      organizationId,
      confirmation: data.confirmation,
    });
    expect(again.status).toBe(201);
    const now = await prisma.mailbox.findUniqueOrThrow({
      where: { address: ADDRESS },
    });
    expect(now.id).not.toBe(id);
    expect(now.sharedWithEveryone).toBe(false);
    expect(await prisma.mailboxMember.count({ where: { mailboxId: id } })).toBe(
      0,
    );
  });

  it.each([
    ["thread list", "/threads"],
    ["next page of the thread list", "/threads?cursor=t0"],
    ["thread", "/threads/t"],
    ["next page of a thread", "/threads/t?cursor=e0"],
  ])(
    "gives the former workspace no %s it was still reading when the inbox moved",
    async (_case, path) => {
      const id = await connected();
      const reader = credentials.refused["a user's session"];
      if (!reader || !("cookie" in reader)) throw new Error("No reader");
      const read = () =>
        app.request(`${ORIGIN}/v1/mailboxes/${id}${path}`, {
          headers: {
            origin: ORIGIN,
            cookie: reader.cookie,
            "x-organization-slug": `admin-mailbox-${suffix}`,
          },
        });
      const before = await read();
      expect(before.status).toBe(200);
      expect(await before.text()).toContain(MAIL);

      const organizationId = await otherOrganization();
      const admin = { cookie: credentials.adminCookie };
      let moved = false;
      resend.onThreads = async () => {
        if (moved) return;
        moved = true;
        expect((await disconnect(admin, id)).status).toBe(204);
        const check = await post(admin, "/check", { organizationId });
        const { data } = (await check.json()) as {
          data: { confirmation: string };
        };
        const connect = await post(admin, "", {
          organizationId,
          confirmation: data.confirmation,
        });
        expect(connect.status).toBe(201);
      };
      onTestFinished(() => {
        resend.onThreads = async () => {};
      });
      const response = await read();
      expect(moved).toBe(true);
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain(MAIL);
    },
  );

  it("lists a connected Mailbox, also one whose organization is gone", async () => {
    const id = await connected();
    const list = async () => {
      const response = await app.request(`${ORIGIN}/v1/admin/mailboxes`, {
        headers: { origin: ORIGIN, cookie: credentials.adminCookie },
      });
      expect(response.status).toBe(200);
      const { data } = (await response.json()) as { data: { id: string }[] };
      return data.find((mailbox) => mailbox.id === id);
    };
    expect(await list()).toEqual({
      id,
      address: ADDRESS,
      displayName: "Sales",
      organizationName: "Mailbox org",
      closing: false,
    });
    await prisma.mailbox.update({ where: { id }, data: { workspaceId: null } });
    expect(await list()).toMatchObject({ id, organizationName: null });
    expect(
      (await disconnect({ cookie: credentials.adminCookie }, id)).status,
    ).toBe(204);
    expect(await list()).toBeUndefined();
  });

  it("refuses every credential but an admin's own session", async () => {
    const confirmation = await confirm({ cookie: credentials.adminCookie });
    for (const [holder, credential] of Object.entries(credentials.refused)) {
      for (const path of ["/check", ""]) {
        const response = await post(credential, path, { confirmation });
        expect([401, 403], `${holder} ${path}`).toContain(response.status);
      }
    }
    for (const [holder, credential] of Object.entries(credentials.refused)) {
      const response = await send(credential, "/create", {
        localPart: ADDRESS.split("@")[0],
        displayName: "Sales",
        organizationId,
        memberUserId: credentials.userId,
        memberAccess: "read",
        reason: "Pilot",
      });
      expect([401, 403], `${holder} /create`).toContain(response.status);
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
