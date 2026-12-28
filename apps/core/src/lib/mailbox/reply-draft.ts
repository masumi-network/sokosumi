import { createHash } from "node:crypto";
import type { Prisma } from "@sokosumi/database";

import type { MailboxFile } from "@/lib/mailbox/attachments";
import { withMailboxLock } from "@/lib/mailbox/lock";

export interface ReplyDraft {
  mailboxId: string;
  userId: string;
  draftId: string;
}

/**
 * Runs one reply at a time per Mailbox and person (spec T7). Null, without
 * running, while another one runs. Throws when Redis does not answer.
 */
export function withReplyLock<T>(
  { mailboxId, userId }: ReplyDraft,
  run: () => Promise<T>,
): Promise<{ result: T } | null> {
  return withMailboxLock(`mailbox-reply-lock:${mailboxId}:${userId}`, run);
}

/** Resend's idempotency key of a draft. Resend forgets it after a day. */
export function replyDraftKey(draft: ReplyDraft): string {
  return `mailbox-reply:${draft.mailboxId}:${draft.userId}:${draft.draftId}`;
}

const sha256 = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");

/**
 * A draft's own `MailboxEmail` row, committed before the send and kept, so
 * neither a crash nor time makes Core forget that a reply may be out. Its id
 * is the draft's, and `resendEmailId` holds its state instead of an email id,
 * which never has a colon:
 *
 * - `draft:pending:<hash>`: may be out, or not. Only the id Resend answers a
 *   send with settles it: another email can have the same text and time. A new
 *   email adds `:<Resend draft id>`, the only draft a repeat ever sends.
 * - `draft:sent:<hash>:<email id>`: out; that email has its own row too.
 * - `draft:abandoned:<hash>`: its writer sent another reply past it, not knowing.
 */
const REPLY_DRAFT_PREFIX = "draft:";
const PENDING_REPLY_PREFIX = `${REPLY_DRAFT_PREFIX}pending:`;

/** A version 8 UUID, whose bits are the draft's hash. */
export function replyDraftRowId(draft: ReplyDraft): string {
  return sha256(replyDraftKey(draft)).replace(
    /^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/,
    "$1-$2-8$3-8$4-$5",
  );
}

/**
 * The `resendThreadId` of a new email's rows: Resend names no thread when it
 * takes one. No Resend id has a colon, so no thread read ever finds it. The
 * sent event then gives the email's own row its real thread.
 */
export const NEW_EMAIL_THREAD = "draft:new";

/** What a draft says and to whom. The row holds no mail content, only salted hashes. */
export function replyDraftHash(rowId: string, content: string[]): string {
  return sha256(JSON.stringify([rowId, ...content]));
}

/** The files' part of that hash. None without files, so a draft from before them still repeats. */
export function replyDraftFiles(files: MailboxFile[]): string[] {
  if (files.length === 0) return [];
  return [
    JSON.stringify({
      files: files.map(({ filename, content }) => [filename, sha256(content)]),
    }),
  ];
}

export function pendingReply(hash: string, resendDraftId?: string): string {
  return `${PENDING_REPLY_PREFIX}${hash}${resendDraftId ? `:${resendDraftId}` : ""}`;
}

export function abandonedReply(pending: string): string {
  return `${REPLY_DRAFT_PREFIX}abandoned:${pending.split(":")[2]}`;
}

export function parseReplyDraft(resendEmailId: string) {
  const [, state, hash, value] = resendEmailId.split(":");
  return {
    hash,
    state,
    sentEmailId: state === "sent" ? value : null,
    resendDraftId: state === "pending" ? value : undefined,
  };
}

/** Which of these Resend drafts an unconfirmed send holds: only a repeat may send them. */
export async function draftsBeingSent(
  db: Pick<Prisma.TransactionClient, "mailboxEmail">,
  mailboxId: string,
  resendDraftIds: string[],
): Promise<Set<string | undefined>> {
  const rows = await db.mailboxEmail.findMany({
    where: {
      mailboxId,
      resendEmailId: { startsWith: PENDING_REPLY_PREFIX },
      OR: resendDraftIds.map((id) => ({ resendEmailId: { endsWith: id } })),
    },
    select: { resendEmailId: true },
  });
  return new Set(
    rows.map((row) => parseReplyDraft(row.resendEmailId).resendDraftId),
  );
}

/** What an email of ours is when it is no answer (`MailboxEmail.kind`). */
export type MailboxEmailKind = "forward";

