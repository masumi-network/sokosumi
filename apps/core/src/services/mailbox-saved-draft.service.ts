import {
  createMailboxDraft,
  deleteMailboxDraft,
  EMPTY_MAILBOX_DRAFT,
  getMailboxDraft,
  isMailboxResendFailure,
  type Patience,
  type ResendDraft,
  updateMailboxDraft,
} from "@/clients/mailbox-resend.client";
import { conflict, unprocessableEntity } from "@/helpers/error";
import type { MailboxCaller } from "@/lib/mailbox/access";
import {
  type MailboxFile,
  requireSendableFiles,
} from "@/lib/mailbox/attachments";
import { invalidateMailboxDraftList } from "@/lib/mailbox/cache";
import { requireRecipients } from "@/lib/mailbox/recipients";
import {
  dropSavedDraft,
  findSavedDraft,
  readSavedDraft,
  requireDraftWriter,
  type SavedDraftInfo,
  type SavedDraftRow,
  savedDraftChanged,
  savedDraftGone,
  savedDraftInfo,
  savedDraftRefusal,
  withSavedDraftLock,
} from "@/lib/mailbox/saved-draft";
import { htmlToText } from "@/soko-bot-runner/local-tools";
import { coldReadOrNull } from "./mailbox-read.service";
import { readMailboxReplyTarget, takesNoReply } from "./mailbox-reply.service";
import { asMailboxReplier } from "./mailbox-thread.service";

/** A save skips its turn when the autosaves' second is full: the next one holds more. */
const AUTOSAVE: Patience = { waitSeconds: 0, autosave: true };
/** What the same save still has to ask, once Resend has the draft. */
const REST_OF_SAVE: Patience = { waitSeconds: 2, autosave: true };
/** Someone clicked and waits. */
const CLICK: Patience = { waitSeconds: 2 };

/** The longest text a save takes. */
const DRAFT_TEXT_CHARS = 50_000;
/** The most HTML of a draft written in Resend that is made into text. */
const DRAFT_HTML_CHARS = 100_000;

interface DraftMailbox {
  id: string;
  address: string;
  resendInboxId: string;
}

interface DraftInput {
  caller: MailboxCaller;
  mailbox: DraftMailbox;
  draftId: string;
}

export interface SaveMailboxDraftInput extends DraftInput {
  /** The one the person last saw; 0 before the first save. */
  revision: number;
  reply?: { threadId: string; emailId: string };
  /** Only a new email names them; Core picks who a reply reaches. */
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  text: string;
  files: MailboxFile[];
  /** The draft holds exactly `files` afterwards; otherwise it keeps its own. */
  replaceFiles: boolean;
}

export interface MailboxSavedDraft extends SavedDraftInfo {
  threadId: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  truncated: boolean;
  /** It was formatted in Resend; the next save makes it plain. */
  formatted: boolean;
  files: { name: string; size: number }[];
}

function withContent(
  row: SavedDraftRow,
  draft: ResendDraft | null,
): MailboxSavedDraft {
  const html = draft?.text ? "" : (draft?.html ?? "");
  const text = draft?.text || htmlToText(html.slice(0, DRAFT_HTML_CHARS));
  return {
    ...savedDraftInfo(row),
    threadId: row.resendThreadId,
    to: draft?.to ?? [],
    cc: draft?.cc ?? [],
    bcc: draft?.bcc ?? [],
    subject: draft?.subject ?? "",
    text: text.slice(0, DRAFT_TEXT_CHARS).toWellFormed(),
    truncated: text.length > DRAFT_TEXT_CHARS || html.length > DRAFT_HTML_CHARS,
    formatted: Boolean(draft?.html),
    files: (draft?.attachments ?? []).map(({ filename, size }) => ({
      name: filename,
      size,
    })),
  };
}

const idsOf = (mailbox: DraftMailbox, resendDraftId: string) => ({
  inboxId: mailbox.resendInboxId,
  draftId: resendDraftId,
});

