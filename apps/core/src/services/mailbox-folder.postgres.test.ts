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
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      MAILBOX_DOMAIN: "cmo.test",
      MAILBOX_COMPOSE_ENABLED: true,
    }),
  };
});
// Over a cap an email is recorded without reading it from Resend.
vi.mock("@/lib/mailbox/limits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mailbox/limits")>()),
  mailboxInboundCap: async () => "mailbox",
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
  /** Throws instead of moving. */
  fail: null as number | null,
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
          direction: "inbound",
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
    moveInboxThread: async (input: {
      inboxId: string;
      threadId: string;
      folder: string;
    }) => {
      resend.moves += 1;
      const threads = resend.folders.get(input.inboxId);
      const statusCode = threads?.has(input.threadId) ? resend.fail : 404;
      if (statusCode) throw Object.assign(new Error("No"), { statusCode });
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
    const patch = async (body: unknown, threadId = "one") =>
      (
        await app.request(`/${mailboxId}/threads/${threadId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        })
      ).status;
    return {
      id,
      patch,
      move: (folder: string, threadId?: string) => patch({ folder }, threadId),
      thread: () => data(`/${mailboxId}/threads/one`),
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

  const record = (threadId: string, direction = "inbound") =>
    prisma.mailboxEmail.create({
      data: {
        mailboxId,
        resendEmailId: `mail-${threadId}`,
        resendThreadId: threadId,
        direction,
        senderCheck: "verified",
        receivedAt: ago(10),
      },
    });
  await record("one");

  return {
    mailboxId,
    threads,
    person,
    record,
    /** Resend's event for a received email. */
    receive: (hoursAgo: number, folder: Folder | null, id = randomUUID()) =>
      dispatchMailboxInboundEmail({
        inboxId,
        threadId: "one",
        emailId: id,
        from: null,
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

      expect(await ann.move(folder)).toBe(204);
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
      expect(await ann.move(folder)).toBe(204);
      expect(await ann.move("inbox")).toBe(204);
      expect(await reader.unread()).toBe(1);
      expect(await reader.list("?view=open")).toEqual(["one"]);
      expect(await reader.thread()).toMatchObject({
        folder: null,
        canMarkUnread: true,
      });
    },
  );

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

  it.each(["trash", null] as const)(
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
      await f.moved("spam", 5);
      await f.receive(1, said);
      expect(await f.kept()).toBe("spam");
      expect(await reader.unread()).toBe(0);
      expect(resend.moves).toBe(0);
    },
  );

  it("keeps a move made after an email whose event comes late", async () => {
    expectCoreLog("warn", OVER_CAP);
    const f = await fixture();
    f.threads.set("one", "trash");
    await f.moved("trash", 1);
    await f.receive(2, "trash");
    expect(await f.kept()).toBe("trash");
    expect(resend.moves).toBe(0);
  });

  it("shows readers no thread with sent mail only, in no folder", async () => {
    const f = await fixture();
    const [ann, reader] = [await f.person("reply"), await f.person("read")];
    f.threads.set("offer", "sent");
    resend.sentOnly.add("offer");
    await f.record("offer", "outbound");
    await ann.move("archive");
    for (const folder of FOLDERS) {
      expect(await ann.move(folder, "offer")).toBe(204);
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
