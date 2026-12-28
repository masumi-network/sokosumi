import {
  getMailboxDraft,
  isMailboxResendFailure,
} from "@/clients/mailbox-resend.client";
import { getEnv } from "@/config/env";
import prisma from "@/lib/db/prisma";
import { tryUseLogger } from "@/lib/evlog";
import { invalidateMailboxDraftList } from "@/lib/mailbox/cache";
import { LIVE_MAILBOX_WHERE, MAILBOX_STATE } from "@/lib/mailbox/config";

import { LOCK_TIMEOUT, RECORD_TRANSACTION } from "./mailbox-delivery.service";

/** Of a Resend draft, what Core keeps when it was written there. */
interface FoundDraft {
  id: string;
  thread_id: string | null;
  reply_to_email_id: string | null;
  updated_at: string;
}

/**
 * Gives drafts written in Resend a row without an editor, so anybody who may
 * reply can take them over. An email that already has a draft here keeps it.
 */
export async function adoptResendDrafts(
  mailbox: { id: string; resendInboxId: string },
  drafts: FoundDraft[],
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT}, true)`;
    // The no-op update holds off a close and a disconnect, which delete the rows.
    const { count } = await tx.mailbox.updateMany({
      where: { ...mailbox, ...LIVE_MAILBOX_WHERE },
      data: { state: MAILBOX_STATE.ACTIVE },
    });
    if (count === 0) return;
    await tx.mailboxSavedDraft.createMany({
      data: drafts.map((draft) => ({
        id: crypto.randomUUID(),
        mailboxId: mailbox.id,
        resendDraftId: draft.id,
        // Only a reply belongs to a thread here.
        resendThreadId: draft.reply_to_email_id && draft.thread_id,
        repliedEmailId: draft.reply_to_email_id,
        revision: 1,
        updatedAt: new Date(draft.updated_at),
      })),
      skipDuplicates: true,
    });
  }, RECORD_TRANSACTION);
}

export interface MailboxDraftEvent {
  type: "created" | "updated" | "sent" | "deleted";
  inboxId: string;
  draftId: string;
  /** Who did it, as Resend names it: `api` is Core itself. */
  source: string | null;
  createdAt: Date;
}

/**
 * Follows a draft Resend says was written, sent or deleted. Events come in any
 * order and more than once, or never: without them a draft is found by the
 * list and dropped when it is opened. Throws when Resend should try again.
 */
export async function recordMailboxDraftEvent(
  event: MailboxDraftEvent,
): Promise<void> {
  if (!getEnv().MAILBOX_COMPOSE_ENABLED) return;
  const mailbox = await prisma.mailbox.findFirst({
    where: { resendInboxId: event.inboxId, ...LIVE_MAILBOX_WHERE },
    select: { id: true },
  });
  if (!mailbox) return;
  const where = { mailboxId: mailbox.id, resendDraftId: event.draftId };
  const outcome = await followDraft(event, mailbox.id, where);
  tryUseLogger()?.set({
    mailboxDraft: { event: event.type, outcome, mailboxId: mailbox.id },
  });
  if (outcome === "changed" || outcome === "adopted")
    await invalidateMailboxDraftList(mailbox.id).catch(() => {});
}

async function followDraft(
  { type, inboxId, draftId, source, createdAt }: MailboxDraftEvent,
  mailboxId: string,
  where: { mailboxId: string; resendDraftId: string },
): Promise<"dropped" | "own" | "changed" | "known" | "adopted" | "gone"> {
  // Final, whoever did it: a send that repeats has its own record of the draft.
  if (type === "sent" || type === "deleted") {
    await prisma.mailboxSavedDraft.deleteMany({ where });
    return "dropped";
  }
  // Core wrote its row before it asked Resend. An event that does not say who
  // did it may be Core's too, and must not take a draft from its writer.
  if (!source || source === "api") return "own";
  // The next save here gets a 409, so it cannot overwrite what Resend has now.
  // An older or repeated event finds the row newer and changes nothing.
  const { count } = await prisma.mailboxSavedDraft.updateMany({
    where: { ...where, updatedAt: { lt: createdAt } },
    data: {
      revision: { increment: 1 },
      editorUserId: null,
      updatedAt: createdAt,
    },
  });
  if (count > 0) return "changed";
  if (await prisma.mailboxSavedDraft.findFirst({ where, select: { id: true } }))
    return "known";
  // It may be sent or deleted by now, and that event may have come first.
  const draft = await getMailboxDraft(
    { inboxId, draftId },
    { waitSeconds: 0 },
  ).catch((error: unknown) => {
    if (isMailboxResendFailure(error, "gone")) return null;
    throw error;
  });
  if (!draft || draft.email_id) return "gone";
  await adoptResendDrafts({ id: mailboxId, resendInboxId: inboxId }, [draft]);
  return "adopted";
}
