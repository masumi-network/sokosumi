import {
  createMailboxDraft,
  deleteMailboxDraft,
  isEmailRefusal,
  reserveMailboxDraftSend,
} from "@/clients/mailbox-resend.client";
import prisma from "@/lib/db/prisma";
import { filesRefused } from "@/lib/mailbox/attachments";
import { mailboxComposeCap } from "@/lib/mailbox/limits";
import {
  recipientInvalid,
  requireDomainsTakeMail,
  requireRecipients,
} from "@/lib/mailbox/recipients";
import { NEW_EMAIL_THREAD, replyDraftFiles } from "@/lib/mailbox/reply-draft";

import { requireComposeNotPaused } from "./mailbox-delivery.service";
import {
  type MailboxSendInput,
  prepareSavedDraft,
  REPLY,
  savedDraftContent,
  sendOnce,
} from "./mailbox-reply.service";

/**
 * Sends a new plain-text email from a Mailbox to any addresses (owner
 * decision). It is saved as a Resend draft first and its id kept before
 * the send, so a repeat sends that same draft and Resend sends it once.
 */
export async function sendNewMailboxEmail(
  input: MailboxSendInput & {
    to: string[];
    cc?: string[];
    bcc?: string[];
    subject: string;
  },
): Promise<{ emailId: string }> {
  const { mailbox, subject, text, savedDraft, files = [] } = input;
  const inboxId = mailbox.resendInboxId;
  const { to, cc, bcc } = requireRecipients(input);
  const all = [...to, ...cc, ...bcc];
  const [first = "", ...others] = to;
  // Core checked everything else, and nothing has gone out.
  const refused = () =>
    files.length > 0 ? filesRefused() : recipientInvalid();
  return sendOnce(input, {
    operation: "mailbox_compose",
    noun: "email",
    threadId: NEW_EMAIL_THREAD,
    content: [
      first,
      subject,
      text,
      // Only when there are any: a draft from before them still repeats.
      ...(all.length > 1 ? [JSON.stringify([others, cc, bcc])] : []),
      ...replyDraftFiles(files),
      ...savedDraftContent(savedDraft),
    ],
    savedDraftId: savedDraft?.id,
    cap: (draft) => mailboxComposeCap({ ...draft, recipients: all.length }),
    prepare: async (idempotencyKey, keptDraftId) => {
      await requireComposeNotPaused(prisma, mailbox.id);
      if (!keptDraftId) await requireDomainsTakeMail(all);
      if (savedDraft)
        return prepareSavedDraft(
          input,
          savedDraft,
          { to, cc, bcc, subject },
          idempotencyKey,
          keptDraftId,
        );
      const draftId =
        keptDraftId ??
        (
          await createMailboxDraft(
            {
              inboxId,
              to,
              ...(cc.length > 0 && { cc }),
              ...(bcc.length > 0 && { bcc }),
              subject,
              text,
              ...(files.length > 0 && { attachments: files }),
            },
            REPLY,
          ).catch((error: unknown) => {
            throw isEmailRefusal(error) ? refused() : error;
          })
        ).id;
      const discard = () =>
        deleteMailboxDraft({ inboxId, draftId }, { waitSeconds: 0 });
      const send = await reserveMailboxDraftSend(REPLY).catch(
        async (error: unknown) => {
          if (!keptDraftId) await discard().catch(() => {});
          throw error;
        },
      );
      return {
        resendDraftId: draftId,
        send: async (budgetMs) => {
          const outcome = await send(
            { inboxId, draftId, idempotencyKey },
            budgetMs,
          );
          // A kept draft had an unknown outcome, which a refusal now does not settle.
          return !keptDraftId &&
            "refused" in outcome &&
            isEmailRefusal(outcome.refused)
            ? { refused: refused() }
            : outcome;
        },
        discard,
      };
    },
    recheck: (tx) => requireComposeNotPaused(tx, mailbox.id),
  });
}