/** Settles a pending draft as out: its state, and the email's own row for "Sent by". */
export async function recordSentReply(
  db: Pick<Prisma.TransactionClient, "mailboxEmail">,
  draft: {
    id: string;
    mailboxId: string;
    resendThreadId: string;
    resendEmailId: string;
    sentByUserId: string | null;
    kind: string | null;
  },
  email: { id: string; receivedAt: Date },
): Promise<void> {
  await db.mailboxEmail.createMany({
    data: [
      {
        mailboxId: draft.mailboxId,
        resendEmailId: email.id,
        resendThreadId: draft.resendThreadId,
        direction: "outbound",
        senderCheck: "unchecked",
        sentByUserId: draft.sentByUserId,
        kind: draft.kind,
        receivedAt: email.receivedAt,
      },
    ],
    skipDuplicates: true,
  });
  // Resend's sent event can come first; it names nobody and no kind.
  if (draft.sentByUserId)
    await db.mailboxEmail.updateMany({
      where: {
        mailboxId: draft.mailboxId,
        resendEmailId: email.id,
        sentByUserId: null,
      },
      data: { sentByUserId: draft.sentByUserId, kind: draft.kind },
    });
  const { hash } = parseReplyDraft(draft.resendEmailId);
  await db.mailboxEmail.updateMany({
    where: { id: draft.id, resendEmailId: draft.resendEmailId },
    data: { resendEmailId: `${REPLY_DRAFT_PREFIX}sent:${hash}:${email.id}` },
  });
}

/** A reply or forward sent from the app, by anyone. */
export interface ThreadReply {
  id: string;
  /** The email it went out as; null while that is unconfirmed. */
  emailId: string | null;
  sentByName: string | null;
  sentAt: Date;
  forward: boolean;
}

/** The thread's unconfirmed replies, and those confirmed since `since`, oldest first. */
export async function threadReplies(
  db: Pick<Prisma.TransactionClient, "mailboxEmail">,
  where: { mailboxId: string; resendThreadId: string },
  since: Date,
): Promise<ThreadReply[]> {
  const rows = await db.mailboxEmail.findMany({
    where: {
      ...where,
      direction: "outbound",
      OR: [
        { resendEmailId: { startsWith: PENDING_REPLY_PREFIX } },
        {
          receivedAt: { gte: since },
          NOT: { resendEmailId: { startsWith: REPLY_DRAFT_PREFIX } },
        },
      ],
    },
    select: {
      id: true,
      resendEmailId: true,
      receivedAt: true,
      kind: true,
      sentBy: { select: { name: true } },
    },
    orderBy: { receivedAt: "asc" },
  });
  return rows.map((row) => ({
    id: row.id,
    emailId: row.resendEmailId.startsWith(PENDING_REPLY_PREFIX)
      ? null
      : row.resendEmailId,
    sentByName: row.sentBy?.name ?? null,
    sentAt: row.receivedAt,
    forward: row.kind === "forward",
  }));
}

/**
 * Answers of others since the email being answered: sent in Resend or the app,
 * or a teammate's reply that may still be on its way. An email without a person
 * counts even when a draft is repeated: nothing tells whether it is that draft.
 * A forward answers no one. One whose answer from Resend was lost still counts
 * until its sender repeats it: its sent event cannot be told from a reply's.
 */
export async function answersByOthers(
  db: Pick<Prisma.TransactionClient, "mailboxEmail">,
  thread: { mailboxId: string; resendThreadId: string },
  input: { emailId: string; userId: string },
): Promise<{ id: string; resendEmailId: string }[]> {
  const answered = await db.mailboxEmail.findFirst({
    where: { mailboxId: thread.mailboxId, resendEmailId: input.emailId },
    select: { receivedAt: true },
  });
  return db.mailboxEmail.findMany({
    where: {
      ...thread,
      direction: "outbound",
      // Mail from before the Mailbox has no row: then every answer counts.
      ...(answered && { receivedAt: { gte: answered.receivedAt } }),
      AND: [
        {
          OR: [{ sentByUserId: { not: input.userId } }, { sentByUserId: null }],
        },
        { OR: [{ kind: null }, { kind: { not: "forward" } }] },
        {
          OR: [
            { resendEmailId: { startsWith: PENDING_REPLY_PREFIX } },
            { NOT: { resendEmailId: { startsWith: REPLY_DRAFT_PREFIX } } },
          ],
        },
      ],
    },
    select: { id: true, resendEmailId: true },
  });
}

/** Stands for exactly these answers, at one length however many there are. */
export function answersKeyOf(answers: { id: string }[]): string {
  return sha256(JSON.stringify(answers.map(({ id }) => id).toSorted()));
}

/**
 * The person's own unknown replies in the thread, newest first. Sending past
 * one goes past the older ones too, so several never block in turns.
 */
export function pendingReplies(
  db: Pick<Prisma.TransactionClient, "mailboxEmail">,
  where: { mailboxId: string; resendThreadId: string; sentByUserId: string },
) {
  return db.mailboxEmail.findMany({
    where: { ...where, resendEmailId: { startsWith: PENDING_REPLY_PREFIX } },
    select: { id: true, resendEmailId: true, receivedAt: true, kind: true },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
  });
}
