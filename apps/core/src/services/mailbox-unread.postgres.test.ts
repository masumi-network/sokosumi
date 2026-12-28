/**
 * Who has which mail unread, through the routes on a real PostgreSQL with a
 * fake Resend.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core test src/services/mailbox-unread.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import { resolveMailboxCaller } from "@/lib/mailbox/access";
import mailboxRoutes from "@/routes/v1/mailboxes/index";
import { listMailboxes } from "./mailbox-read.service";
import {
  removeMailboxMember,
  setMailboxMember,
  setMailboxSharedWithEveryone,
} from "./mailbox-roster.service";
import {
  markMailboxThreadRead,
  markMailboxThreadUnread,
} from "./mailbox-unread.service";

vi.mock("@/middleware/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/middleware/auth")>()),
  authMiddleware: (await import("@/test-fixtures/auth-middleware"))
    .stubAuthMiddleware,
}));
vi.mock("@/middleware/workspace", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/middleware/workspace")>()),
  workspaceContextMiddleware: (await import("@/test-fixtures/auth-middleware"))
    .stubAuthMiddleware,
}));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      MAILBOX_DOMAIN: "cmo.test",
      // Without it nobody opens a thread that holds only sent mail.
      MAILBOX_COMPOSE_ENABLED: true,
    }),
  };
});
vi.mock("@/lib/mailbox/resend-window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mailbox/resend-window")>()),
  takeMailboxResendSlot: async () => true,
}));
vi.mock("resend", async () =>
  (await import("@/test-fixtures/mailbox-resend")).fakeResendSdk({
    listInboxThreads: async () => ({
      has_more: false,
      data: ["one", "two"].map((id) => ({
        id,
        subject: id,
        from: "ann@customer.test",
        received_at: "2026-12-20T10:00:00Z",
        to: [],
        folder: "inbox",
        email_count: 1,
      })),
    }),
    // What Core recorded of the thread. Resend's own time is a little earlier.
    listInboxThreadMessages: async ({
      inboxId,
      threadId,
      limit = 50,
      after,
    }: {
      inboxId: string;
      threadId: string;
      limit?: number;
      after?: string;
    }) => {
      const { default: db } = await import("@/lib/db/prisma");
      const rows = await db.mailboxEmail.findMany({
        where: {
          resendThreadId: threadId,
          mailbox: { resendInboxId: inboxId },
        },
        orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
      });
      const from = rows.findIndex((row) => row.resendEmailId === after) + 1;
      return {
        has_more: rows.length > from + limit,
        data: rows.slice(from, from + limit).map((row) => ({
          id: row.resendEmailId,
          direction: row.direction,
          from: "ann@customer.test",
          to: [],
          cc: [],
          reply_to: [],
          subject: "Hi",
          text: "Hi",
          html: null,
          received_at: new Date(row.receivedAt.getTime() - 1_000).toISOString(),
        })),
      };
    },
  }),
);

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const HOUR_MS = 3_600_000;
const START = Date.now() - 100 * HOUR_MS;
/** `hours` after the Mailbox went live; everything here is in the past. */
const at = (hours: number) => new Date(START + hours * HOUR_MS);

