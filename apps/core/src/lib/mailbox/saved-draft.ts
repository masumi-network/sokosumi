import type { Prisma } from "@sokosumi/database";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";

import {
  isEmailRefusal,
  isMailboxResendFailure,
  MailboxResendError,
  type ResendDraft,
} from "@/clients/mailbox-resend.client";
import { getEnv } from "@/config/env";
import {
  conflict,
  notFound,
  serviceUnavailable,
  tooManyRequests,
} from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { recordCoreWarning } from "@/lib/evlog";
import { filesRefused } from "@/lib/mailbox/attachments";
import { withMailboxLock } from "@/lib/mailbox/lock";
import { recipientInvalid } from "@/lib/mailbox/recipients";
import { shownName } from "@/lib/mailbox/shown-name";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";

/**
 * What Core keeps of a saved draft: which one it is in Resend, who writes it
 * and since when. The text, people and files are only in Resend (ADR 0098).
 */
export interface SavedDraftInfo {
  id: string;
  /** The email it answers; null for a new one. */
  emailId: string | null;
  /** The only person who may save it; null when anybody may take it over. */
  editor: { id: string; name: string } | null;
  revision: number;
  savedAt: string;
}

const SELECT = {
  id: true,
  resendDraftId: true,
  resendThreadId: true,
  repliedEmailId: true,
  revision: true,
  createdAt: true,
  updatedAt: true,
  editor: { select: { id: true, name: true } },
} as const;

export type SavedDraftRow = Prisma.MailboxSavedDraftGetPayload<{
  select: typeof SELECT;
}>;

type Db = Pick<Prisma.TransactionClient, "mailboxSavedDraft">;

export const savedDraftInfo = (row: SavedDraftRow): SavedDraftInfo => ({
  id: row.id,
  emailId: row.repliedEmailId,
  editor: row.editor && {
    id: row.editor.id,
    name: shownName(row.editor.name),
  },
  revision: row.revision,
  savedAt: row.updatedAt.toISOString(),
});

export function findSavedDraft(
  mailboxId: string,
  draft: { id: string } | { repliedEmailId: string },
  db: Db = prisma,
): Promise<SavedDraftRow | null> {
  return db.mailboxSavedDraft.findFirst({
    where: { ...draft, mailboxId },
    select: SELECT,
  });
}

/** Core's part of these Resend drafts, by their ids there. */
export async function savedDraftsByResendId(
  mailboxId: string,
  resendDraftIds: string[],
): Promise<Map<string | null, SavedDraftRow>> {
  const rows = await prisma.mailboxSavedDraft.findMany({
    where: { mailboxId, resendDraftId: { in: resendDraftIds } },
    select: SELECT,
  });
  return new Map(rows.map((row) => [row.resendDraftId, row]));
}

/** The reply drafts of these threads, newest first. */
export async function savedReplyDrafts(
  mailboxId: string,
  where: { resendThreadId: { in: string[] } } | { repliedEmailId: string },
): Promise<(SavedDraftInfo & { threadId: string | null })[]> {
  if (!getEnv().MAILBOX_COMPOSE_ENABLED) return [];
  const rows = await prisma.mailboxSavedDraft.findMany({
    where: { ...where, mailboxId },
    select: SELECT,
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
  });
  return rows.map((row) => ({
    ...savedDraftInfo(row),
    threadId: row.resendThreadId,
  }));
}

export async function dropSavedDraft(
  mailboxId: string,
  id: string,
  db: Db = prisma,
): Promise<void> {
  await db.mailboxSavedDraft.deleteMany({ where: { id, mailboxId } });
}

/** Someone else writes it, or it was saved since the caller saw it. */
export function savedDraftChanged(row: SavedDraftRow) {
  return conflict("This draft changed since you opened it", {
    kind: CORE_API_ERROR_KINDS.MAILBOX_SAVED_DRAFT_CHANGED,
    extensions: { draft: savedDraftInfo(row) },
  });
}

export function savedDraftGone() {
  return notFound("This draft was sent or discarded", {
    kind: CORE_API_ERROR_KINDS.MAILBOX_SAVED_DRAFT_GONE,
  });
}

/** Resend refuses its people or its files. Core checked everything else. */
export function savedDraftRefusal<E>(
  error: E,
  hasFiles: boolean,
): E | HTTPException {
  if (!isEmailRefusal(error)) return error;
  return hasFiles ? filesRefused() : recipientInvalid();
}

/** Only the person who writes it, and only with the version they last saw. */
export function requireDraftWriter(
  row: SavedDraftRow,
  userId: string,
  revision: number,
): void {
  if (row.editor?.id !== userId || row.revision !== revision)
    throw savedDraftChanged(row);
}

/**
 * The draft as Resend has it. One that was sent or deleted there is gone here
 * too: its row goes, and `read` says so.
 */
export async function readSavedDraft(
  mailboxId: string,
  id: string,
  read: () => Promise<ResendDraft | null>,
): Promise<ResendDraft> {
  const draft = await read().catch((error: unknown) => {
    if (isMailboxResendFailure(error, "gone")) return null;
    throw error;
  });
  if (draft && !draft.email_id) return draft;
  await dropSavedDraft(mailboxId, id);
  throw savedDraftGone();
}

const busy = (message: string) =>
  tooManyRequests(message, { retryAfterSeconds: 1, reportToSentry: false });

/**
 * Runs one change of a draft at a time, its send included. Resend compares no
 * versions, so without the lock a slow save could undo a newer one.
 */
export async function withSavedDraftLock<T>(
  mailboxId: string,
  id: string,
  run: () => Promise<T>,
): Promise<T> {
  try {
    const locked = await withMailboxLock(
      `mailbox-draft-lock:${mailboxId}:${id}`,
      run,
    );
    if (!locked) throw busy("This draft is being saved or sent");
    return locked.result;
  } catch (error) {
    if (error instanceof HTTPException) throw error;
    if (isMailboxResendFailure(error, "busy", "throttled"))
      throw busy("Drafts are busy; try again shortly");
    if (isMailboxResendFailure(error, "gone")) throw notFound("Not Found");
    // Ids and the error class only (spec T16).
    recordCoreWarning(
      { operation: "mailbox_draft", mailboxId },
      {
        message: "A Mailbox draft was not confirmed",
        why: "Resend, Redis or Postgres failed or timed out",
        fix: "None needed: the next save repeats it. For status 401 or 403, check the Resend key's permissions.",
      },
      {
        failure: messageSafeErrorFields(error),
        status: error instanceof MailboxResendError ? error.statusCode : null,
      },
    );
    throw serviceUnavailable("The draft was not confirmed; try again", {
      retryAfterSeconds: 5,
      reportToSentry: false,
    });
  }
}
