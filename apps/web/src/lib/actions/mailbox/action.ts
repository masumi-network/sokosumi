"use server";

import type {
  MailboxDraftContent,
  MailboxEmailHtml,
  MailboxReplySent,
  MailboxReplyTarget,
  MailboxSavedDraft,
} from "@sokosumi/core-client";
import { MAILBOX_MAX_FILES } from "@sokosumi/utils";
import { err, ok } from "neverthrow";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import {
  type ActionResultDto,
  toActionResult,
} from "@/lib/actions/action-result";
import type { ActionError } from "@/lib/actions/errors/action-error";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import {
  CoreApiRequestError,
  toCoreApiActionError,
} from "@/lib/clients/core.client";
import type { MailboxFolder } from "@/lib/clients/core.mailboxes";
import { mailboxService } from "@/lib/services/mailbox.service";
import {
  type AuthenticatedRequest,
  withSession,
} from "@/middleware/auth-middleware";

/** Grants in flight at once, so a large pick cannot flood Core. */
const GRANTS_AT_ONCE = 5;

const userId = z.string().min(1).max(200);
const setSchema = z.object({
  mailboxId: z.uuid(),
  userIds: z.array(userId).min(1).max(500),
  access: z.enum(["read", "reply"]),
});
const shareSchema = z.object({
  mailboxId: z.uuid(),
  sharedWithEveryone: z.boolean(),
});
const newMailAlertsSchema = z.object({
  mailboxId: z.uuid(),
  newMailAlerts: z.boolean(),
});
const removeSchema = z.object({ mailboxId: z.uuid(), userId });

interface SetMailboxMembersRequest extends AuthenticatedRequest {
  mailboxId: string;
  userIds: string[];
  access: "read" | "reply";
}

/** Adds people or sets their level. Each grant stands alone: `failedUserIds` were not saved. */
export const setMailboxMembersAction = withSession<
  SetMailboxMembersRequest,
  ActionResultDto<{ failedUserIds: string[] }, ActionError>
>(async (params) => {
  const parsed = setSchema.safeParse(params);
  if (!parsed.success)
    return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
  const { mailboxId, access } = parsed.data;
  const userIds = [...new Set(parsed.data.userIds)];
  const failedUserIds: string[] = [];
  for (let start = 0; start < userIds.length; start += GRANTS_AT_ONCE) {
    const batch = userIds.slice(start, start + GRANTS_AT_ONCE);
    const results = await Promise.allSettled(
      batch.map((id) => mailboxService.setMember(mailboxId, id, access)),
    );
    results.forEach((result, index) => {
      const id = batch[index];
      if (result.status === "rejected" && id) failedUserIds.push(id);
    });
  }
  revalidatePath("/mailboxes", "layout");
  return toActionResult(ok({ failedUserIds }));
});

interface RemoveMailboxMemberRequest extends AuthenticatedRequest {
  mailboxId: string;
  userId: string;
}

export const removeMailboxMemberAction = withSession<
  RemoveMailboxMemberRequest,
  ActionResultDto<{ removed: true }, ActionError>
