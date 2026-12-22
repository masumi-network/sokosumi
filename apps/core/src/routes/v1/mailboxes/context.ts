import type { Context } from "hono";

import { notFound } from "@/helpers/error";
import type { EnvVariables } from "@/lib/hono";
import {
  findReadableMailbox,
  type MailboxCaller,
  resolveMailboxCaller,
} from "@/lib/mailbox/access";

/** Every Mailbox response is private and never stored (spec T7). */
export function noStore(c: Context<EnvVariables>) {
  c.header("Cache-Control", "private, no-store");
}

/** The caller, or the 404 that says Mailboxes do not exist for them. */
export async function requireMailboxCaller(
  c: Context<EnvVariables>,
): Promise<MailboxCaller> {
  noStore(c);
  const caller = await resolveMailboxCaller(
    c.var.authContext,
    c.var.workspaceContext,
  );
  if (!caller) throw notFound("Not Found");
  return caller;
}

/** A Mailbox the caller reads, or one uniform 404 (spec T2). */
export async function requireReadableMailbox(
  c: Context<EnvVariables>,
  mailboxId: string,
) {
  const caller = await requireMailboxCaller(c);
  const mailbox = findReadableMailbox(caller, mailboxId);
  if (!mailbox?.resendInboxId) throw notFound("Not Found");
  return {
    caller,
    mailbox: { ...mailbox, resendInboxId: mailbox.resendInboxId },
  };
}

/**
 * Reads mail through a Mailbox's inbox for a caller who may, before and after.
 * The read can wait on Resend, and meanwhile an admin may disconnect the
 * inbox and connect it to another workspace, or the caller may lose access:
 * the answer could then hold the new team's mail. Nothing may be awaited
 * between this and the response.
 */
export async function readThroughMailbox<T>(
  c: Context<EnvVariables>,
  mailboxId: string,
  read: (mailbox: { id: string; resendInboxId: string }) => Promise<T>,
): Promise<T> {
  const { mailbox } = await requireReadableMailbox(c, mailboxId);
  const mail = await read(mailbox);
  const { mailbox: now } = await requireReadableMailbox(c, mailboxId);
  if (now.resendInboxId !== mailbox.resendInboxId) throw notFound("Not Found");
  return mail;
}
