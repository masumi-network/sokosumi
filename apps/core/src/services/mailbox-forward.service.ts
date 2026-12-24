import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

import {
  isAddressRefusal,
  reserveMailboxForward,
} from "@/clients/mailbox-resend.client";
import { notFound, unprocessableEntity } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { mailboxForwardFiles } from "@/lib/mailbox/attachments";
import { mailboxComposeCap } from "@/lib/mailbox/limits";
import {
  recipientInvalid,
  requireDomainsTakeMail,
  requireRecipients,
} from "@/lib/mailbox/recipients";

import { requireComposeNotPaused } from "./mailbox-delivery.service";
import { readInboxEmail } from "./mailbox-read.service";
import {
  type MailboxSendInput,
  REPEAT_MS,
  REPLY,
  requireReplyAccess,
  sendOnce,
} from "./mailbox-reply.service";

function forwardRefused() {
  return unprocessableEntity("This email cannot be forwarded", {
    kind: CORE_API_ERROR_KINDS.MAILBOX_FORWARD_REFUSED,
  });
}

/** Lower-cased and without a plus tag. */
const inboxAddress = (address: string) =>
  address.toLowerCase().replace(/\+[^@]*/, "");

/**
 * Forwards one received email to any addresses, under a new email's limits.
 * Resend quotes it and sends all its original files, which nobody scanned
 * (owner decision); it offers no way to leave one out. Mail that takes no
 * reply can be forwarded too.
 */
export async function sendMailboxForward(
  input: Omit<MailboxSendInput, "text"> & {
    threadId: string;
    emailId: string;
    to: string[];
    cc?: string[];
    bcc?: string[];
    /** The person's note above the quoted email. */
    text?: string;
  },
): Promise<{ emailId: string }> {
  const { mailbox, threadId, emailId, text = "" } = input;
  const { to, cc, bcc } = requireRecipients(input);
  const all = [...to, ...cc, ...bcc];
  // It would come back as new mail from the Mailbox itself.
  const own = all.filter(
    (address) => inboxAddress(address) === inboxAddress(mailbox.address),
  );
  if (own.length > 0) throw recipientInvalid(own);
  return sendOnce(input, {
    operation: "mailbox_forward",
    noun: "forward",
    kind: "forward",
    threadId,
    content: [
      "forward",
      threadId,
      emailId,
      JSON.stringify([to, cc, bcc]),
      text,
    ],
    repeatMs: REPEAT_MS,
    cap: (draft) => mailboxComposeCap({ ...draft, recipients: all.length }),
    prepare: async (idempotencyKey) => {
      await requireComposeNotPaused(prisma, mailbox.id);
      await requireDomainsTakeMail(all);
      const email = await readInboxEmail(mailbox, threadId, emailId);
      // The read can wait on Resend: whoever lost access meanwhile learns nothing.
      await requireReplyAccess(input, prisma);
      if (email?.direction !== "inbound") throw notFound("Not Found");
      if (mailboxForwardFiles(email).some(({ allowed }) => !allowed))
        throw forwardRefused();
      const send = await reserveMailboxForward(REPLY);
      return {
        send: async (budgetMs) => {
          const outcome = await send(
            {
              inboxId: mailbox.resendInboxId,
              threadId,
              emailId,
              to,
              ...(cc.length > 0 && { cc }),
              ...(bcc.length > 0 && { bcc }),
              ...(text && { text }),
              idempotencyKey,
            },
            budgetMs,
          );
          // Too large, too many files, a blocked type or an address: Resend's
          // answer does not reliably tell which.
          return "refused" in outcome && isAddressRefusal(outcome.refused)
            ? { refused: forwardRefused() }
            : outcome;
        },
      };
    },
    recheck: (tx) => requireComposeNotPaused(tx, mailbox.id),
  });
}
