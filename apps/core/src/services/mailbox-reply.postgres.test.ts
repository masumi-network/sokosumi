import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import prisma from "@/lib/db/prisma";
import { resolveMailboxCaller } from "@/lib/mailbox/access";
import { answersKeyOf } from "@/lib/mailbox/reply-draft";
import type { AuthenticationContext } from "@/middleware/auth";
import { expectCoreLog } from "@/test/core-log";

import { closeMailbox } from "./mailbox-close.service";
import { sendNewMailboxEmail } from "./mailbox-compose.service";
import { recordMailboxDeliveryProblem } from "./mailbox-delivery.service";
import { disconnectMailbox } from "./mailbox-disconnect.service";
import { sendMailboxForward } from "./mailbox-forward.service";
import { recordMailboxSentEmail } from "./mailbox-inbound.service";
import { readMailboxThread } from "./mailbox-read.service";
import { sendMailboxReply } from "./mailbox-reply.service";

const ANN = vi.hoisted(() => "ann@customer.test");
const BOB = vi.hoisted(() => "bob@customer.test");
const mocks = vi.hoisted(() => ({
  replyFromMailbox: vi.fn(),
  forward: vi.fn(),
  list: vi.fn(),
  slot: vi.fn(),
  composeCap: vi.fn(),
  createDraft: vi.fn(),
  sendDraft: vi.fn(),
}));

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      MAILBOX_DOMAIN: "cmo.test",
      MAILBOX_COMPOSE_ENABLED: true,
      CUSO_EMAIL_FROM: "cuso@cmo.test",
    }),
  };
});
vi.mock("resend", async () =>
  (await import("@/test-fixtures/mailbox-resend")).fakeResendSdk({
    deleteInbox: async () => {},
    reply: mocks.replyFromMailbox,
    forward: mocks.forward,
    getInboxThreadMessage: async () => ({ direction: "inbound" }),
    listInboxThreadMessages: mocks.list,
    createDraft: mocks.createDraft,
    sendDraft: mocks.sendDraft,
    deleteDraft: async () => ({}),
  }),
);
vi.mock("@/lib/mailbox/limits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mailbox/limits")>()),
  mailboxReplyCap: async () => null,
  mailboxComposeCap: mocks.composeCap,
}));
vi.mock("@/lib/mailbox/recipient-domain", () => ({
  domainTakesMail: async () => true,
}));
vi.mock("@/lib/mailbox/resend-window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mailbox/resend-window")>()),
  takeMailboxResendSlot: mocks.slot,
}));
/** Redis is not under test here: only who the reply reaches is cached, and no other reply runs. */
vi.mock("@/lib/mailbox/cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mailbox/cache")>()),
  deleteMailboxCaches: async () => {},
  readCachedValue: async (key: string) =>
    key.startsWith("mailbox-reply-target:")
      ? {
          at: 0,
          value: { recipient: ANN, from: ANN, replyAll: [BOB], leftOff: [] },
        }
      : null,
}));
vi.mock("@/lib/mailbox/reply-draft", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mailbox/reply-draft")>()),
  withReplyLock: async (_draft: unknown, run: () => Promise<unknown>) => ({
    result: await run(),
  }),
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A live Mailbox and one member who replies from it. */
async function replyFixture() {
  const suffix = randomUUID();
  const user = await prisma.user.create({
    data: {
      name: "Mailbox writer",
      email: `mailbox-${suffix}@listed.test`,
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
  const inboxId = `inbox-${suffix}`;
  const mailbox = await prisma.mailbox.create({
    data: {
      workspaceId: workspace.id,
      address: `sales-${suffix}@cmo.test`,
      displayName: "Sales",
      resendInboxId: inboxId,
      state: "ACTIVE",
      registrationReason: "test",
      members: { create: { userId: user.id, access: "reply" } },
    },
  });
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      token: suffix,
      expiresAt: new Date(Date.now() + 3_600_000),
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  onTestFinished(async () => {
    await prisma.mailbox.deleteMany({ where: { id: mailbox.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
    await prisma.organization.deleteMany({ where: { id: organization.id } });
    await prisma.user.deleteMany({ where: { id: user.id } });
  });
  const auth: AuthenticationContext = {
    actor: "user",
    userId: user.id,
    organizationId: organization.id,
    role: "user",
    authenticationMethod: "session",
    sessionId: session.id,
  };
  const workspaceContext = {
    workspaceId: workspace.id,
    userId: null,
    organizationId: organization.id,
  };
  const caller = await resolveMailboxCaller(auth, workspaceContext);
  if (!caller) throw new Error("The member replies from the Mailbox");
  const from = {
    caller,
    mailbox: {
      id: mailbox.id,
      address: mailbox.address,
      resendInboxId: inboxId,
    },
    auth,
    workspace: workspaceContext,
  };
  const compose = () =>
    sendNewMailboxEmail({
      ...from,
      to: [ANN],
      subject: "Hello",
      text: "Hi",
      draftId: randomUUID(),
    });
  const send = (
    draftId: string = randomUUID(),
    seen: string = ANN,
    shownIds?: string[],
    answersKey?: string,
    copies: { cc?: string[]; bcc?: string[] } = {},
  ) =>
    sendMailboxReply({
      ...from,
      threadId: "thread-1",
      emailId: "email-1",
      expectedRecipients: [seen],
      text: "Hi",
      draftId,
      shownIds,
      answersKey,
      ...copies,
    });
  const forward = (unresolvedReplyId?: string) =>
    sendMailboxForward({
      ...from,
      threadId: "thread-1",
      emailId: "email-1",
      to: [BOB, "new@x.test"],
      draftId: randomUUID(),
      unresolvedReplyId,
    });
  return { user, organization, mailbox, send, compose, forward };
}

type Fixture = Awaited<ReturnType<typeof replyFixture>>;
type End = (db: Prisma.TransactionClient, fixture: Fixture) => Promise<unknown>;

/** Each way a person loses the right to reply, as its production write does it. */
const ENDS: [string, End][] = [
  [
    "a member exit",
    (db, { user, organization }) =>
      db.member.deleteMany({
        where: { userId: user.id, organizationId: organization.id },
      }),
  ],
  [
    "an account deletion",
    (db, { user }) => db.user.delete({ where: { id: user.id } }),
  ],
  [
    "a roster removal",
    async (db, { user, mailbox }) => {
      await db.$executeRaw`SELECT 1 FROM "shared"."mailbox" WHERE "id" = ${mailbox.id}::uuid FOR NO KEY UPDATE`;
      await db.mailboxMember.deleteMany({
        where: { mailboxId: mailbox.id, userId: user.id },
      });
    },
  ],
  [
    "a disconnect",
    async (db, { mailbox }) => {
      await db.$executeRaw`SELECT 1 FROM "shared"."mailbox" WHERE "id" = ${mailbox.id}::uuid FOR UPDATE`;
      await db.mailbox.update({
        where: { id: mailbox.id },
        data: { state: "CLOSED", resendInboxId: null },
      });
    },
  ],
];

describe.skipIf(!enabled)("Mailbox replies against PostgreSQL", () => {
  beforeEach(() => {
    mocks.slot.mockReset().mockResolvedValue(true);
    mocks.composeCap.mockReset().mockResolvedValue(null);
    mocks.replyFromMailbox.mockReset().mockResolvedValue({ id: "sent-1" });
    mocks.createDraft.mockReset().mockResolvedValue({ id: "draft-1" });
    mocks.sendDraft.mockReset().mockResolvedValue({ id: "sent-1" });
    mocks.forward.mockReset().mockResolvedValue({ id: "forward-1" });
  });

  it.each(ENDS)("%s that commits first sends nothing", async (_case, end) => {
    const fixture = await replyFixture();
    let reply: Promise<unknown> = Promise.resolve();
    await prisma.$transaction(
      async (tx) => {
        await end(tx, fixture);
        reply = fixture.send().catch((error: unknown) => error);
        await pause(400);
      },
      { timeout: 10_000 },
    );
    expect(await reply).toMatchObject({ status: 404 });
    expect(mocks.replyFromMailbox).not.toHaveBeenCalled();
  });

  it.each(ENDS)("%s waits for a reply on its way", async (_case, end) => {
    const fixture = await replyFixture();
    let finish: (sent: { id: string }) => void = () => {};
    mocks.replyFromMailbox.mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );
    const reply = fixture.send();
    await vi.waitFor(() => expect(mocks.replyFromMailbox).toHaveBeenCalled(), {
      timeout: 4_000,
    });
    let ended = false;
    const ending = prisma
      .$transaction((tx) => end(tx, fixture), { timeout: 10_000 })
      .then(() => {
        ended = true;
      });
    await pause(400);
    expect(ended).toBe(false);
    finish({ id: "sent-1" });
    expect(await reply).toEqual({ emailId: "sent-1" });
    await ending;
    await expect(fixture.send()).rejects.toMatchObject({ status: 404 });
    expect(mocks.replyFromMailbox).toHaveBeenCalledTimes(1);
  });

  it("sends no internal note of the thread in a reply, a reply to all, a forward or a new email", async () => {
    const { user, mailbox, send, compose, forward } = await replyFixture();
    await prisma.mailboxThreadNote.create({
      data: {
        id: randomUUID(),
        mailboxId: mailbox.id,
        resendThreadId: "thread-1",
        authorUserId: user.id,
        text: "INTERNAL-NOTE",
      },
    });
    mocks.replyFromMailbox
      .mockResolvedValueOnce({ id: "sent-reply" })
      .mockResolvedValueOnce({ id: "sent-reply-all" });
    await send();
    await send(undefined, ANN, undefined, undefined, { cc: [BOB] });
    await forward();
    await compose();
    const { replyFromMailbox, forward: forwarded, createDraft } = mocks;
    expect(replyFromMailbox).toHaveBeenCalledTimes(2);
    expect(forwarded).toHaveBeenCalledOnce();
    expect(createDraft).toHaveBeenCalledOnce();
    const sent = JSON.stringify(
      Object.values(mocks).map((mock) => mock.mock.calls),
    );
    expect(sent).toContain(BOB);
    expect(sent).not.toContain("INTERNAL-NOTE");
  });

  it("notes a failure that comes while the email is still being saved", async () => {
    const { mailbox, compose } = await replyFixture();
    let finish: (sent: { id: string }) => void = () => {};
    mocks.sendDraft.mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );
    const sending = compose();
    await vi.waitFor(() => expect(mocks.sendDraft).toHaveBeenCalled(), {
      timeout: 4_000,
    });
    // Too old for "early": without the lock it would be dropped as unknown.
    const noted = recordMailboxDeliveryProblem({
      emailId: "sent-1",
      from: mailbox.address,
      to: [ANN],
      problem: "complained",
      createdAt: new Date(Date.now() - 180_000),
    });
    await pause(400);
    finish({ id: "sent-1" });
    expect(await sending).toEqual({ emailId: "sent-1" });
    expect(await noted).toBe("recorded");
    await expect(compose()).rejects.toMatchObject({ status: 409 });
    expect(mocks.sendDraft).toHaveBeenCalledTimes(1);
  });

  it("forwards nothing while paused, and counts everyone it goes to", async () => {
    const { mailbox, forward } = await replyFixture();
    await forward();
    expect(mocks.composeCap.mock.lastCall?.[0]).toMatchObject({
      recipients: 2,
    });
    await recordMailboxDeliveryProblem({
      emailId: "forward-1",
      from: mailbox.address,
      to: [BOB],
      problem: "complained",
      createdAt: new Date(),
    });
    await expect(forward()).rejects.toMatchObject({
      status: 409,
      cause: { kind: "mailbox_compose_paused" },
    });
    expect(mocks.forward).toHaveBeenCalledOnce();
  });

  it("sends no new email when a spam report commits first", async () => {
    const { mailbox, send, compose } = await replyFixture();
    await send();
    let sending: Promise<unknown> = Promise.resolve();
    // Both statements of the webhook, held open between them and its commit.
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM "shared"."mailbox" WHERE "id" = ${mailbox.id}::uuid FOR NO KEY UPDATE`;
        await tx.mailboxEmail.updateMany({
          where: { mailboxId: mailbox.id, resendEmailId: "sent-1" },
          data: {
            deliveryProblem: "complained",
            deliveryProblemAt: new Date(),
          },
        });
        sending = compose().catch((error: unknown) => error);
        await pause(400);
      },
      { timeout: 10_000 },
    );
    expect(await sending).toMatchObject({ status: 409 });
    expect(mocks.sendDraft).not.toHaveBeenCalled();
  });

  it("refuses any caller whose person saw another recipient", async () => {
    const { mailbox, send } = await replyFixture();
    await expect(send(randomUUID(), "bob@x.test")).rejects.toMatchObject({
      status: 409,
    });
    expect(mocks.replyFromMailbox).not.toHaveBeenCalled();
    expect(
      await prisma.mailboxEmail.count({ where: { mailboxId: mailbox.id } }),
    ).toBe(0);
  });

  describe("with copies", () => {
    const copy = (
      { send }: Fixture,
      copies: { cc?: string[]; bcc?: string[] },
      draftId: string = randomUUID(),
    ) => send(draftId, ANN, undefined, undefined, copies);

    it("sends each address once, and counts only those the person added", async () => {
      const fixture = await replyFixture();
      await copy(fixture, {
        cc: ["Bob@customer.test", ANN, "new@x.test"],
        bcc: ["bob@customer.test", "boss@x.test"],
      });
      expect(mocks.replyFromMailbox.mock.calls[0]?.[0]).toMatchObject({
        cc: ["Bob@customer.test", "new@x.test"],
        bcc: ["boss@x.test"],
      });
      expect(mocks.replyFromMailbox.mock.calls[0]?.[0]).not.toHaveProperty(
        "replyAll",
      );
      expect(mocks.composeCap.mock.lastCall?.[0]).toMatchObject({
        recipients: 2,
      });
    });

    it("refuses Cuso and what is no plain address, naming them", async () => {
      const fixture = await replyFixture();
      const cuso = "cuso+x@cmo.test";
      const named = "Ann <eve@x.test>";
      await expect(
        copy(fixture, { cc: [cuso, BOB], bcc: [named] }),
      ).rejects.toMatchObject({
        status: 422,
        cause: {
          kind: "mailbox_recipient_invalid",
          extensions: { recipients: [cuso, named] },
        },
      });
      expect(mocks.replyFromMailbox).not.toHaveBeenCalled();
    });

    it("sends no second email when a draft comes back with other copies", async () => {
      const fixture = await replyFixture();
      const draftId = randomUUID();
      await copy(fixture, { cc: [BOB] }, draftId);
      expect(await copy(fixture, { cc: [BOB] }, draftId)).toEqual({
        emailId: "sent-1",
      });
      await expect(
        copy(fixture, { bcc: [BOB] }, draftId),
      ).rejects.toMatchObject({ status: 409 });
      expect(mocks.replyFromMailbox).toHaveBeenCalledTimes(1);
    });

    it("reaches those already on the email while paused, but nobody new", async () => {
      const fixture = await replyFixture();
      await fixture.send();
      await recordMailboxDeliveryProblem({
        emailId: "sent-1",
        from: fixture.mailbox.address,
        to: [ANN],
        problem: "complained",
        createdAt: new Date(),
      });
      mocks.replyFromMailbox.mockResolvedValue({ id: "sent-2" });
      await expect(
        copy(fixture, { cc: [BOB], bcc: ["new@x.test"] }),
      ).rejects.toMatchObject({
        status: 409,
        cause: {
          kind: "mailbox_compose_paused",
          extensions: { recipients: ["new@x.test"] },
        },
      });
      expect(mocks.replyFromMailbox).toHaveBeenCalledTimes(1);
      expect(await copy(fixture, { cc: [BOB] })).toEqual({ emailId: "sent-2" });
    });
  });

  it("records who sent it, and a disconnect keeps that row", async () => {
    const { user, mailbox, send } = await replyFixture();
    await send();
    await disconnectMailbox(
      { mailboxId: mailbox.id, reason: "test", operatorUserId: user.id },
      async () => {},
    );
    await expect(send()).rejects.toMatchObject({ status: 404 });
    expect(
      await prisma.mailboxEmail.findMany({
        where: { mailboxId: mailbox.id },
        orderBy: { resendEmailId: "desc" },
      }),
    ).toMatchObject([
      {
        resendEmailId: "sent-1",
        resendThreadId: "thread-1",
        direction: "outbound",
        sentByUserId: user.id,
      },
      { resendEmailId: expect.stringMatching(/^draft:sent:\w+:sent-1$/) },
    ]);
  });

  /** The send's transaction rolls back after Resend took the reply; `then` runs before the fallback. */
  function rollBackSend(then: () => Promise<unknown>) {
    const transaction = prisma.$transaction.bind(prisma) as (
      run: (tx: Prisma.TransactionClient) => Promise<unknown>,
      options?: object,
    ) => Promise<unknown>;
    const spy = vi.spyOn(prisma, "$transaction");
    onTestFinished(() => spy.mockRestore());
    spy.mockImplementationOnce((async (
      run: (tx: Prisma.TransactionClient) => Promise<unknown>,
      options?: object,
    ) => {
      const rolledBack = transaction(async (tx) => {
        await run(tx);
        throw new Error("commit failed");
      }, options);
      await rolledBack.catch(() => {});
      await then();
      return rolledBack;
    }) as never);
  }

  it("records a reply whose transaction rolled back while the Mailbox is live", async () => {
    const { mailbox, send } = await replyFixture();
    rollBackSend(async () => {});
    expect(await send()).toEqual({ emailId: "sent-1" });
    expect(
      await prisma.mailboxEmail.count({
        where: { mailboxId: mailbox.id, resendEmailId: "sent-1" },
      }),
    ).toBe(1);
  });

  /** Resend's `inbox.email.sent`, which also comes for the app's own emails. */
  const sentEvent = (
    mailbox: { resendInboxId: string | null },
    emailId: string,
    threadId = "thread-1",
  ) =>
    recordMailboxSentEmail({
      inboxId: mailbox.resendInboxId ?? "",
      threadId,
      emailId,
      createdAt: new Date(),
    });
  const rowsOf = (mailboxId: string, resendEmailId: string) =>
    prisma.mailboxEmail.findMany({ where: { mailboxId, resendEmailId } });

  it("records an email sent in Resend once, without a person", async () => {
    const { user, mailbox } = await replyFixture();
    await Promise.all([
      sentEvent(mailbox, "outside-1"),
      sentEvent(mailbox, "outside-1"),
    ]);
    expect(await rowsOf(mailbox.id, "outside-1")).toMatchObject([
      {
        resendThreadId: "thread-1",
        direction: "outbound",
        senderCheck: "unchecked",
        guard: null,
        sentByUserId: null,
      },
    ]);
    await disconnectMailbox(
      { mailboxId: mailbox.id, reason: "test", operatorUserId: user.id },
      async () => {},
    );
    expect(await sentEvent(mailbox, "outside-2")).toBe("not_mailbox");
    expect(await rowsOf(mailbox.id, "outside-2")).toEqual([]);
    // The same inbox, registered again: no cached mapping may lose its email.
    const again = await prisma.mailbox.create({
      data: {
        workspaceId: mailbox.workspaceId,
        address: `again-${mailbox.address}`,
        displayName: "Sales",
        resendInboxId: mailbox.resendInboxId,
        state: "ACTIVE",
        registrationReason: "test",
      },
    });
    onTestFinished(async () => {
      await prisma.mailbox.deleteMany({ where: { id: again.id } });
    });
    expect(await sentEvent(mailbox, "outside-3")).toBe("recorded");
    expect(await rowsOf(again.id, "outside-3")).toHaveLength(1);
  });

  it("pauses new emails after a spam report on one sent in Resend", async () => {
    const { mailbox, compose } = await replyFixture();
    await sentEvent(mailbox, "outside-1");
    expect(
      await recordMailboxDeliveryProblem({
        emailId: "outside-1",
        from: mailbox.address,
        to: [ANN],
        problem: "complained",
        createdAt: new Date(),
      }),
    ).toBe("recorded");
    await expect(compose()).rejects.toMatchObject({ status: 409 });
    expect(mocks.sendDraft).not.toHaveBeenCalled();
  });

  it.each(["before", "after"])(
    "keeps person and thread of a new email whose event comes %s its row",
    async (order) => {
      const { user, mailbox, compose } = await replyFixture();
      if (order === "before")
        rollBackSend(() => sentEvent(mailbox, "sent-1", "thread-new"));
      expect(await compose()).toEqual({ emailId: "sent-1" });
      if (order === "after") await sentEvent(mailbox, "sent-1", "thread-new");
      expect(await rowsOf(mailbox.id, "sent-1")).toMatchObject([
        {
          resendThreadId: "thread-new",
          direction: "outbound",
          sentByUserId: user.id,
        },
      ]);
    },
  );

  it("waits for a reply on its way and keeps who sent it", async () => {
    const { user, mailbox, send } = await replyFixture();
    let finish: (sent: { id: string }) => void = () => {};
    mocks.replyFromMailbox.mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );
    const reply = send();
    await vi.waitFor(() => expect(mocks.replyFromMailbox).toHaveBeenCalled(), {
      timeout: 4_000,
    });
    let recorded = false;
    const event = sentEvent(mailbox, "sent-1").then(() => {
      recorded = true;
    });
    await pause(400);
    // Fails without the no-op update in `recordMailboxSentEmail`.
    expect(recorded).toBe(false);
    expect(await rowsOf(mailbox.id, "sent-1")).toEqual([]);
    finish({ id: "sent-1" });
    await Promise.all([reply, event]);
    expect(await rowsOf(mailbox.id, "sent-1")).toMatchObject([
      { sentByUserId: user.id },
    ]);
  });

  describe("when someone else answered the thread", () => {
    const ASKED_AT = Date.now() - 600_000;
    const answered = (...answers: { id: string }[]) => ({
      status: 409,
      cause: {
        kind: "mailbox_thread_answered",
        extensions: { answersKey: answersKeyOf(answers) },
      },
    });

    /** The Mailbox, a teammate, and the email everyone answers. */
    async function askedFixture() {
      const fixture = await replyFixture();
      const teammate = await prisma.user.create({
        data: {
          name: "Bea",
          email: `bea-${randomUUID()}@listed.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      onTestFinished(async () => {
        await prisma.user.deleteMany({ where: { id: teammate.id } });
      });
      const add = (
        resendEmailId: string,
        sentByUserId: string | null,
        row: Partial<Prisma.MailboxEmailUncheckedCreateInput> = {},
      ) =>
        prisma.mailboxEmail.create({
          data: {
            mailboxId: fixture.mailbox.id,
            resendEmailId,
            resendThreadId: "thread-1",
            direction: "outbound",
            senderCheck: "unchecked",
            sentByUserId,
            receivedAt: new Date(),
            ...row,
          },
        });
      await add("email-1", null, {
        direction: "inbound",
        receivedAt: new Date(ASKED_AT),
      });
      return { ...fixture, teammate, add };
    }

    it("stops once for an answer from Resend, and keeps no draft row", async () => {
      const { mailbox, send } = await askedFixture();
      await sentEvent(mailbox, "outside-1");
      const rows = await rowsOf(mailbox.id, "outside-1");
      const draftId = randomUUID();
      await expect(send(draftId, ANN, ["email-1"])).rejects.toMatchObject(
        answered(...rows),
      );
      expect(mocks.replyFromMailbox).not.toHaveBeenCalled();
      expect(
        await prisma.mailboxEmail.count({ where: { mailboxId: mailbox.id } }),
      ).toBe(2);
      const key = answersKeyOf(rows);
      expect(await send(draftId, ANN, ["email-1"], key)).toEqual({
        emailId: "sent-1",
      });
    });

    it.each([
      ["sent", "bea-1"],
      ["still on its way", "draft:pending:hash"],
    ])("stops for a teammate's reply that is %s", async (_case, emailId) => {
      const { teammate, add, send } = await askedFixture();
      const { id } = await add(emailId, teammate.id);
      await expect(send(randomUUID(), ANN, ["email-1"])).rejects.toMatchObject(
        answered({ id }),
      );
      expect(mocks.replyFromMailbox).not.toHaveBeenCalled();
    });

    it.each(["first", "last"])(
      "does not count a forward whose sent event comes %s",
      async (order) => {
        const { user, teammate, mailbox, forward, send } = await askedFixture();
        if (order === "first") await sentEvent(mailbox, "forward-1");
        await forward();
        if (order === "last") await sentEvent(mailbox, "forward-1");
        const rows = { mailboxId: mailbox.id, sentByUserId: user.id };
        expect(
          await prisma.mailboxEmail.findMany({
            where: rows,
            select: { kind: true },
          }),
        ).toEqual([{ kind: "forward" }, { kind: "forward" }]);
        // A teammate's: one's own never warns.
        await prisma.mailboxEmail.updateMany({
          where: rows,
          data: { sentByUserId: teammate.id },
        });
        expect(await send(randomUUID(), ANN, ["email-1"])).toEqual({
          emailId: "sent-1",
        });
      },
    );

    it("keeps warning of a reply that a forward was sent past", async () => {
      const { user, teammate, add, forward, send } = await askedFixture();
      const reply = await add("draft:pending:hash", user.id);
      const lost = await add("draft:pending:hash2", user.id, {
        kind: "forward",
        receivedAt: new Date(reply.receivedAt.getTime() - 1_000),
      });
      await forward(reply.id);
      expect(
        await prisma.mailboxEmail.findUnique({ where: { id: lost.id } }),
      ).toMatchObject({ resendEmailId: "draft:abandoned:hash2" });
      // A teammate's: one's own never warns.
      await prisma.mailboxEmail.updateMany({
        where: { sentByUserId: user.id },
        data: { sentByUserId: teammate.id },
      });
      await expect(send(randomUUID(), ANN, ["email-1"])).rejects.toMatchObject(
        answered(reply),
      );
    });

    it("goes on past answers that were shown, are older or are the person's own", async () => {
      const { user, teammate, add, send } = await askedFixture();
      await add("shown-1", null);
      await add("own-1", user.id);
      await add("older-1", null, { receivedAt: new Date(ASKED_AT - 1_000) });
      await add("elsewhere-1", null, { resendThreadId: "thread-2" });
      await add("draft:sent:hash:shown-1", teammate.id);
      expect(await send(randomUUID(), ANN, ["email-1", "shown-1"])).toEqual({
        emailId: "sent-1",
      });
    });

    it("sends as before for a page that names nothing it showed", async () => {
      const { add, send } = await askedFixture();
      await add("outside-1", null);
      expect(await send()).toEqual({ emailId: "sent-1" });
    });

    it("asks before it repeats an unconfirmed reply past an email that names nobody", async () => {
      expectCoreLog("warn", "A Mailbox reply was not confirmed");
      const { mailbox, send } = await askedFixture();
      const draftId = randomUUID();
      mocks.slot.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      mocks.replyFromMailbox.mockRejectedValueOnce(new Error("timed out"));
      await expect(send(draftId, ANN, ["email-1"])).rejects.toMatchObject({
        status: 503,
      });
      // This reply after all, or a teammate's answer in Resend: it doesn't say.
      await sentEvent(mailbox, "sent-1");
      const rows = await rowsOf(mailbox.id, "sent-1");
      await expect(send(draftId, ANN, ["email-1"])).rejects.toMatchObject(
        answered(...rows),
      );
      expect(mocks.replyFromMailbox).toHaveBeenCalledTimes(1);
      const key = answersKeyOf(rows);
      expect(await send(draftId, ANN, ["email-1"], key)).toEqual({
        emailId: "sent-1",
      });
    });

    it("goes past more answers than a request can name, but not past a newer one", async () => {
      const { mailbox, add, send } = await askedFixture();
      await prisma.mailboxEmail.createMany({
        data: Array.from({ length: 1_001 }, (_, index) => ({
          mailboxId: mailbox.id,
          resendEmailId: `outside-${index}`,
          resendThreadId: "thread-1",
          direction: "outbound",
          senderCheck: "unchecked",
          receivedAt: new Date(),
        })),
      });
      const warned = async (key?: string): Promise<string> => {
        const error = await send(randomUUID(), ANN, ["email-1"], key).catch(
          (thrown) => thrown,
        );
        return error.cause.extensions.answersKey;
      };
      const first = await warned();
      expect(first).toHaveLength(64);
      await add("newer-1", null);
      const second = await warned(first);
      expect(second).not.toBe(first);
      expect(await send(randomUUID(), ANN, ["email-1"], second)).toEqual({
        emailId: "sent-1",
      });
    });
  });

  it("brings no row back when a close purged the Mailbox after the rollback", async () => {
    const { user, mailbox, send } = await replyFixture();
    rollBackSend(() =>
      closeMailbox(
        { mailboxId: mailbox.id, reason: "test", operatorUserId: user.id },
        {
          MAILBOX_DOMAIN: "cmo.test",
          CUSO_EMAIL_INBOX_ID: "cuso-inbox",
          CUSO_EMAIL_FROM: "cuso@cmo.test",
        },
        async () => {},
      ),
    );
    // Resend sent it, so the person is told so.
    expect(await send()).toEqual({ emailId: "sent-1" });
    expect(mocks.replyFromMailbox).toHaveBeenCalledTimes(1);
    expect(
      await prisma.mailbox.findUnique({ where: { id: mailbox.id } }),
    ).toMatchObject({ state: "CLOSED" });
    expect(
      await prisma.mailboxEmail.count({ where: { mailboxId: mailbox.id } }),
    ).toBe(0);
  });

  it.each(ENDS)(
    "%s waits while an unclear send is asked again",
    async (_case, end) => {
      const fixture = await replyFixture();
      mocks.replyFromMailbox.mockRejectedValueOnce(new Error("timed out"));
      const reply = fixture.send();
      await vi.waitFor(
        () => expect(mocks.replyFromMailbox).toHaveBeenCalled(),
        {
          timeout: 4_000,
        },
      );
      let ended = false;
      const ending = prisma
        .$transaction((tx) => end(tx, fixture), { timeout: 10_000 })
        .then(() => {
          ended = true;
        });
      await pause(400);
      expect(ended).toBe(false);
      expect(await reply).toEqual({ emailId: "sent-1" });
      await ending;
      expect(mocks.replyFromMailbox).toHaveBeenCalledTimes(2);
    },
  );

  it("never takes another email with the same text for a reply of unknown outcome", async () => {
    expectCoreLog("warn", "A Mailbox reply was not confirmed");
    const { mailbox, user, send } = await replyFixture();
    const draftId = randomUUID();
    mocks.slot.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    mocks.replyFromMailbox.mockRejectedValueOnce(new Error("timed out"));
    await expect(send(draftId)).rejects.toMatchObject({ status: 503 });
    await expect(send()).rejects.toMatchObject({ status: 409 });

    const inbox = {
      id: mailbox.id,
      resendInboxId: mailbox.resendInboxId ?? "",
    };
    const listed = (id: string, text: string) => ({
      id,
      direction: "outbound",
      from: "sales@cmo.test",
      to: [],
      cc: [],
      reply_to: [],
      subject: "Hi",
      text,
      html: null,
      received_at: new Date().toISOString(),
    });
    await prisma.mailboxEmail.updateMany({
      where: { mailboxId: mailbox.id },
      data: { receivedAt: new Date(Date.now() - 20_000) },
    });
    mocks.list.mockResolvedValue({
      data: [listed("look-alike", "Hi")],
      has_more: false,
    });
    expect(
      await readMailboxThread(inbox, user.id, "thread-1", undefined),
    ).toMatchObject({
      emails: [{ id: "look-alike", sentByName: null }],
      unlisted: [{ sentByName: user.name, confirmed: false }],
    });

    // Only Resend's answer under the draft's own key settles it.
    expect(await send(draftId)).toEqual({ emailId: "sent-1" });
    expect(
      await readMailboxThread(inbox, user.id, "thread-1", undefined),
    ).toMatchObject({
      emails: [{ id: "look-alike", sentByName: null }],
      unlisted: [{ sentByName: user.name, confirmed: true }],
    });
  });
});
