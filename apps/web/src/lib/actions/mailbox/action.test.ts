import { revalidatePath } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CoreApiRequestError } from "@/lib/clients/core.request";

const service = vi.hoisted(() => ({
  setMember: vi.fn(),
  removeMember: vi.fn(),
  setSharedWithEveryone: vi.fn(),
  setNewMailAlerts: vi.fn(),
  emailHtml: vi.fn(),
  replyTarget: vi.fn(),
  markThreadRead: vi.fn(),
  markThreadUnread: vi.fn(),
  changeThread: vi.fn(),
  moveThread: vi.fn(),
  saveNote: vi.fn(),
  deleteNote: vi.fn(),
  reply: vi.fn(),
  sendNew: vi.fn(),
  forward: vi.fn(),
  draft: vi.fn(),
  saveDraft: vi.fn(),
  takeOverDraft: vi.fn(),
  discardDraft: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/services/mailbox.service", () => ({ mailboxService: service }));
vi.mock(
  "@/lib/clients/core.client",
  async () => import("@/lib/clients/core.request"),
);
vi.mock("@/middleware/auth-middleware", () => ({
  withSession:
    (handler: (params: unknown) => Promise<unknown>) => (params: object) =>
      handler({ ...params, session: { user: { id: "u1" } } }),
}));

import {
  changeMailboxThreadAction,
  deleteMailboxNoteAction,
  discardMailboxDraftAction,
  getMailboxDraftAction,
  getMailboxEmailHtmlAction,
  getMailboxReplyTargetAction,
  markMailboxThreadReadAction,
  markMailboxThreadUnreadAction,
  moveMailboxThreadAction,
  removeMailboxMemberAction,
  saveMailboxDraftAction,
  saveMailboxNoteAction,
  sendMailboxEmailAction,
  sendMailboxForwardAction,
  sendMailboxReplyAction,
  setMailboxMembersAction,
  setMailboxNewMailAlertsAction,
  setMailboxSharedWithEveryoneAction,
  takeOverMailboxDraftAction,
} from "./action";

const mailboxId = "0193a5b0-0000-7000-8000-0000000000a1";

describe("markMailboxThreadReadAction", () => {
  const read = {
    mailboxId,
    threadId: "th",
    through: "2026-12-21T10:00:00.000Z",
  };

  it("marks the thread read and refreshes the Mailbox pages", async () => {
    await expect(markMailboxThreadReadAction(read)).resolves.toMatchObject({
      ok: true,
    });
    expect(service.markThreadRead).toHaveBeenCalledWith(
      mailboxId,
      "th",
      read.through,
    );
    expect(revalidatePath).toHaveBeenCalledWith("/mailboxes", "layout");
  });

  it("refreshes nothing when Core refuses, and never sends a bad id or time", async () => {
    vi.mocked(revalidatePath).mockClear();
    service.markThreadRead.mockRejectedValueOnce(
      new CoreApiRequestError("gone", { status: 404 }),
    );
    await expect(markMailboxThreadReadAction(read)).resolves.toMatchObject({
      ok: false,
    });
    service.markThreadRead.mockClear();
    for (const bad of [{ threadId: "../th" }, { through: "now" }])
      await expect(
        markMailboxThreadReadAction({ ...read, ...bad }),
      ).resolves.toMatchObject({ ok: false });
    expect(service.markThreadRead).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("moveMailboxThreadAction", () => {
  const thread = { mailboxId, threadId: "th", folder: "trash" as const };

  it("moves the thread and refreshes nothing while it is open", async () => {
    vi.mocked(revalidatePath).mockClear();
    service.moveThread.mockResolvedValueOnce("spam");
    await expect(moveMailboxThreadAction(thread)).resolves.toMatchObject({
      ok: true,
      value: { from: "spam" },
    });
    expect(service.moveThread).toHaveBeenCalledExactlyOnceWith(
      mailboxId,
      "th",
      "trash",
    );
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("says when Core refuses, and never sends an unknown folder", async () => {
    service.moveThread.mockRejectedValueOnce(
      new CoreApiRequestError("unconfirmed", { status: 503 }),
    );
    await expect(moveMailboxThreadAction(thread)).resolves.toMatchObject({
      ok: false,
    });
    service.moveThread.mockClear();
    await expect(
      moveMailboxThreadAction({ ...thread, folder: "sent" as "trash" }),
    ).resolves.toMatchObject({ ok: false });
    expect(service.moveThread).not.toHaveBeenCalled();
  });
});

describe("markMailboxThreadUnreadAction", () => {
  const thread = { mailboxId, threadId: "th" };

  it("marks the thread unread and refreshes nothing, or the open thread is read again", async () => {
    vi.mocked(revalidatePath).mockClear();
    await expect(markMailboxThreadUnreadAction(thread)).resolves.toMatchObject({
      ok: true,
    });
    expect(service.markThreadUnread).toHaveBeenCalledExactlyOnceWith(
      mailboxId,
      "th",
    );
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("says when Core refuses, and never sends a bad id", async () => {
    service.markThreadUnread.mockRejectedValueOnce(
      new CoreApiRequestError("gone", { status: 404 }),
    );
    await expect(markMailboxThreadUnreadAction(thread)).resolves.toMatchObject({
      ok: false,
    });
    service.markThreadUnread.mockClear();
    await expect(
      markMailboxThreadUnreadAction({ ...thread, threadId: "../th" }),
    ).resolves.toMatchObject({ ok: false });
    expect(service.markThreadUnread).not.toHaveBeenCalled();
  });
});

describe("changeMailboxThreadAction", () => {
  const thread = { mailboxId, threadId: "th" };
  const assign = { assigneeUserId: null, expectedAssigneeUserId: null };

  it("hands on an assignment or done, and refreshes the Mailbox pages", async () => {
    for (const change of [
      assign,
      { doneThrough: "e1" },
      { doneThrough: null },
    ]) {
      vi.mocked(revalidatePath).mockClear();
      await expect(
        changeMailboxThreadAction({ ...thread, change }),
      ).resolves.toMatchObject({ ok: true });
      expect(service.changeThread).toHaveBeenLastCalledWith(
        mailboxId,
        "th",
        change,
      );
      expect(revalidatePath).toHaveBeenCalledWith("/mailboxes", "layout");
    }
  });

  it("names a changed assignee and shows the current one", async () => {
    vi.mocked(revalidatePath).mockClear();
    const kind = "mailbox_assignee_changed";
    service.changeThread.mockRejectedValueOnce(
      new CoreApiRequestError("changed", { status: 409, kind }),
    );
    await expect(
      changeMailboxThreadAction({ ...thread, change: assign }),
    ).resolves.toMatchObject({ ok: false, error: { kind } });
    expect(revalidatePath).toHaveBeenCalledWith("/mailboxes", "layout");
  });

  it("never sends both changes at once or a bad id", async () => {
    service.changeThread.mockClear();
    for (const change of [
      { ...assign, doneThrough: null },
      { doneThrough: "../e1" },
    ])
      await expect(
        changeMailboxThreadAction({ ...thread, change }),
      ).resolves.toMatchObject({ ok: false });
    expect(service.changeThread).not.toHaveBeenCalled();
  });
});

describe("internal note actions", () => {
  const note = { mailboxId, threadId: "th", noteId: mailboxId };

  it("saves and deletes a note, and refreshes the Mailbox pages", async () => {
    vi.mocked(revalidatePath).mockClear();
    await expect(
      saveMailboxNoteAction({ ...note, text: " Call Ann " }),
    ).resolves.toMatchObject({ ok: true });
    expect(service.saveNote).toHaveBeenCalledWith(mailboxId, "th", {
      id: mailboxId,
      text: "Call Ann",
    });
    await expect(deleteMailboxNoteAction(note)).resolves.toMatchObject({
      ok: true,
    });
    expect(service.deleteNote).toHaveBeenCalledWith(mailboxId, "th", mailboxId);
    expect(revalidatePath).toHaveBeenCalledTimes(2);
  });

  it("says why Core took no note", async () => {
    service.saveNote.mockRejectedValueOnce(
      new CoreApiRequestError("full", { status: 422 }),
    );
    await expect(
      saveMailboxNoteAction({ ...note, text: "Hi" }),
    ).resolves.toMatchObject({ ok: false, error: { status: 422 } });
  });

  it("never sends an empty or too long note or a bad id", async () => {
    service.saveNote.mockClear();
    for (const change of [
      { text: " " },
      { text: "a".repeat(2_001) },
      { text: "Hi", threadId: "../th" },
    ])
      await expect(
        saveMailboxNoteAction({ ...note, ...change }),
      ).resolves.toMatchObject({ ok: false });
    expect(service.saveNote).not.toHaveBeenCalled();
  });
});

describe("getMailboxEmailHtmlAction", () => {
  const email = { mailboxId, threadId: "th", emailId: "e1" };

  it("returns the email's HTML, or Core's refusal", async () => {
    const value = { html: "<b>Hi</b>", truncated: false };
    service.emailHtml.mockResolvedValueOnce(value);
    await expect(getMailboxEmailHtmlAction(email)).resolves.toEqual({
      ok: true,
      value,
    });
    expect(service.emailHtml).toHaveBeenCalledWith(mailboxId, "th", "e1");
    service.emailHtml.mockRejectedValueOnce(
      new CoreApiRequestError("gone", { status: 404 }),
    );
    await expect(getMailboxEmailHtmlAction(email)).resolves.toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    });
  });

  it("refuses an id that is not one path segment before calling Core", async () => {
    service.emailHtml.mockClear();
    const result = await getMailboxEmailHtmlAction({
      ...email,
      emailId: "../e1",
    });
    expect(result.ok).toBe(false);
    expect(service.emailHtml).not.toHaveBeenCalled();
  });
});

describe("Mailbox roster actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    service.setMember.mockResolvedValue(undefined);
    service.removeMember.mockResolvedValue(undefined);
  });

  it("grants each person once and reports those Core refused", async () => {
    service.setMember.mockImplementation(
      async (_id: string, userId: string) => {
        if (userId === "u7")
          throw new CoreApiRequestError("no", { status: 422 });
      },
    );
    const userIds = Array.from({ length: 12 }, (_, index) => `u${index}`);
    await expect(
      setMailboxMembersAction({
        mailboxId,
        userIds: [...userIds, "u0"],
        access: "reply",
      }),
    ).resolves.toEqual({ ok: true, value: { failedUserIds: ["u7"] } });
    expect(service.setMember.mock.calls).toEqual(
      userIds.map((userId) => [mailboxId, userId, "reply"]),
    );
    expect(revalidatePath).toHaveBeenCalledWith("/mailboxes", "layout");
  });

  it("refuses a malformed request before calling Core", async () => {
    const result = await setMailboxMembersAction({
      mailboxId,
      userIds: ["u1"],
      access: "admin" as "read",
    });
    expect(result.ok).toBe(false);
    expect(service.setMember).not.toHaveBeenCalled();
  });

  it("returns Core's refusal of a removal", async () => {
    service.removeMember.mockRejectedValue(
      new CoreApiRequestError("gone", { status: 404 }),
    );
    const result = await removeMailboxMemberAction({ mailboxId, userId: "u1" });
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  it("switches sharing, and returns Core's refusal", async () => {
    const request = { mailboxId, sharedWithEveryone: true };
    await expect(
      setMailboxSharedWithEveryoneAction(request),
    ).resolves.toMatchObject({ ok: true });
    expect(service.setSharedWithEveryone).toHaveBeenCalledWith(mailboxId, true);
    expect(revalidatePath).toHaveBeenCalledWith("/mailboxes", "layout");
    service.setSharedWithEveryone.mockRejectedValue(
      new CoreApiRequestError("gone", { status: 404 }),
    );
    await expect(
      setMailboxSharedWithEveryoneAction(request),
    ).resolves.toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  it("switches the caller's new mail alerts, and returns Core's refusal", async () => {
    const request = { mailboxId, newMailAlerts: true };
    await expect(setMailboxNewMailAlertsAction(request)).resolves.toMatchObject(
      { ok: true },
    );
    expect(service.setNewMailAlerts).toHaveBeenCalledWith(mailboxId, true);
    expect(revalidatePath).toHaveBeenCalledWith("/mailboxes", "layout");
    service.setNewMailAlerts.mockRejectedValue(
      new CoreApiRequestError("gone", { status: 404 }),
    );
    await expect(setMailboxNewMailAlertsAction(request)).resolves.toMatchObject(
      { ok: false, error: { code: "NOT_FOUND" } },
    );
  });
});

describe("Mailbox reply actions", () => {
  const email = { mailboxId, threadId: "th-1", emailId: "e-1" };
  const reply = {
    ...email,
    expectedRecipients: ["ann@example.com"],
    text: " Hi ",
    draftId: "0193a5b0-0000-7000-8000-0000000000d1",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    service.reply.mockResolvedValue({ emailId: "sent-1" });
  });

  it("sends exactly the draft and refreshes the thread", async () => {
    const files = [new File(["hello"], "offer.pdf")];
    await expect(
      sendMailboxReplyAction({ ...reply, files }),
    ).resolves.toMatchObject({
      ok: true,
      value: { emailId: "sent-1" },
    });
    expect(service.reply).toHaveBeenCalledWith(
      mailboxId,
      "th-1",
      {
        inReplyToEmailId: "e-1",
        expectedRecipients: ["ann@example.com"],
        text: "Hi",
        draftId: reply.draftId,
      },
      files,
    );
    expect(revalidatePath).toHaveBeenCalledWith("/mailboxes", "layout");
  });

  it("hands on the new recipients of a 409", async () => {
    service.reply.mockRejectedValue(
      new CoreApiRequestError("changed", {
        status: 409,
        kind: "mailbox_recipients_changed",
        details: { recipients: ["bob@example.com"] },
      }),
    );
    await expect(sendMailboxReplyAction(reply)).resolves.toMatchObject({
      ok: false,
      error: {
        status: 409,
        kind: "mailbox_recipients_changed",
        recipients: ["bob@example.com"],
      },
    });
    // The thread shows what is known of a reply that may be out.
    expect(revalidatePath).toHaveBeenCalledWith("/mailboxes", "layout");
  });

  it("hands an unconfirmed earlier reply on, and back once chosen", async () => {
    const unresolvedReplyId = "0193a5b0-0000-8000-8000-0000000000e1";
    service.reply.mockRejectedValueOnce(
      new CoreApiRequestError("unresolved", {
        status: 409,
        kind: "mailbox_reply_unresolved",
        details: { unresolvedReplyId },
      }),
    );
    await expect(sendMailboxReplyAction(reply)).resolves.toMatchObject({
      ok: false,
      error: { kind: "mailbox_reply_unresolved", unresolvedReplyId },
    });
    await sendMailboxReplyAction({ ...reply, unresolvedReplyId });
    expect(service.reply.mock.calls[1]?.[2]).toMatchObject({
      unresolvedReplyId,
    });
  });

  it("hands on the answers of others, and what was shown to Core", async () => {
    const answersKey = "a".repeat(64);
    service.reply.mockRejectedValueOnce(
      new CoreApiRequestError("answered", {
        status: 409,
        kind: "mailbox_thread_answered",
        details: { answersKey },
      }),
    );
    await expect(
      sendMailboxReplyAction({ ...reply, shownIds: ["e-1"] }),
    ).resolves.toMatchObject({
      ok: false,
      error: { kind: "mailbox_thread_answered", answersKey },
    });
    expect(service.reply.mock.calls[0]?.[2]).toMatchObject({
      shownIds: ["e-1"],
    });
    // The thread shows the other answer.
    expect(revalidatePath).toHaveBeenCalledWith("/mailboxes", "layout");
    const shownIds = Array.from({ length: 1_000 }, (_, index) => `e-${index}`);
    await sendMailboxReplyAction({ ...reply, shownIds, answersKey });
    expect(service.reply.mock.calls[1]?.[2]).toMatchObject({
      shownIds,
      answersKey,
    });
  });

  it.each(['key: "shownIds"', 'keys: "shownIds", "answersKey"'])(
    "sends without the new fields to an older Core that refuses the %s",
    async (keys) => {
      const files = [new File(["hello"], "offer.pdf")];
      service.reply.mockRejectedValueOnce(
        new CoreApiRequestError(`Unrecognized ${keys}`, { status: 422 }),
      );
      await expect(
        sendMailboxReplyAction({ ...reply, files, shownIds: ["e-1"] }),
      ).resolves.toMatchObject({ ok: true });
      expect(service.reply).toHaveBeenCalledTimes(2);
      expect(service.reply.mock.calls[1]?.[3]).toEqual(files);
      const again = service.reply.mock.calls[1]?.[2];
      expect(again).toMatchObject({ draftId: reply.draftId, text: "Hi" });
      expect(again).not.toHaveProperty("shownIds");
      expect(again).not.toHaveProperty("answersKey");
    },
  );

  it("never drops the check over any other refusal", async () => {
    service.reply.mockRejectedValueOnce(
      new CoreApiRequestError("Key: shownIds.0 - Invalid", { status: 422 }),
    );
    const sent = await sendMailboxReplyAction({ ...reply, shownIds: ["e-1"] });
    expect(sent.ok).toBe(false);
    expect(service.reply).toHaveBeenCalledOnce();
  });

  it("refuses an id that is not one path segment before calling Core", async () => {
    const bad = { emailId: "../x" };
    expect((await sendMailboxReplyAction({ ...reply, ...bad })).ok).toBe(false);
    expect((await getMailboxReplyTargetAction({ ...email, ...bad })).ok).toBe(
      false,
    );
    expect(service.reply).not.toHaveBeenCalled();
    expect(service.replyTarget).not.toHaveBeenCalled();
  });
});

describe("sendMailboxEmailAction", () => {
  const email = {
    mailboxId,
    to: [" ann@example.com "],
    bcc: ["bea@example.com"],
    subject: "Hello",
    text: "Hi",
    draftId: "0193a5b0-0000-7000-8000-0000000000d1",
  };

  it("sends to the one address and hands on a refused one", async () => {
    const files = [new File(["hello"], "offer.pdf")];
    await expect(
      sendMailboxEmailAction({ ...email, files }),
    ).resolves.toMatchObject({
      ok: true,
    });
    expect(service.sendNew).toHaveBeenCalledWith(
      mailboxId,
      {
        to: ["ann@example.com"],
        bcc: ["bea@example.com"],
        subject: "Hello",
        text: "Hi",
        draftId: email.draftId,
      },
      files,
    );
    service.sendNew.mockRejectedValueOnce(
      new CoreApiRequestError("refused", {
        status: 422,
        kind: "mailbox_recipient_invalid",
      }),
    );
    await expect(sendMailboxEmailAction(email)).resolves.toMatchObject({
      ok: false,
      error: { status: 422, kind: "mailbox_recipient_invalid" },
    });
  });
});

describe("sendMailboxForwardAction", () => {
  const forward = {
    mailboxId,
    threadId: "th-1",
    emailId: "e-1",
    to: ["ann@example.com"],
    draftId: "0193a5b0-0000-7000-8000-0000000000d1",
  };

  it("forwards the email without a note, and says what kind of email is unconfirmed", async () => {
    await expect(sendMailboxForwardAction(forward)).resolves.toMatchObject({
      ok: true,
    });
    expect(service.forward).toHaveBeenCalledExactlyOnceWith(
      mailboxId,
      "th-1",
      "e-1",
      { to: ["ann@example.com"], draftId: forward.draftId },
    );
    service.forward.mockRejectedValueOnce(
      new CoreApiRequestError("unresolved", {
        status: 409,
        kind: "mailbox_reply_unresolved",
        details: { unresolvedReplyId: "x", unresolvedKind: "forward" },
      }),
    );
    await expect(sendMailboxForwardAction(forward)).resolves.toMatchObject({
      ok: false,
      error: { unresolvedReplyId: "x", unresolvedKind: "forward" },
    });
  });

  it("refuses an id that is not one path segment before calling Core", async () => {
    service.forward.mockClear();
    await expect(
      sendMailboxForwardAction({ ...forward, emailId: "../x" }),
    ).resolves.toMatchObject({ ok: false });
    expect(service.forward).not.toHaveBeenCalled();
  });
});

describe("saved draft actions", () => {
  const draftId = "0193a5b0-0000-7000-8000-0000000000d1";
  const draft = { mailboxId, draftId };
  const mine = { id: draftId, revision: 2, editor: { id: "u1", name: "Me" } };

  beforeEach(() => vi.clearAllMocks());

  it("saves without a refresh of the open thread", async () => {
    service.saveDraft.mockResolvedValue(mine);
    const files = [new File(["a"], "a.txt")];
    const reply = { threadId: "th", emailId: "e-1" };
    const content = { revision: 1, reply, text: "", replaceFiles: true };
    await expect(
      saveMailboxDraftAction({ ...draft, ...content, files }),
    ).resolves.toMatchObject({ ok: true, value: mine });
    expect(service.saveDraft).toHaveBeenCalledWith(
      mailboxId,
      draftId,
      content,
      files,
    );
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("says whose draft it is, also in a refusal", async () => {
    service.draft.mockResolvedValue(mine);
    await expect(getMailboxDraftAction(draft)).resolves.toMatchObject({
      value: { isMine: true },
    });
    service.saveDraft.mockRejectedValue(
      new CoreApiRequestError("changed", {
        status: 409,
        kind: "mailbox_saved_draft_changed",
        details: { draft: { ...mine, editor: { id: "u2", name: "Bob" } } },
      }),
    );
    await expect(
      saveMailboxDraftAction({ ...draft, revision: 1, text: "Hi" }),
    ).resolves.toMatchObject({
      ok: false,
      error: { status: 409, draft: { isMine: false, editor: { name: "Bob" } } },
    });
  });

  it("takes over and discards, and never asks Core for a bad id", async () => {
    service.takeOverDraft.mockResolvedValue(mine);
    await expect(takeOverMailboxDraftAction(draft)).resolves.toMatchObject({
      value: { isMine: true, revision: 2 },
    });
    await discardMailboxDraftAction({ ...draft, revision: 2 });
    expect(service.discardDraft).toHaveBeenCalledWith(mailboxId, draftId, 2);
    expect(revalidatePath).toHaveBeenCalledWith("/mailboxes", "layout");
    await expect(
      takeOverMailboxDraftAction({ ...draft, draftId: "../x" }),
    ).resolves.toMatchObject({ ok: false });
    expect(service.takeOverDraft).toHaveBeenCalledOnce();
  });
});
