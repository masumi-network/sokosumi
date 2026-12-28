import {
  CORE_API_ERROR_KINDS,
  emailAttachmentType,
  isMailboxFileSendable,
  MAILBOX_MAX_FILES_BYTES,
  mailboxFilesProblem,
} from "@sokosumi/utils";

import type { ResendInboxMessagePage } from "@/clients/mailbox-resend.client";
import { payloadTooLarge, unprocessableEntity } from "@/helpers/error";
import { pickEmailAttachments } from "@/lib/cuso-email/attachments";

export interface MailboxAttachment {
  id: string;
  /** The name it is saved under; it always ends in an allowed extension. */
  filename: string;
  /** Null when Resend does not know it. */
  size: number | null;
  /** From the file name: the sender's own type is not trusted. */
  contentType: string;
}

/** Attachments looked at per email; nobody reads a longer list. */
export const MAILBOX_ATTACHMENTS_READ = 50;

// Under the 120 characters and 240 encoded bytes at which
// `contentDispositionFor` cuts, with room for ".txt": a cut there could turn
// "….exe.pdf" into "….exe".
const FILENAME_CHARS = 110;
const FILENAME_ENCODED_BYTES = 220;

/** Fits the header budget; `'()` take three bytes there, as a space does. */
function fits(name: string): boolean {
  return (
    name.length <= FILENAME_CHARS &&
    encodeURIComponent(name.replace(/['()]/g, " ")).length <=
      FILENAME_ENCODED_BYTES
  );
}

/**
 * The sender's file name without a path, control, direction or reserved
 * characters, and without the outer dots and spaces Windows drops ("a.exe.").
 * A long name is shortened before its extension.
 */
function safeFilename(name: string | null): string {
  const clean = (name ?? "")
    // Bounds the expressions below; the extension is at the end.
    .slice(-1_000)
    .toWellFormed()
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")
    .replace(/^.*[\\/]/, "")
    .replace(/[:*?"<>|]/g, "_")
    .replace(/^[.\s]+|[.\s]+$/g, "");
  const extension = /\.[^.]{1,10}$/.exec(clean)?.[0] ?? "";
  let stem = "";
  for (const character of clean.slice(0, clean.length - extension.length)) {
    if (!fits(stem + character + extension)) break;
    stem += character;
  }
  return stem + extension;
}

/**
 * The files of an email a Mailbox reader may download, under Cuso's rules,
 * and the names of the others. Inline images count like any file. Resend
 * names no type for an inbox's email, so the extension decides, which also
 * keeps out an executable sent as a PDF. The thread read and the download
 * both ask here, so they always agree.
 */
export function pickMailboxAttachments(
  email: Pick<
    ResendInboxMessagePage["data"][number],
    "direction" | "attachments"
  >,
): { attachments: MailboxAttachment[]; leftOut: string[] } {
  const files = (email.attachments ?? [])
    .slice(0, MAILBOX_ATTACHMENTS_READ)
    .map(({ id, filename, size }) => {
      const name = safeFilename(filename);
      return {
        id,
        filename: name,
        size: size ?? 0,
        contentType: /\.svg$/i.test(name)
          ? "image/svg+xml"
          : "application/octet-stream",
        inline: false,
        downloadUrl: "",
      };
    });
  // Resend serves only the files of an email it received.
  if (email.direction !== "inbound")
    return {
      attachments: [],
      leftOut: files.map(({ filename }) => filename || "attachment"),
    };
  const sizes = new Map(email.attachments?.map(({ id, size }) => [id, size]));
  const { kept, leftOut } = pickEmailAttachments(files);
  return {
    attachments: kept.map(({ id, filename, contentType }) => ({
      id,
      // Text that could run (HTML, SVG, scripts) must not open as itself.
      filename:
        contentType === "text/plain" && !/\.txt$/i.test(filename)
          ? `${filename}.txt`
          : filename,
      size: sizes.get(id) ?? null,
      contentType,
    })),
    leftOut,
  };
}

/**
 * Every file a forward of this email sends: Resend sends all originals, also
 * those too big or too many to download here. One of a type nobody may send
 * is not `allowed` and stops the forward (owner decision).
 */
export function mailboxForwardFiles(
  email: Pick<
    ResendInboxMessagePage["data"][number],
    "direction" | "attachments"
  >,
): { filename: string; allowed: boolean }[] {
  if (email.direction !== "inbound") return [];
  return (
    (email.attachments ?? [])
      // One past the longest list: it stops a forward that cannot name each file.
      .slice(0, MAILBOX_ATTACHMENTS_READ + 1)
      .map(({ filename }, index) => {
        const name = safeFilename(filename);
        return {
          filename: name || "attachment",
          allowed:
            index < MAILBOX_ATTACHMENTS_READ && isMailboxFileSendable(name),
        };
      })
  );
}

/** One file a person adds to an email. */
export interface MailboxFile {
  filename: string;
  contentType: string;
  content: Buffer;
}

export function filesTooLarge() {
  return payloadTooLarge(
    `Files can be ${MAILBOX_MAX_FILES_BYTES / 1_000_000} MB together`,
  );
}

export function filesRefused(
  message = "This email was refused with these files",
) {
  return unprocessableEntity(message, {
    kind: CORE_API_ERROR_KINDS.MAILBOX_FILES_REFUSED,
  });
}

export function requireSendableFiles(
  files: { name: string; size: number }[],
): void {
  const problem = mailboxFilesProblem(files);
  if (problem === "tooLarge") throw filesTooLarge();
  if (problem === "tooMany") throw filesRefused("Too many files");
  if (problem === "empty") throw filesRefused("A file is empty");
  if (problem) throw filesRefused("A file is of a type that cannot be sent");
}

/** The files a person adds, under the names they are sent with. */
export async function readMailboxFiles(files: File[]): Promise<MailboxFile[]> {
  const named = files.map((file) => ({
    file,
    name: safeFilename(file.name),
    size: file.size,
  }));
  requireSendableFiles(named);
  return Promise.all(
    named.map(async ({ file, name }) => ({
      filename: name,
      contentType: emailAttachmentType(name) ?? "application/octet-stream",
      content: Buffer.from(await file.arrayBuffer()),
    })),
  );
}
