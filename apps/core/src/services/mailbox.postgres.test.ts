import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { applyOrganizationExitChatRevocation } from "@/helpers/chat-room-organization-exit";
import prisma from "@/lib/db/prisma";
import {
  findReadableMailbox,
  type MailboxCaller,
  resolveMailboxCaller,
} from "@/lib/mailbox/access";
import { disconnectMailbox } from "./mailbox-disconnect.service";
import { recordMailboxEmail } from "./mailbox-inbound.service";
import { listMailboxes } from "./mailbox-read.service";
import {
  MailboxRegistrationRefused,
  registerMailbox,
} from "./mailbox-register.service";
import {
  listMailboxMembers,
  removeMailboxMember,
  setMailboxMember,
  setMailboxSharedWithEveryone,
} from "./mailbox-roster.service";

const gate = vi.hoisted(() => ({ MAILBOX_DOMAIN: "cmo.test" }));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return { ...actual, getEnv: () => ({ ...actual.getEnv(), ...gate }) };
});

const provider = vi.hoisted(() => ({ inbox: { id: "", email_address: "" } }));

vi.mock("resend", async () =>
  (await import("@/test-fixtures/mailbox-resend")).fakeResendSdk({
    getInbox: async () => ({
      ...provider.inbox,
      name: "Sales",
      from_name: "Sales",
      receiving_address: null,
    }),
    getInboxAgent: async () => ({
      instructions: null,
      tone: null,
      actions: [],
    }),
    listInboxThreads: async () => ({ data: [], has_more: false }),
  }),
);
vi.mock("@/lib/mailbox/resend-window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mailbox/resend-window")>()),
  takeMailboxResendSlot: async () => true,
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

/** The caller of this person's own browser session, or null. */
function callerOf(
  userId: string,
  { organization, workspace }: Awaited<ReturnType<typeof rosterFixture>>,
) {
  return resolveMailboxCaller(
    {
      actor: "user",
      userId,
      organizationId: organization.id,
      role: "user",
      authenticationMethod: "session",
    },
    {
      workspaceId: workspace.id,
      userId: null,
      organizationId: organization.id,
    },
  );
}

/** Whether a new request of this person reads the Mailbox. */
async function reads(
  userId: string,
  fixture: Awaited<ReturnType<typeof rosterFixture>>,
) {
  const caller = await callerOf(userId, fixture);
  return (
    caller !== null &&
    findReadableMailbox(caller, fixture.mailbox.id) !== undefined
  );
}

/** A member off every roster: only sharing could let them read. */
async function outsiderFixture() {
  const fixture = await managedFixture();
  await prisma.mailboxMember.deleteMany({
    where: { mailboxId: fixture.mailbox.id },
  });
  return fixture;
}

