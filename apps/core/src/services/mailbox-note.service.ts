import { HTTPException } from "hono/http-exception";

import { notFound, unprocessableEntity } from "@/helpers/error";
import { isPoolCheckoutTimeout } from "@/helpers/error-handler";
import prisma from "@/lib/db/prisma";
import { shouldSuppressSentryForExternalError } from "@/lib/external-service-errors";
import type { MailboxCaller } from "@/lib/mailbox/access";
import { shownName } from "@/lib/mailbox/shown-name";
import { safeErrorCode, safeErrorName } from "@/lib/safe-error-fields";
import { asMailboxReplier } from "./mailbox-thread.service";

/**
 * Internal notes on a Mailbox thread. They stay in Core: nothing that sends
 * mail may import this module (`mailbox-note.test.ts`).
 */
export interface MailboxThreadNote {
  id: string;
  /** Null once the account is deleted. */
  author: { id: string; name: string; image: string | null } | null;
  text: string;
  createdAt: string;
  /** The reader wrote it. */
  mine: boolean;
}

interface NoteThread {
  mailboxId: string;
  threadId: string;
}

const MAX_NOTES = 100;
/** Fits a picture's address; an inline image, repeated on each note, is left out. */
const MAX_IMAGE_CHARS = 1_000;

const NOTE_SELECT = {
  id: true,
  text: true,
  createdAt: true,
  author: { select: { id: true, name: true, image: true } },
} as const;

const boundedAuthor = ({
  id,
  name,
  image,
}: NonNullable<MailboxThreadNote["author"]>) => ({
  id,
  name: shownName(name),
  image: image && image.length <= MAX_IMAGE_CHARS ? image : null,
});

/**
 * An unexpected error for Sentry without its message, stack and cause: Prisma
 * quotes the call's arguments there, the note's text included. Those the error
 * handler answers in its own words or keeps out of Sentry pass as they are.
 */
function withoutNoteText(error: unknown): unknown {
  if (
    error instanceof HTTPException ||
    (error instanceof Error && isPoolCheckoutTimeout(error)) ||
    shouldSuppressSentryForExternalError(error)
  )
    return error;
  return Object.assign(new Error("Saving an internal note failed"), {
    name: safeErrorName(error),
    code: safeErrorCode(error),
  });
}

const toNote = (
  {
    createdAt,
    author,
    ...note
  }: Omit<MailboxThreadNote, "createdAt" | "mine"> & {
    createdAt: Date;
  },
  userId: string,
): MailboxThreadNote => ({
  ...note,
  author: author && boundedAuthor(author),
  createdAt: createdAt.toISOString(),
  mine: author?.id === userId,
});

/** The thread's notes from `from` up to, not including, `before`; oldest first. */
export async function listMailboxThreadNotes(
  { mailboxId, threadId }: NoteThread,
  userId: string,
  { from, before }: { from: Date; before?: Date },
): Promise<MailboxThreadNote[]> {
  const notes = await prisma.mailboxThreadNote.findMany({
    where: {
      mailboxId,
      resendThreadId: threadId,
      createdAt: { gte: from, ...(before ? { lt: before } : {}) },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: NOTE_SELECT,
  });
  return notes.map((note) => toNote(note, userId));
}

/**
 * Saves a note once per id: a repeat returns the saved one, not `isNew`. An id used for
 * another thread or by someone else is 404 and says nothing about that note.
 */
export function saveMailboxThreadNote(
  caller: MailboxCaller,
  { mailboxId, threadId }: NoteThread,
  { id, text }: { id: string; text: string },
): Promise<{ note: MailboxThreadNote; isNew: boolean }> {
  return asMailboxReplier(caller, mailboxId, async (tx) => {
    // One save per thread at a time, or two could both take the last place.
    const key = `mailbox-note:${mailboxId}:${threadId}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}::TEXT, 0))`;
    let isNew = false;
    if (!(await tx.mailboxThreadNote.count({ where: { id } }))) {
      const held = await tx.mailboxThreadNote.count({
        where: { mailboxId, resendThreadId: threadId },
      });
      if (held >= MAX_NOTES)
        throw unprocessableEntity("This thread cannot hold more notes");
      const { count } = await tx.mailboxThreadNote.createMany({
        data: {
          id,
          mailboxId,
          resendThreadId: threadId,
          authorUserId: caller.userId,
          text,
        },
        // The same id saved on another thread at the same time.
        skipDuplicates: true,
      });
      isNew = count > 0;
    }
    const saved = await tx.mailboxThreadNote.findFirst({
      where: {
        id,
        mailboxId,
        resendThreadId: threadId,
        authorUserId: caller.userId,
      },
      select: NOTE_SELECT,
    });
    if (!saved) throw notFound("Not Found");
    return { note: toNote(saved, caller.userId), isNew };
  }).catch((error: unknown) => {
    throw withoutNoteText(error);
  });
}

/** Deletes the caller's own note for good; 404 for any other. */
export async function deleteMailboxThreadNote(
  caller: MailboxCaller,
  { mailboxId, threadId }: NoteThread,
  noteId: string,
): Promise<void> {
  await asMailboxReplier(caller, mailboxId, async (tx) => {
    const { count } = await tx.mailboxThreadNote.deleteMany({
      where: {
        id: noteId,
        mailboxId,
        resendThreadId: threadId,
        authorUserId: caller.userId,
      },
    });
    if (count === 0) throw notFound("Not Found");
  });
}
