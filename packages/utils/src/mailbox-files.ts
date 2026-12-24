import { resolveUserUploadContentType } from "./user-upload-content-type.js";

/** Files a person may add to one Mailbox email. */
export const MAILBOX_MAX_FILES = 5;
/** All files of one email together: a request to Web or Core ends at 4.5 MB. */
export const MAILBOX_MAX_FILES_BYTES = 4_000_000;

/**
 * The type a file may be stored as, or null when its name is of no allowed
 * type. The sender's own type is not asked: it would let "setup.exe" in as a
 * PDF. SVG is the one type the shared check never infers from a name alone.
 */
export function emailAttachmentType(filename: string): string | null {
  return resolveUserUploadContentType(
    filename,
    /\.svg\s*$/i.test(filename) ? "image/svg+xml" : "",
  );
}

/** Resend refuses every email with a `.js` file. */
export function isMailboxFileSendable(filename: string): boolean {
  return emailAttachmentType(filename) !== null && !/\.js\s*$/i.test(filename);
}

export type MailboxFilesProblem = "tooMany" | "empty" | "type" | "tooLarge";

/** Why these files cannot go out with one email, or null. */
export function mailboxFilesProblem(
  files: readonly { name: string; size: number }[],
): MailboxFilesProblem | null {
  if (files.length > MAILBOX_MAX_FILES) return "tooMany";
  if (files.some(({ name }) => !isMailboxFileSendable(name))) return "type";
  if (files.some(({ size }) => size === 0)) return "empty";
  const bytes = files.reduce((total, { size }) => total + size, 0);
  return bytes > MAILBOX_MAX_FILES_BYTES ? "tooLarge" : null;
}
