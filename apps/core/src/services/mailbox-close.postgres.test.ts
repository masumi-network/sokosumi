/**
 * Closing a Mailbox on a real PostgreSQL with a fake Resend.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core test src/services/mailbox-close.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { forbidden } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { expectCoreLog } from "@/test/core-log";
import {
  closeMailbox,
  reportUnfinishedMailboxCloses,
} from "./mailbox-close.service";
import { createMailbox } from "./mailbox-create.service";
import {
  disconnectMailbox,
  listConnectedMailboxes,
} from "./mailbox-disconnect.service";
import {
  dispatchMailboxInboundEmail,
  followMailboxInbox,
  recordMailboxEmail,
  reportDeletedMailboxInbox,
  resetMailboxRouteCache,
} from "./mailbox-inbound.service";
import { planMailboxRegistration } from "./mailbox-register.service";

const ENV = {
  MAILBOX_DOMAIN: "cmo.test",
  CUSO_EMAIL_INBOX_ID: "cuso-inbox",
  CUSO_EMAIL_FROM: "cuso@cmo.test",
};
const resend = vi.hoisted(() => ({
  deleteInbox: vi.fn(),
  createInbox: vi.fn(),
  getInbox: vi.fn(),
  slot: vi.fn(),
}));
vi.mock("resend", async () =>
  (await import("@/test-fixtures/mailbox-resend")).fakeResendSdk({
    deleteInbox: resend.deleteInbox,
    createInbox: resend.createInbox,
    getInbox: resend.getInbox,
  }),
);
const redis = vi.hoisted(() => ({
  status: "ready",
  zrange: vi.fn(),
  del: vi.fn(),
}));
vi.mock("@/lib/redis", () => ({ getRedisRateLimitClient: () => redis }));
vi.mock("@/lib/mailbox/resend-window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mailbox/resend-window")>()),
  takeMailboxResendSlot: resend.slot,
}));

const failure = (statusCode: number | null) =>
  Object.assign(new Error("Resend inbox delete failed"), { statusCode });
const UNFINISHED = "A Mailbox close did not finish";

const listKeys = (mailboxId: string) => [
  ...["inbox", "received", "sent", "archive", "spam", "trash"].map(
    (list) => `mailbox-list:${mailboxId}:${list}`,
  ),
  `mailbox-draft-list:${mailboxId}`,
];

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

/** A live Mailbox with a member and one recorded email. */
async function fixture() {
  const suffix = randomUUID();
  const user = await prisma.user.create({
    data: {
      name: "Ada",
      email: `mailbox-close-${suffix}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  const organization = await prisma.organization.create({
    data: {
      name: "Mailbox org",
      slug: `mailbox-close-${suffix}`,
      members: { create: { userId: user.id, role: "member" } },
    },
    include: { members: true },
  });
  const memberId = organization.members[0].id;
  const workspace = await prisma.workspace.create({
    data: { organizationId: organization.id },
  });
  const inboxId = `inbox-${suffix}`;
  const address = `sales-${suffix}@cmo.test`;
  const { id } = await prisma.mailbox.create({
    data: {
      workspaceId: workspace.id,
      address,
      displayName: "Sales",
      resendInboxId: inboxId,
      state: "ACTIVE",
      registrationReason: "Pilot",
      sharedWithEveryone: true,
      members: { create: { userId: user.id, access: "reply" } },
      newMailSubscriptions: { create: { memberId } },
    },
  });
  onTestFinished(async () => {
    await prisma.mailbox.deleteMany({ where: { address } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
    await prisma.organization.deleteMany({ where: { id: organization.id } });
    await prisma.user.deleteMany({ where: { id: user.id } });
  });
  const record = () =>
    recordMailboxEmail({
      mailboxId: id,
      resendEmailId: `email-${randomUUID()}`,
      resendThreadId: "thread",
      senderCheck: "verified",
      guard: null,
      receivedAt: new Date(),
    });
  expect(await record()).toBe(true);
  await prisma.mailboxThreadReadState.create({
    data: {
      mailboxId: id,
      userId: user.id,
      resendThreadId: "thread",
      lastReadAt: new Date(),
    },
  });
  await prisma.mailboxThread.create({
    data: {
      mailboxId: id,
      resendThreadId: "thread",
      assigneeUserId: user.id,
      assignedAt: new Date(),
    },
  });
  await prisma.mailboxThreadNote.create({
    data: {
      id: randomUUID(),
      mailboxId: id,
      resendThreadId: "thread",
      authorUserId: user.id,
      text: "Internal",
    },
  });
  await prisma.notification.create({
    data: {
      userId: user.id,
      workspaceId: workspace.id,
      kind: "MAILBOX",
      referenceId: `${id}:thread`,
      eventId: id,
      messageKey: "Notifications.Mailbox.noteAdded",
      messageParams: "{}",
    },
  });
  await prisma.mailboxSavedDraft.create({
    data: { id: randomUUID(), mailboxId: id, revision: 1 },
  });
  /** A second Mailbox with the same person's rows: cleanup must not reach it. */
  const neighbor = async () => {
    const other = `support-${suffix}@cmo.test`;
    const mailbox = await prisma.mailbox.create({
      data: {
        workspaceId: workspace.id,
        address: other,
        displayName: "Support",
        resendInboxId: `other-${suffix}`,
        state: "ACTIVE",
        members: { create: { userId: user.id, access: "reply" } },
        newMailSubscriptions: { create: { memberId } },
        emails: {
          create: {
            resendEmailId: "other",
            resendThreadId: "thread",
            direction: "inbound",
            senderCheck: "verified",
            receivedAt: new Date(),
          },
        },
        reads: {
          create: {
            userId: user.id,
            resendThreadId: "thread",
            lastReadAt: new Date(),
          },
        },
        threads: {
          create: { resendThreadId: "thread", doneThrough: new Date() },
        },
        notes: {
          create: { id: randomUUID(), resendThreadId: "thread", text: "Other" },
        },
      },
    });
    onTestFinished(async () => {
      await prisma.mailbox.deleteMany({ where: { address: other } });
    });
    return async () =>
      expect(
        await prisma.mailbox.findUniqueOrThrow({
          where: { id: mailbox.id },
          include: {
            members: true,
            emails: true,
            reads: true,
            threads: true,
            notes: true,
            newMailSubscriptions: true,
          },
        }),
      ).toMatchObject({
        members: [{ userId: user.id }],
        emails: [{ resendEmailId: "other" }],
        reads: [{ userId: user.id }],
        threads: [{ resendThreadId: "thread" }],
        notes: [{ text: "Other" }],
        newMailSubscriptions: [{ memberId }],
      });
  };
  return {
    neighbor,
    id,
    inboxId,
    address,
    userId: user.id,
    workspaceId: workspace.id,
    record,
    close: (recheck: () => Promise<unknown> = async () => {}, env = ENV) =>
      closeMailbox(
        { mailboxId: id, reason: "Pilot over", operatorUserId: user.id },
        env,
        recheck,
      ),
    alerts: () => prisma.notification.count({ where: { eventId: id } }),
    row: () =>
      prisma.mailbox.findUniqueOrThrow({
        where: { id },
        include: {
          members: true,
          emails: true,
          reads: true,
          threads: true,
          notes: true,
          newMailSubscriptions: true,
        },
      }),
  };
}

describe.skipIf(!enabled)("closing a Mailbox", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    resetMailboxRouteCache();
    resend.deleteInbox.mockResolvedValue(undefined);
    resend.slot.mockResolvedValue(true);
    redis.status = "ready";
    redis.zrange.mockResolvedValue(["thread"]);
    redis.del.mockResolvedValue(1);
  });

  it("deletes the inbox after access has ended, then the copies, and keeps the address taken", async () => {
    const mailbox = await fixture();
    const untouched = await mailbox.neighbor();
    resend.deleteInbox.mockImplementation(async () => {
      // Committed before Resend is asked; no late mail is recorded.
      expect(await mailbox.row()).toMatchObject({
        state: "CLOSING",
        resendInboxId: mailbox.inboxId,
        sharedWithEveryone: false,
        members: [],
      });
      expect(await mailbox.alerts()).toBe(0);
      expect(await mailbox.record()).toBe(false);
    });

    expect(await mailbox.close()).toEqual({ closed: true });

    expect(resend.deleteInbox).toHaveBeenCalledExactlyOnceWith(
      mailbox.inboxId,
      expect.any(AbortSignal),
    );
    await untouched();
    expect(await mailbox.row()).toMatchObject({
      state: "CLOSED",
      address: mailbox.address,
      resendInboxId: null,
      closedAt: expect.any(Date),
      members: [],
      emails: [],
      reads: [],
      threads: [],
      notes: [],
      newMailSubscriptions: [],
      registrationReason: `Pilot\nClosing, with inbox ${mailbox.inboxId}, by ${mailbox.userId}: Pilot over`,
    });
    const input = {
      workspaceId: mailbox.workspaceId,
      memberUserId: mailbox.userId,
      memberAccess: "read" as const,
      reason: "Again",
      allowReserved: null,
      operatorUserId: mailbox.userId,
    };
    await expect(
      createMailbox(
        {
          ...input,
          localPart: mailbox.address.split("@")[0] ?? "",
          displayName: "Sales",
        },
        ENV,
        async () => {},
      ),
    ).rejects.toThrow("already mapped");
    expect(resend.createInbox).not.toHaveBeenCalled();
    resend.getInbox.mockResolvedValue({
      id: "inbox-new",
      email_address: mailbox.address,
    });
    await expect(
      planMailboxRegistration(
        { ...input, inboxId: "inbox-new", historyAuthorized: null },
        ENV,
      ),
    ).rejects.toThrow("already mapped");
    await expect(mailbox.close()).rejects.toMatchObject({ status: 404 });
  });

  it("only reports an inbox deleted in Resend: the Mailbox and its rows stay", async () => {
    const mailbox = await fixture();
    const before = await mailbox.row();
    // Redis down as well: the copies expire on their own.
    redis.del.mockRejectedValueOnce(new Error("Redis is down"));
    for (let delivery = 0; delivery < 2; delivery += 1)
      expect(await reportDeletedMailboxInbox(mailbox.inboxId)).toBe("reported");
    expect(redis.del).toHaveBeenLastCalledWith(
      ...listKeys(mailbox.id),
      expect.stringContaining(mailbox.id),
      expect.stringContaining(`${mailbox.id}:thread`),
    );
    expectCoreLog("warn", "A Mailbox's inbox was deleted in Resend", 2);
    expect(await mailbox.row()).toEqual(before);
    expect(resend.deleteInbox).not.toHaveBeenCalled();
  });

  it("does not report the inbox a close deletes, nor an unknown one", async () => {
    const mailbox = await fixture();
    resend.deleteInbox.mockImplementation(async () => {
      expect(await reportDeletedMailboxInbox(mailbox.inboxId)).toBe(
        "not_mailbox",
      );
    });
    expect(await mailbox.close()).toEqual({ closed: true });
    expect(resend.deleteInbox).toHaveBeenCalledOnce();
    expect(await reportDeletedMailboxInbox("inbox-unknown")).toBe(
      "not_mailbox",
    );
  });

  const inResend = (inboxId: string, fields: object) =>
    resend.getInbox.mockResolvedValue({
      id: inboxId,
      name: "Internal",
      from_name: "Sales",
      receiving_address: null,
      ...fields,
    });

  it.each([
    ["the sender name", { from_name: "Ada from Sales" }, "Ada from Sales"],
    ["the inbox name without one", { from_name: null }, "Internal"],
    ["the old name when Resend has none", { name: "", from_name: "" }, "Sales"],
    [
      "the old name when PostgreSQL would refuse the new one",
      { name: "\u0000", from_name: "Ada\u0000" },
      "Sales",
    ],
  ])(
    "follows a rename in Resend and changes nothing else: %s",
    async (_, fields, displayName) => {
      const mailbox = await fixture();
      const untouched = await mailbox.neighbor();
      const before = await mailbox.row();
      inResend(mailbox.inboxId, fields);
      for (let delivery = 0; delivery < 2; delivery += 1)
        expect(await followMailboxInbox(mailbox.inboxId)).toBe("followed");
      expect(await mailbox.row()).toEqual({ ...before, displayName });
      await untouched();
    },
  );

  it("keeps the newest name when an older rename event is handled at the same time or late", async () => {
    const mailbox = await fixture();
    inResend(mailbox.inboxId, { from_name: "Newest" });
    const reading = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<object>();
    resend.getInbox.mockImplementationOnce(() => {
      reading.resolve();
      return answer.promise;
    });
    const older = followMailboxInbox(mailbox.inboxId);
    await reading.promise;
    // A send takes this lock, so it must not wait for Resend's answer.
    await prisma.$queryRaw`SELECT "id" FROM ${sharedTable("mailbox")} WHERE "id" = ${mailbox.id}::uuid FOR SHARE NOWAIT`;
    // Renamed again while Resend's answer to the first event is on its way.
    await followMailboxInbox(mailbox.inboxId);
    answer.resolve({ id: mailbox.inboxId, from_name: "Older" });
    await expect(older).rejects.toThrow("changed during a rename");
    expect(await mailbox.row()).toMatchObject({ displayName: "Newest" });
    // Resend repeats the older event.
    await followMailboxInbox(mailbox.inboxId);
    expect(await mailbox.row()).toMatchObject({ displayName: "Newest" });
  });

  it.each([
    ["fails", () => resend.getInbox.mockRejectedValue(failure(500))],
    ["is over its window", () => resend.slot.mockResolvedValue(false)],
  ])(
    "keeps the name and throws for a retry when Resend %s",
    async (_, arrange) => {
      const mailbox = await fixture();
      const before = await mailbox.row();
      arrange();
      await expect(followMailboxInbox(mailbox.inboxId)).rejects.toThrow();
      expect(await mailbox.row()).toEqual(before);
    },
  );

  it("asks for no retry when the renamed inbox is gone", async () => {
    const mailbox = await fixture();
    resend.getInbox.mockRejectedValue(failure(404));
    expect(await followMailboxInbox(mailbox.inboxId)).toBe("gone");
  });

  it("warns the admins when forwarding is on in Resend", async () => {
    const mailbox = await fixture();
    const before = await mailbox.row();
    inResend(mailbox.inboxId, { receiving_address: "x@in.test" });
    expectCoreLog("warn", "A Mailbox's inbox forwards its mail");
    await followMailboxInbox(mailbox.inboxId);
    expect(await mailbox.row()).toEqual(before);
  });

  it("asks Resend nothing for an unknown inbox or a closing Mailbox", async () => {
    const mailbox = await fixture();
    resend.deleteInbox.mockRejectedValue(failure(500));
    expectCoreLog("warn", UNFINISHED);
    await mailbox.close().catch(() => {});
    for (const inboxId of [mailbox.inboxId, "inbox-unknown"])
      expect(await followMailboxInbox(inboxId)).toBe("not_mailbox");
    expect(resend.getInbox).not.toHaveBeenCalled();
    expect(await mailbox.row()).toMatchObject({ displayName: "Sales" });
  });

  it("on a disconnect removes roster, read state, thread state and notes and keeps the emails", async () => {
    const mailbox = await fixture();
    const untouched = await mailbox.neighbor();
    await disconnectMailbox(
      { mailboxId: mailbox.id, reason: "test", operatorUserId: mailbox.userId },
      async () => {},
    );
    expect(await mailbox.row()).toMatchObject({
      state: "CLOSED",
      members: [],
      reads: [],
      threads: [],
      notes: [],
      newMailSubscriptions: [],
      emails: [{ mailboxId: mailbox.id }],
    });
    expect(await mailbox.alerts()).toBe(0);
    await untouched();
  });

  it.each([
    [
      "Resend is busy",
      () => resend.deleteInbox.mockRejectedValue(failure(429)),
    ],
    ["Resend fails", () => resend.deleteInbox.mockRejectedValue(failure(500))],
    [
      "the answer is lost",
      () => resend.deleteInbox.mockRejectedValue(failure(null)),
    ],
    [
      "the key is refused",
      () => resend.deleteInbox.mockRejectedValue(failure(403)),
    ],
    ["the window is full", () => resend.slot.mockResolvedValue(false)],
  ])(
    "stays shut and keeps what a retry needs when %s, then finishes",
    async (_case, arrange) => {
      const mailbox = await fixture();
      arrange();
      expect(await mailbox.close()).toEqual({ closed: false });
      expectCoreLog("warn", UNFINISHED);
      const half = await mailbox.row();
      expect(half).toMatchObject({
        state: "CLOSING",
        resendInboxId: mailbox.inboxId,
        members: [],
        emails: [{ mailboxId: mailbox.id }],
      });
      expect(await mailbox.record()).toBe(false);
      expect(
        (await listConnectedMailboxes()).find(({ id }) => id === mailbox.id),
      ).toMatchObject({ closing: true });
      // Its inbox may be gone, so it can no longer be handed on.
      await expect(
        disconnectMailbox(
          {
            mailboxId: mailbox.id,
            reason: "test",
            operatorUserId: mailbox.userId,
          },
          async () => {},
        ),
      ).rejects.toMatchObject({ status: 404 });

      // A lost answer may have deleted it: 404 is the inbox gone.
      resend.slot.mockResolvedValue(true);
      resend.deleteInbox.mockRejectedValue(failure(404));
      expect(await mailbox.close()).toEqual({ closed: true });
      expect(await mailbox.row()).toMatchObject({
        state: "CLOSED",
        resendInboxId: null,
        closedAt: half.closedAt,
        emails: [],
      });
    },
  );

  it.each([
    ["is gone", () => (redis.status = "end")],
    ["drops the purge", () => redis.del.mockRejectedValue(new Error("closed"))],
    [
      "drops the index read",
      () => redis.zrange.mockRejectedValue(new Error("closed")),
    ],
  ])(
    "stays CLOSING when Redis %s after Resend deleted the inbox, until the purge is confirmed",
    async (_case, drop) => {
      const mailbox = await fixture();
      resend.deleteInbox.mockImplementationOnce(async () => {
        drop();
      });
      expect(await mailbox.close()).toEqual({ closed: false });
      expectCoreLog("warn", UNFINISHED);
      expect(await mailbox.row()).toMatchObject({
        state: "CLOSING",
        resendInboxId: mailbox.inboxId,
      });

      redis.status = "ready";
      redis.zrange.mockResolvedValue(["thread"]);
      redis.del.mockReset().mockResolvedValue(1);
      resend.deleteInbox.mockRejectedValue(failure(404));
      expect(await mailbox.close()).toEqual({ closed: true });
      expect(redis.del).toHaveBeenCalledExactlyOnceWith(
        ...listKeys(mailbox.id),
        `mailbox-thread-index:v4:${mailbox.id}`,
        `mailbox-thread:v6:${mailbox.id}:thread`,
      );
      expect(await mailbox.row()).toMatchObject({ state: "CLOSED" });
    },
  );

  it("changes nothing when the admin may not close", async () => {
    const mailbox = await fixture();
    const refused = async () => {
      throw forbidden("Admin access required");
    };
    await expect(mailbox.close(refused)).rejects.toMatchObject({ status: 403 });
    expect(await mailbox.row()).toMatchObject({
      state: "ACTIVE",
      members: [{ userId: mailbox.userId }],
    });
    expect(resend.deleteInbox).not.toHaveBeenCalled();
  });

  it("asks Resend for nothing when the admin lost the role after the claim", async () => {
    const mailbox = await fixture();
    const recheck = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(forbidden("Admin access required"));
    await expect(mailbox.close(recheck)).rejects.toMatchObject({ status: 403 });
    expectCoreLog("warn", UNFINISHED);
    expect(resend.deleteInbox).not.toHaveBeenCalled();
    expect(await mailbox.row()).toMatchObject({
      state: "CLOSING",
      emails: [{ mailboxId: mailbox.id }],
    });
  });

  it("never deletes Cuso's inbox", async () => {
    const mailbox = await fixture();
    await expect(
      mailbox.close(undefined, {
        ...ENV,
        CUSO_EMAIL_INBOX_ID: mailbox.inboxId.toUpperCase(),
      }),
    ).rejects.toThrow("Cuso's inbox");
    expect(await mailbox.row()).toMatchObject({ state: "ACTIVE" });
    expect(resend.deleteInbox).not.toHaveBeenCalled();
  });

  it("two admins at once end in one closed Mailbox", async () => {
    const mailbox = await fixture();
    resend.deleteInbox
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(failure(404));
    const both = await Promise.allSettled([mailbox.close(), mailbox.close()]);
    // The second finishes the same close, or finds it done.
    for (const result of both)
      if (result.status === "fulfilled")
        expect(result.value).toEqual({ closed: true });
      else expect(result.reason).toMatchObject({ status: 404 });
    expect(await mailbox.row()).toMatchObject({ state: "CLOSED", emails: [] });
  });

  it("waits for an email being recorded, deletes its row and answers later mail as closed", async () => {
    const mailbox = await fixture();
    let closing: Promise<unknown> = Promise.resolve();
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM "shared"."mailbox" WHERE "id" = ${mailbox.id}::uuid FOR NO KEY UPDATE`;
        closing = mailbox.close();
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(resend.deleteInbox).not.toHaveBeenCalled();
        await tx.mailboxEmail.create({
          data: {
            mailboxId: mailbox.id,
            resendEmailId: "in-progress",
            resendThreadId: "thread",
            direction: "inbound",
            senderCheck: "verified",
            receivedAt: new Date(),
          },
        });
      },
      { timeout: 10_000 },
    );
    expect(await closing).toEqual({ closed: true });
    expect((await mailbox.row()).emails).toEqual([]);
    await prisma.mailbox.update({
      where: { id: mailbox.id },
      data: { state: "CLOSING", resendInboxId: mailbox.inboxId },
    });
    expect(
      await dispatchMailboxInboundEmail({
        inboxId: mailbox.inboxId,
        threadId: "thread",
        emailId: "late",
        from: "ann@customer.test",
        folder: null,
        svixId: randomUUID(),
        createdAt: new Date(),
      }),
    ).toBe("closed");
  });

  it("closes a Mailbox whose Workspace is deleted", async () => {
    const mailbox = await fixture();
    await prisma.workspace.delete({ where: { id: mailbox.workspaceId } });
    expect(await mailbox.close()).toEqual({ closed: true });
    expect(await mailbox.row()).toMatchObject({
      state: "CLOSED",
      address: mailbox.address,
      emails: [],
    });
  });

  it("reports a close that stays unfinished and deletes nothing itself", async () => {
    const mailbox = await fixture();
    const reported = async () => {
      const { unfinishedCloses } = await reportUnfinishedMailboxCloses();
      return unfinishedCloses;
    };
    await prisma.mailbox.update({
      where: { id: mailbox.id },
      data: { state: "CLOSING", closedAt: new Date() },
    });
    expect(await reported()).toBe(0);
    await prisma.mailbox.update({
      where: { id: mailbox.id },
      data: { closedAt: new Date(Date.now() - 6 * 60_000) },
    });
    expect(await reported()).toBe(1);
    const [entry] = expectCoreLog("warn", "Mailboxes wait for an admin");
    expect(entry?.event).toMatchObject({ mailboxes: [{ id: mailbox.id }] });
    expect(resend.deleteInbox).not.toHaveBeenCalled();
    expect(await mailbox.row()).toMatchObject({ state: "CLOSING" });
  });
});