/** The fixture plus an admin who manages the Mailbox and is not on its roster. */
async function managedFixture() {
  const fixture = await rosterFixture();
  const admin = await prisma.user.create({
    data: {
      name: "Mailbox admin",
      email: `mailbox-admin-${randomUUID()}@example.test`,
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
  const manager = await callerOf(admin.id, fixture);
  if (!manager) throw new Error("The admin manages Mailboxes");
  return {
    ...fixture,
    admin,
    manager,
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

  it.each<
    [
      string,
      (
        tx: Prisma.TransactionClient,
        userId: string,
        organizationId: string,
      ) => Promise<unknown>,
    ]
  >([
    [
      "a member exit",
      (tx, userId, organizationId) =>
        tx.member.deleteMany({ where: { userId, organizationId } }),
    ],
    [
      "a withdrawn verification",
      (tx, id) =>
        tx.user.update({ where: { id }, data: { emailVerified: false } }),
    ],
  ])(
    "%s that commits while a registration waits leaves no grant",
    async (_case, revoke) => {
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
      // The change comes first and commits while the registration runs; an
      // exit's trigger cannot see the grant written meanwhile.
      await prisma.$transaction(
        async (tx) => {
          await revoke(tx, user.id, organization.id);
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
        await prisma.mailboxMember.count({
          where: { userId: user.id, mailbox: { address } },
        }),
      ).toBe(0);
      expect(await prisma.mailbox.count({ where: { address } })).toBe(0);
    },
  );

  it("a disconnect waits for a grant in progress, ends every read and stops recording mail", async () => {
    const fixture = await managedFixture();
    const { user, admin, mailbox } = fixture;
    await setMailboxSharedWithEveryone(fixture.manager, mailbox.id, true);
    expect(await reads(user.id, fixture)).toBe(true);
    let disconnected: Promise<unknown> = Promise.resolve();
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM "shared"."mailbox" WHERE "id" = ${mailbox.id}::uuid FOR NO KEY UPDATE`;
        disconnected = disconnectMailbox(
          { mailboxId: mailbox.id, reason: "test", operatorUserId: admin.id },
          async () => {},
        );
        await new Promise((resolve) => setTimeout(resolve, 500));
        await tx.mailboxMember.create({
          data: { mailboxId: mailbox.id, userId: admin.id, access: "read" },
        });
      },
      { timeout: 10_000 },
    );
    await disconnected;
    expect(await rosterRows(mailbox.id)).toBe(0);
    for (const { id } of [user, admin])
      expect(await reads(id, fixture)).toBe(false);
    await expect(
      setMailboxMember(fixture.manager, mailbox.id, user.id, "read"),
    ).rejects.toMatchObject({ status: 404 });
    expect(
      await recordMailboxEmail({
        mailboxId: mailbox.id,
        resendEmailId: `late-${randomUUID()}`,
        resendThreadId: "thread",
        senderCheck: "verified",
        guard: null,
        hidden: false,
        receivedAt: new Date(),
      }),
    ).toBe(false);
  });

  it("a grant opens the Mailbox, managing does not, and a removal closes it", async () => {
    const fixture = await managedFixture();
    const { user, admin, mailbox, manager } = fixture;
    await removeMailboxMember(manager, mailbox.id, user.id);
    expect(await reads(user.id, fixture)).toBe(false);
    await setMailboxMember(manager, mailbox.id, user.id, "read");
    expect(await reads(user.id, fixture)).toBe(true);
    expect(await reads(admin.id, fixture)).toBe(false);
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
    [
      "share with everyone",
      (caller, mailboxId) =>
        setMailboxSharedWithEveryone(caller, mailboxId, true),
    ],
  ];

  describe.each(manageActions)("a manager about to %s", (_action, act) => {
    async function expectUnchanged(mailboxId: string) {
      expect(
        await prisma.mailboxMember.findMany({
          where: { mailboxId },
          select: { access: true },
        }),
      ).toEqual([{ access: "read" }]);
      expect(
        await prisma.mailbox.count({
          where: { id: mailboxId, sharedWithEveryone: true },
        }),
      ).toBe(0);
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

    it("gets 404 once the domain was unset", async () => {
      const { user, mailbox, manager } = await managedFixture();
      onTestFinished(() => {
        gate.MAILBOX_DOMAIN = "cmo.test";
      });
      gate.MAILBOX_DOMAIN = "";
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

  it("sharing with everyone follows live membership without roster rows", async () => {
    const fixture = await outsiderFixture();
    const { user, organization, mailbox, manager } = fixture;
    const membership = { userId: user.id, organizationId: organization.id };

    expect(await reads(user.id, fixture)).toBe(false);
    await setMailboxSharedWithEveryone(manager, mailbox.id, true);
    expect(await reads(user.id, fixture)).toBe(true);
    await prisma.member.deleteMany({ where: membership });
    expect(await reads(user.id, fixture)).toBe(false);
    await prisma.member.create({ data: { ...membership, role: "member" } });
    expect(await reads(user.id, fixture)).toBe(true);
    await prisma.user.update({
      where: { id: user.id },
      data: { emailVerified: false },
    });
    expect(await reads(user.id, fixture)).toBe(false);
    await prisma.user.update({
      where: { id: user.id },
      data: { emailVerified: true },
    });
    expect(await rosterRows(mailbox.id)).toBe(0);
    await setMailboxSharedWithEveryone(manager, mailbox.id, false);
    expect(await reads(user.id, fixture)).toBe(false);
  });

  it("nobody without a Mailbox to read or manage is a caller at all", async () => {
    const fixture = await outsiderFixture();
    const { user, admin, mailbox } = fixture;
    const stranger = await rosterFixture();
    expect(await callerOf(user.id, fixture)).toBeNull();
    expect(await callerOf(stranger.user.id, fixture)).toBeNull();
    expect(await callerOf(admin.id, fixture)).toMatchObject({
      canManage: true,
      mailboxes: [{ id: mailbox.id, access: null }],
    });
    await prisma.mailbox.update({
      where: { id: mailbox.id },
      data: { state: "CLOSING" },
    });
    expect(await callerOf(admin.id, fixture)).toBeNull();
  });

  it("membership of another Organization opens nothing, shared or on the roster", async () => {
    const fixture = await managedFixture();
    const { user, organization, mailbox, manager } = fixture;
    const other = await rosterFixture();
    await prisma.member.updateMany({
      where: { userId: user.id, organizationId: organization.id },
      data: { organizationId: other.organization.id },
    });
    expect(await rosterRows(mailbox.id)).toBe(1);
    expect(await reads(user.id, fixture)).toBe(false);
    await setMailboxSharedWithEveryone(manager, mailbox.id, true);
    expect(await reads(user.id, fixture)).toBe(false);
  });

  it("a member who exits before the Mailbox is shared never reads it, even mid-request", async () => {
    const fixture = await outsiderFixture();
    const { user, organization, mailbox } = fixture;
    let request: Promise<boolean> = Promise.resolve(true);
    // The table lock parks the request at its first look at Mailboxes. A
    // membership it had already read by then would be the stale one.
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`LOCK TABLE ${sharedTable("mailbox")} IN ACCESS EXCLUSIVE MODE`;
        request = reads(user.id, fixture);
        await new Promise((resolve) => setTimeout(resolve, 300));
        await tx.member.deleteMany({
          where: { userId: user.id, organizationId: organization.id },
        });
        await tx.mailbox.update({
          where: { id: mailbox.id },
          data: { sharedWithEveryone: true },
        });
      },
      { timeout: 10_000 },
    );
    expect(await request).toBe(false);
  });

  it("a caller decided before the exit gains nothing from later sharing", async () => {
    const fixture = await managedFixture();
    const { user, organization, mailbox, manager } = fixture;
    await removeMailboxMember(manager, mailbox.id, user.id);
    // An owner is a caller without reading.
    await prisma.member.updateMany({
      where: { userId: user.id, organizationId: organization.id },
      data: { role: "owner" },
    });
    const caller = await callerOf(user.id, fixture);
    if (!caller) throw new Error("The owner manages Mailboxes");
    await prisma.member.deleteMany({
      where: { userId: user.id, organizationId: organization.id },
    });
    await setMailboxSharedWithEveryone(manager, mailbox.id, true);
    expect(findReadableMailbox(caller, mailbox.id)).toBeUndefined();
    expect((await listMailboxes(caller)).mailboxes).toMatchObject([
      { access: null, unreadThreadCount: null },
    ]);
  });

  it("concurrent duplicate deliveries write one row and keep the checked verdict", async () => {
    const { mailbox } = await rosterFixture();
    const base = {
      mailboxId: mailbox.id,
      resendEmailId: "email-1",
      resendThreadId: "thread-1",
      guard: null,
      hidden: false,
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
      hidden: false,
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