/** The draft with its content, or null when there is none this person may see. */
export async function openMailboxDraft(
  mailbox: DraftMailbox & { access: string | null },
  id: string,
): Promise<MailboxSavedDraft | null> {
  const row = await findSavedDraft(mailbox.id, { id });
  // A new email is only for those who may write one, like the sent folder.
  if (!row || (mailbox.access !== "reply" && !row.repliedEmailId)) return null;
  const { resendDraftId } = row;
  if (!resendDraftId) return withContent(row, null);
  return withContent(
    row,
    await readSavedDraft(mailbox.id, id, () =>
      coldReadOrNull(mailbox.id, () =>
        getMailboxDraft(idsOf(mailbox, resendDraftId), CLICK),
      ),
    ),
  );
}

/**
 * Asks Resend for one change after `claim` wrote it down here, so a later save
 * with the old version is refused even when this answer never comes. Resend
 * saying it did nothing takes the claim back.
 */
async function claimed<T>(
  claim: () => Promise<() => Promise<unknown>>,
  ask: (beforeCall: () => Promise<void>) => Promise<T>,
): Promise<T> {
  let undo: (() => Promise<unknown>) | undefined;
  try {
    return await ask(async () => {
      undo = await claim();
    });
  } catch (error) {
    if (isMailboxResendFailure(error, "busy", "throttled", "refused", "gone"))
      await undo?.();
    throw error;
  }
}

/** Gives the draft its next version and its writer, while the caller may still reply. */
function raiseRevision({ caller, mailbox }: DraftInput, row: SavedDraftRow) {
  return asMailboxReplier(caller, mailbox.id, async (tx) => {
    const { count } = await tx.mailboxSavedDraft.updateMany({
      where: { id: row.id, mailboxId: mailbox.id, revision: row.revision },
      data: {
        revision: row.revision + 1,
        editorUserId: caller.userId,
        updatedAt: new Date(),
      },
    });
    if (count === 0) throw savedDraftGone();
    return () =>
      asMailboxReplier(caller, mailbox.id, (undoTx) =>
        undoTx.mailboxSavedDraft.updateMany({
          where: { id: row.id, revision: row.revision + 1 },
          data: { revision: row.revision, updatedAt: row.updatedAt },
        }),
      );
  });
}

async function currentInfo(mailboxId: string, id: string) {
  const row = await findSavedDraft(mailboxId, { id });
  if (!row) throw savedDraftGone();
  return row;
}

/** Saves the form as it is now. The first save makes the draft. */
export function saveMailboxDraft(
  input: SaveMailboxDraftInput,
): Promise<SavedDraftInfo> {
  const { caller, mailbox, draftId: id, reply, files } = input;
  const recipients = requireRecipients({
    to: input.to ?? [],
    cc: input.cc,
    bcc: input.bcc,
  });
  return withSavedDraftLock(mailbox.id, id, async () => {
    const row = await findSavedDraft(mailbox.id, { id });
    if (!row && input.revision > 0) throw savedDraftGone();
    if (
      row &&
      (row.repliedEmailId !== (reply?.emailId ?? null) ||
        row.resendThreadId !== (reply?.threadId ?? null))
    )
      throw savedDraftGone();
    if (row) requireDraftWriter(row, caller.userId, input.revision);
    try {
      if (row?.resendDraftId)
        await updateSaved(input, recipients, row, row.resendDraftId);
      else await createSaved(input, recipients, row);
    } catch (error) {
      throw savedDraftRefusal(error, files.length > 0);
    }
    return savedDraftInfo(await currentInfo(mailbox.id, id));
  });
}

type Recipients = ReturnType<typeof requireRecipients>;

/** The whole form for an update. A reply names no recipient and keeps the thread's subject. */
const formContent = (input: SaveMailboxDraftInput, recipients: Recipients) => ({
  ...(!input.reply && {
    to: recipients.to,
    subject: input.subject || null,
  }),
  cc: recipients.cc,
  bcc: recipients.bcc,
  text: input.text || null,
  ...(input.replaceFiles && { attachments: input.files }),
});

