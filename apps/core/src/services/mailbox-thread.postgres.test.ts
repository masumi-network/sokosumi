/**
 * Who has a thread, whether it is done and its internal notes, through the routes on a real
 * PostgreSQL with a fake Resend.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core test src/services/mailbox-thread.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { dispatchNotificationEmail } from "@/helpers/notification-email-dispatch";
import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { MailboxCaller } from "@/lib/mailbox/access";
import mailboxRoutes from "@/routes/v1/mailboxes/index";
import { followMailboxThreadFolder } from "@/services/mailbox-folder.service";
import {
  dispatchMailboxInboundEmail,
  type MailboxInboundOutcome,
} from "@/services/mailbox-inbound.service";
import {
  notifyMailboxAssigned,
  notifyMailboxNewMail,
} from "@/services/mailbox-notification.service";
import {
  removeMailboxMember,
  setMailboxMember,
  setMailboxSharedWithEveryone,
} from "@/services/mailbox-roster.service";
import { listMailboxAssignees } from "@/services/mailbox-thread.service";
import { expectCoreLog } from "@/test/core-log";
import { drainWaitUntil } from "@/test/wait-until";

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
// Recorded, so `drainWaitUntil` can await the alerts a request leaves behind.
vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  waitUntil: vi.fn(),
}));
vi.mock("@/lib/ably/publish", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ably/publish")>()),
  publishNotificationEvent: vi.fn(),
}));
vi.mock("@/helpers/notification-email-dispatch", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/helpers/notification-email-dispatch")
  >()),
  dispatchNotificationEmail: vi.fn(async () => {}),
}));
const inbound = vi.hoisted(() => ({ cap: null as string | null }));
vi.mock("@/lib/mailbox/limits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mailbox/limits")>()),
  mailboxInboundCap: async () => {
    if (inbound.cap === "redis") throw new Error("Redis is down");
    return inbound.cap;
  },
}));
vi.mock("@/lib/mailbox/resend-window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mailbox/resend-window")>()),
  takeMailboxResendSlot: async () => true,
}));

interface ResendEmail {
  inboxId: string;
  threadId: string;
  id: string;
  direction: string;
  received_at: string;
}
/** Every email Resend holds, oldest first. */
const resend = vi.hoisted(() => ({ emails: [] as ResendEmail[] }));
vi.mock("resend", async () =>
  (await import("@/test-fixtures/mailbox-resend")).fakeResendSdk({
    listInboxThreads: async ({ inboxId }: { inboxId: string }) => {
      const last = new Map(
        resend.emails
          .filter((email) => email.inboxId === inboxId)
          .map((email) => [email.threadId, email.received_at]),
      );
      return {
        has_more: false,
        data: [...last].map(([id, received_at]) => ({
          id,
          subject: id,
          from: "ann@customer.test",
          received_at,
          to: [],
          folder: "inbox",
          email_count: 1,
        })),
      };
    },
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
      const rows = resend.emails.filter(
        (email) => email.inboxId === inboxId && email.threadId === threadId,
      );
      const from = rows.findIndex((row) => row.id === after) + 1;
      return {
        has_more: rows.length > from + limit,
        data: rows.slice(from, from + limit).map((row) => ({
          from: "ann@customer.test",
          to: [],
          cc: [],
          reply_to: [],
          subject: "Hi",
          text: "Hi",
          html: null,
          ...row,
        })),
      };
    },
    getInboxThreadMessage: async (input: {
      inboxId: string;
      threadId: string;
      emailId: string;
    }) => {
      const email = resend.emails.find(
        (row) =>
          row.inboxId === input.inboxId &&
          row.threadId === input.threadId &&
          row.id === input.emailId,
      );
      if (!email)
        throw Object.assign(new Error("Not found"), { statusCode: 404 });
      return email;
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

type Access = "read" | "reply";

/** Two Mailboxes live since hour 0, and an Organization its people joined then. */
async function fixture() {
  const suffix = randomUUID();
  const organization = await prisma.organization.create({
    data: { name: "Mailbox org", slug: `thread-${suffix}` },
  });
  const workspace = await prisma.workspace.create({
    data: { organizationId: organization.id },
  });
  const userIds: string[] = [];
  onTestFinished(async () => {
    resend.emails = [];
    await prisma.mailbox.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
    await prisma.organization.deleteMany({ where: { id: organization.id } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  });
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

  const addToRoster = (
    userId: string,
    access: Access = "reply",
    since = at(0),
  ) =>
    prisma.mailboxMember.createMany({
      data: [sales, press].map((mailboxId) => ({
        mailboxId,
        userId,
        access,
        createdAt: since,
      })),
    });
  /** Someone in the Organization since hour 0, on both rosters unless null. */
  async function person(name: string, access: Access | null = "reply") {
    const { id } = await prisma.user.create({
      data: {
        name,
        email: `thread-${randomUUID()}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        members: {
          create: {
            organizationId: organization.id,
            role: "member",
            createdAt: at(0),
          },
        },
      },
    });
    userIds.push(id);
    if (access) await addToRoster(id, access);
    return id;
  }

  /** Resend's event for an email, over a cap or with Redis down. */
  function deliver(
    id: string,
    hours: number,
    problem: "capped" | "redis",
    name = "sales",
  ) {
    inbound.cap = problem === "redis" ? "redis" : "mailbox";
    return dispatchMailboxInboundEmail({
      inboxId: `${name}-${suffix}`,
      threadId: "one",
      emailId: id,
      from: null,
      folder: "inbox",
      svixId: id,
      createdAt: at(hours),
    });
  }

  /** An email in Resend, and how Core records it: checked, over a cap, with Redis down, or not. */
  async function mail(
    hours: number,
    row: {
      mailbox?: "sales" | "press";
      direction?: string;
      guard?: string;
      record?: "row" | "capped" | "redis" | "none";
      outcome?: MailboxInboundOutcome;
    } = {},
  ) {
    const id = randomUUID();
    const name = row.mailbox ?? "sales";
    const direction = row.direction ?? "inbound";
    resend.emails.push({
      inboxId: `${name}-${suffix}`,
      threadId: "one",
      id,
      direction,
      // Resend's own time is a little earlier than Core's.
      received_at: new Date(at(hours).getTime() - 1_000).toISOString(),
    });
    if (row.record === "none") return id;
    if (row.record === "capped" || row.record === "redis") {
      const outcome = await deliver(id, hours, row.record, name);
      expect(outcome).toBe(row.outcome ?? "recorded");
      return id;
    }
    await prisma.mailboxEmail.create({
      data: {
        mailboxId: name === "sales" ? sales : press,
        resendEmailId: id,
        resendThreadId: "one",
        direction,
        senderCheck: "verified",
        guard: row.guard ?? null,
        receivedAt: at(hours),
      },
    });
    return id;
  }

  /** An admin's changes of the roster, as its routes make them. */
  async function manager() {
    const userId = await person("Admin", null);
    await prisma.member.updateMany({
      where: { userId },
      data: { role: "admin" },
    });
    const caller = {
      userId,
      workspaceId: workspace.id,
      organizationId: organization.id,
      canManage: true,
      mailboxes: [],
    };
    return {
      set: (id: string, access: Access) =>
        setMailboxMember(caller, sales, id, access),
      remove: (id: string) => removeMailboxMember(caller, sales, id),
      share: (isShared: boolean) =>
        setMailboxSharedWithEveryone(caller, sales, isShared),
    };
  }

  /** One person's browser session. */
  function as(userId: string, mailboxId = sales) {
    const app = new OpenAPIHonoWithAuth();
    app.use("*", async (c, next) => {
      c.set("requestId", "req_thread");
      c.set("isAuthenticated", true);
      c.set("authContext", {
        actor: "user",
        userId,
        organizationId: organization.id,
        role: "user",
        authenticationMethod: "session",
      });
      c.set("workspaceContext", {
        workspaceId: workspace.id,
        userId: null,
        organizationId: organization.id,
      });
      return await next();
    });
    app.onError(errorHandler);
    app.route("/", mailboxRoutes);
    const get = async (path: string) => {
      const response = await app.request(path);
      expect(response.status).toBe(200);
      return (await response.json()).data;
    };
    const patch = async (body: unknown) =>
      await app.request(`/${mailboxId}/threads/one`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const thread = (cursor = "") =>
      get(`/${mailboxId}/threads/one${cursor && `?cursor=${cursor}`}`);
    const notesPath = `/${mailboxId}/threads/one/notes`;
    return {
      thread,
      patch,
      open: async () =>
        (
          await app.request(`/${mailboxId}/threads/one/read`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ through: new Date().toISOString() }),
          })
        ).status,
      notes: async (cursor?: string) =>
        (await thread(cursor)).notes.map(({ text }: { text: string }) => text),
      alertMe: async (newMailAlerts: boolean) =>
        (
          await app.request(`/${mailboxId}/notifications`, {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ newMailAlerts }),
          })
        ).status,
      alerting: async () =>
        (await get("/")).mailboxes.find(
          ({ id }: { id: string }) => id === mailboxId,
        )?.newMailAlerts,
      note: async (text: string, id: string = randomUUID()) =>
        await app.request(notesPath, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id, text }),
        }),
      deleteNote: async (id: string) =>
        (await app.request(`${notesPath}/${id}`, { method: "DELETE" })).status,
      /** What the thread and the list both say. */
      async state() {
        const { assignee, done } = await thread();
        const { threads } = await get(`/${mailboxId}/threads`);
        expect(threads).toMatchObject([{ id: "one", assignee, done }]);
        return { assignee: assignee?.name ?? null, done };
      },
      async view(view: string) {
        const { threads } = await get(`/${mailboxId}/threads?view=${view}`);
        return threads.map(({ id }: { id: string }) => id);
      },
      async unread() {
        const { mailboxes } = await get("/");
        return mailboxes.find(({ id }: { id: string }) => id === mailboxId)
          .unreadThreadCount;
      },
      assignees: async () =>
        (await get(`/${mailboxId}/assignees`)).map(
          ({ name }: { name: string }) => name,
        ),
      /** What Web does: read the thread, then mark done what it showed. */
      async done() {
        const { doneThrough } = await thread();
        expect((await patch({ doneThrough })).status).toBe(204);
      },
      assign: async (to: string | null, expected: string | null = null) =>
        (await patch({ assigneeUserId: to, expectedAssigneeUserId: expected }))
          .status,
    };
  }
  return {
    sales,
    press,
    organization,
    person,
    addToRoster,
    manager,
    deliver,
    mail,
    as,
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

/** Runs `change` while `hold` keeps its locks, and commits `hold` after it. */
async function during<T>(
  hold: (
    tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  ) => Promise<unknown>,
  change: () => Promise<T>,
): Promise<T> {
  let changing: Promise<T> | undefined;
  await prisma.$transaction(
    async (tx) => {
      await hold(tx);
      changing = change();
      await new Promise((resolve) => setTimeout(resolve, 300));
    },
    { timeout: 10_000 },
  );
  if (!changing) throw new Error("The transaction ran");
  return await changing;
}

/** Each holds the locks its service takes: the Mailbox, then the row. */
const ending: [
  string,
  (f: Fixture, id: string) => Parameters<typeof during>[0],
][] = [
  [
    "is removed",
    (f, userId) => async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM shared."mailbox" WHERE "id" = ${f.sales}::uuid FOR NO KEY UPDATE`;
      await tx.mailboxMember.deleteMany({ where: { userId } });
    },
  ],
  [
    "is lowered to reading",
    (f, userId) => async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM shared."mailbox" WHERE "id" = ${f.sales}::uuid FOR NO KEY UPDATE`;
      await tx.mailboxMember.updateMany({
        where: { userId },
        data: { access: "read" },
      });
    },
  ],
  [
    "leaves the Organization",
    (f, userId) => (tx) =>
      tx.member.deleteMany({
        where: { userId, organizationId: f.organization.id },
      }),
  ],
];

describe.skipIf(!enabled)("Mailbox thread state", () => {
  it.each<[string, boolean, (f: Fixture, ann: string) => Promise<unknown>]>([
    ["mail is received", false, ({ mail }) => mail(2)],
    [
      "mail over a cap is received",
      false,
      ({ mail }) => {
        expectCoreLog("warn", "A Mailbox email was over its cap");
        return mail(2, { record: "capped" });
      },
    ],
    [
      "someone opens it again",
      false,
      ({ as }, ann) => as(ann).patch({ doneThrough: null }),
    ],
    [
      "we reply, here or in Resend",
      true,
      ({ mail }) => mail(2, { direction: "outbound" }),
    ],
    [
      "Resend shows our reply before its event arrives",
      true,
      ({ mail }) => mail(2, { direction: "outbound", record: "none" }),
    ],
    [
      "a loop guard catches an automatic reply",
      true,
      ({ mail }) => mail(2, { guard: "auto_submitted" }),
    ],
    ["someone is assigned", true, ({ as }, ann) => as(ann).assign(null, ann)],
  ])("once %s, a done thread stays done: %s", async (_case, done, happen) => {
    const f = await fixture();
    const ann = await f.person("Ann");
    await f.mail(1);
    expect(await f.as(ann).assign(ann)).toBe(204);
    await f.as(ann).done();
    expect(await f.as(ann).state()).toEqual({ assignee: "Ann", done: true });
    expect(await f.as(ann).view("open")).toEqual([]);
    expect(await f.as(ann).view("done")).toEqual(["one"]);

    await happen(f, ann);
    expect(await f.as(ann).state()).toMatchObject({ done });
    expect(await f.as(ann).view("open")).toEqual(done ? [] : ["one"]);
    expect(await f.as(ann).view("done")).toEqual(done ? ["one"] : []);
  });

  it("keeps the assignee when mail opens a done thread again", async () => {
    const { person, mail, as } = await fixture();
    const ann = await person("Ann");
    await mail(1);
    await as(ann).assign(ann);
    await as(ann).done();
    await mail(2);
    expect(await as(ann).state()).toEqual({ assignee: "Ann", done: false });
  });

  it("is open and unassigned without a row, and marks mail from before Core knew the thread done", async () => {
    const { person, mail, as } = await fixture();
    const ann = await person("Ann");
    await mail(1, { record: "none" });
    expect(await as(ann).state()).toEqual({ assignee: null, done: false });
    await as(ann).done();
    expect(await as(ann).state()).toEqual({ assignee: null, done: true });
  });

  it("stays open for mail that arrives while someone marks it done", async () => {
    const { person, mail, as } = await fixture();
    const ann = await person("Ann");
    await mail(1);
    const { doneThrough } = await as(ann).thread();
    await mail(2);
    expect((await as(ann).patch({ doneThrough })).status).toBe(204);
    expect(await as(ann).state()).toMatchObject({ done: false });
    expect(await as(ann).unread()).toBe(1);
  });

  it("stays open after mail over a cap when we reply, until that mail is done", async () => {
    const { person, mail, as } = await fixture();
    expectCoreLog("warn", "A Mailbox email was over its cap", 2);
    const ann = await person("Ann");
    await mail(1);
    await as(ann).done();
    const capped = await mail(2, { record: "capped" });
    await mail(3, { direction: "outbound" });
    expect(await as(ann).state()).toMatchObject({ done: false });
    // The events of two emails may come in either order.
    await mail(1.5, { record: "capped" });
    expect(await as(ann).thread()).toMatchObject({ doneThrough: capped });
    await as(ann).done();
    expect(await as(ann).state()).toMatchObject({ done: true });
  });

  it("stays open for mail over a cap that arrives while someone marks it done", async () => {
    const { person, mail, as } = await fixture();
    expectCoreLog("warn", "A Mailbox email was over its cap");
    const ann = await person("Ann");
    await mail(1);
    const { doneThrough } = await as(ann).thread();
    await mail(2, { record: "capped" });
    expect((await as(ann).patch({ doneThrough })).status).toBe(204);
    expect(await as(ann).state()).toMatchObject({ done: false });
  });

  it("records capped mail only in a thread Core knows, and none of a closed Mailbox", async () => {
    const { sales, person, mail, as } = await fixture();
    expectCoreLog("warn", "A Mailbox email was over its cap", 3);
    const ann = await person("Ann");
    const count = () =>
      prisma.mailboxEmail.count({ where: { mailboxId: sales } });
    await mail(1, { record: "capped", outcome: "capped" });
    expect(await count()).toBe(0);
    // Marked done from Resend's page alone, Core knows it by that decision.
    await as(ann).done();
    await mail(2, { record: "capped" });
    expect(await count()).toBe(1);
    expect(await as(ann).state()).toMatchObject({ done: false });
    expect(await as(ann).unread()).toBe(1);
    await during(
      (tx) =>
        tx.mailbox.update({ where: { id: sales }, data: { state: "CLOSING" } }),
      () => mail(3, { record: "capped", outcome: "closed" }),
    );
    expect(await count()).toBe(1);
  });

  it("stays open for mail with Redis down that arrives while someone marks an unknown thread done", async () => {
    const { person, mail, as } = await fixture();
    expectCoreLog("warn", "A Mailbox email was not checked");
    const ann = await person("Ann");
    await mail(1, { record: "none" });
    const { doneThrough } = await as(ann).thread();
    await mail(2, { record: "redis" });
    expect((await as(ann).patch({ doneThrough })).status).toBe(204);
    expect(await as(ann).state()).toMatchObject({ done: false });
  });

  it("stays done when a recorded auto-reply is delivered again with Redis down", async () => {
    const { sales, person, mail, deliver, as } = await fixture();
    expectCoreLog("warn", "A Mailbox email was not checked");
    const ann = await person("Ann");
    await mail(1);
    await as(ann).done();
    const reply = await mail(2, { guard: "auto_reply" });
    expect(await deliver(reply, 2, "redis")).toBe("recorded");
    expect(await as(ann).state()).toMatchObject({ done: true });
    expect(
      await prisma.mailboxEmail.findMany({
        where: { mailboxId: sales, resendEmailId: reply },
        select: { guard: true, senderCheck: true },
      }),
    ).toEqual([{ guard: "auto_reply", senderCheck: "verified" }]);
  });

  it("marks done through no time a client makes up, and no email of ours", async () => {
    const { person, mail, as } = await fixture();
    const ann = await person("Ann");
    const ours = await mail(1, { direction: "outbound" });
    const unrecorded = await mail(2, { direction: "outbound", record: "none" });
    for (const doneThrough of [
      ours,
      unrecorded,
      "invented",
      new Date().toISOString(),
    ])
      expect((await as(ann).patch({ doneThrough })).status).toBe(422);
    expect(await as(ann).state()).toMatchObject({ done: false });
  });

  it("takes done threads out of everyone's unread count until new mail", async () => {
    const { person, mail, as } = await fixture();
    const [ann, ben] = [await person("Ann"), await person("Ben", "read")];
    await mail(1);
    expect(await as(ben).unread()).toBe(1);
    await as(ann).done();
    expect(await as(ann).unread()).toBe(0);
    expect(await as(ben).unread()).toBe(0);
    expect(await as(ben).thread()).toMatchObject({
      unreadThrough: null,
      emails: [{ unread: false }],
    });
    await mail(2);
    expect(await as(ben).unread()).toBe(1);
    expect(await as(ben).thread()).toMatchObject({
      unreadThrough: at(2).toISOString(),
      emails: [{ unread: false }, { unread: true }],
    });
  });

  it("is done through page one when the last page holds only our reply", async () => {
    const { person, mail, as } = await fixture();
    const ann = await person("Ann");
    const received: string[] = [];
    for (let hours = 1; hours <= 50; hours += 1)
      received.push(await mail(hours));
    await mail(51, { direction: "outbound" });
    expect(await as(ann).thread()).toMatchObject({ doneThrough: null });
    expect(await as(ann).thread(received[49])).toMatchObject({
      doneThrough: received[49],
    });
  });

  it("has nothing to be done through without received mail", async () => {
    const { person, mail, as } = await fixture();
    const ann = await person("Ann");
    await mail(1, { direction: "outbound" });
    expect(await as(ann).thread()).toMatchObject({ doneThrough: null });
  });

  it("keeps one thread id apart in two Mailboxes", async () => {
    const { press, person, mail, as } = await fixture();
    const ann = await person("Ann");
    await mail(1);
    await mail(1, { mailbox: "press" });
    await as(ann).assign(ann);
    await as(ann).done();
    expect(await as(ann, press).state()).toEqual({
      assignee: null,
      done: false,
    });
    expect(await as(ann, press).view("mine")).toEqual([]);
    expect(await as(ann, press).unread()).toBe(1);
  });

  it("offers and assigns everyone who may reply, and nobody else", async () => {
    const { sales, organization, person, mail, as } = await fixture();
    const [ann, reader, outsider, unverified] = [
      await person("Ann"),
      await person("Reader", "read"),
      await person("Outsider", null),
      await person("Unverified"),
    ];
    await prisma.user.update({
      where: { id: unverified },
      data: { emailVerified: false },
    });
    await mail(1);
    expect(await as(ann).assignees()).toEqual(["Ann"]);
    for (const id of [reader, outsider, unverified, "invented"])
      expect(await as(ann).assign(id)).toBe(422);

    await prisma.mailbox.update({
      where: { id: sales },
      data: { sharedWithEveryone: true },
    });
    expect(await as(ann).assignees()).toEqual(["Ann", "Outsider", "Reader"]);
    expect(await as(ann).assign(outsider)).toBe(204);
    expect(await as(outsider).view("mine")).toEqual(["one"]);
    await prisma.member.deleteMany({
      where: { userId: outsider, organizationId: organization.id },
    });
    expect(await as(ann).state()).toMatchObject({ assignee: null });
  });

  it("lets one of two people assigning at once win, and tells the other who has it", async () => {
    const { sales, person, mail, as } = await fixture();
    const [ann, ben] = [await person("Ann"), await person("Ben")];
    await mail(1);
    const responses = await Promise.all(
      [ann, ben].map((id) =>
        as(id).patch({ assigneeUserId: id, expectedAssigneeUserId: null }),
      ),
    );
    expect(responses.map(({ status }) => status).toSorted()).toEqual([
      204, 409,
    ]);
    const winner = responses[0]?.status === 204 ? ann : ben;
    const refusal = responses.find(({ status }) => status === 409);
    expect(await refusal?.json()).toMatchObject({
      kind: "mailbox_assignee_changed",
      assignee: { id: winner },
    });
    expect(
      await prisma.mailboxThread.findMany({ where: { mailboxId: sales } }),
    ).toMatchObject([{ assigneeUserId: winner }]);
    // Repeating the change that won is no conflict.
    expect(await as(ann).assign(winner)).toBe(204);
    expect(await as(ann).assign(null, winner)).toBe(204);
    expect(await as(ann).state()).toMatchObject({ assignee: null });
  });

  it("keeps both when one assigns while the other marks done", async () => {
    const { person, mail, as } = await fixture();
    const [ann, ben] = [await person("Ann"), await person("Ben")];
    await mail(1);
    const [status] = await Promise.all([as(ann).assign(ben), as(ben).done()]);
    expect(status).toBe(204);
    expect(await as(ann).state()).toEqual({ assignee: "Ben", done: true });
  });

  it.each(ending)(
    "assigns nobody who %s at the same time",
    async (_case, end) => {
      const f = await fixture();
      const [ann, ben] = [await f.person("Ann"), await f.person("Ben")];
      await f.mail(1);
      expect(await during(end(f, ben), () => f.as(ann).assign(ben))).toBe(422);
      expect(await f.as(ann).state()).toMatchObject({ assignee: null });
    },
  );
  it.each(ending)(
    "changes nothing for a caller who %s at the same time",
    async (_case, end) => {
      const f = await fixture();
      const [ann, ben] = [await f.person("Ann"), await f.person("Ben")];
      await f.mail(1);
      expect(await during(end(f, ann), () => f.as(ann).assign(ben))).toBe(404);
      expect(
        await prisma.mailboxThread.count({ where: { mailboxId: f.sales } }),
      ).toBe(0);
    },
  );

  it("writes nothing for a Mailbox whose close it waited for", async () => {
    const { sales, person, mail, as } = await fixture();
    const ann = await person("Ann");
    await mail(1);
    expect(
      await during(
        (tx) =>
          tx.mailbox.update({
            where: { id: sales },
            data: { state: "CLOSING" },
          }),
        () => as(ann).assign(ann),
      ),
    ).toBe(404);
    expect(
      await prisma.mailboxThread.count({ where: { mailboxId: sales } }),
    ).toBe(0);
  });

  it("counts someone removed as nobody, and gives them nothing back when they rejoin", async () => {
    const { person, addToRoster, mail, as } = await fixture();
    const [ann, ben] = [await person("Ann"), await person("Ben")];
    await mail(1);
    await as(ann).assign(ben);
    await prisma.mailboxMember.deleteMany({ where: { userId: ben } });
    expect(await as(ann).state()).toMatchObject({ assignee: null });
    await addToRoster(ben, "reply", new Date());
    expect(await as(ann).state()).toMatchObject({ assignee: null });
    expect(await as(ben).view("mine")).toEqual([]);
    // Free to assign, to them as well.
    expect(await as(ann).assign(ben)).toBe(204);
    expect(await as(ben).view("mine")).toEqual(["one"]);
  });

  it.each<
    [
      string,
      (admin: Awaited<ReturnType<Fixture["manager"]>>, id: string) => unknown,
    ]
  >([
    [
      "lowered to reading and raised again",
      async (admin, id) => {
        await admin.set(id, "read");
        await admin.set(id, "reply");
      },
    ],
    [
      "removed and added again",
      async (admin, id) => {
        await admin.remove(id);
        await admin.set(id, "reply");
      },
    ],
    [
      "lowered, then left without sharing",
      async (admin, id) => {
        await admin.share(true);
        await admin.set(id, "read");
        await admin.share(false);
        await admin.set(id, "reply");
      },
    ],
  ])("gives nobody their threads back who was %s", async (_case, change) => {
    const { person, manager, mail, as } = await fixture();
    const [ann, ben] = [await person("Ann"), await person("Ben")];
    await mail(1);
    await as(ann).assign(ben);
    await change(await manager(), ben);
    expect(await as(ann).assignees()).toEqual(["Ann", "Ben"]);
    expect(await as(ann).state()).toMatchObject({ assignee: null });
  });

  it("keeps everyone else's threads when the roster changes", async () => {
    const { person, manager, mail, as } = await fixture();
    const [ann, ben] = [await person("Ann"), await person("Ben")];
    await mail(1);
    await as(ann).assign(ann);
    const admin = await manager();
    await admin.set(ben, "read");
    await admin.remove(ben);
    expect(await as(ann).state()).toMatchObject({ assignee: "Ann" });
  });

  it("names nobody to someone removed after the first check", async () => {
    const { sales, person, manager } = await fixture();
    const [ann, ben] = [await person("Ann"), await person("Ben")];
    await (await manager()).remove(ben);
    expect(await listMailboxAssignees(sales, ben)).toEqual([]);
    expect(await listMailboxAssignees(sales, ann)).toMatchObject([
      { name: "Ann" },
    ]);
  });

  it("keeps the thread and its done mark when the assignee's account is deleted", async () => {
    const { person, mail, as } = await fixture();
    const [ann, ben] = [await person("Ann"), await person("Ben")];
    await mail(1);
    await as(ann).assign(ben);
    await as(ann).done();
    await prisma.user.delete({ where: { id: ben } });
    expect(await as(ann).state()).toEqual({ assignee: null, done: true });
  });
});

describe.skipIf(!enabled)("Mailbox internal notes", () => {
  const status = async (response: Promise<Response>) => (await response).status;

  it("are read by everyone who reads the Mailbox, written by who may reply and deleted by their author", async () => {
    const { sales, person, manager, mail, as } = await fixture();
    const [ann, ben, reader, outsider] = [
      await person("Ann"),
      await person("Ben"),
      await person("Reader", "read"),
      await person("Outsider", null),
    ];
    await mail(1);
    const id = randomUUID();
    const saved = await as(ann).note("Call them first", id);
    expect(saved.status).toBe(201);
    const note = {
      id,
      author: { id: ann, name: "Ann", image: null },
      text: "Call them first",
      createdAt: expect.any(String),
    };
    expect((await saved.json()).data).toEqual({ ...note, mine: true });
    expect(await as(ann).thread()).toMatchObject({
      notes: [{ ...note, mine: true }],
    });
    for (const other of [ben, reader])
      expect(await as(other).thread()).toMatchObject({
        notes: [{ ...note, mine: false }],
      });

    expect(await status(as(reader).note("No"))).toBe(403);
    expect(await as(reader).deleteNote(id)).toBe(403);
    expect(await status(as(outsider).note("No"))).toBe(404);
    expect(await as(outsider).deleteNote(id)).toBe(404);
    expect(await as(ben).deleteNote(id)).toBe(404);

    // Their note stays when the author loses access, out of their reach.
    const admin = await manager();
    await admin.set(ann, "read");
    expect(await as(ann).deleteNote(id)).toBe(403);
    await admin.remove(ann);
    expect(await as(ann).deleteNote(id)).toBe(404);
    expect(await as(ben).notes()).toEqual(["Call them first"]);
    await admin.set(ann, "reply");
    expect(await as(ann).deleteNote(id)).toBe(204);
    expect(await as(ann).deleteNote(id)).toBe(404);
    expect(
      await prisma.mailboxThreadNote.count({ where: { mailboxId: sales } }),
    ).toBe(0);
  });

  it("keeps one thread id apart in two Mailboxes", async () => {
    const { press, person, mail, as } = await fixture();
    const ann = await person("Ann");
    await mail(1);
    await mail(1, { mailbox: "press" });
    const id = randomUUID();
    await as(ann).note("For sales", id);
    expect(await as(ann, press).notes()).toEqual([]);
    expect(await status(as(ann, press).note("For press", id))).toBe(404);
    expect(await as(ann, press).deleteNote(id)).toBe(404);
    expect(await as(ann).notes()).toEqual(["For sales"]);
  });

  it("saves a repeated note once, and gives nobody else the note of an id", async () => {
    const { person, mail, as } = await fixture();
    const [ann, ben] = [await person("Ann"), await person("Ben")];
    await mail(1);
    const id = randomUUID();
    const both = await Promise.all([
      as(ann).note("Once", id),
      as(ann).note("Once", id),
    ]);
    expect(both.map((response) => response.status)).toEqual([201, 201]);
    const refusal = await as(ben).note("Mine", id);
    expect(refusal.status).toBe(404);
    expect(await refusal.text()).not.toContain("Once");
    expect(await as(ben).notes()).toEqual(["Once"]);
  });

  it.each(ending)(
    "saves and deletes nothing for a caller who %s at the same time",
    async (_case, end) => {
      const f = await fixture();
      const [ann, ben] = [await f.person("Ann"), await f.person("Ben")];
      await f.mail(1);
      expect(
        await during(end(f, ann), () => status(f.as(ann).note("Late"))),
      ).toBe(404);
      const id = randomUUID();
      await f.as(ben).note("Kept", id);
      expect(await during(end(f, ben), () => f.as(ben).deleteNote(id))).toBe(
        404,
      );
      expect(
        await prisma.mailboxThreadNote.findMany({
          where: { mailboxId: f.sales },
          select: { text: true },
        }),
      ).toEqual([{ text: "Kept" }]);
    },
  );

  it("saves nothing in a Mailbox whose close it waited for", async () => {
    const { sales, person, mail, as } = await fixture();
    const ann = await person("Ann");
    await mail(1);
    expect(
      await during(
        (tx) =>
          tx.mailbox.update({
            where: { id: sales },
            data: { state: "CLOSING" },
          }),
        () => status(as(ann).note("Late")),
      ),
    ).toBe(404);
    expect(
      await prisma.mailboxThreadNote.count({ where: { mailboxId: sales } }),
    ).toBe(0);
  });

  it("changes nothing else about the thread, and outlives its author's account", async () => {
    const { sales, person, mail, as } = await fixture();
    const [ann, ben] = [await person("Ann"), await person("Ben")];
    await mail(1);
    await as(ann).note("Before");
    expect(
      await prisma.mailboxThread.count({ where: { mailboxId: sales } }),
    ).toBe(0);
    expect(await as(ben).unread()).toBe(1);
    await as(ben).assign(ben);
    await as(ben).done();
    await as(ann).note("After");
    expect(await as(ben).state()).toEqual({ assignee: "Ben", done: true });
    expect(await as(ben).unread()).toBe(0);

    await prisma.user.delete({ where: { id: ann } });
    expect(await as(ben).thread()).toMatchObject({
      notes: [
        { author: null, text: "Before", mine: false },
        { author: null, text: "After", mine: false },
      ],
    });
  });

  /** Notes already on the sales thread. */
  const store = (
    mailboxId: string,
    notes: { text: string; at?: Date; authorUserId?: string }[],
  ) =>
    prisma.mailboxThreadNote.createMany({
      data: notes.map(({ text, at: createdAt = new Date(), authorUserId }) => ({
        ...(authorUserId ? { authorUserId } : {}),
        id: randomUUID(),
        mailboxId,
        resendThreadId: "one",
        text,
        createdAt,
      })),
    });

  it("shows each note on exactly one page", async () => {
    const { sales, press, person, mail, as } = await fixture();
    const ann = await person("Ann");
    const emails: string[] = [];
    for (let hours = 1; hours <= 51; hours += 1) emails.push(await mail(hours));
    // As `mail` gives them: Resend's time is a second earlier.
    const second = at(51).getTime() - 1_000;
    await store(sales, [
      { text: "before all", at: at(0) },
      { text: "between", at: at(10) },
      { text: "just before page two", at: new Date(second - 1) },
      { text: "with page two", at: new Date(second) },
      { text: "after all", at: at(60) },
    ]);
    await store(press, [{ text: "another Mailbox", at: at(10) }]);
    expect(await as(ann).notes()).toEqual([
      "before all",
      "between",
      "just before page two",
    ]);
    expect(await as(ann).notes(emails[49])).toEqual([
      "with page two",
      "after all",
    ]);
  });

  it("holds 100 notes, also when someone else is saving the last, and still repeats a saved one", async () => {
    const { sales, person, mail, as } = await fixture();
    const ann = await person("Ann");
    await mail(1);
    await store(
      sales,
      Array.from({ length: 98 }, () => ({ text: "Hi" })),
    );
    const id = randomUUID();
    expect(await status(as(ann).note("Mine", id))).toBe(201);
    expect(
      await during(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`mailbox-note:${sales}:one`}::TEXT, 0))`;
          await tx.mailboxThreadNote.create({
            data: {
              id: randomUUID(),
              mailboxId: sales,
              resendThreadId: "one",
              text: "The last",
            },
          });
        },
        () => status(as(ann).note("One too many")),
      ),
    ).toBe(422);
    expect(await status(as(ann).note("Mine", id))).toBe(201);
    expect(await as(ann).notes()).toHaveLength(100);
  });

  it("stays under Vercel's response limit with 100 full notes, long names and the largest email", async () => {
    const { sales, person, mail, as } = await fixture();
    const ann = await person("Ann");
    // The worst case for JSON: each control character takes six bytes.
    const huge = "\u0001".repeat(110_000);
    await prisma.user.update({
      where: { id: ann },
      data: { name: huge, image: `data:image/png;base64,${huge}` },
    });
    const id = await mail(1, { direction: "outbound" });
    await prisma.mailboxEmail.updateMany({
      where: { mailboxId: sales, resendEmailId: id },
      data: { sentByUserId: ann },
    });
    const many = Array.from({ length: 60 }, () => huge);
    Object.assign(resend.emails.at(-1) ?? {}, {
      from: huge,
      subject: huge,
      text: huge,
      to: many,
      cc: many,
      reply_to: many,
    });
    await store(
      sales,
      Array.from({ length: 100 }, () => ({
        text: huge.slice(0, 2_000),
        authorUserId: ann,
      })),
    );
    const thread = await as(ann).thread();
    const name = huge.slice(0, 128);
    expect(thread.emails).toMatchObject([{ id, sentByName: name }]);
    expect(thread.notes).toHaveLength(100);
    expect(thread.notes[0].author).toEqual({ id: ann, name, image: null });
    expect(Buffer.byteLength(JSON.stringify(thread))).toBeLessThan(4_500_000);
  });
});

describe.skipIf(!enabled)("Mailbox alerts", () => {
  const ASSIGNED = "Notifications.Mailbox.assigned";
  const NOTE = "Notifications.Mailbox.noteAdded";
  const LABELS: Record<string, string> = {
    [ASSIGNED]: "assigned",
    [NOTE]: "note",
    "Notifications.Mailbox.newMail": "mail",
    "Notifications.Mailbox.assignedNewMail": "assigned mail",
  };
  /** Each alert as who, what and whether it is read, oldest first. */
  async function alerts(people: Record<string, string>) {
    expect(await drainWaitUntil()).toEqual([]);
    const rows = await prisma.notification.findMany({
      where: { userId: { in: Object.values(people) }, kind: "MAILBOX" },
      orderBy: { createdAt: "asc" },
    });
    const name = new Map(Object.entries(people).map(([k, id]) => [id, k]));
    return rows
      .map(
        (row) =>
          `${name.get(row.userId)} ${LABELS[row.messageKey]}${row.isRead ? " read" : ""}`,
      )
      .sort();
  }

  it("tells the new assignee and clears the old one's, never who did it", async () => {
    const f = await fixture();
    const ann = await f.person("Ann");
    const ben = await f.person("Ben");
    const people = { ann, ben };
    await f.mail(1);

    expect(await f.as(ann).assign(ann)).toBe(204);
    expect(await alerts(people)).toEqual([]);
    expect(await f.as(ann).assign(ben, ann)).toBe(204);
    // Repeating a change in place tells nobody again.
    expect(await f.as(ann).assign(ben, ann)).toBe(204);
    expect(await alerts(people)).toEqual(["ben assigned"]);
    expect(dispatchNotificationEmail).toHaveBeenCalledWith(
      expect.objectContaining({ userId: ben, messageKey: ASSIGNED }),
    );
    const row = await prisma.notification.findFirstOrThrow({
      where: { userId: ben },
    });
    expect(row).toMatchObject({
      messageKey: ASSIGNED,
      referenceId: `${f.sales}:one`,
      inApp: true,
    });
    expect(JSON.parse(row.metadata ?? "{}")).toMatchObject({
      workspaceId: row.workspaceId,
    });
    // No subject, sender or address: the row also goes out as push and email.
    expect(JSON.parse(row.messageParams)).toEqual({
      actorName: "Ann",
      mailboxName: "sales",
    });

    expect(await f.as(ben).assign(ann, ben)).toBe(204);
    expect(await alerts(people)).toEqual(["ann assigned", "ben assigned read"]);
  });

  it("tells the assignee and earlier authors of a note, once, and nobody of its text", async () => {
    const f = await fixture();
    const ann = await f.person("Ann");
    const ben = await f.person("Ben");
    const cem = await f.person("Cem");
    const dora = await f.person("Dora");
    const people = { ann, ben, cem, dora };
    await f.mail(1);
    expect((await f.as(ann).note("first")).status).toBe(201);
    expect(await alerts(people)).toEqual([]);
    expect(await f.as(cem).assign(cem)).toBe(204);
    const id = randomUUID();
    expect((await f.as(ben).note("canary", id)).status).toBe(201);
    expect((await f.as(ben).note("canary", id)).status).toBe(201);
    expect(await alerts(people)).toEqual(["ann note", "cem note"]);
    const rows = await prisma.notification.findMany({
      where: { kind: "MAILBOX", messageKey: NOTE, eventId: id },
    });
    expect(rows).toHaveLength(2);
    // Only an assignment also goes out by email.
    expect(
      vi
        .mocked(dispatchNotificationEmail)
        .mock.calls.filter(([{ userId }]) =>
          Object.values(people).includes(userId),
        ),
    ).toEqual([]);
    expect(JSON.stringify(rows)).not.toContain("canary");
  });

  it("clears one person's when they open the thread and everyone's when it is done", async () => {
    const f = await fixture();
    const ann = await f.person("Ann");
    const ben = await f.person("Ben");
    const cem = await f.person("Cem");
    const people = { ann, ben, cem };
    await f.mail(1);
    expect(await f.as(ben).open()).toBe(204);
    expect(await f.as(ben).thread()).toMatchObject({ unreadThrough: null });
    await f.as(ann).note("first");
    await f.as(cem).assign(ben);
    await f.as(cem).note("second");
    expect(await alerts(people)).toEqual([
      "ann note",
      "ben assigned",
      "ben note",
    ]);
    // The mail is read already, so only the alerts give Web something to read.
    expect(await f.as(ben).thread()).toMatchObject({
      unreadThrough: at(1).toISOString(),
    });
    expect(await f.as(ben).open()).toBe(204);
    expect(await f.as(ben).thread()).toMatchObject({ unreadThrough: null });
    expect(await alerts(people)).toEqual([
      "ann note",
      "ben assigned read",
      "ben note read",
    ]);
    await f.as(cem).done();
    expect(await alerts(people)).toEqual([
      "ann note read",
      "ben assigned read",
      "ben note read",
    ]);

    await f.as(cem).note("third");
    expect(await alerts(people)).toContain("ben note");
    const { resendInboxId } = await prisma.mailbox.findUniqueOrThrow({
      where: { id: f.sales },
    });
    await followMailboxThreadFolder({
      inboxId: resendInboxId ?? "",
      threadId: "one",
      folder: "spam",
      createdAt: new Date(),
    });
    expect(
      (await alerts(people)).filter((alert) => !alert.endsWith(" read")),
    ).toEqual([]);
  });

  it("goes with the access to the Mailbox, and stays for who still reads it", async () => {
    const f = await fixture();
    const ann = await f.person("Ann");
    const ben = await f.person("Ben");
    const people = { ann, ben };
    await f.mail(1);
    await f.as(ben).note("first");
    await f.as(ann).note("second");
    await f.as(ann).assign(ben);
    expect(await alerts(people)).toEqual(["ben assigned", "ben note"]);
    const admin = await f.manager();
    await admin.set(ben, "read");
    expect(await alerts(people)).toEqual(["ben assigned", "ben note"]);
    await admin.remove(ben);
    expect(await alerts(people)).toEqual([]);
  });

  it("goes when the Mailbox stops being shared with everyone", async () => {
    const f = await fixture();
    const ann = await f.person("Ann");
    const ben = await f.person("Ben", null);
    const admin = await f.manager();
    await admin.share(true);
    await f.mail(1);
    await f.as(ann).assign(ben);
    expect(await alerts({ ben })).toEqual(["ben assigned"]);
    await admin.share(false);
    expect(await alerts({ ben })).toEqual([]);
  });

  it.each(ending)(
    "tells nobody who %s while the alert is written",
    async (_case, end) => {
      const f = await fixture();
      const ann = await f.person("Ann");
      const ben = await f.person("Ben");
      await f.mail(1);
      await f.as(ann).assign(ben);
      await alerts({ ben });
      const { assignedAt } = await prisma.mailboxThread.findFirstOrThrow({
        where: { mailboxId: f.sales, assigneeUserId: ben },
      });
      if (!assignedAt) throw new Error("It is assigned");
      await prisma.notification.deleteMany({ where: { userId: ben } });
      const caller = {
        userId: ann,
        workspaceId: (
          await prisma.workspace.findFirstOrThrow({
            where: { organizationId: f.organization.id },
          })
        ).id,
        organizationId: f.organization.id,
        canManage: false,
        mailboxes: [{ id: f.sales, displayName: "sales" }],
      } as unknown as MailboxCaller;
      await during(end(f, ben), () =>
        notifyMailboxAssigned(
          caller,
          { mailboxId: f.sales, threadId: "one" },
          { userId: ben, assignedAt },
        ),
      );
      expect(await alerts({ ben })).toEqual([]);
    },
  );

  /** An email arrives, and Core alerts about it as its webhook does. */
  async function arrive(
    f: Fixture,
    hours: number,
    row: Parameters<Fixture["mail"]>[1] = {},
  ) {
    const id = await f.mail(hours, row);
    await notifyMailboxNewMail({ mailboxId: f.sales, threadId: "one" }, id);
    return id;
  }

  it("tells who switched new mail on, once per thread until they read it", async () => {
    const f = await fixture();
    const ann = await f.person("Ann");
    const ben = await f.person("Ben", "read");
    const cem = await f.person("Cem", null);
    const people = { ann, ben, cem };
    expect(await f.as(ben).alerting()).toBe(false);
    await arrive(f, 1);
    expect(await alerts(people)).toEqual([]);

    expect(await f.as(ben).alertMe(true)).toBe(204);
    expect(await f.as(ben).alertMe(true)).toBe(204);
    expect(await f.as(cem).alertMe(true)).toBe(404);
    expect(await f.as(ben).alerting()).toBe(true);
    expect(await f.as(ann).alerting()).toBe(false);
    expect(await f.as(ben, f.press).alerting()).toBe(false);
    const id = await arrive(f, 2);
    expect(await alerts(people)).toEqual(["ben mail"]);
    const row = await prisma.notification.findFirstOrThrow({
      where: { userId: ben },
    });
    expect(row).toMatchObject({
      referenceId: `${f.sales}:one`,
      eventId: id,
      inApp: true,
    });
    // No subject, sender or address: the row also goes out as push.
    expect(JSON.parse(row.messageParams)).toEqual({ mailboxName: "sales" });
    expect(
      vi
        .mocked(dispatchNotificationEmail)
        .mock.calls.filter(([{ userId }]) => userId === ben),
    ).toEqual([]);

    await arrive(f, 3);
    expect(await alerts(people)).toEqual(["ben mail"]);
    expect(await f.as(ben).open()).toBe(204);
    // Resend delivers an event again: they read this email already.
    await notifyMailboxNewMail({ mailboxId: f.sales, threadId: "one" }, id);
    expect(await alerts(people)).toEqual(["ben mail read"]);
    await prisma.mailboxThreadReadState.updateMany({
      where: { userId: ben },
      data: { lastReadAt: at(3) },
    });
    await arrive(f, 4);
    expect(await alerts(people)).toEqual(["ben mail", "ben mail read"]);

    expect(await f.as(ben).alertMe(false)).toBe(204);
    expect(await f.as(ben).alerting()).toBe(false);
    await prisma.notification.deleteMany({ where: { userId: ben } });
    await arrive(f, 5);
    expect(await alerts(people)).toEqual([]);
  });

  it("tells only the assignee of an assigned thread, switched on or not", async () => {
    const f = await fixture();
    const ann = await f.person("Ann");
    const ben = await f.person("Ben");
    await f.as(ben).alertMe(true);
    await f.mail(1);
    await f.as(ann).assign(ann);
    await arrive(f, 2);
    expect(await alerts({ ann, ben })).toEqual(["ann assigned mail"]);
    await f.as(ann).done();
    expect(await alerts({ ann, ben })).toEqual(["ann assigned mail read"]);
  });

  it("says nothing about automatic mail, our own, or a thread in spam or trash", async () => {
    const f = await fixture();
    const ben = await f.person("Ben");
    await f.as(ben).alertMe(true);
    await arrive(f, 1, { guard: "auto_reply" });
    await arrive(f, 2, { direction: "outbound" });
    const { resendInboxId } = await prisma.mailbox.findUniqueOrThrow({
      where: { id: f.sales },
    });
    for (const [index, folder] of (["spam", "trash"] as const).entries()) {
      await followMailboxThreadFolder({
        inboxId: resendInboxId ?? "",
        threadId: "one",
        folder,
        createdAt: new Date(Date.now() + index),
      });
      await arrive(f, 3 + index);
    }
    expect(await alerts({ ben })).toEqual([]);
  });

  it("tells once about two emails at the same time", async () => {
    const f = await fixture();
    const ben = await f.person("Ben");
    await f.as(ben).alertMe(true);
    const ids = [await f.mail(1), await f.mail(2)];
    await Promise.all(
      ids.map((id) =>
        notifyMailboxNewMail({ mailboxId: f.sales, threadId: "one" }, id),
      ),
    );
    expect(await alerts({ ben })).toEqual(["ben mail"]);
  });

  it("tells nobody who is losing the Mailbox, and starts silent for who is added again", async () => {
    const f = await fixture();
    const ben = await f.person("Ben");
    await f.as(ben).alertMe(true);
    const id = await f.mail(1);
    const [, end] = ending[0];
    await during(end(f, ben), () =>
      notifyMailboxNewMail({ mailboxId: f.sales, threadId: "one" }, id),
    );
    expect(await alerts({ ben })).toEqual([]);

    await f.addToRoster(ben);
    expect(await f.as(ben).alerting()).toBe(true);
    const admin = await f.manager();
    await arrive(f, 2);
    expect(await alerts({ ben })).toEqual(["ben mail"]);
    await admin.remove(ben);
    expect(await alerts({ ben })).toEqual([]);
    await admin.set(ben, "read");
    expect(await f.as(ben).alerting()).toBe(false);
  });

  it("tells nobody who switches it off, or once someone takes the thread, at the same time", async () => {
    const f = await fixture();
    const ann = await f.person("Ann");
    const ben = await f.person("Ben");
    await f.as(ben).alertMe(true);
    const id = await f.mail(1);
    const tell = () =>
      notifyMailboxNewMail({ mailboxId: f.sales, threadId: "one" }, id);
    const lock = (tx: Parameters<Parameters<typeof during>[0]>[0]) =>
      tx.$executeRaw`SELECT 1 FROM shared."mailbox" WHERE "id" = ${f.sales}::uuid FOR NO KEY UPDATE`;
    await during(async (tx) => {
      await lock(tx);
      await tx.mailboxThread.create({
        data: {
          mailboxId: f.sales,
          resendThreadId: "one",
          assigneeUserId: ann,
          assignedAt: new Date(),
        },
      });
    }, tell);
    expect(await alerts({ ann, ben })).toEqual([]);
    await prisma.mailboxThread.deleteMany({ where: { mailboxId: f.sales } });
    await during(async (tx) => {
      await lock(tx);
      await tx.mailboxNewMailSubscription.deleteMany({
        where: { mailboxId: f.sales },
      });
    }, tell);
    expect(await alerts({ ben })).toEqual([]);
  });
});