>(async (params) => {
  const parsed = removeSchema.safeParse(params);
  if (!parsed.success)
    return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
  try {
    await mailboxService.removeMember(
      parsed.data.mailboxId,
      parsed.data.userId,
    );
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
  revalidatePath("/mailboxes", "layout");
  return toActionResult(ok({ removed: true }));
});

interface ShareMailboxRequest extends AuthenticatedRequest {
  mailboxId: string;
  sharedWithEveryone: boolean;
}

/** Lets every verified organization member read and reply, or only the roster again. */
export const setMailboxSharedWithEveryoneAction = withSession<
  ShareMailboxRequest,
  ActionResultDto<{ saved: true }, ActionError>
>(async (params) => {
  const parsed = shareSchema.safeParse(params);
  if (!parsed.success)
    return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
  try {
    await mailboxService.setSharedWithEveryone(
      parsed.data.mailboxId,
      parsed.data.sharedWithEveryone,
    );
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
  revalidatePath("/mailboxes", "layout");
  return toActionResult(ok({ saved: true }));
});

interface SetNewMailAlertsRequest extends AuthenticatedRequest {
  mailboxId: string;
  newMailAlerts: boolean;
}

/** Switches the caller's own alerts about new mail in one Mailbox. */
export const setMailboxNewMailAlertsAction = withSession<
  SetNewMailAlertsRequest,
  ActionResultDto<{ saved: true }, ActionError>
>(async (params) => {
  const parsed = newMailAlertsSchema.safeParse(params);
  if (!parsed.success)
    return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
  try {
    await mailboxService.setNewMailAlerts(
      parsed.data.mailboxId,
      parsed.data.newMailAlerts,
    );
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
  revalidatePath("/mailboxes", "layout");
  return toActionResult(ok({ saved: true }));
});

// Core checks each id: it is one plain path segment there.
const resendId = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/);
const emailSchema = z.object({
  mailboxId: z.uuid(),
  threadId: resendId,
  emailId: resendId,
});
// Core checks each address and the limit across the lists.
const recipients = z.array(z.string().trim().min(1).max(320)).min(1).max(10);
/** The saved draft an email goes out as; Core removes it then. */
const savedDraftSchema = z.object({
  id: z.uuid(),
  revision: z.int().min(1),
  replaceFiles: z.boolean().optional(),
});
const replySchema = emailSchema.extend({
  expectedRecipients: z.array(z.string()).min(1).max(10),
  cc: recipients.optional(),
  bcc: recipients.optional(),
  text: z.string().trim().min(1).max(50_000),
  draftId: z.uuid(),
  unresolvedReplyId: z.uuid().optional(),
  shownIds: z.array(resendId).max(1_000).optional(),
  answersKey: z.string().max(64).optional(),
  // Core checks their names and sizes.
  files: z.array(z.instanceof(File)).max(MAILBOX_MAX_FILES).optional(),
  savedDraft: savedDraftSchema.optional(),
});
const newEmailSchema = replySchema
  .pick({
    mailboxId: true,
    cc: true,
    bcc: true,
    text: true,
    draftId: true,
    unresolvedReplyId: true,
    files: true,
    savedDraft: true,
  })
  .extend({
    to: recipients,
    subject: z.string().trim().min(1).max(2_000),
  });
const forwardSchema = newEmailSchema
  .omit({ subject: true, files: true, savedDraft: true })
  .extend(emailSchema.shape)
  .extend({ text: newEmailSchema.shape.text.optional() });
const conflictDraft = z.object({
  id: z.string(),
  revision: z.number(),
  editor: z.object({ id: z.string(), name: z.string() }).nullable(),
});
const conflictDetails = z.object({
  recipients: z.array(z.string()).optional(),
  unresolvedReplyId: z.string().optional(),
  unresolvedKind: z.literal("forward").optional().catch(undefined),
  answersKey: z.string().optional(),
  draft: conflictDraft.optional().catch(undefined),
});

/** Core's answer to a refused email or draft, for its form. */
export type MailboxRefusal = ActionError &
  Omit<z.infer<typeof conflictDetails>, "draft"> & {
    status?: number;
    /** The draft as it is now, when someone else writes it or it changed. */
    draft?: z.infer<typeof conflictDraft> & { isMine: boolean };
  };

const threadSchema = emailSchema.omit({ emailId: true });

const threadReadSchema = threadSchema.extend({ through: z.iso.datetime() });

/** Marks the thread read for this person, up to the mail they were shown. */
export const markMailboxThreadReadAction = withSession<
  AuthenticatedRequest & z.infer<typeof threadReadSchema>,
  ActionResultDto<{ read: true }, ActionError>
>(async (params) => {
  const parsed = threadReadSchema.safeParse(params);
  if (!parsed.success)
    return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
  const { mailboxId, threadId, through } = parsed.data;
  try {
    await mailboxService.markThreadRead(mailboxId, threadId, through);
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
  revalidatePath("/mailboxes", "layout");
  return toActionResult(ok({ read: true }));
});

/**
 * Marks the thread unread for this person. It revalidates nothing: that would
 * render the open thread again, which marks it read. The page leaves instead.
 */
export const markMailboxThreadUnreadAction = withSession<
  AuthenticatedRequest & z.infer<typeof threadSchema>,
  ActionResultDto<{ unread: true }, ActionError>
>(async (params) => {
  const parsed = threadSchema.safeParse(params);
  if (!parsed.success)
    return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
  const { mailboxId, threadId } = parsed.data;
  try {
    await mailboxService.markThreadUnread(mailboxId, threadId);
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
  return toActionResult(ok({ unread: true }));
});

const threadMoveSchema = threadSchema.extend({
  folder: z.enum(["inbox", "archive", "spam", "trash"]),
});

/**
 * Moves the thread, for everyone. Like marking unread it revalidates nothing:
 * the page leaves. After an error the move may have happened all the same;
 * asking again is safe.
 */
export const moveMailboxThreadAction = withSession<
  AuthenticatedRequest & z.infer<typeof threadMoveSchema>,
  ActionResultDto<{ from: MailboxFolder | "inbox" | null }, ActionError>
>(async (params) => {
  const parsed = threadMoveSchema.safeParse(params);
  if (!parsed.success)
    return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
  const { mailboxId, threadId, folder } = parsed.data;
  try {
    const from = await mailboxService.moveThread(mailboxId, threadId, folder);
    return toActionResult(ok({ from }));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

const threadChangeSchema = threadSchema.extend({
  change: z.union([
    z.strictObject({
      assigneeUserId: userId.nullable(),
      expectedAssigneeUserId: userId.nullable(),
    }),
    z.strictObject({ doneThrough: resendId.nullable() }),
  ]),
});

/** Assigns the thread, marks it done or opens it again, for everyone. */
export const changeMailboxThreadAction = withSession<
  AuthenticatedRequest & z.infer<typeof threadChangeSchema>,
  ActionResultDto<{ changed: true }, ActionError>
>(async (params) => {
  const parsed = threadChangeSchema.safeParse(params);
  if (!parsed.success)
    return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
  const { mailboxId, threadId, change } = parsed.data;
  try {
    await mailboxService.changeThread(mailboxId, threadId, change);
  } catch (error) {
    // What was shown is out of date, for example after a 409.
    revalidatePath("/mailboxes", "layout");
    return toActionResult(err(toCoreApiActionError(error)));
  }
  revalidatePath("/mailboxes", "layout");
  return toActionResult(ok({ changed: true }));
});

const noteSchema = emailSchema
  .omit({ emailId: true })
  .extend({ noteId: z.uuid() });
const newNoteSchema = noteSchema.extend({
  text: z.string().trim().min(1).max(2_000),
});

/** Saves an internal note, which is never sent. The same id saves it once. */
export const saveMailboxNoteAction = withSession<
  AuthenticatedRequest & z.infer<typeof newNoteSchema>,
  ActionResultDto<{ saved: true }, ActionError & { status?: number }>
>(async (params) => {
  const parsed = newNoteSchema.safeParse(params);
  if (!parsed.success)
    return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
  const { mailboxId, threadId, noteId, text } = parsed.data;
  try {
    await mailboxService.saveNote(mailboxId, threadId, { id: noteId, text });
  } catch (error) {
    return toActionResult(
      err({
        ...toCoreApiActionError(error),
        ...(error instanceof CoreApiRequestError && { status: error.status }),
      }),
    );
  }
  revalidatePath("/mailboxes", "layout");
  return toActionResult(ok({ saved: true }));
});

/** Deletes the person's own internal note for good. */
export const deleteMailboxNoteAction = withSession<
  AuthenticatedRequest & z.infer<typeof noteSchema>,
  ActionResultDto<{ deleted: true }, ActionError>
>(async (params) => {
  const parsed = noteSchema.safeParse(params);
  if (!parsed.success)
    return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
  const { mailboxId, threadId, noteId } = parsed.data;
  try {
    await mailboxService.deleteNote(mailboxId, threadId, noteId);
  } catch (error) {
    // It may be gone already, for example deleted in another tab.
    revalidatePath("/mailboxes", "layout");
    return toActionResult(err(toCoreApiActionError(error)));
  }
  revalidatePath("/mailboxes", "layout");
  return toActionResult(ok({ deleted: true }));
});

type MailboxEmailRequest = AuthenticatedRequest & z.infer<typeof emailSchema>;

/** The email's untrusted HTML; the caller cleans and sandboxes it. */
export const getMailboxEmailHtmlAction = withSession<
  MailboxEmailRequest,
  ActionResultDto<MailboxEmailHtml, ActionError>
>(async (params) => {
  const parsed = emailSchema.safeParse(params);
  if (!parsed.success)
    return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
  const { mailboxId, threadId, emailId } = parsed.data;
  try {
    return toActionResult(
      ok(await mailboxService.emailHtml(mailboxId, threadId, emailId)),
    );
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

/** Who a reply to this email reaches; no recipients when it takes no reply. */
export const getMailboxReplyTargetAction = withSession<
  MailboxEmailRequest,
  ActionResultDto<MailboxReplyTarget, ActionError>
>(async (params) => {
  const parsed = emailSchema.safeParse(params);
  if (!parsed.success)
    return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
  const { mailboxId, threadId, emailId } = parsed.data;
  try {
    return toActionResult(
      ok(await mailboxService.replyTarget(mailboxId, threadId, emailId)),
    );
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

type SendMailboxReplyRequest = AuthenticatedRequest &
  z.infer<typeof replySchema>;

/** What a refused or unclear send tells the form. */
function sendFailure(error: unknown, userId?: string) {
  const status =
    error instanceof CoreApiRequestError ? error.status : undefined;
  // The Mailbox shows what is known of an email that may be out.
  if (status === undefined || status === 409 || status >= 500)
    revalidatePath("/mailboxes", "layout");
  return refusal(error, userId);
}

/** Core's answer with what the form needs to react to it. */
function refusal(error: unknown, userId?: string) {
  const isCoreError = error instanceof CoreApiRequestError;
  const status = isCoreError ? error.status : undefined;
  const { draft, ...details } =
    conflictDetails.safeParse(isCoreError ? error.details : null).data ?? {};
  return toActionResult(
    err({
      ...toCoreApiActionError(error),
      ...(status && { status }),
      ...details,
      ...(draft && {
        draft: { ...draft, isMine: draft.editor?.id === userId },
      }),
    }),
  );
}

/**
 * A Core deployed before this Web refuses the whole request over a field it
 * does not know, before it sends anything.
 */
function isOlderCore(error: unknown) {
  return (
    error instanceof CoreApiRequestError &&
    error.status === 422 &&
    /^Unrecognized key.*"shownIds"/.test(error.message)
  );
}

/** Sends one reply. A refusal names the addresses it is about; a conflict the new recipients, the unconfirmed earlier reply or the answers of others. */
export const sendMailboxReplyAction = withSession<
  SendMailboxReplyRequest,
  ActionResultDto<MailboxReplySent, MailboxRefusal>
>(async (params) => {
  const parsed = replySchema.safeParse(params);
  if (!parsed.success)
    return toActionResult(
      err({ code: CommonErrorCode.BAD_INPUT, status: 422 }),
    );
  const {
    mailboxId,
    threadId,
    emailId,
    shownIds,
    answersKey,
    files,
    ...draft
  } = parsed.data;
  const reply = { ...draft, inReplyToEmailId: emailId };
  let sent: MailboxReplySent;
  try {
    sent = await mailboxService
      .reply(mailboxId, threadId, { ...reply, shownIds, answersKey }, files)
      .catch((error: unknown) => {
        if (!isOlderCore(error)) throw error;
        return mailboxService.reply(mailboxId, threadId, reply, files);
      });
  } catch (error) {
    return sendFailure(error, params.session.user.id);
  }
  revalidatePath("/mailboxes", "layout");
  return toActionResult(ok(sent));
});

type SendMailboxEmailRequest = AuthenticatedRequest &
  z.infer<typeof newEmailSchema>;

/** Sends one new email. A refusal names the bad addresses, a conflict the unconfirmed earlier email. */
export const sendMailboxEmailAction = withSession<
  SendMailboxEmailRequest,
  ActionResultDto<{ sent: true }, MailboxRefusal>
>(async (params) => {
  const parsed = newEmailSchema.safeParse(params);
  if (!parsed.success)
    return toActionResult(
      err({ code: CommonErrorCode.BAD_INPUT, status: 422 }),
    );
  const { mailboxId, files, ...email } = parsed.data;
  try {
    await mailboxService.sendNew(mailboxId, email, files);
  } catch (error) {
    return sendFailure(error, params.session.user.id);
  }
  revalidatePath("/mailboxes", "layout");
  return toActionResult(ok({ sent: true }));
});

type SendMailboxForwardRequest = AuthenticatedRequest &
  z.infer<typeof forwardSchema>;

/** Forwards one received email with all its files. Refusals and conflicts as for a new email. */
export const sendMailboxForwardAction = withSession<
  SendMailboxForwardRequest,
  ActionResultDto<{ sent: true }, MailboxRefusal>
>(async (params) => {
  const parsed = forwardSchema.safeParse(params);
  if (!parsed.success)
    return toActionResult(
      err({ code: CommonErrorCode.BAD_INPUT, status: 422 }),
    );
  const { mailboxId, threadId, emailId, ...forward } = parsed.data;
  try {
    await mailboxService.forward(mailboxId, threadId, emailId, forward);
  } catch (error) {
    return sendFailure(error, params.session.user.id);
  }
  revalidatePath("/mailboxes", "layout");
  return toActionResult(ok({ sent: true }));
});

const draftSchema = z.object({ mailboxId: z.uuid(), draftId: z.uuid() });
const saveDraftSchema = draftSchema.extend({
  revision: z.int().min(0),
  reply: emailSchema.omit({ mailboxId: true }).optional(),
  to: recipients.optional(),
  cc: recipients.optional(),
  bcc: recipients.optional(),
  subject: z.string().max(2_000).optional(),
  text: z.string().max(50_000),
  replaceFiles: z.boolean().optional(),
  files: replySchema.shape.files,
});

/** A saved draft, and whether the person asking is the one who writes it. */
export type OpenedMailboxDraft = MailboxDraftContent & { isMine: boolean };

/**
 * Saves a draft while its form stays open, so it revalidates nothing: that
 * would render the thread again every few seconds.
 */
export const saveMailboxDraftAction = withSession<
  AuthenticatedRequest & z.infer<typeof saveDraftSchema>,
  ActionResultDto<MailboxSavedDraft, MailboxRefusal>
>(async (params) => {
  const parsed = saveDraftSchema.safeParse(params);
  if (!parsed.success)
    return toActionResult(
      err({ code: CommonErrorCode.BAD_INPUT, status: 422 }),
    );
  const { mailboxId, draftId, files, ...draft } = parsed.data;
  try {
    return toActionResult(
      ok(await mailboxService.saveDraft(mailboxId, draftId, draft, files)),
    );
  } catch (error) {
    return refusal(error, params.session.user.id);
  }
});

type DraftRequest = AuthenticatedRequest & z.infer<typeof draftSchema>;

/** The draft as last saved, also when someone else writes it. */
export const getMailboxDraftAction = withSession<
  DraftRequest,
  ActionResultDto<OpenedMailboxDraft, MailboxRefusal>
>(async ({ session, ...params }) => {
  const parsed = draftSchema.safeParse(params);
  if (!parsed.success)
    return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
  const { mailboxId, draftId } = parsed.data;
  try {
    const draft = await mailboxService.draft(mailboxId, draftId);
    return toActionResult(
      ok({ ...draft, isMine: draft.editor?.id === session.user.id }),
    );
  } catch (error) {
    return refusal(error);
  }
});

/** Makes the caller the one who writes the draft; the other's next save is refused. */
export const takeOverMailboxDraftAction = withSession<
  DraftRequest,
  ActionResultDto<OpenedMailboxDraft, MailboxRefusal>
>(async (params) => {
  const parsed = draftSchema.safeParse(params);
  if (!parsed.success)
    return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
  const { mailboxId, draftId } = parsed.data;
  try {
    const draft = await mailboxService.takeOverDraft(mailboxId, draftId);
    return toActionResult(ok({ ...draft, isMine: true }));
  } catch (error) {
    return refusal(error);
  }
});

const discardDraftSchema = draftSchema.extend({ revision: z.int().min(1) });

/** Deletes a draft for everyone, as the caller last saw it. */
export const discardMailboxDraftAction = withSession<
  AuthenticatedRequest & z.infer<typeof discardDraftSchema>,
  ActionResultDto<{ discarded: true }, MailboxRefusal>
>(async (params) => {
  const parsed = discardDraftSchema.safeParse(params);
  if (!parsed.success)
    return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
  const { mailboxId, draftId, revision } = parsed.data;
  try {
    await mailboxService.discardDraft(mailboxId, draftId, revision);
  } catch (error) {
    return refusal(error, params.session.user.id);
  }
  revalidatePath("/mailboxes", "layout");
  return toActionResult(ok({ discarded: true }));
});
