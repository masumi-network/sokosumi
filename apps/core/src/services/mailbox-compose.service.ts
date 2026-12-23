import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

import {
  createMailboxDraft,
  deleteMailboxDraft,
  isMailboxResendFailure,
  reserveMailboxDraftSend,
} from "@/clients/mailbox-resend.client";
import { unprocessableEntity } from "@/helpers/error";
import { parseExactSender } from "@/lib/mailbox/address";
import { mailboxComposeCap } from "@/lib/mailbox/limits";
import { NEW_EMAIL_THREAD } from "@/lib/mailbox/reply-draft";

import {
  type MailboxSendInput,
  REPLY,
  sendOnce,
} from "./mailbox-reply.service";

function recipientInvalid() {
  return unprocessableEntity("This is not an address that takes email", {
    kind: CORE_API_ERROR_KINDS.MAILBOX_RECIPIENT_INVALID,
  });
}

/**
 * Sends a new plain-text email from a Mailbox to one address, any address
 * (owner decision). It is saved as a Resend draft first and its id kept before
 * the send, so a repeat sends that same draft and Resend sends it once.
 */
export async function sendNewMailboxEmail(
  input: MailboxSendInput & { to: string; subject: string },
): Promise<{ emailId: string }> {
  const { mailbox, subject, text } = input;
  const inboxId = mailbox.resendInboxId;
  // One plain address: a display name could show another one than it reaches.
  const to = /[<>"]/.test(input.to) ? null : parseExactSender(input.to);
  if (!to) throw recipientInvalid();
  return sendOnce(input, {
    operation: "mailbox_compose",
    noun: "email",
    threadId: NEW_EMAIL_THREAD,
    content: [to.address, subject, text],
    cap: mailboxComposeCap,
    prepare: async (idempotencyKey, keptDraftId) => {
      const draftId =
        keptDraftId ??
        (
          await createMailboxDraft(
            { inboxId, to: to.address, subject, text },
            REPLY,
          ).catch((error: unknown) => {
            // Core checked everything else, and nothing has gone out.
            if (
              isMailboxResendFailure(error, "refused") &&
              (error.statusCode === 400 || error.statusCode === 422)
            )
              throw recipientInvalid();
            throw error;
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
        send: (budgetMs) =>
          send({ inboxId, draftId, idempotencyKey }, budgetMs),
        discard,
      };
    },
  });
}