async function updateSaved(
  input: SaveMailboxDraftInput,
  recipients: Recipients,
  row: SavedDraftRow,
  resendDraftId: string,
): Promise<void> {
  const { mailbox } = input;
  const ids = idsOf(mailbox, resendDraftId);
  try {
    await claimed(
      () => raiseRevision(input, row),
      (beforeCall) =>
        updateMailboxDraft(
          { ...ids, ...formContent(input, recipients) },
          { ...AUTOSAVE, beforeCall },
        ),
    );
  } catch (error) {
    // Resend answers 409 once the draft is out, and 404 once it is deleted.
    if (
      isMailboxResendFailure(error, "gone") ||
      (isMailboxResendFailure(error, "unclear") && error.statusCode === 409)
    )
      await readSavedDraft(mailbox.id, row.id, () =>
        getMailboxDraft(ids, REST_OF_SAVE),
      );
    throw error;
  }
}

/** Resend's clock beside ours, and the longest a create can take. */
const CLOCK_SKEW_MS = 5_000;
const CREATE_MS = 90_000;

const newDraftKey = (mailboxId: string, id: string) =>
  `mailbox-draft:${mailboxId}:${id}`;

const spaceless = (text: string | null) => (text ?? "").replace(/\s+/g, "");

async function createSaved(
  input: SaveMailboxDraftInput,
  recipients: Recipients,
  row: SavedDraftRow | null,
): Promise<void> {
  const { caller, mailbox, draftId: id, reply, files, text } = input;
  const target =
    reply &&
    (await readMailboxReplyTarget(mailbox, reply.threadId, reply.emailId));
  if (reply && !target) throw savedDraftGone();
  if (reply && !target?.recipient) throw takesNoReply();
  const to = target?.recipient ? [target.recipient] : recipients.to;
  const { cc, bcc } = recipients;

  const insert = () =>
    asMailboxReplier(caller, mailbox.id, async (tx) => {
      const { count } = await tx.mailboxSavedDraft.createMany({
        data: {
          id,
          mailboxId: mailbox.id,
          resendThreadId: reply?.threadId ?? null,
          repliedEmailId: reply?.emailId ?? null,
          editorUserId: caller.userId,
          revision: 1,
        },
        skipDuplicates: true,
      });
      if (count === 0) {
        const other =
          reply &&
          (await findSavedDraft(
            mailbox.id,
            { repliedEmailId: reply.emailId },
            tx,
          ));
        throw other ? savedDraftChanged(other) : savedDraftGone();
      }
      return () => dropSavedDraft(mailbox.id, id);
    });

  const claim = () => (row ? raiseRevision(input, row) : insert());
  const confirm = (resendDraftId: string, editorUserId: string | null) =>
    asMailboxReplier(caller, mailbox.id, (tx) =>
      tx.mailboxSavedDraft.updateMany({
        where: { id, mailboxId: mailbox.id },
        data: { resendDraftId, editorUserId },
      }),
    );

  if (!reply) {
    // shortcut: a first save repeated more than a day after its create got no answer makes a second draft, revisit if Resend keeps keys for longer.
    await claimed(claim, async (beforeCall) => {
      const created = await createMailboxDraft(
        { inboxId: mailbox.resendInboxId, ...EMPTY_MAILBOX_DRAFT },
        { ...AUTOSAVE, beforeCall },
        newDraftKey(mailbox.id, id),
      );
      await confirm(created.id, caller.userId);
      await updateMailboxDraft(
        { ...idsOf(mailbox, created.id), ...formContent(input, recipients) },
        REST_OF_SAVE,
      ).catch(async (error: unknown) => {
        // The key answers with the same draft even once it is deleted.
        if (!isMailboxResendFailure(error, "gone")) throw error;
        await dropSavedDraft(mailbox.id, id);
        throw savedDraftGone();
      });
    });
    await invalidateMailboxDraftList(mailbox.id).catch(() => {});
    return;
  }

  const created = await claimed(claim, (beforeCall) =>
    createMailboxDraft(
      {
        inboxId: mailbox.resendInboxId,
        ...(to.length > 0 && { to }),
        ...(cc.length > 0 && { cc }),
        ...(bcc.length > 0 && { bcc }),
        ...(text && { text }),
        ...(files.length > 0 && { attachments: files }),
        threadId: reply.threadId,
        replyToEmailId: reply.emailId,
      },
      { ...AUTOSAVE, beforeCall },
    ),
  );
  let editorUserId: string | null = caller.userId;
  // The email may have had a draft: one made in Resend, or by an earlier try of ours.
  const ids = idsOf(mailbox, created.id);
  const kept = await readSavedDraft(mailbox.id, id, () =>
    getMailboxDraft(ids, REST_OF_SAVE),
  );
  const { createdAt } = row ?? (await currentInfo(mailbox.id, id));
  const age = new Date(kept.created_at).getTime() - createdAt.getTime();
  const sameText = spaceless(kept.text) === spaceless(text);
  const ours =
    (text !== "" && sameText) || (age >= -CLOCK_SKEW_MS && age <= CREATE_MS);
  if (!ours) editorUserId = null;
  else if (row || !sameText)
    await updateMailboxDraft(
      { ...ids, ...formContent(input, recipients) },
      REST_OF_SAVE,
    );
  await confirm(created.id, editorUserId);
  await invalidateMailboxDraftList(mailbox.id).catch(() => {});
  // Someone wrote it in Resend: it is shown, and taken over if they want.
  if (!editorUserId) throw savedDraftChanged(await currentInfo(mailbox.id, id));
}

