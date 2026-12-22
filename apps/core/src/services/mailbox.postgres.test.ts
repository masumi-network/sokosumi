import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { applyOrganizationExitChatRevocation } from "@/helpers/chat-room-organization-exit";
import prisma from "@/lib/db/prisma";
import { findReadableMailbox, type MailboxCaller } from "@/lib/mailbox/access";
import { recordMailboxEmail } from "./mailbox-inbound.service";
import {
  MailboxRegistrationRefused,
  registerMailbox,
} from "./mailbox-register.service";
import {
  listMailboxMembers,
  removeMailboxMember,
  setMailboxMember,
} from "./mailbox-roster.service";

const gate = vi.hoisted(() => ({
  MAILBOX_ALLOWLIST: ["@managers.test"],
  MAILBOX_DOMAIN: "cmo.test",
}));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return { ...actual, getEnv: () => ({ ...actual.getEnv(), ...gate }) };
});

const provider = vi.hoisted(() => ({ inbox: { id: "", email_address: "" } }));

vi.mock("@/clients/email.client", () => ({
  getInbox: async () => ({
    ...provider.inbox,
    name: "Sales",
    from_name: "Sales",
    receiving_address: null,
  }),
  getInboxAgent: async () => ({ instructions: null, tone: null, actions: [] }),
  listInboxThreads: async () => ({ data: [], has_more: false }),
}));
vi.mock("@/lib/mailbox/limits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mailbox/limits")>()),
  waitForMailboxResendSlot: async () => true,
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

