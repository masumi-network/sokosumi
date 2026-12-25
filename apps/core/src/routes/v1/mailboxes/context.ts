import type { Context } from "hono";

import { getEnv } from "@/config/env";
import { forbidden, notFound } from "@/helpers/error";
import type { EnvVariables } from "@/lib/hono";
import {
  type CallerMailbox,
  findReadableMailbox,
  type MailboxCaller,
  resolveMailboxCaller,
} from "@/lib/mailbox/access";
import type { MailboxAccess } from "@/lib/mailbox/config";
import { threadHoldsReceivedMail } from "@/services/mailbox-read.service";

/** Also fits a route whose own middleware adds variables. */
type MailboxContext = Pick<Context<EnvVariables>, "header" | "var">;

/** Every Mailbox response is private and never stored (spec T7). */
export function noStore(c: MailboxContext) {
  c.header("Cache-Control", "private, no-store");
}

/** The caller, or the 404 that says Mailboxes do not exist for them. */
export async function requireMailboxCaller(
  c: MailboxContext,
): Promise<MailboxCaller> {
  noStore(c);
  const caller = await resolveMailboxCaller(
    c.var.authContext,
    c.var.workspaceContext,
  );
  if (!caller) throw notFound("Not Found");
  return caller;
}

/**
 * A Mailbox the caller reads, or one uniform 404 (spec T2). With `reply`,
 * someone who only reads it gets a 403.
 */
export async function requireReadableMailbox(
  c: MailboxContext,
  mailboxId: string,
  access: MailboxAccess = "read",
) {
  const caller = await requireMailboxCaller(c);
  const mailbox = findReadableMailbox(caller, mailboxId);
  if (!mailbox?.resendInboxId) throw notFound("Not Found");
  if (access === "reply" && mailbox.access !== "reply")
    throw forbidden("You can read this Mailbox but not reply from it");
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
 * between this and the response. `read` gets that same check, for a call it
 * has to wait for: it throws when the access or the inbox changed.
 */
export async function readThroughMailbox<T>(
  c: Context<EnvVariables>,
  mailboxId: string,
  read: (
    mailbox: CallerMailbox & { resendInboxId: string },
    userId: string,
    recheck: () => Promise<void>,
  ) => Promise<T>,
  access: MailboxAccess = "read",
): Promise<T> {
  const { mailbox, caller } = await requireReadableMailbox(
    c,
    mailboxId,
    access,
  );
  const recheck = async () => {
    // Not `access`: what was read can hold more than a reader may see.
    const { mailbox: now } = await requireReadableMailbox(
      c,
      mailboxId,
      mailbox.access ?? access,
    );
    if (now.resendInboxId !== mailbox.resendInboxId)
      throw notFound("Not Found");
  };
  const mail = await read(mailbox, caller.userId, recheck);
  await recheck();
  return mail;
}

/** Someone who may save, take over or discard drafts; 404 while composing is off. */
export async function requireDraftMailbox(c: MailboxContext, id: string) {
  noStore(c);
  // First, so a reader's 403 does not tell that drafts exist.
  if (!getEnv().MAILBOX_COMPOSE_ENABLED) throw notFound("Not Found");
  return requireReadableMailbox(c, id, "reply");
}

/** Threads with sent mail only show to those who may write new emails, as the sent folder does. */
export function seesSentOnly({ access }: Pick<CallerMailbox, "access">) {
  return access === "reply" && Boolean(getEnv().MAILBOX_COMPOSE_ENABLED);
}

/** {@link readThroughMailbox} for one thread: null, too, for sent mail only the caller may not see. */
export function readMailboxThreadThrough<T>(
  c: Context<EnvVariables>,
  mailboxId: string,
  threadId: string,
  read: (
    mailbox: CallerMailbox & { resendInboxId: string },
    userId: string,
  ) => Promise<T>,
): Promise<T | null> {
  return readThroughMailbox(c, mailboxId, async (mailbox, userId) =>
    seesSentOnly(mailbox) ||
    (await threadHoldsReceivedMail(mailbox, userId, threadId))
      ? read(mailbox, userId)
      : null,
  );
}
