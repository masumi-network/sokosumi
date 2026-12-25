import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import prisma from "@/lib/db/prisma";
import { resolveMailboxCaller } from "@/lib/mailbox/access";
import type { MailboxFile } from "@/lib/mailbox/attachments";
import type { AuthenticationContext } from "@/middleware/auth";
import { expectCoreLog } from "@/test/core-log";
import { sendNewMailboxEmail } from "./mailbox-compose.service";
import { recordMailboxDraftEvent } from "./mailbox-draft-sync.service";
import { listMailboxDrafts } from "./mailbox-read.service";
import { sendMailboxReply } from "./mailbox-reply.service";
import {
  discardMailboxDraft,
  openMailboxDraft,
  type SaveMailboxDraftInput,
  saveMailboxDraft,
  takeOverMailboxDraft,
} from "./mailbox-saved-draft.service";

const ANN = vi.hoisted(() => "ann@customer.test");

/** Resend's drafts as its API was seen to keep them: one reply draft per email. */
const resend = vi.hoisted(() => {
  interface Draft {
    id: string;
    thread_id?: string | null;
    reply_to_email_id?: string | null;
    to: string[];
    cc: string[];
    bcc: string[];
    subject: string | null;
    text: string | null;
    html: string | null;
    attachments: { filename: string; size: number }[];
    created_at: string;
    updated_at: string;
    email_id: string | null;
  }
  const drafts = new Map<string, Draft>();
  const keys = new Map<string, { id: string; body: string }>();
  const count = { made: 0 };
  const failure = (statusCode: number | null, name = "application_error") =>
    Object.assign(new Error("CANARY-PROVIDER"), { name, statusCode });
  const get = (draftId: string) => {
    const draft = drafts.get(draftId);
    if (!draft) throw failure(404, "not_found");
    return draft;
  };
  const unsent = (draftId: string) => {
    const draft = get(draftId);
    if (draft.email_id) throw failure(409);
    return draft;
  };
  const files = (attachments: { filename: string; content: string }[] = []) =>
    attachments.map(({ filename, content }) => ({
      filename,
      size: Buffer.from(content, "base64").length,
    }));
  return {
    drafts,
    keys,
    count,
    failure,
    /** Runs before a call; a throw is its answer. */
    before: vi.fn(async (_call: string): Promise<void> => {}),
    /** Runs after a call took effect: a throw loses its answer. */
    after: vi.fn(async (_call: string): Promise<void> => {}),
    /* biome-ignore lint/suspicious/noExplicitAny: the SDK's own bodies. */
    create(input: any, key?: string) {
      const {
        inboxId: _,
        threadId,
        replyToEmailId,
        attachments,
        ...draft
      } = input;
      const body = JSON.stringify(input);
      const repeated = key && keys.get(key);
      if (repeated) {
        if (repeated.body !== body) throw failure(409);
        return { id: repeated.id };
      }
      const kept = [...drafts.values()].find(
        ({ reply_to_email_id, email_id }) =>
          replyToEmailId && reply_to_email_id === replyToEmailId && !email_id,
      );
      if (kept) return { id: kept.id };
      count.made += 1;
      const id = `draft-${count.made}`;
      if (key) keys.set(key, { id, body });
      drafts.set(id, {
        to: [],
        cc: [],
        bcc: [],
        subject: null,
        text: null,
        html: null,
        ...draft,
        id,
        thread_id: threadId ?? null,
        reply_to_email_id: replyToEmailId ?? null,
        attachments: files(attachments),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        email_id: null,
      });
      return { id };
    },
    list: ({ limit }: { limit: number }) => ({
      data: [...drafts.values()]
        .filter(({ email_id }) => !email_id)
        .map(({ text, html: _, ...draft }) => ({ ...draft, snippet: text }))
        .toSorted((a, b) => b.updated_at.localeCompare(a.updated_at))
        .slice(0, limit),
      has_more: false,
    }),
    get: ({ draftId }: { draftId: string }) => ({ ...get(draftId) }),
    /* biome-ignore lint/suspicious/noExplicitAny: the SDK's own bodies. */
    update({ inboxId: _, draftId, attachments, ...changes }: any) {
      Object.assign(unsent(draftId), changes, {
        updated_at: new Date().toISOString(),
        ...(changes.text !== undefined && { html: null }),
        ...(attachments && { attachments: files(attachments) }),
      });
      return { id: draftId };
    },
    send({ draftId }: { draftId: string }) {
      const draft = unsent(draftId);
      draft.email_id = `sent-${draftId}`;
      return { id: draft.email_id };
    },
    remove({ draftId }: { draftId: string }) {
      unsent(draftId);
      drafts.delete(draftId);
      return {};
    },
  };
});
const compose = vi.hoisted(() => ({ enabled: true }));
const slots = vi.hoisted(() => ({ autosave: vi.fn(), any: vi.fn() }));
const held = vi.hoisted(() => new Set<string>());

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      MAILBOX_DOMAIN: "cmo.test",
      MAILBOX_COMPOSE_ENABLED: compose.enabled,
      CUSO_EMAIL_FROM: "cuso@cmo.test",
    }),
  };
});
vi.mock("resend", async () => {
  type Call = "create" | "list" | "get" | "update" | "send" | "remove";
  const call = (name: Call) => async (input: never, key?: string) => {
    await resend.before(name);
    const answer = resend[name](input, key);
    await resend.after(name);
    return answer;
  };
  return (await import("@/test-fixtures/mailbox-resend")).fakeResendSdk({
    reply: async () => ({ id: "sent-reply" }),
    createDraft: call("create"),
    listDrafts: call("list"),
    getDraft: call("get"),
    updateDraft: call("update"),
    sendDraft: call("send"),
    deleteDraft: call("remove"),
  });
});
vi.mock("@/lib/mailbox/limits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mailbox/limits")>()),
  mailboxReplyCap: async () => null,
  mailboxComposeCap: async () => null,
}));
vi.mock("@/lib/mailbox/recipient-domain", () => ({
  domainTakesMail: async () => true,
}));
vi.mock("@/lib/mailbox/resend-window", () => ({
  takeMailboxResendSlot: slots.any,
  takeMailboxAutosaveSlot: slots.autosave,
}));
vi.mock("@/lib/mailbox/cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mailbox/cache")>()),
  deleteMailboxCaches: async () => {},
  invalidateMailboxThreadCaches: async () => {},
  readCachedValue: async (key: string) =>
    key.startsWith("mailbox-reply-target:")
      ? {
          at: 0,
          value: { recipient: ANN, from: ANN, replyAll: [], leftOff: [] },
        }
      : null,
}));
/** Redis' `SET NX`, in memory. */
vi.mock("@/lib/mailbox/lock", () => ({
  withMailboxLock: async (key: string, run: () => Promise<unknown>) => {
    if (held.has(key)) return null;
    held.add(key);
    try {
      return { result: await run() };
    } finally {
      held.delete(key);
    }
  },
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const REPLY = { threadId: "thread-1", emailId: "email-1" };
const CHANGED = {
  status: 409,
  cause: { kind: "mailbox_saved_draft_changed" },
};
const GONE = { status: 404, cause: { kind: "mailbox_saved_draft_gone" } };

const file = (filename: string, content: string): MailboxFile => ({
  filename,
  contentType: "text/plain",
  content: Buffer.from(content),
});

/** A live Mailbox and two people who reply from it. */
async function draftFixture() {
  const suffix = randomUUID();
  const organization = await prisma.organization.create({
    data: { name: "Mailbox org", slug: `draft-${suffix}` },
  });
  const workspace = await prisma.workspace.create({
    data: { organizationId: organization.id },
  });
  const mailbox = await prisma.mailbox.create({
    data: {
      workspaceId: workspace.id,
      address: `sales-${suffix}@cmo.test`,
      displayName: "Sales",
      resendInboxId: `inbox-${suffix}`,
      state: "ACTIVE",
    },
  });
  const context = {
    workspaceId: workspace.id,
    userId: null,
    organizationId: organization.id,
  };
  const inbox = {
    id: mailbox.id,
    address: mailbox.address,
    resendInboxId: `inbox-${suffix}`,
  };
  const userIds: string[] = [];
  const person = async (name: string) => {
    const user = await prisma.user.create({
      data: {
        name,
        email: `${name}-${suffix}@listed.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        members: {
          create: { organizationId: organization.id, role: "member" },
        },
        sessions: {
          create: {
            token: `${name}-${suffix}`,
            expiresAt: new Date(Date.now() + 3_600_000),
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
      },
      include: { sessions: true },
    });
    userIds.push(user.id);
    await prisma.mailboxMember.create({
      data: { mailboxId: mailbox.id, userId: user.id, access: "reply" },
    });
    const auth: AuthenticationContext = {
      actor: "user",
      userId: user.id,
      organizationId: organization.id,
      role: "user",
      authenticationMethod: "session",
      sessionId: user.sessions[0]?.id,
    };
    const caller = await resolveMailboxCaller(auth, context);
    if (!caller) throw new Error("The member replies from the Mailbox");
    const from = { caller, mailbox: inbox };
    const request = { ...from, auth, workspace: context };
    return {
      userId: user.id,
      save: (
        draftId: string,
        revision: number,
        text: string,
        more: Partial<SaveMailboxDraftInput> = { reply: REPLY },
      ) =>
        saveMailboxDraft({
          ...from,
          draftId,
          revision,
          text,
          files: [],
          replaceFiles: false,
          ...more,
        }),
      takeOver: (draftId: string) => takeOverMailboxDraft({ ...from, draftId }),
      discard: (draftId: string, revision: number) =>
        discardMailboxDraft({ ...from, draftId, revision }),
      reply: (
        savedDraft?: { id: string; revision: number },
        draftId: string = randomUUID(),
        text = "Final",
      ) =>
        sendMailboxReply({
          ...request,
          ...REPLY,
          expectedRecipients: [ANN],
          text,
          draftId,
          savedDraft,
        }),
      write: (savedDraft: { id: string; revision: number }) =>
        sendNewMailboxEmail({
          ...request,
          to: [ANN],
          subject: "Hello",
          text: "Final",
          draftId: randomUUID(),
          savedDraft,
        }),
      leave: () =>
        prisma.mailboxMember.deleteMany({ where: { userId: user.id } }),
    };
  };
  onTestFinished(async () => {
    await prisma.mailbox.deleteMany({ where: { id: mailbox.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
    await prisma.organization.deleteMany({ where: { id: organization.id } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  });
  const open = (draftId: string, access: "read" | "reply" = "read") =>
    openMailboxDraft({ ...inbox, access }, draftId);
  const rows = () =>
    prisma.mailboxSavedDraft.findMany({ where: { mailboxId: mailbox.id } });
  return {
    mailbox,
    open,
    rows,
    list: () => listMailboxDrafts(inbox),
    event: (
      type: "created" | "updated" | "sent" | "deleted",
      draftId: string,
      createdAt = new Date(),
      source: string | null = "dashboard",
    ) =>
      recordMailboxDraftEvent({
        type,
        inboxId: inbox.resendInboxId,
        draftId,
        source,
        createdAt,
      }),
    mia: await person("mia"),
    leo: await person("leo"),
  };
}

const HOUR = 3_600_000;
const NEW = { to: [ANN], subject: "Hello" };

/** A draft somebody wrote in Resend an hour ago. */
function writeInResend(draft: object = {}) {
  const at = new Date(Date.now() - HOUR).toISOString();
  const { id } = resend.create({ text: "Written in Resend", ...draft });
  Object.assign(resend.drafts.get(id) ?? {}, {
    created_at: at,
    updated_at: at,
  });
  return id;
}

/** Holds one call to Resend until `go`. */
function holdNext(call: string) {
  let go: () => void = () => {};
  const reached = new Promise<void>((resolve) => {
    resend.before.mockImplementation(async (name) => {
      if (name !== call) return;
      resend.before.mockImplementation(async () => {});
      resolve();
      await new Promise<void>((release) => (go = release));
    });
  });
  return { reached, go: () => go() };
}

describe.skipIf(!enabled)("Saved Mailbox drafts against PostgreSQL", () => {
  beforeEach(() => {
    resend.drafts.clear();
    resend.keys.clear();
    resend.count.made = 0;
    resend.before.mockReset().mockResolvedValue(undefined);
    resend.after.mockReset().mockResolvedValue(undefined);
    slots.autosave.mockReset().mockResolvedValue(true);
    slots.any.mockReset().mockResolvedValue(true);
    compose.enabled = true;
  });

  it("saves, opens and saves again, and keeps the files when only the text changes", async () => {
    const { mia, open, rows } = await draftFixture();
    const id = randomUUID();
    const first = await mia.save(id, 0, "SECRET-ONE", {
      reply: REPLY,
      files: [file("a.txt", "abc")],
      replaceFiles: true,
    });
    expect(first).toMatchObject({
      id,
      emailId: "email-1",
      editor: { id: mia.userId, name: "mia" },
      revision: 1,
    });
    expect(await mia.save(id, 1, "SECRET-TWO")).toMatchObject({ revision: 2 });
    expect(await open(id)).toMatchObject({
      threadId: "thread-1",
      to: [ANN],
      text: "SECRET-TWO",
      files: [{ name: "a.txt", size: 3 }],
      revision: 2,
    });
    // Core keeps no content (ADR 0098).
    expect(JSON.stringify(await rows())).not.toMatch(/SECRET|a\.txt|customer/);
  });

  it("gives an email one draft when two people save first at once", async () => {
    const { mia, leo, rows } = await draftFixture();
    const saves = await Promise.allSettled([
      mia.save(randomUUID(), 0, "Mia's"),
      leo.save(randomUUID(), 0, "Leo's"),
    ]);
    const refused = saves.filter(({ status }) => status === "rejected");
    expect(refused).toMatchObject([{ reason: CHANGED }]);
    expect(await rows()).toHaveLength(1);
    expect(resend.drafts.size).toBe(1);
  });

  it("refuses a stale save, also from the same person's other window", async () => {
    const { mia, open } = await draftFixture();
    const id = randomUUID();
    await mia.save(id, 0, "One");
    await mia.save(id, 1, "Two");
    await expect(mia.save(id, 1, "Stale")).rejects.toMatchObject(CHANGED);
    expect(await open(id)).toMatchObject({ text: "Two", revision: 2 });
  });

  it("moves between writers, and refuses the one before", async () => {
    const { mia, leo, open } = await draftFixture();
    const id = randomUUID();
    await mia.save(id, 0, "Mia's");
    await expect(leo.save(id, 1, "Leo's")).rejects.toMatchObject(CHANGED);
    expect(await leo.takeOver(id)).toMatchObject({
      text: "Mia's",
      revision: 2,
      editor: { id: leo.userId },
    });
    await expect(mia.save(id, 1, "Late")).rejects.toMatchObject(CHANGED);
    await expect(mia.reply({ id, revision: 2 })).rejects.toMatchObject(CHANGED);
    await mia.takeOver(id);
    expect(await open(id)).toMatchObject({
      text: "Mia's",
      revision: 3,
      editor: { id: mia.userId },
    });
  });

  it("changes nothing for someone who lost access while they waited for Resend's window", async () => {
    const { mia, open, rows } = await draftFixture();
    const id = randomUUID();
    await mia.save(id, 0, "One");
    slots.autosave.mockImplementation(async () => {
      await mia.leave();
      return true;
    });
    await expect(mia.save(id, 1, "Two")).rejects.toMatchObject({ status: 404 });
    slots.any.mockResolvedValue(true);
    await expect(mia.discard(id, 1)).rejects.toMatchObject({ status: 404 });
    await expect(mia.takeOver(id)).rejects.toMatchObject({ status: 404 });
    expect(await open(id)).toMatchObject({ text: "One", revision: 1 });
    expect(await rows()).toHaveLength(1);
  });

  it("leaves nothing behind when the autosaves' share is used up, and keeps the revision", async () => {
    const { mia, rows } = await draftFixture();
    const id = randomUUID();
    slots.autosave.mockResolvedValue(false);
    await expect(mia.save(id, 0, "One")).rejects.toMatchObject({ status: 429 });
    expect(await rows()).toEqual([]);
    slots.autosave.mockResolvedValue(true);
    await mia.save(id, 0, "One");
    slots.autosave.mockResolvedValue(false);
    await expect(mia.save(id, 1, "Two")).rejects.toMatchObject({ status: 429 });
    slots.autosave.mockResolvedValue(true);
    expect(await mia.save(id, 1, "Two")).toMatchObject({ revision: 2 });
  });

  it("takes back a revision Resend refused", async () => {
    const { mia } = await draftFixture();
    const id = randomUUID();
    await mia.save(id, 0, "One");
    resend.before.mockRejectedValueOnce(
      resend.failure(422, "validation_error"),
    );
    await expect(
      mia.save(id, 1, "Two", { reply: REPLY, cc: ["x@y.test"] }),
    ).rejects.toMatchObject({ status: 422 });
    expect(await mia.save(id, 1, "Two")).toMatchObject({ revision: 2 });
  });

  it("finds its own draft again after a create without an answer", async () => {
    const { mia, open } = await draftFixture();
    const id = randomUUID();
    resend.after.mockRejectedValueOnce(resend.failure(null));
    await expect(mia.save(id, 0, "SECRET-ONE")).rejects.toMatchObject({
      status: 503,
    });
    const logged = JSON.stringify(
      expectCoreLog("warn", "A Mailbox draft was not confirmed"),
    );
    expect(logged).not.toMatch(/SECRET|CANARY|customer/);
    await expect(mia.save(id, 0, "Two")).rejects.toMatchObject(CHANGED);
    expect(await mia.save(id, 1, "Two")).toMatchObject({
      revision: 2,
      editor: { id: mia.userId },
    });
    expect(await open(id)).toMatchObject({ text: "Two" });
    expect(resend.drafts.size).toBe(1);
  });

  it("lets nobody take over a reply whose create got no answer", async () => {
    const { mia, leo, rows } = await draftFixture();
    const id = randomUUID();
    resend.after.mockRejectedValueOnce(resend.failure(null));
    await expect(mia.save(id, 0, "Unseen")).rejects.toMatchObject({
      status: 503,
    });
    expectCoreLog("warn", "A Mailbox draft was not confirmed");
    await expect(leo.takeOver(id)).rejects.toMatchObject({ status: 409 });
    expect(await rows()).toMatchObject([
      { editorUserId: mia.userId, revision: 1 },
    ]);
    expect([...resend.drafts.values()]).toMatchObject([{ text: "Unseen" }]);
  });

  it("marks a draft written in Resend cut when its HTML is too long to read", async () => {
    const { mia, open } = await draftFixture();
    const id = randomUUID();
    await mia.save(id, 0, "One");
    const [draft] = resend.drafts.values();
    if (!draft) throw new Error("The save makes a draft");
    // Little text in much markup: only the HTML is over its limit.
    Object.assign(draft, {
      text: null,
      html: `<p>Start</p>${"<i></i>".repeat(20_000)}<p>End</p>`,
    });
    const opened = await open(id);
    expect(opened).toMatchObject({ truncated: true });
    expect(opened?.text).toContain("Start");
    expect(opened?.text).not.toContain("End");
    await expect(mia.takeOver(id)).rejects.toMatchObject({ status: 422 });
  });

  it("refuses the old version after an update without an answer", async () => {
    const { mia } = await draftFixture();
    const id = randomUUID();
    await mia.save(id, 0, "One");
    resend.after.mockRejectedValueOnce(resend.failure(500));
    await expect(mia.save(id, 1, "Two")).rejects.toMatchObject({ status: 503 });
    expectCoreLog("warn", "A Mailbox draft was not confirmed");
    await expect(mia.save(id, 1, "Three")).rejects.toMatchObject(CHANGED);
    expect(await mia.save(id, 2, "Three")).toMatchObject({ revision: 3 });
  });

  it("never overwrites a draft someone wrote in Resend", async () => {
    const { mia, open } = await draftFixture();
    const { id: theirs } = resend.create({
      replyToEmailId: "email-1",
      text: "From the dashboard",
    });
    const draft = resend.drafts.get(theirs);
    if (draft) draft.created_at = new Date(Date.now() - 600_000).toISOString();
    const id = randomUUID();
    await expect(mia.save(id, 0, "Mine")).rejects.toMatchObject(CHANGED);
    expect(await open(id)).toMatchObject({
      text: "From the dashboard",
      editor: null,
    });
    const { revision } = await mia.takeOver(id);
    await mia.save(id, revision, "Mine now");
    expect(await open(id)).toMatchObject({ text: "Mine now" });
  });

  it("discards the version the person saw, and then it is gone", async () => {
    const { mia, leo, open, rows } = await draftFixture();
    const id = randomUUID();
    await mia.save(id, 0, "One");
    await mia.save(id, 1, "Two");
    await expect(leo.discard(id, 1)).rejects.toMatchObject(CHANGED);
    await leo.discard(id, 2);
    expect(await rows()).toEqual([]);
    expect(resend.drafts.size).toBe(0);
    await expect(mia.save(id, 2, "Three")).rejects.toMatchObject(GONE);
    expect(await open(id)).toBeNull();
  });

  it("sends the final text, and the draft is gone", async () => {
    const { mia, rows } = await draftFixture();
    const id = randomUUID();
    await mia.save(id, 0, "One", {
      reply: REPLY,
      files: [file("a.txt", "abc")],
      replaceFiles: true,
    });
    expect(await mia.reply({ id, revision: 1 })).toEqual({
      emailId: "sent-draft-1",
    });
    expect(resend.drafts.get("draft-1")).toMatchObject({
      text: "Final",
      to: [ANN],
      attachments: [{ filename: "a.txt" }],
    });
    expect(await rows()).toEqual([]);
    await expect(mia.save(id, 1, "Late")).rejects.toMatchObject(GONE);
  });

  it("sends once when the same send is repeated after a lost answer", async () => {
    const { mia, rows } = await draftFixture();
    const id = randomUUID();
    const sendId = randomUUID();
    await mia.save(id, 0, "One");
    const saved = { id, revision: 1 };
    // Resend sent it and Core died before it wrote that down.
    slots.any.mockResolvedValue(true);
    resend.after.mockImplementation(async (call) => {
      if (call !== "send") return;
      slots.any.mockResolvedValue(false);
      throw resend.failure(null);
    });
    await expect(mia.reply(saved, sendId)).rejects.toMatchObject({
      status: 503,
    });
    expectCoreLog("warn", "A Mailbox reply was not confirmed");
    expect(await rows()).toHaveLength(1);
    slots.any.mockResolvedValue(true);
    resend.after.mockResolvedValue(undefined);
    const sent = { emailId: "sent-draft-1" };
    expect(await mia.reply(saved, sendId)).toEqual(sent);
    expect(await mia.reply(saved, sendId)).toEqual(sent);
    await expect(mia.reply(saved, sendId, "Other")).rejects.toMatchObject({
      status: 409,
      cause: { kind: "mailbox_draft_changed" },
    });
    expect(resend.drafts.get("draft-1")).toMatchObject({ text: "Final" });
    expect(await rows()).toEqual([]);
  });

  it("neither sends during a save nor saves during a send", async () => {
    const { mia } = await draftFixture();
    const id = randomUUID();
    await mia.save(id, 0, "One");
    const update = holdNext("update");
    const saving = mia.save(id, 1, "Two");
    await update.reached;
    await expect(mia.reply({ id, revision: 1 })).rejects.toMatchObject({
      status: 429,
    });
    update.go();
    await saving;
    const send = holdNext("send");
    const sending = mia.reply({ id, revision: 2 });
    await send.reached;
    await expect(mia.save(id, 2, "Three")).rejects.toMatchObject({
      status: 429,
    });
    send.go();
    await sending;
    expect(resend.drafts.get("draft-1")).toMatchObject({ text: "Final" });
  });

  it("stops an unsaved reply past someone else's draft only", async () => {
    const { mia, leo } = await draftFixture();
    await mia.save(randomUUID(), 0, "One");
    await expect(leo.reply()).rejects.toMatchObject(CHANGED);
    expect(await mia.reply()).toEqual({ emailId: "sent-reply" });
  });

  it("drops a draft that was sent or deleted in Resend", async () => {
    const { mia, open, rows } = await draftFixture();
    const id = randomUUID();
    await mia.save(id, 0, "One");
    resend.send({ draftId: "draft-1" });
    await expect(mia.save(id, 1, "Two")).rejects.toMatchObject(GONE);
    expect(await rows()).toEqual([]);
    const other = randomUUID();
    await mia.save(other, 0, "One", { to: [], subject: "" });
    resend.drafts.delete("draft-2");
    await expect(open(other, "reply")).rejects.toMatchObject(GONE);
    expect(await rows()).toEqual([]);
  });

  it("shows and sends a new email's draft only to and for those who may reply", async () => {
    const { mia, open } = await draftFixture();
    const id = randomUUID();
    await mia.save(id, 0, "One", { to: [ANN], subject: "Hello" });
    expect(await open(id, "read")).toBeNull();
    expect(await open(id, "reply")).toMatchObject({ subject: "Hello" });
    expect(await mia.write({ id, revision: 1 })).toEqual({
      emailId: "sent-draft-1",
    });
  });

  it("keeps one draft in Resend when a new email's first save gets no answer and more was typed since", async () => {
    const { mia, open, list } = await draftFixture();
    const id = randomUUID();
    expectCoreLog("warn", "A Mailbox draft was not confirmed", 2);
    for (const lost of ["create", "update"]) {
      resend.after.mockImplementation(async (call) => {
        if (call === lost) throw resend.failure(null);
      });
      await expect(
        mia.save(id, lost === "create" ? 0 : 1, "Dear", NEW),
      ).rejects.toMatchObject({ status: 503 });
    }
    resend.after.mockResolvedValue(undefined);
    expect(await mia.save(id, 2, "Dear Ann, more", NEW)).toMatchObject({
      revision: 3,
    });
    expect(resend.drafts.size).toBe(1);
    expect(await open(id, "reply")).toMatchObject({
      to: [ANN],
      subject: "Hello",
      text: "Dear Ann, more",
    });
    expect((await list()).drafts).toHaveLength(1);
  });

  it("repeats a new email's first save as such when Resend was too busy for its text", async () => {
    const { mia, rows } = await draftFixture();
    const id = randomUUID();
    resend.before.mockImplementation(async (call) => {
      if (call === "update") throw resend.failure(429, "rate_limit_exceeded");
    });
    await expect(mia.save(id, 0, "Dear", NEW)).rejects.toMatchObject({
      status: 429,
    });
    expect(await rows()).toEqual([]);
    resend.before.mockResolvedValue(undefined);
    await mia.save(id, 0, "Dear", NEW);
    expect([...resend.drafts.values()]).toMatchObject([{ text: "Dear" }]);
  });

  it("does not bring back a new email's draft deleted before its first save was confirmed", async () => {
    const { mia, rows } = await draftFixture();
    const id = randomUUID();
    expectCoreLog("warn", "A Mailbox draft was not confirmed");
    resend.after.mockRejectedValueOnce(resend.failure(null));
    await expect(mia.save(id, 0, "Dear", NEW)).rejects.toMatchObject({
      status: 503,
    });
    resend.drafts.clear();
    await expect(mia.save(id, 1, "Dear", NEW)).rejects.toMatchObject(GONE);
    expect(await rows()).toEqual([]);
  });

  it("lists replies and new emails, and those written in Resend without any event", async () => {
    const { mia, leo, list } = await draftFixture();
    const mine = randomUUID();
    await mia.save(mine, 0, "Dear Ann", NEW);
    writeInResend({ replyToEmailId: "email-1", threadId: "thread-1" });
    const { drafts, hasMore } = await list();
    expect(hasMore).toBe(false);
    expect(drafts).toEqual([
      expect.objectContaining({
        id: mine,
        editor: { id: mia.userId, name: "mia" },
        threadId: null,
        to: [ANN],
        subject: "Hello",
        snippet: "Dear Ann",
      }),
      expect.objectContaining({
        editor: null,
        emailId: "email-1",
        threadId: "thread-1",
        snippet: "Written in Resend",
      }),
    ]);
    // The next read finds the same row, and it can be taken over and sent.
    const found = drafts[1]?.id ?? "";
    expect((await list()).drafts[1]?.id).toBe(found);
    const { revision } = await leo.takeOver(found);
    await leo.reply({ id: found, revision });
    await mia.discard(mine, 1);
    expect((await list()).drafts).toEqual([]);
  });

  it("lists no draft of ours that is on its way or was never confirmed", async () => {
    const { mia, mailbox, list, rows } = await draftFixture();
    // Just made by a direct send.
    resend.create({ to: [ANN], text: "On its way" });
    // Left by a first save nobody confirmed.
    writeInResend({ subject: "New email", text: null });
    // Held by a send whose answer was lost.
    const held = writeInResend({ to: [ANN] });
    await prisma.mailboxEmail.create({
      data: {
        mailboxId: mailbox.id,
        resendThreadId: "draft:new",
        resendEmailId: `draft:pending:hash:${held}`,
        sentByUserId: mia.userId,
        direction: "outbound",
        senderCheck: "unchecked",
        receivedAt: new Date(),
      },
    });
    expect(await list()).toEqual({ drafts: [], hasMore: false });
    expect(await rows()).toEqual([]);
  });

  it("does not list a draft again that was discarded while Resend answered", async () => {
    const { mia, list, rows } = await draftFixture();
    const id = randomUUID();
    await mia.save(id, 0, "Dear Ann", NEW);
    for (const draft of resend.drafts.values())
      draft.updated_at = new Date(Date.now() - HOUR).toISOString();
    resend.after.mockImplementationOnce(async () => {
      await mia.discard(id, 1);
    });
    expect((await list()).drafts).toEqual([]);
    expect(await rows()).toEqual([]);
  });

  it("follows a draft written in Resend whatever the order of its events", async () => {
    const { event, rows, leo, mia } = await draftFixture();
    const draftId = writeInResend();
    const written = new Date(resend.drafts.get(draftId)?.updated_at ?? "");
    const edited = new Date(Date.now() + 1_000);
    await event("updated", draftId, written);
    await event("created", draftId, written);
    const [row] = await rows();
    expect(row).toMatchObject({ editorUserId: null, revision: 1 });
    const id = row?.id ?? "";
    const { revision } = await leo.takeOver(id);

    // An edit there: the writer here is stopped, once however often it comes.
    await event("updated", draftId, edited);
    await event("updated", draftId, edited);
    await event("created", draftId, new Date(Date.now() - HOUR));
    expect(await rows()).toMatchObject([
      { editorUserId: null, revision: revision + 1 },
    ]);
    await expect(leo.save(id, revision, "Mine", NEW)).rejects.toMatchObject(
      CHANGED,
    );
    expect(resend.drafts.get(draftId)?.text).toBe("Written in Resend");

    resend.send({ draftId });
    await event("sent", draftId);
    await event("sent", draftId);
    await event("updated", draftId, edited);
    await event("created", draftId);
    expect(await rows()).toEqual([]);
    await expect(mia.takeOver(id)).rejects.toMatchObject(GONE);
  });

  it("keeps the writer's version when the events are of our own saves", async () => {
    const { event, rows, mia } = await draftFixture();
    const id = randomUUID();
    await mia.save(id, 0, "Dear Ann", NEW);
    const [draftId = ""] = resend.drafts.keys();
    await event("created", draftId, new Date(Date.now() + 1_000), "api");
    await event("updated", draftId, new Date(Date.now() + 1_000), "api");
    // Without a source it may be ours as well.
    await event("updated", draftId, new Date(Date.now() + 1_000), null);
    expect(await mia.save(id, 1, "Dear Ann, more", NEW)).toMatchObject({
      revision: 2,
    });
    // A draft of a direct send has no row, and gets none.
    await event("created", writeInResend(), new Date(), "api");
    expect(await rows()).toHaveLength(1);
    await event("deleted", draftId, new Date(), "api");
    expect(await rows()).toEqual([]);
  });

  it("sends once when the sent event drops the draft before the send's answer is known", async () => {
    const { event, mia } = await draftFixture();
    const id = randomUUID();
    await mia.save(id, 0, "Dear Ann");
    const [draftId = ""] = resend.drafts.keys();
    const reply = randomUUID();
    expectCoreLog("warn", "A Mailbox reply was not confirmed");
    resend.after.mockImplementation(async (call) => {
      if (call === "send") throw resend.failure(null);
    });
    resend.before.mockImplementation(async (call) => {
      if (call === "send" && resend.drafts.get(draftId)?.email_id)
        throw resend.failure(500);
    });
    await expect(mia.reply({ id, revision: 1 }, reply)).rejects.toMatchObject({
      status: 503,
    });
    resend.after.mockResolvedValue(undefined);
    resend.before.mockResolvedValue(undefined);
    await event("sent", draftId, new Date(), "api");
    expect(await mia.reply({ id, revision: 1 }, reply)).toEqual({
      emailId: `sent-${draftId}`,
    });
  });

  it("asks for an event again when Resend cannot say what became of the draft", async () => {
    const { event, rows } = await draftFixture();
    const draftId = writeInResend();
    resend.before.mockRejectedValueOnce(resend.failure(500));
    await expect(event("created", draftId)).rejects.toThrow();
    await event("created", draftId);
    expect(await rows()).toHaveLength(1);
  });

  it("ignores events while drafts are off, and of an inbox no live Mailbox has", async () => {
    const { event, rows, mailbox } = await draftFixture();
    const draftId = writeInResend();
    compose.enabled = false;
    await event("created", draftId);
    compose.enabled = true;
    await prisma.mailbox.update({
      where: { id: mailbox.id },
      data: { state: "CLOSING" },
    });
    await event("created", draftId);
    expect(await rows()).toEqual([]);
  });
});