/** A user in an Organization with one live Mailbox they are on. */
async function rosterFixture() {
  const suffix = randomUUID();
  const user = await prisma.user.create({
    data: {
      name: "Mailbox reader",
      email: `mailbox-${suffix}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  const organization = await prisma.organization.create({
    data: { name: "Mailbox org", slug: `mailbox-${suffix}` },
  });
  const workspace = await prisma.workspace.create({
    data: { organizationId: organization.id },
  });
  await prisma.member.create({
    data: { userId: user.id, organizationId: organization.id, role: "member" },
  });
  const mailbox = await prisma.mailbox.create({
    data: {
      workspaceId: workspace.id,
      address: `sales-${suffix}@cmo.test`,
      displayName: "Sales",
      resendInboxId: `inbox-${suffix}`,
      state: "ACTIVE",
      registrationReason: "test",
      members: { create: { userId: user.id, access: "read" } },
    },
  });
  onTestFinished(async () => {
    await prisma.mailbox.deleteMany({ where: { id: mailbox.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
    await prisma.organization.deleteMany({ where: { id: organization.id } });
    await prisma.user.deleteMany({ where: { id: user.id } });
  });
  return { user, organization, workspace, mailbox };
}

/** The fixture plus an admin who manages the Mailbox and is not on its roster. */
async function managedFixture() {
  const fixture = await rosterFixture();
  const admin = await prisma.user.create({
    data: {
      name: "Mailbox admin",
      email: `mailbox-admin-${randomUUID()}@managers.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  onTestFinished(async () => {
    await prisma.user.deleteMany({ where: { id: admin.id } });
  });
  await prisma.member.create({
    data: {
      userId: admin.id,
      organizationId: fixture.organization.id,
      role: "admin",
    },
  });
  const caller = (userId: string, canManage: boolean): MailboxCaller => ({
    userId,
    workspaceId: fixture.workspace.id,
    organizationId: fixture.organization.id,
    canManage,
  });
  return {
    ...fixture,
    admin,
    manager: caller(admin.id, true),
    reader: caller(fixture.user.id, false),
  };
}

function rosterRows(mailboxId: string) {
  return prisma.mailboxMember.count({ where: { mailboxId } });
}

describe.skipIf(!enabled)("Mailboxes against PostgreSQL", () => {
  it("a direct member delete removes the roster row, and rejoining restores nothing", async () => {
    const { user, organization, mailbox } = await rosterFixture();
    await prisma.member.deleteMany({
      where: { userId: user.id, organizationId: organization.id },
    });
    expect(await rosterRows(mailbox.id)).toBe(0);
    await prisma.member.create({
      data: {
        userId: user.id,
        organizationId: organization.id,
        role: "member",
      },
    });
    expect(await rosterRows(mailbox.id)).toBe(0);
  });

  it("organization exit without chat rooms removes the roster row in its transaction", async () => {
    const { user, organization, mailbox } = await rosterFixture();
    await prisma.$transaction(async (tx) => {
      await applyOrganizationExitChatRevocation(tx, user.id, organization.id);
      expect(
        await tx.mailboxMember.count({ where: { mailboxId: mailbox.id } }),
      ).toBe(0);
    });
    expect(await rosterRows(mailbox.id)).toBe(0);
  });

  it("a member exit that commits while a registration waits leaves no grant", async () => {
    const { user, organization, workspace } = await rosterFixture();
    const suffix = randomUUID();
    const address = `new-${suffix}@cmo.test`;
    provider.inbox = { id: `inbox-new-${suffix}`, email_address: address };
    onTestFinished(async () => {
      await prisma.mailbox.deleteMany({ where: { address } });
    });
    const plan = {
      input: {
        inboxId: provider.inbox.id,
        workspaceId: workspace.id,
        memberUserId: user.id,
        memberAccess: "read" as const,
        reason: "test",
        historyAuthorized: null,
        allowReserved: null,
        operatorUserId: null,
      },
      address,
      displayName: "Sales",
      organizationName: organization.name,
      organizationSlug: organization.slug ?? "",
      memberName: user.name,
      memberEmail: user.email,
      hasHistory: false,
      isReserved: false,
    };
    const env = {
      MAILBOX_DOMAIN: "cmo.test",
      CUSO_EMAIL_INBOX_ID: "cuso-inbox",
      CUSO_EMAIL_FROM: "cuso@cmo.test",
    };
    let registration: Promise<unknown> = Promise.resolve();
    // The exit deletes the Member row first and commits while the
    // registration runs; its trigger cannot see the grant written meanwhile.
    await prisma.$transaction(
      async (tx) => {
        await tx.member.deleteMany({
          where: { userId: user.id, organizationId: organization.id },
        });
        registration = registerMailbox(plan, env).then(
          () => "registered",
          (error: unknown) => error,
        );
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      },
      { timeout: 10_000 },
    );
    expect(await registration).toBeInstanceOf(MailboxRegistrationRefused);
    expect(
      await prisma.mailboxMember.count({ where: { userId: user.id } }),
    ).toBe(0);
    expect(await prisma.mailbox.count({ where: { address } })).toBe(0);
  });

  it("a grant opens the Mailbox, managing does not, and a removal closes it", async () => {
    const { user, mailbox, manager, reader } = await managedFixture();
    await removeMailboxMember(manager, mailbox.id, user.id);
    expect(await findReadableMailbox(reader, mailbox.id)).toBeNull();
    await setMailboxMember(manager, mailbox.id, user.id, "read");
    expect(await findReadableMailbox(reader, mailbox.id)).not.toBeNull();
    expect(await findReadableMailbox(manager, mailbox.id)).toBeNull();
  });

  /** Everything that ends a person's right to manage, each on its own. */
  const revocations: [
    string,
    (
      tx: Prisma.TransactionClient,
      ids: { userId: string; organizationId: string; mailboxId: string },
    ) => Promise<unknown>,
  ][] = [
    [
      "email is no longer verified",
      (tx, { userId }) =>
        tx.user.update({
          where: { id: userId },
          data: { emailVerified: false },
        }),
    ],
    [
      "email left the allowlist",
      (tx, { userId }) =>
        tx.user.update({
          where: { id: userId },
          data: { email: `moved-${randomUUID()}@example.test` },
        }),
    ],
    [
      "role is member again",
      (tx, { userId, organizationId }) =>
        tx.member.updateMany({
          where: { userId, organizationId },
          data: { role: "member" },
        }),
    ],
    [
      "membership ended",
      (tx, { userId, organizationId }) =>
        tx.member.deleteMany({ where: { userId, organizationId } }),
    ],
    [
      "Mailbox is closing",
      (tx, { mailboxId }) =>
        tx.mailbox.update({
          where: { id: mailboxId },
          data: { state: "CLOSING" },
        }),
    ],
  ];

  /** Each manage action, with a value that would show in the database. */
  const manageActions: [
    string,
    (
      caller: MailboxCaller,
      mailboxId: string,
      userId: string,
    ) => Promise<unknown>,
  ][] = [
    ["list the roster", listMailboxMembers],
    [
      "set a level",
      (caller, mailboxId, userId) =>
        setMailboxMember(caller, mailboxId, userId, "reply"),
    ],
    ["remove a member", removeMailboxMember],
  ];

  describe.each(manageActions)("a manager about to %s", (_action, act) => {
    async function expectUnchanged(mailboxId: string) {
      expect(
        await prisma.mailboxMember.findMany({
          where: { mailboxId },
          select: { access: true },
        }),
      ).toEqual([{ access: "read" }]);
    }

    it.each(revocations)(
      "gets 404 when their %s while the request waits",
      async (_case, revoke) => {
        const { user, admin, organization, mailbox, manager } =
          await managedFixture();
        let action: Promise<unknown> = Promise.resolve();
        await prisma.$transaction(
          async (tx) => {
            await revoke(tx, {
              userId: admin.id,
              organizationId: organization.id,
              mailboxId: mailbox.id,
            });
            action = act(manager, mailbox.id, user.id).then(
              () => "allowed",
              (error: unknown) => error,
            );
            await new Promise((resolve) => setTimeout(resolve, 200));
          },
          { timeout: 10_000 },
        );
        expect(await action).toMatchObject({ status: 404 });
        await expectUnchanged(mailbox.id);
      },
    );

    it.each([
      ["allowlist was emptied", { MAILBOX_ALLOWLIST: [] }],
      ["domain was unset", { MAILBOX_DOMAIN: "" }],
    ])("gets 404 once the %s", async (_case, closed) => {
      const { user, mailbox, manager } = await managedFixture();
      const open = { ...gate };
      onTestFinished(() => {
        Object.assign(gate, open);
      });
      Object.assign(gate, closed);
      await expect(act(manager, mailbox.id, user.id)).rejects.toMatchObject({
        status: 404,
      });
      await expectUnchanged(mailbox.id);
    });
  });

  it("a grant that waits for an Organization exit leaves no row", async () => {
    const { user, organization, mailbox, manager } = await managedFixture();
    let grant: Promise<unknown> = Promise.resolve();
    await prisma.$transaction(
      async (tx) => {
        await tx.member.deleteMany({
          where: { userId: user.id, organizationId: organization.id },
        });
        grant = setMailboxMember(manager, mailbox.id, user.id, "read").catch(
          (error: unknown) => error,
        );
        await new Promise((resolve) => setTimeout(resolve, 500));
      },
      { timeout: 10_000 },
    );
    expect(await grant).toMatchObject({ status: 422 });
    expect(await rosterRows(mailbox.id)).toBe(0);
  });

  it("an Organization exit that waits for a grant removes its row", async () => {
    const { user, organization, mailbox, manager } = await managedFixture();
    await removeMailboxMember(manager, mailbox.id, user.id);
    let exit: Promise<unknown> = Promise.resolve();
    let grant: Promise<unknown> = Promise.resolve();
    // Holding the Mailbox row parks the grant after its Member lock.
    await prisma.$transaction(
      async (tx) => {
        await tx.mailbox.update({
          where: { id: mailbox.id },
          data: { displayName: "Held" },
        });
        grant = setMailboxMember(manager, mailbox.id, user.id, "read");
        await new Promise((resolve) => setTimeout(resolve, 300));
        exit = prisma.member
          .deleteMany({
            where: { userId: user.id, organizationId: organization.id },
          })
          .then((result) => result);
        await new Promise((resolve) => setTimeout(resolve, 300));
      },
      { timeout: 10_000 },
    );
    await expect(grant).resolves.toMatchObject({ access: "read" });
    await exit;
    expect(await rosterRows(mailbox.id)).toBe(0);
  });

  it("concurrent grants at two levels end in one row", async () => {
    const { user, mailbox, manager } = await managedFixture();
    await removeMailboxMember(manager, mailbox.id, user.id);
    await Promise.all([
      setMailboxMember(manager, mailbox.id, user.id, "reply"),
      setMailboxMember(manager, mailbox.id, user.id, "read"),
      setMailboxMember(manager, mailbox.id, user.id, "reply"),
    ]);
    expect(await rosterRows(mailbox.id)).toBe(1);
  });

  it("concurrent duplicate deliveries write one row and keep the checked verdict", async () => {
    const { mailbox } = await rosterFixture();
    const base = {
      mailboxId: mailbox.id,
      resendEmailId: "email-1",
      resendThreadId: "thread-1",
      guard: null,
      receivedAt: new Date(),
    };
    await Promise.all([
      recordMailboxEmail({ ...base, senderCheck: "unchecked" }),
      recordMailboxEmail({ ...base, senderCheck: "verified" }),
      recordMailboxEmail({ ...base, senderCheck: "unchecked" }),
    ]);
    // A late unchecked replay never downgrades it.
    await recordMailboxEmail({ ...base, senderCheck: "unchecked" });
    const rows = await prisma.mailboxEmail.findMany({
      where: { mailboxId: mailbox.id },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.senderCheck).toBe("verified");
  });

  it("a deleted Workspace closes its Mailbox: delivery writes nothing", async () => {
    const { workspace, mailbox } = await rosterFixture();
    await prisma.workspace.delete({ where: { id: workspace.id } });
    const written = await recordMailboxEmail({
      mailboxId: mailbox.id,
      resendEmailId: "email-2",
      resendThreadId: "thread-2",
      senderCheck: "verified",
      guard: null,
      receivedAt: new Date(),
    });
    expect(written).toBe(false);
    expect(
      await prisma.mailboxEmail.count({ where: { mailboxId: mailbox.id } }),
    ).toBe(0);
  });

  it("refuses an unknown state, access level or verdict", async () => {
    const { mailbox, user } = await rosterFixture();
    await expect(
      prisma.mailbox.update({
        where: { id: mailbox.id },
        data: { state: "OPEN" },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.mailboxMember.update({
        where: { mailboxId_userId: { mailboxId: mailbox.id, userId: user.id } },
        data: { access: "admin" },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.mailboxEmail.create({
        data: {
          mailboxId: mailbox.id,
          resendEmailId: "e",
          resendThreadId: "t",
          direction: "inbound",
          senderCheck: "trusted",
          receivedAt: new Date(),
        },
      }),
    ).rejects.toThrow();
  });
});