/** Two Mailboxes live since hour 0, and an Organization its people joined then. */
async function fixture() {
  const suffix = randomUUID();
  const organization = await prisma.organization.create({
    data: { name: "Mailbox org", slug: `unread-${suffix}` },
  });
  const workspace = await prisma.workspace.create({
    data: { organizationId: organization.id },
  });
  const userIds: string[] = [];
  onTestFinished(async () => {
    await prisma.mailbox.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
    await prisma.organization.deleteMany({ where: { id: organization.id } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  });

  async function person(role = "member", joined = at(0)) {
    const { id } = await prisma.user.create({
      data: {
        name: "Reader",
        email: `unread-${randomUUID()}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        members: {
          create: { organizationId: organization.id, role, createdAt: joined },
        },
      },
    });
    userIds.push(id);
    return id;
  }
  const mailbox = async (name: string) =>
    (
      await prisma.mailbox.create({
        data: {
          workspaceId: workspace.id,
          address: `${name}-${suffix}@cmo.test`,
          displayName: name,
          resendInboxId: `${name}-${suffix}`,
          state: "ACTIVE",
          createdAt: at(0),
          unreadSince: at(0),
        },
      })
    ).id;
  const [sales, press] = [await mailbox("sales"), await mailbox("press")];

  const contexts = (userId: string) =>
    [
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
    ] as const;
  const onRoster = (
    userId: string,
    added = at(0),
    mailboxes = [sales, press],
    access = "read",
  ) =>
    prisma.mailboxMember.createMany({
      data: mailboxes.map((mailboxId) => ({
        mailboxId,
        userId,
        access,
        createdAt: added,
      })),
    });
  /** Shares sales as if switched on then: a trigger stamps the switch itself. */
  async function share(since: Date) {
    await prisma.mailbox.update({
      where: { id: sales },
      data: { sharedWithEveryone: true },
    });
    await prisma.mailbox.update({
      where: { id: sales },
      data: { sharedWithEveryoneAt: since },
    });
  }
  const mail = (
    hours: number,
    row: {
      mailboxId?: string;
      thread?: string;
      direction?: string;
      guard?: string;
      sentBy?: string;
    } = {},
  ) =>
    prisma.mailboxEmail.create({
      data: {
        mailboxId: row.mailboxId ?? sales,
        resendEmailId: randomUUID(),
        resendThreadId: row.thread ?? "one",
        direction: row.direction ?? "inbound",
        senderCheck: "verified",
        guard: row.guard ?? null,
        sentByUserId: row.sentBy ?? null,
        receivedAt: at(hours),
      },
    });

  /** One person's browser session. */
  function as(userId: string) {
    const app = new OpenAPIHonoWithAuth();
    app.use("*", async (c, next) => {
      const [authContext, workspaceContext] = contexts(userId);
      c.set("requestId", "req_unread");
      c.set("isAuthenticated", true);
      c.set("authContext", authContext);
      c.set("workspaceContext", workspaceContext);
      return await next();
    });
    app.onError(errorHandler);
    app.route("/", mailboxRoutes);
    const get = async (path: string) => {
      const response = await app.request(path);
      return response.status === 200
        ? (await response.json()).data
        : response.status;
    };
    const read = (mailboxId: string, threadId: string, through: string) =>
      app.request(`/${mailboxId}/threads/${threadId}/read`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ through }),
      });
    return {
      /** The unread count of each Mailbox, or the refusal's status. */
      async counts() {
        const list = await get("/");
        if (typeof list === "number") return list;
        return Object.fromEntries(
          list.mailboxes.map(
            (row: {
              displayName: string;
              unreadThreadCount: number | null;
            }) => [row.displayName, row.unreadThreadCount],
          ),
        );
      },
      async unread(mailboxId = sales) {
        const { threads } = await get(`/${mailboxId}/threads`);
        return threads
          .filter((thread: { unread: boolean }) => thread.unread)
          .map((thread: { id: string }) => thread.id);
      },
      read,
      /** Marks the thread unread; false where the page offers none. */
      async markUnread(threadId = "one", mailboxId = sales) {
        const path = `/${mailboxId}/threads/${threadId}`;
        const { canMarkUnread } = await get(path);
        const response = await app.request(`${path}/unread`, {
          method: "POST",
        });
        expect(response.status).toBe(204);
        return canMarkUnread;
      },
      /** Whether each email of the thread is unread, oldest first. */
      async emails(threadId = "one", mailboxId = sales) {
        const { emails } = await get(`/${mailboxId}/threads/${threadId}`);
        return emails.map((email: { unread: boolean }) => email.unread);
      },
      /** Who sent each email, and whom of them the person may write to. */
      async senders(threadId = "one", mailboxId = sales) {
        const { emails } = await get(`/${mailboxId}/threads/${threadId}`);
        return emails.map(
          (email: { sentByName: string | null; sentByUserId: string | null }) =>
            [email.sentByName, email.sentByUserId] as const,
        );
      },
      /** What Web does: read the thread, then mark what it was shown. */
      async open(threadId = "one", mailboxId = sales, cursor = "") {
        const { unreadThrough } = await get(
          `/${mailboxId}/threads/${threadId}${cursor && `?cursor=${cursor}`}`,
        );
        if (unreadThrough === null) return null;
        const response = await read(mailboxId, threadId, unreadThrough);
        expect(response.status).toBe(204);
        return unreadThrough;
      },
    };
  }

  async function callerOf(userId: string) {
    const caller = await resolveMailboxCaller(...contexts(userId));
    if (!caller) throw new Error("They read or manage a Mailbox");
    return caller;
  }
  async function manager() {
    const id = await person("admin");
    return { id, caller: await callerOf(id) };
  }
  return {
    sales,
    press,
    organization,
    person,
    onRoster,
    share,
    mail,
    as,
    callerOf,
    manager,
  };
}

describe.skipIf(!enabled)("Mailbox unread state", () => {
  it("counts unread threads, not emails, and opening one reads it for that person only", async () => {
    const { person, onRoster, mail, as } = await fixture();
    const [ann, ben] = [await person(), await person()];
    await onRoster(ann);
    await onRoster(ben);
    await mail(1);
    await mail(2);
    await mail(3, { thread: "two" });
    expect(await as(ann).counts()).toEqual({ sales: 2, press: 0 });
    expect(await as(ann).unread()).toEqual(["one", "two"]);

    expect(await as(ann).open()).toBe(at(2).toISOString());
    expect(await as(ann).open()).toBeNull();
    expect(await as(ann).counts()).toEqual({ sales: 1, press: 0 });
    expect(await as(ann).unread()).toEqual(["two"]);
    expect(await as(ben).counts()).toEqual({ sales: 2, press: 0 });

    await mail(4);
    expect(await as(ann).unread()).toEqual(["one", "two"]);
  });

  it("marks only the newest received email that counts unread, for that person only", async () => {
    const { person, onRoster, mail, as } = await fixture();
    const [ann, ben] = [await person(), await person()];
    await onRoster(ann);
    await onRoster(ben);
    await mail(1);
    await mail(2);
    await mail(3, { guard: "auto_submitted" });
    await mail(4, { direction: "outbound" });
    await mail(5, { thread: "two" });
    for (const reader of [as(ann), as(ben)])
      for (const thread of ["one", "two"]) await reader.open(thread);

    // Twice: a second click changes nothing.
    expect(await as(ann).markUnread()).toBe(true);
    expect(await as(ann).markUnread()).toBe(true);
    expect(await as(ann).emails()).toEqual([false, true, false, false]);
    expect(await as(ann).unread()).toEqual(["one"]);
    expect(await as(ben).counts()).toEqual({ sales: 0, press: 0 });
    // The next visit reads it as usual.
    expect(await as(ann).open()).toBe(at(2).toISOString());
    expect(await as(ann).counts()).toEqual({ sales: 0, press: 0 });
  });

  it("leaves older unread mail of the thread unread", async () => {
    const { sales, person, onRoster, mail, as } = await fixture();
    const ann = await person();
    await onRoster(ann);
    await mail(1);
    await mail(2);
    await mail(3);
    await as(ann).read(sales, "one", at(1).toISOString());
    expect(await as(ann).markUnread()).toBe(true);
    expect(await as(ann).emails()).toEqual([false, true, true]);
  });

  it("cannot mark unread what never counts: a done thread, mail from before the access, no received mail", async () => {
    const { sales, person, onRoster, mail, as } = await fixture();
    const ann = await person();
    // Who may only read cannot open a thread with sent mail only.
    await onRoster(ann, at(5), [sales], "reply");
    await mail(6);
    await as(ann).open();
    await prisma.mailboxThread.create({
      data: { mailboxId: sales, resendThreadId: "one", doneThrough: at(6) },
    });
    await mail(4, { thread: "two" });
    await mail(7, { thread: "two", guard: "bounce" });
    await as(ann).read(sales, "two", at(7).toISOString());
    await mail(7, { thread: "three", direction: "outbound" });
    const marks = () =>
      prisma.mailboxThreadReadState.findMany({
        where: { userId: ann },
        orderBy: { resendThreadId: "asc" },
      });
    const before = await marks();
    expect(before).toHaveLength(2);
    for (const thread of ["one", "two", "three"])
      expect(await as(ann).markUnread(thread)).toBe(false);
    expect(await marks()).toEqual(before);
    expect(await as(ann).counts()).toMatchObject({ sales: 0 });
  });

  it("marks nothing unread for someone who no longer reads the Mailbox", async () => {
    const { sales, person, onRoster, mail, as } = await fixture();
    const ann = await person();
    await onRoster(ann);
    await mail(1);
    await as(ann).open();
    await prisma.mailboxMember.deleteMany({ where: { userId: ann } });
    await markMailboxThreadUnread(ann, sales, "one");
    expect(
      await prisma.mailboxThreadReadState.findMany({
        where: { userId: ann },
        select: { lastReadAt: true },
      }),
    ).toEqual([{ lastReadAt: at(1) }]);
  });

  it("keeps one thread id apart in two Mailboxes", async () => {
    const { sales, press, person, onRoster, mail, as } = await fixture();
    const ann = await person();
    await onRoster(ann);
    await mail(1);
    await mail(1, { mailboxId: press });
    await as(ann).open("one", sales);
    expect(await as(ann).counts()).toEqual({ sales: 0, press: 1 });
  });

  it("marks a thread unread whatever the same id holds in another Mailbox, or another thread", async () => {
    const { sales, press, person, onRoster, mail, as } = await fixture();
    const ann = await person();
    await onRoster(ann, at(0), [sales, press], "reply");
    await mail(1);
    await mail(2, { mailboxId: press });
    await as(ann).open("one", sales);
    await as(ann).open("one", press);
    await prisma.mailboxThread.createMany({
      data: [
        { mailboxId: press, resendThreadId: "one", doneThrough: at(9) },
        { mailboxId: sales, resendThreadId: "two", doneThrough: at(9) },
      ],
    });
    expect(await as(ann).markUnread("one", sales)).toBe(true);
    expect(await as(ann).emails("one", sales)).toEqual([true]);
    expect(
      await prisma.mailboxThreadReadState.findMany({
        where: { userId: ann, mailboxId: press },
        select: { lastReadAt: true },
      }),
    ).toEqual([{ lastReadAt: at(2) }]);

    await mail(3, { thread: "three", direction: "outbound" });
    await mail(3, { thread: "three", mailboxId: press });
    expect(await as(ann).markUnread("three", sales)).toBe(false);
  });

  it("stays read through a teammate's reply and mail the loop guards caught", async () => {
    const { person, onRoster, mail, as } = await fixture();
    const ann = await person();
    await onRoster(ann);
    await mail(1);
    await as(ann).open();
    await mail(2, { direction: "outbound" });
    await mail(3, { guard: "auto_submitted" });
    await mail(3, { thread: "two", guard: "bounce" });
    expect(await as(ann).counts()).toEqual({ sales: 0, press: 0 });
    expect(await as(ann).open()).toBeNull();
  });

  it("calls unread only received mail newer than what the person read, or than their access", async () => {
    const { person, onRoster, mail, as } = await fixture();
    const [ann, ben] = [await person(), await person()];
    await onRoster(ann, at(2));
    await onRoster(ben, at(2));
    await mail(1);
    await mail(3);
    await as(ann).open();
    await mail(5, { direction: "outbound" });
    await mail(6, { guard: "auto_submitted" });
    await mail(7);
    expect(await as(ann).emails()).toEqual([false, false, false, false, true]);
    expect(await as(ben).emails()).toEqual([false, true, false, false, true]);
  });

  it("names who sent each reply, and whom of them the reader may write to", async () => {
    const { organization, person, onRoster, mail, as } = await fixture();
    const [ann, ben, left, deleted] = [
      await person(),
      await person(),
      await person(),
      await person(),
    ];
    await onRoster(ann);
    await mail(1);
    for (const [index, sentBy] of [
      ann,
      ben,
      left,
      deleted,
      undefined,
    ].entries())
      await mail(2 + index, { direction: "outbound", sentBy });
    await prisma.member.deleteMany({
      where: { userId: left, organizationId: organization.id },
    });
    await prisma.user.delete({ where: { id: deleted } });
    expect(await as(ann).senders()).toEqual([
      [null, null],
      ["Reader", null],
      ["Reader", ben],
      ["Reader", null],
      [null, null],
      [null, null],
    ]);
    // On no roster: no name of anyone.
    expect(await as(ben).counts()).toBe(404);
  });

  it("leaves mail that came after the thread was shown unread", async () => {
    const { sales, person, onRoster, mail, as } = await fixture();
    const ann = await person();
    await onRoster(ann);
    await mail(1);
    await mail(2);
    await as(ann).read(sales, "one", at(1).toISOString());
    expect(await as(ann).counts()).toMatchObject({ sales: 1 });
    await as(ann).open();
    // An older page answering late does not make it unread again.
    await as(ann).read(sales, "one", at(1).toISOString());
    expect(await as(ann).counts()).toMatchObject({ sales: 0 });
  });

  /** Page one full of mail, hours 1 to 50, and the cursor to page two. */
  async function fullPage(mail: Awaited<ReturnType<typeof fixture>>["mail"]) {
    let last = await mail(1);
    for (let hours = 2; hours <= 50; hours += 1) last = await mail(hours);
    return last.resendEmailId;
  }

  it("marks a long thread read on its last page only", async () => {
    const { sales, person, onRoster, mail, as } = await fixture();
    const ann = await person();
    await onRoster(ann);
    const cursor = await fullPage(mail);
    await mail(51);
    expect(await as(ann).open()).toBeNull();
    expect(await as(ann).counts()).toMatchObject({ sales: 1 });
    expect(await as(ann).open("one", sales, cursor)).toBe(at(51).toISOString());
    expect(await as(ann).counts()).toMatchObject({ sales: 0 });
    expect(await as(ann).open("one", sales, cursor)).toBeNull();
  });

  it("marks both of two emails that share a time across two pages", async () => {
    const { sales, person, onRoster, mail, as } = await fixture();
    const ann = await person();
    await onRoster(ann);
    // Resend's order within one time is its own; the fake lists them as added.
    const cursor = await fullPage(mail);
    await mail(50);
    expect(await as(ann).open()).toBeNull();
    expect(await as(ann).open("one", sales, cursor)).toBe(at(50).toISOString());
    expect(await as(ann).counts()).toMatchObject({ sales: 0 });
  });

  it("marks page one read from a last page that holds only our reply", async () => {
    const { sales, person, onRoster, mail, as } = await fixture();
    const ann = await person();
    await onRoster(ann);
    const cursor = await fullPage(mail);
    await mail(51, { direction: "outbound" });
    expect(await as(ann).open()).toBeNull();
    expect(await as(ann).open("one", sales, cursor)).toBe(at(50).toISOString());
    expect(await as(ann).counts()).toMatchObject({ sales: 0 });
  });

  it("does not read mail to come, or store a thread the Mailbox does not have", async () => {
    const { sales, person, onRoster, mail, as } = await fixture();
    const ann = await person();
    await onRoster(ann);
    await mail(1);
    const future = "2099-01-01T00:00:00Z";
    await as(ann).read(sales, "one", future);
    await as(ann).read(sales, "invented", future);
    expect(
      await prisma.mailboxThreadReadState.findMany({
        where: { userId: ann },
        select: { resendThreadId: true, lastReadAt: true },
      }),
    ).toEqual([{ resendThreadId: "one", lastReadAt: at(1) }]);
    await mail(2);
    expect(await as(ann).counts()).toMatchObject({ sales: 1 });
  });

  it.each<
    [
      string,
      number,
      (f: Awaited<ReturnType<typeof fixture>>) => Promise<string>,
    ]
  >([
    [
      "the release",
      5,
      async ({ sales, person, onRoster }) => {
        const ann = await person();
        await onRoster(ann);
        await prisma.mailbox.update({
          where: { id: sales },
          data: { unreadSince: at(5) },
        });
        return ann;
      },
    ],
    [
      "being added to the roster",
      5,
      async ({ person, onRoster }) => {
        const ann = await person();
        await onRoster(ann, at(5));
        return ann;
      },
    ],
    [
      "sharing, for an earlier member",
      5,
      async ({ share, person }) => {
        await share(at(5));
        return person();
      },
    ],
    [
      "joining the Organization, after sharing",
      5,
      async ({ share, person }) => {
        await share(at(2));
        return person("member", at(5));
      },
    ],
    [
      "the earlier of two grants: the roster",
      5,
      async ({ share, person, onRoster }) => {
        await share(at(8));
        const ann = await person();
        await onRoster(ann, at(5));
        return ann;
      },
    ],
    [
      "the earlier of two grants: sharing",
      5,
      async ({ share, person, onRoster }) => {
        await share(at(5));
        const ann = await person();
        await onRoster(ann, at(8));
        return ann;
      },
    ],
  ])("has nothing unread from before %s", async (_case, start, arrange) => {
    const f = await fixture();
    const ann = await arrange(f);
    await f.mail(start - 1);
    expect(await f.as(ann).counts()).toMatchObject({ sales: 0 });
    await f.mail(start + 1, { thread: "two" });
    expect(await f.as(ann).unread()).toEqual(["two"]);
  });

  it("follows the roster and sharing, and gives a manager without read no count", async () => {
    const { sales, person, mail, as, manager } = await fixture();
    const [{ id: admin, caller }, ann] = [await manager(), await person()];
    expect(await as(ann).counts()).toBe(404);
    await setMailboxMember(caller, sales, ann, "read");
    // Mail from now on: the grant starts at the real clock.
    await mail((Date.now() + HOUR_MS - START) / HOUR_MS);
    expect(await as(ann).counts()).toEqual({ sales: 1 });
    expect(await as(admin).counts()).toEqual({ sales: null, press: null });
    await removeMailboxMember(caller, sales, ann);
    expect(await as(ann).counts()).toBe(404);

    await setMailboxSharedWithEveryone(caller, sales, true);
    expect(await as(ann).counts()).toEqual({ sales: 1 });
    expect(await as(admin).counts()).toEqual({ sales: 1, press: null });
    const shared = await prisma.mailbox.findUniqueOrThrow({
      where: { id: sales },
    });
    await setMailboxSharedWithEveryone(caller, sales, true);
    expect(
      await prisma.mailbox.findUniqueOrThrow({ where: { id: sales } }),
    ).toEqual(shared);
    await setMailboxSharedWithEveryone(caller, sales, false);
    expect(await as(ann).counts()).toBe(404);
    expect(
      await prisma.mailbox.findUniqueOrThrow({ where: { id: sales } }),
    ).toMatchObject({ sharedWithEveryoneAt: null });
  });

  it.each<
    [string, (f: Awaited<ReturnType<typeof fixture>>) => Promise<unknown>]
  >([
    [
      "the roster row",
      ({ sales }) =>
        prisma.mailboxMember.deleteMany({ where: { mailboxId: sales } }),
    ],
    [
      "the membership",
      ({ organization }) =>
        prisma.member.deleteMany({
          where: { organizationId: organization.id },
        }),
    ],
    [
      "the verified email",
      ({ organization }) =>
        prisma.user.updateMany({
          where: { members: { some: { organizationId: organization.id } } },
          data: { emailVerified: false },
        }),
    ],
  ])(
    "counts and marks nothing once %s went after the access check",
    async (_case, revoke) => {
      const f = await fixture();
      const ann = await f.person();
      await f.onRoster(ann, at(0), [f.sales]);
      await f.mail(1);
      const caller = await f.callerOf(ann);
      expect((await listMailboxes(caller)).mailboxes).toMatchObject([
        { unreadThreadCount: 1 },
      ]);
      await revoke(f);
      await expect(listMailboxes(caller)).rejects.toMatchObject({
        status: 404,
      });
      await markMailboxThreadRead(ann, f.sales, "one", at(1).toISOString());
      expect(
        await prisma.mailboxThreadReadState.count({
          where: { mailboxId: f.sales },
        }),
      ).toBe(0);
    },
  );

  it("starts a sharing the previous Core switched on when it was switched on", async () => {
    const { sales, person, mail, as } = await fixture();
    const ann = await person();
    await mail(1);
    // It knows no timestamp column.
    await prisma.$executeRaw`UPDATE shared."mailbox" SET "sharedWithEveryone" = true WHERE "id" = ${sales}::uuid`;
    expect(await as(ann).counts()).toEqual({ sales: 0 });
    await mail((Date.now() + HOUR_MS - START) / HOUR_MS, { thread: "two" });
    expect(await as(ann).counts()).toEqual({ sales: 1 });
  });

  it("stamps in UTC, whatever time zone the session has", async () => {
    const id = randomUUID();
    // A Core from before the migration writes neither timestamp.
    const [row] = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL timezone = 'Europe/Berlin'`;
      await tx.$executeRaw`INSERT INTO shared."mailbox" ("id", "address", "displayName", "state") VALUES (${id}::uuid, ${`${id}@cmo.test`}, 'Berlin', 'ACTIVE')`;
      await tx.$executeRaw`UPDATE shared."mailbox" SET "sharedWithEveryone" = true WHERE "id" = ${id}::uuid`;
      return tx.mailbox.findMany({ where: { id } });
    });
    onTestFinished(async () => {
      await prisma.mailbox.deleteMany({ where: { id } });
    });
    for (const stamp of [row?.unreadSince, row?.sharedWithEveryoneAt])
      expect(Math.abs(Date.now() - Number(stamp))).toBeLessThan(60_000);
  });

  it("stops counting past what the badge shows", async () => {
    const { sales, person, onRoster, as } = await fixture();
    const ann = await person();
    await onRoster(ann);
    await prisma.mailboxEmail.createMany({
      data: Array.from({ length: 130 }, (_, index) => ({
        mailboxId: sales,
        resendEmailId: randomUUID(),
        resendThreadId: `thread-${index}`,
        direction: "inbound",
        senderCheck: "verified",
        receivedAt: at(1),
      })),
    });
    expect(await as(ann).counts()).toEqual({ sales: 100, press: 0 });
  });

  it("two mark-reads at once leave one row, at the later time", async () => {
    const { sales, person, onRoster, mail, as } = await fixture();
    const ann = await person();
    await onRoster(ann);
    await mail(1);
    await mail(2);
    const reader = as(ann);
    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        reader.read(sales, "one", at(1 + (index % 2)).toISOString()),
      ),
    );
    expect(responses.map(({ status }) => status)).toEqual(
      Array.from({ length: 10 }, () => 204),
    );
    expect(
      await prisma.mailboxThreadReadState.findMany({
        where: { mailboxId: sales },
        select: { lastReadAt: true },
      }),
    ).toEqual([{ lastReadAt: at(2) }]);
  });

  it("writes nothing for a reader whose removal it waited for", async () => {
    const { sales, person, onRoster, mail } = await fixture();
    const ann = await person();
    await onRoster(ann);
    await mail(1);
    let marking: Promise<void> = Promise.resolve();
    await prisma.$transaction(
      async (tx) => {
        // The order of `removeMailboxMember`: the Mailbox, then the row.
        await tx.$executeRaw`SELECT "id" FROM shared."mailbox" WHERE "id" = ${sales}::uuid FOR NO KEY UPDATE`;
        marking = markMailboxThreadRead(ann, sales, "one", at(1).toISOString());
        await new Promise((resolve) => setTimeout(resolve, 300));
        await tx.mailboxMember.deleteMany({ where: { userId: ann } });
      },
      { timeout: 10_000 },
    );
    await marking;
    expect(
      await prisma.mailboxThreadReadState.count({ where: { userId: ann } }),
    ).toBe(0);
  });

  it("writes nothing for a Mailbox whose close it waited for", async () => {
    const { sales, person, onRoster, mail } = await fixture();
    const ann = await person();
    await onRoster(ann);
    await mail(1);
    let marking: Promise<void> = Promise.resolve();
    await prisma.$transaction(
      async (tx) => {
        await tx.mailbox.update({
          where: { id: sales },
          data: { state: "CLOSING" },
        });
        marking = markMailboxThreadRead(ann, sales, "one", at(1).toISOString());
        await new Promise((resolve) => setTimeout(resolve, 300));
      },
      { timeout: 10_000 },
    );
    await marking;
    expect(
      await prisma.mailboxThreadReadState.count({
        where: { mailboxId: sales },
      }),
    ).toBe(0);
  });
});