/** The caller writes the draft from now on; whoever did before gets a 409 on their next save. */
export function takeOverMailboxDraft(
  input: DraftInput,
): Promise<MailboxSavedDraft> {
  const { mailbox, draftId: id } = input;
  return withSavedDraftLock(mailbox.id, id, async () => {
    const row = await findSavedDraft(mailbox.id, { id });
    if (!row) throw savedDraftGone();
    const { resendDraftId } = row;
    // The email's draft in Resend can hold text nobody saw here; the next save would overwrite it.
    if (row.repliedEmailId && !resendDraftId)
      throw conflict(
        "This draft was not confirmed yet. Its writer can save it again, or you can discard it",
      );
    const draft = resendDraftId
      ? await readSavedDraft(mailbox.id, id, () =>
          getMailboxDraft(idsOf(mailbox, resendDraftId), CLICK),
        )
      : null;
    // Written in Resend: what a save here could not keep, nobody edits here.
    if (withContent(row, draft).truncated)
      throw unprocessableEntity("This draft is too long to edit here");
    requireSendableFiles(
      (draft?.attachments ?? []).map(({ filename, size }) => ({
        name: filename,
        size,
      })),
    );
    await raiseRevision(input, row);
    return withContent(await currentInfo(mailbox.id, id), draft);
  });
}

/** Deletes the draft in Resend and here. Anyone who may reply can, once they saw its last version. */
export function discardMailboxDraft(
  input: DraftInput & { revision: number },
): Promise<void> {
  const { caller, mailbox, draftId: id, revision } = input;
  return withSavedDraftLock(mailbox.id, id, async () => {
    const row = await findSavedDraft(mailbox.id, { id });
    if (!row) throw savedDraftGone();
    if (row.revision !== revision) throw savedDraftChanged(row);
    const mayReply = () => asMailboxReplier(caller, mailbox.id, async () => {});
    if (row.resendDraftId) {
      const ids = idsOf(mailbox, row.resendDraftId);
      await deleteMailboxDraft(ids, { ...CLICK, beforeCall: mayReply }).catch(
        async (error: unknown) => {
          if (isMailboxResendFailure(error, "gone")) return;
          if (
            isMailboxResendFailure(error, "unclear") &&
            error.statusCode === 409
          )
            await readSavedDraft(mailbox.id, id, () =>
              getMailboxDraft(ids, CLICK),
            );
          throw error;
        },
      );
    } else await mayReply();
    await dropSavedDraft(mailbox.id, id);
  });
}
