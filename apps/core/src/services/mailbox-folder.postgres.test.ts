/**
 * The folder of a Mailbox thread: moves through the routes, Resend's events and what counts as
 * unread, on a real PostgreSQL with a fake Resend that keeps one folder per thread.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core test src/services/mailbox-folder.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { MailboxThreadFolder } from "@/lib/mailbox/config";
import mailboxRoutes from "@/routes/v1/mailboxes/index";
import {
  fillMailboxThreadFolders,
  followMailboxThreadFolder,
  settleReceivedThread,
} from "@/services/mailbox-folder.service";
import { dispatchMailboxInboundEmail } from "@/services/mailbox-inbound.service";
import { expectCoreLog } from "@/test/core-log";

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
const compose = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      MAILBOX_DOMAIN: "cmo.test",
      MAILBOX_COMPOSE_ENABLED: compose.enabled,
    }),
  };
});
// Over a cap an email is recorded without a claim or reading it from Resend;
// under it, so is one over a sender limit, but with a claim.
const limits = vi.hoisted(() => ({ cap: "mailbox" as "mailbox" | null }));
vi.mock("@/lib/mailbox/limits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mailbox/limits")>()),
  mailboxInboundCap: async () => limits.cap,
  mailboxSenderLimit: async () => ({ over: "sender", validSender: true }),
}));
const claims = vi.hoisted(() => new Map<string, "running" | "done">());
vi.mock("@/lib/cuso-email/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/cuso-email/redis")>()),
  claimDelivery: async (id: string) => {
    const held = claims.get(id);
    if (!held) claims.set(id, "running");
    return held ?? "claimed";
  },
  finishDelivery: async (id: string) => void claims.set(id, "done"),
  releaseDelivery: async (id: string) => void claims.delete(id),
}));
const slot = vi.hoisted(() => ({ take: async () => true }));
vi.mock("@/lib/mailbox/resend-window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mailbox/resend-window")>()),
  takeMailboxResendSlot: () => slot.take(),
}));

type Folder = "inbox" | "sent" | MailboxThreadFolder;
/** The folder of every thread in Resend, by inbox and thread. */
const resend = vi.hoisted(() => ({
  folders: new Map<string, Map<string, string>>(),
  sentOnly: new Set<string>(),
  moves: 0,
  /** Throws instead of reading or moving. */
  fail: null as number | null,
  /** Throws instead of reading one thread's folder. */
  failRead: null as number | null,
  /** Runs while Resend handles a move, before it is made. */
  during: async () => {},
}));
vi.mock("resend", async (importOriginal) => ({
  ...(await importOriginal<typeof import("resend")>()),
  ...(await import("@/test-fixtures/mailbox-resend")).fakeResendSdk({
    listInboxThreads: async (input: {
      inboxId: string;
      folders: string[];
    }) => ({
      has_more: false,
      data: [...(resend.folders.get(input.inboxId) ?? [])]
        .filter(([, folder]) => input.folders.includes(folder))
        .map(([id, folder]) => ({
          id,
          folder,
          subject: id,
          from: "ann@customer.test",
          to: [],
          received_at: new Date().toISOString(),
          email_count: 1,
        })),
    }),
    listInboxThreadMessages: async (input: { threadId: string }) => ({
      has_more: false,
      data: [
        {
          id: `mail-${input.threadId}`,
          direction: resend.sentOnly.has(input.threadId)
            ? "outbound"
            : "inbound",
          from: "ann@customer.test",
          to: [],
          cc: [],
          reply_to: [],
          subject: "Hi",
          text: "Hi",
          html: null,
          received_at: new Date(Date.now() - HOUR_MS).toISOString(),
        },
      ],
    }),
    getInboxThreadMessage: async (input: { emailId: string }) => ({
      id: input.emailId,
      html: "<p>Hi</p>",
    }),
    getInboxThread: async (input: { inboxId: string; threadId: string }) => {
      const folder = resend.folders.get(input.inboxId)?.get(input.threadId);
      const statusCode = folder ? (resend.failRead ?? resend.fail) : 404;
      if (statusCode) throw Object.assign(new Error("No"), { statusCode });
      return { id: input.threadId, folder };
    },
    moveInboxThread: async (input: {
      inboxId: string;
      threadId: string;
      folder: string;
    }) => {
      resend.moves += 1;
      const threads = resend.folders.get(input.inboxId);
      const statusCode = threads?.has(input.threadId) ? resend.fail : 404;
      if (statusCode) throw Object.assign(new Error("No"), { statusCode });
      const { during } = resend;
      resend.during = async () => {};
      await during();
      const back = resend.sentOnly.has(input.threadId) ? "sent" : "inbox";
      threads?.set(
        input.threadId,
        input.folder === "inbox" ? back : input.folder,
      );
      return { id: input.threadId };
    },
  }),
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const OVER_CAP = "A Mailbox email was over its cap";
const HOUR_MS = 3_600_000;
/** The fake Resend answers within the millisecond a move was asked in. */
const nextMoment = () => new Promise((resolve) => setTimeout(resolve, 5));
const ago = (hours: number) => new Date(Date.now() - hours * HOUR_MS);

/** A Mailbox live for 100 hours with one unread thread, `one`, received 10 hours ago. */
async function fixture() {
  const suffix = randomUUID();
  const inboxId = `inbox-${suffix}`;
  const organization = await prisma.organization.create({
    data: { name: "Mailbox org", slug: `folder-${suffix}` },
  });
  const workspace = await prisma.workspace.create({
    data: { organizationId: organization.id },
  });
  const userIds: string[] = [];
  const threads = new Map<string, Folder>([["one", "inbox"]]);
  resend.folders.set(inboxId, threads);
  resend.moves = 0;
  onTestFinished(async () => {
    resend.folders.clear();
    resend.sentOnly.clear();
    resend.fail = null;
    resend.failRead = null;
    resend.during = async () => {};
    limits.cap = "mailbox";
    compose.enabled = true;
    claims.clear();
    slot.take = async () => true;
    await prisma.mailbox.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
    await prisma.organization.deleteMany({ where: { id: organization.id } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  });
  const { id: mailboxId } = await prisma.mailbox.create({
    data: {
      workspaceId: workspace.id,
      address: `sales-${suffix}@cmo.test`,
      displayName: "Sales",
      resendInboxId: inboxId,
      state: "ACTIVE",
      createdAt: ago(100),
      unreadSince: ago(100),
    },
  });

  async function person(access: "read" | "reply" | null) {
    const { id } = await prisma.user.create({
      data: {
        name: "Ann",
        email: `folder-${randomUUID()}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        members: {
          create: {
            organizationId: organization.id,
            role: "member",
            createdAt: ago(100),
          },
        },
      },
    });
    userIds.push(id);
    if (access)
      await prisma.mailboxMember.create({
        data: { mailboxId, userId: id, access, createdAt: ago(100) },
      });
    const app = new OpenAPIHonoWithAuth();
    app.use("*", async (c, next) => {
      c.set("requestId", "req_folder");
      c.set("isAuthenticated", true);
      c.set("authContext", {
        actor: "user",
        userId: id,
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
    const data = async (path: string) => {
      const response = await app.request(path);
      expect(response.status).toBe(200);
      return (await response.json()).data;
    };
    const change = (body: unknown, threadId = "one") =>
      app.request(`/${mailboxId}/threads/${threadId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const patch = async (body: unknown, threadId?: string) =>
      (await change(body, threadId)).status;
    return {
      id,
      patch,
      move: (folder: string, threadId?: string) => patch({ folder }, threadId),
      /** Moves the thread and returns where the answer says it was. */
      moveFrom: async (folder: string) => {
        const response = await change({ folder });
        expect(response.status).toBe(200);
        return (await response.json()).data.from;
      },
      thread: () => data(`/${mailboxId}/threads/one`),
      /** The answers for the thread and for its email's HTML. */
      opens: async (threadId: string) => {
        const path = `/${mailboxId}/threads/${threadId}`;
        const [thread, html] = await Promise.all([
          app.request(path),
          app.request(`${path}/emails/mail-${threadId}/html`),
        ]);
        return [thread.status, html.status];
      },
      list: async (query = ""): Promise<string[]> =>
        (await data(`/${mailboxId}/threads${query}`)).threads.map(
          (thread: { id: string }) => thread.id,
        ),
      unread: async () =>
        (await data("/")).mailboxes[0].unreadThreadCount as number,
      markUnread: () =>
        app.request(`/${mailboxId}/threads/one/unread`, { method: "POST" }),
    };
  }

  const record = (mail: string, direction = "inbound", threadId = mail) =>
    prisma.mailboxEmail.create({
      data: {
        mailboxId,
        resendEmailId: `mail-${mail}`,
        resendThreadId: threadId,
        direction,
        senderCheck: "verified",
        receivedAt: ago(10),
      },
    });
  await record("one");

  return {
    mailboxId,
    inboxId,
    threads,
    person,
    record,
    /** Resend's event for a received email. */
    receive: (
      hoursAgo: number,
      folder: Folder | null,
      id = randomUUID(),
      threadId = "one",
    ) =>
      dispatchMailboxInboundEmail({
        inboxId,
        threadId,
        emailId: id,
        from: "ann@customer.test",
        folder,
        svixId: id,
        createdAt: ago(hoursAgo),
      }),
    /** Resend's event for a move. */
    moved: (folder: Folder, hoursAgo: number, inbox = inboxId) =>
      followMailboxThreadFolder({
        inboxId: inbox,
        threadId: "one",
        folder,
        createdAt: ago(hoursAgo),
      }),
    kept: async () =>
      (
        await prisma.mailboxThread.findFirst({
          where: { mailboxId, resendThreadId: "one" },
        })
      )?.folder ?? null,
  };
}

const FOLDERS = ["archive", "spam", "trash"] as const;

describe.skipIf(!enabled)("Mailbox thread folders", () => {
  it.each(FOLDERS)(
    "moves a thread to %s and back, for everyone",
    async (folder) => {
      const f = await fixture();
      const [ann, reader] = [await f.person("reply"), await f.person("read")];
      expect(await reader.unread()).toBe(1);

      expect(await ann.move(folder)).toBe(200);
      expect(f.threads.get("one")).toBe(folder);
      expect(await reader.unread()).toBe(0);
      expect(await reader.list()).toEqual([]);
      expect(await reader.list("?view=open")).toEqual([]);
      expect(await reader.list(`?folder=${folder}`)).toEqual(["one"]);
      const thread = await reader.thread();
      expect(thread).toMatchObject({ folder, canMarkUnread: false });
      expect(thread.emails[0].unread).toBe(false);
      // It would only count again once the thread is back.
      await reader.markUnread();
      expect(await reader.unread()).toBe(0);

      // Repeating it changes nothing.
      expect(await ann.move(folder)).toBe(200);
      expect(await ann.move("inbox")).toBe(200);
      expect(await reader.unread()).toBe(1);
      expect(await reader.list("?view=open")).toEqual(["one"]);
      expect(await reader.thread()).toMatchObject({
        folder: null,
        canMarkUnread: true,
      });
    },
  );

  it("shows a thread and undoes its move by Resend's folder while the event is still to come", async () => {
    const f = await fixture();
    const ann = await f.person("reply");
    for (const folder of ["spam", "trash"] as const) {
      f.threads.set("one", folder);
      expect(await f.kept()).toBeNull();
      expect(await ann.list(`?folder=${folder}`)).toEqual(["one"]);
      expect(await ann.thread()).toMatchObject({
        folder,
        canMarkUnread: false,
      });
    }
    expect(await ann.moveFrom("archive")).toBe("trash");
    // Back in the inbox, which Core has not heard of either.
    f.threads.set("one", "inbox");
    expect(await f.kept()).toBe("archive");
    expect(await ann.thread()).toMatchObject({ folder: null });
    expect(await ann.moveFrom("spam")).toBe("inbox");
    f.threads.set("one", "sent");
    expect(await ann.moveFrom("archive")).toBe("inbox");
  });

  it("goes by Core's folder when Resend does not say", async () => {
    const f = await fixture();
    const ann = await f.person("reply");
    await ann.move("spam");
    await ann.thread();
    resend.failRead = 500;
    expect(await ann.thread()).toMatchObject({ folder: "spam" });
    expect(await ann.moveFrom("archive")).toBeNull();
    expect(f.threads.get("one")).toBe("archive");
  });

  it("keeps assigned and done work of the archive in Mine and Done", async () => {
    const f = await fixture();
    const ann = await f.person("reply");
    await ann.patch({ assigneeUserId: ann.id, expectedAssigneeUserId: null });
    await ann.move("archive");
    expect(await ann.list("?view=mine")).toEqual(["one"]);
    const { doneThrough } = await ann.thread();
    expect(await ann.patch({ doneThrough })).toBe(204);
    expect(await ann.list("?view=done")).toEqual(["one"]);
    await ann.move("trash");
    expect(await ann.list("?view=mine")).toEqual([]);
    expect(await ann.list("?view=done")).toEqual([]);
  });

  it("opens a thread with sent mail only for nobody who may not list it", async () => {
    const f = await fixture();
    const [ann, reader] = [await f.person("reply"), await f.person("read")];
    f.threads.set("offer", "sent");
    resend.sentOnly.add("offer");
    await f.record("offer", "outbound");
    // From before the Mailbox was connected: Core has no record of its mail.
    f.threads.set("old", "archive");
    for (const folder of ["sent", ...FOLDERS] as const) {
      f.threads.set("offer", folder);
      expect(await reader.opens("offer")).toEqual([404, 404]);
      expect(await ann.opens("offer")).toEqual([200, 200]);
    }
    for (const person of [reader, ann])
      for (const thread of ["one", "old"])
        expect(await person.opens(thread)).toEqual([200, 200]);
    compose.enabled = false;
    expect(await ann.opens("offer")).toEqual([404, 404]);
    // Received mail opens it to everyone.
    await f.record("offer-answer", "inbound", "offer");
    expect(await reader.opens("offer")).toEqual([200, 200]);
  });

  it("does not open it to someone who may only read by the time Resend answers", async () => {
    const f = await fixture();
    const ann = await f.person("reply");
    f.threads.set("offer", "archive");
    resend.sentOnly.add("offer");
    // Both requests must be let in as a replier before the level drops: one that
    // arrives after is a reader's, and gets 404.
    const bothAtResend = Promise.withResolvers<void>();
    let calls = 0;
    slot.take = async () => {
      if (++calls === 2) {
        await prisma.mailboxMember.updateMany({
          where: { userId: ann.id },
          data: { access: "read" },
        });
        bothAtResend.resolve();
      }
      await bothAtResend.promise;
      return true;
    };
    expect(await ann.opens("offer")).toEqual([403, 403]);
  });

  it("shows archived work with sent mail only in Mine while new emails are on", async () => {
    const f = await fixture();
    const ann = await f.person("reply");
    f.threads.set("offer", "archive");
    resend.sentOnly.add("offer");
    await f.record("offer", "outbound");
    // The inbox holds received mail only, also when Core has no record of it.
    f.threads.set("old", "inbox");
    for (const threadId of ["one", "offer", "old"])
      expect(
        await ann.patch(
          { assigneeUserId: ann.id, expectedAssigneeUserId: null },
          threadId,
        ),
      ).toBe(204);
    await ann.move("archive");
    expect((await ann.list("?view=mine")).toSorted()).toEqual([
      "offer",
      "old",
      "one",
    ]);
    compose.enabled = false;
    expect((await ann.list("?view=mine")).toSorted()).toEqual(["old", "one"]);
  });

  it("moves only for those who may reply, until the call to Resend", async () => {
    const f = await fixture();
    expect(await (await f.person("read")).move("trash")).toBe(403);
    expect(await (await f.person(null)).move("trash")).toBe(404);
    const ann = await f.person("reply");
    slot.take = async () => {
      await prisma.mailboxMember.deleteMany({ where: { userId: ann.id } });
      return true;
    };
    expect(await ann.move("trash")).toBe(404);
    expect(resend.moves).toBe(0);
    expect(await f.kept()).toBeNull();
  });

  it("leaves a thread alone when its move was refused before Resend was asked", async () => {
    const f = await fixture();
    const [ann, ben] = [await f.person("reply"), await f.person("reply")];
    // While Ann waits: new mail, then Ben trashes the thread, then Ann loses access.
    slot.take = async () => {
      slot.take = async () => true;
      await nextMoment();
      expect(await f.receive(0, "inbox")).toBe("recorded");
      expect(await ben.move("trash")).toBe(200);
      await prisma.mailboxMember.deleteMany({ where: { userId: ann.id } });
      return true;
    };
    expect(await ann.move("trash")).toBe(404);
    expect(resend.moves).toBe(1);
    expect(f.threads.get("one")).toBe("trash");
    expect(await f.kept()).toBe("trash");
    expectCoreLog("warn", OVER_CAP);
  });

  it("answers a move Resend did not make, and notes nothing", async () => {
    const f = await fixture();
    const ann = await f.person("reply");
    expect(await ann.move("trash", "no-such-thread")).toBe(404);
    expect(await ann.move("sent")).toBe(422);
    slot.take = async () => false;
    expect(await ann.move("trash")).toBe(429);
    slot.take = async () => true;
    expectCoreLog("warn", "Could not move a Mailbox thread");
    resend.fail = 500;
    expect(await ann.move("trash")).toBe(503);
    expect(
      await prisma.mailboxThread.count({ where: { mailboxId: f.mailboxId } }),
    ).toBe(0);
  });

  it("follows Resend's events in the order they happened, and repeats", async () => {
    const f = await fixture();
    const reader = await f.person("read");
    expect(await f.moved("trash", 3)).toBe("followed");
    expect(await f.moved("spam", 5)).toBe("followed");
    expect(await f.kept()).toBe("trash");
    await f.moved("trash", 3);
    expect(await reader.unread()).toBe(0);
    await f.moved("inbox", 2);
    expect(await f.kept()).toBeNull();
    expect(await reader.unread()).toBe(1);
    expect(await f.moved("trash", 1, "another-inbox")).toBe("not_mailbox");
  });

  it("ignores a late move to archive or trash from before the newest email", async () => {
    const f = await fixture();
    // The email that brought the thread back is 10 hours old.
    await f.moved("archive", 11);
    await f.moved("trash", 11);
    expect(await f.kept()).toBeNull();
    // Received mail never takes a thread out of spam.
    await f.moved("spam", 11);
    expect(await f.kept()).toBe("spam");
  });

  // An event can be older than the move Core knows of.
  it.each(["trash", null, "inbox"] as const)(
    "moves a trashed thread back for a new email (event says %s)",
    async (said) => {
      expectCoreLog("warn", OVER_CAP);
      const f = await fixture();
      const reader = await f.person("read");
      f.threads.set("one", "trash");
      await f.moved("trash", 5);
      expect(await f.receive(1, said)).toBe("recorded");
      expect(f.threads.get("one")).toBe("inbox");
      expect(await f.kept()).toBeNull();
      expect(await reader.unread()).toBe(1);
    },
  );

  it("asks for the event again when the trashed thread stayed there", async () => {
    expectCoreLog("warn", OVER_CAP, 2);
    const f = await fixture();
    f.threads.set("one", "trash");
    await f.moved("trash", 5);
    resend.fail = 500;
    const id = randomUUID();
    await expect(f.receive(1, "trash", id)).rejects.toThrow();
    expect(await f.kept()).toBe("trash");
    resend.fail = null;
    await f.receive(1, "trash", id);
    expect(f.threads.get("one")).toBe("inbox");
    expect(await f.kept()).toBeNull();
  });

  it.each(["trash", null] as const)(
    "brings mail back from a trash Core never heard of (event says %s)",
    async (said) => {
      expectCoreLog("warn", OVER_CAP);
      const f = await fixture();
      f.threads.set("one", "trash");
      await f.receive(1, said);
      expect(f.threads.get("one")).toBe("inbox");
    },
  );

  it("changes nothing when word of the move to the trash comes after the rescue", async () => {
    expectCoreLog("warn", OVER_CAP);
    const f = await fixture();
    f.threads.set("one", "trash");
    await f.receive(1, null);
    expect(f.threads.get("one")).toBe("inbox");
    await f.moved("trash", 2);
    expect(resend.moves).toBe(1);
    expect(await f.kept()).toBeNull();
  });

  it.each(["before", "after"] as const)(
    "brings back mail received during a person's move to the trash (its event comes %s the move is made)",
    async (when) => {
      expectCoreLog("warn", OVER_CAP);
      const f = await fixture();
      const ann = await f.person("reply");
      let receivedAt = 0;
      resend.during = async () => {
        await nextMoment();
        receivedAt = Date.now();
        if (when === "before") await f.receive(0, "inbox");
      };
      expect(await ann.move("trash")).toBe(200);
      if (when === "after") {
        expect(await f.kept()).toBe("trash");
        await f.receive((Date.now() - receivedAt) / HOUR_MS, "inbox");
      }
      expect(f.threads.get("one")).toBe("inbox");
      expect(await f.kept()).toBeNull();
      expect(await ann.unread()).toBe(1);
    },
  );

  it("brings back mail received during a move to the trash that Resend made but did not confirm", async () => {
    expectCoreLog("warn", OVER_CAP);
    expectCoreLog("warn", "Could not move a Mailbox thread");
    const f = await fixture();
    const ann = await f.person("reply");
    resend.during = async () => {
      await nextMoment();
      expect(await f.receive(0, "inbox")).toBe("recorded");
      f.threads.set("one", "trash");
      throw new Error("timeout");
    };
    expect(await ann.move("trash")).toBe(503);
    expect(f.threads.get("one")).toBe("inbox");
    expect(await f.kept()).toBeNull();
  });

  it("answers 503 when mail received during a move to the trash stayed there", async () => {
    expectCoreLog("warn", OVER_CAP);
    expectCoreLog("warn", "Could not move a Mailbox thread");
    const f = await fixture();
    const ann = await f.person("reply");
    resend.during = async () => {
      await nextMoment();
      await f.receive(0, "inbox");
      resend.fail = 500;
    };
    expect(await ann.move("trash")).toBe(503);
    resend.fail = null;
    await nextMoment();
    // Asked again, it is a new decision.
    expect(await ann.move("trash")).toBe(200);
    expect(f.threads.get("one")).toBe("trash");
    expect(await f.kept()).toBe("trash");
  });

  it.each(["trash", null] as const)(
    "brings back a thread Core does not know, over the cap (event says %s)",
    async (said) => {
      expectCoreLog("warn", OVER_CAP, 3);
      const f = await fixture();
      f.threads.set("new", "trash");
      f.threads.set("flood", "inbox");
      const id = randomUUID();
      resend.fail = 500;
      await expect(f.receive(1, said, id, "new")).rejects.toThrow();
      resend.fail = null;
      expect(await f.receive(1, said, id, "new")).toBe("capped");
      expect(f.threads.get("new")).toBe("inbox");
      await f.receive(1, "inbox", randomUUID(), "flood");
      expect(
        await prisma.mailboxThread.count({
          where: { mailboxId: f.mailboxId, resendThreadId: "flood" },
        }),
      ).toBe(0);
    },
  );

  it("records nothing of an unknown spam thread over the cap", async () => {
    expectCoreLog("warn", OVER_CAP, 2);
    const f = await fixture();
    f.threads.set("new", "spam");
    for (const _ of [1, 2])
      expect(await f.receive(1, null, randomUUID(), "new")).toBe("capped");
    const where = { mailboxId: f.mailboxId, resendThreadId: "new" };
    expect(await prisma.mailboxThread.count({ where })).toBe(0);
    expect(await prisma.mailboxEmail.count({ where })).toBe(0);
    expect(f.threads.get("new")).toBe("spam");
  });

  it("runs a claimed delivery again until its thread is back", async () => {
    limits.cap = null;
    const f = await fixture();
    const id = randomUUID();
    // Resend does not know the thread yet, then fails.
    f.threads.delete("one");
    await expect(f.receive(1, "trash", id)).rejects.toThrow();
    f.threads.set("one", "trash");
    resend.fail = 500;
    await expect(f.receive(1, "trash", id)).rejects.toThrow();
    resend.fail = null;
    let overlapping: string | undefined;
    resend.during = async () => {
      overlapping = await f.receive(1, "trash", id);
    };
    expect(await f.receive(1, "trash", id)).toBe("recorded");
    expect(overlapping).toBe("running");
    expect(f.threads.get("one")).toBe("inbox");
    expect(await f.receive(1, "trash", id)).toBe("duplicate");
  });

  it.each([
    ["spam, as Core heard", true],
    ["spam, before Core heard", false],
  ])(
    "leaves a thread moved to %s while the rescue waits for Resend",
    async (_case, heard) => {
      expectCoreLog("warn", OVER_CAP);
      const f = await fixture();
      f.threads.set("one", "trash");
      await f.moved("trash", 5);
      slot.take = async () => {
        f.threads.set("one", "spam");
        if (heard) await f.moved("spam", 0);
        return true;
      };
      await f.receive(1, "trash");
      expect(resend.moves).toBe(0);
      expect(f.threads.get("one")).toBe("spam");
      expect(await f.kept()).toBe("spam");
    },
  );

  it("brings back a thread put in the trash anew while the rescue waits for Resend", async () => {
    expectCoreLog("warn", OVER_CAP);
    const f = await fixture();
    f.threads.set("one", "trash");
    await f.moved("trash", 5);
    slot.take = async () => {
      f.threads.set("one", "trash");
      await f.moved("trash", 0);
      return true;
    };
    await f.receive(1, "trash");
    expect(f.threads.get("one")).toBe("inbox");
    // Resend's own event for the rescue is the newest word.
    await f.moved("inbox", 0);
    expect(await f.kept()).toBeNull();
  });

  it("moves nothing in an inbox the Mailbox no longer has", async () => {
    const f = await fixture();
    f.threads.set("one", "trash");
    await f.moved("trash", 5);
    const mail = {
      threadId: "one",
      folder: "trash",
      createdAt: ago(1),
    } as const;
    const inbox = { id: f.mailboxId, resendInboxId: f.inboxId };
    // A disconnect does not wait for a move under way: no lock is held.
    resend.during = async () => {
      await prisma.mailbox.update({
        where: { id: f.mailboxId },
        data: { resendInboxId: null },
      });
    };
    await settleReceivedThread(inbox, mail);
    expect(resend.moves).toBe(1);
    // Nor is anything noted for an inbox that is gone.
    expect(await f.kept()).toBe("trash");
    f.threads.set("one", "trash");
    await expect(settleReceivedThread(inbox, mail)).rejects.toThrow();
    expect(resend.moves).toBe(1);
  });

  it("notes nothing when the Mailbox loses its inbox meanwhile", async () => {
    const f = await fixture();
    let noted: Promise<unknown> | undefined;
    await prisma.$transaction(async (tx) => {
      await tx.mailbox.update({
        where: { id: f.mailboxId },
        data: { resendInboxId: null },
      });
      noted = f.moved("trash", 1);
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    await noted;
    expect(await f.kept()).toBeNull();
  });

  it("follows an archived thread that Resend brought back with the email", async () => {
    expectCoreLog("warn", OVER_CAP);
    const f = await fixture();
    const reader = await f.person("read");
    await f.moved("archive", 5);
    expect(await reader.unread()).toBe(0);
    await f.receive(1, "inbox");
    expect(await reader.unread()).toBe(1);
    expect(resend.moves).toBe(0);
  });

  it.each(["spam", null] as const)(
    "leaves a spam thread there with a new email (event says %s)",
    async (said) => {
      expectCoreLog("warn", OVER_CAP);
      const f = await fixture();
      const reader = await f.person("read");
      f.threads.set("one", "spam");
      await f.moved("spam", 5);
      await f.receive(1, said);
      expect(await f.kept()).toBe("spam");
      expect(await reader.unread()).toBe(0);
      expect(resend.moves).toBe(0);
    },
  );

  it("brings back a thread moved after an email whose event comes late", async () => {
    expectCoreLog("warn", OVER_CAP);
    const f = await fixture();
    f.threads.set("one", "trash");
    await f.moved("trash", 1);
    await f.receive(2, "trash");
    expect(f.threads.get("one")).toBe("inbox");
    expect(await f.kept()).toBeNull();
  });

  it("shows readers no thread with sent mail only, in no folder", async () => {
    const f = await fixture();
    const [ann, reader] = [await f.person("reply"), await f.person("read")];
    f.threads.set("offer", "sent");
    resend.sentOnly.add("offer");
    await f.record("offer", "outbound");
    await ann.move("archive");
    for (const folder of FOLDERS) {
      expect(await ann.move(folder, "offer")).toBe(200);
      expect(await ann.list(`?folder=${folder}`)).toContain("offer");
      expect(await reader.list(`?folder=${folder}`)).not.toContain("offer");
      expect(await reader.list()).not.toContain("offer");
    }
    await ann.move("inbox", "offer");
    expect(await ann.list("?folder=sent")).toEqual(["offer"]);
  });

  it("notes the folders from before Core followed them, once told to", async () => {
    const f = await fixture();
    const reader = await f.person("read");
    f.threads.set("one", "archive");
    f.threads.set("two", "inbox");
    await fillMailboxThreadFolders({ dryRun: true });
    expect(await f.kept()).toBeNull();
    await fillMailboxThreadFolders({ dryRun: false });
    await fillMailboxThreadFolders({ dryRun: false });
    expect(await f.kept()).toBe("archive");
    expect(await reader.unread()).toBe(0);
    expect(resend.moves).toBe(0);
  });
});
