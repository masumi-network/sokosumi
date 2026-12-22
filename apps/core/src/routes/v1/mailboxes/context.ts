import type { Context } from "hono";

import { notFound } from "@/helpers/error";
import type { EnvVariables } from "@/lib/hono";
import {
  findManageableMailbox,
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
  const mailbox = await findReadableMailbox(caller, mailboxId);
  if (!mailbox?.resendInboxId) throw notFound("Not Found");
  return {
    caller,
    mailbox: { ...mailbox, resendInboxId: mailbox.resendInboxId },
  };
}

/** The caller, when they manage the Mailbox; anyone else gets the same 404. */
export async function requireMailboxManager(
  c: Context<EnvVariables>,
  mailboxId: string,
): Promise<MailboxCaller> {
  const caller = await requireMailboxCaller(c);
  if (!(await findManageableMailbox(caller, mailboxId)))
    throw notFound("Not Found");
  return caller;
}
