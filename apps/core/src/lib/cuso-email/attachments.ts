import {
  isActiveContentType,
  resolveUserUploadContentType,
} from "@sokosumi/utils";

import type { ReceivedEmailAttachment } from "@/clients/email.client";

/** More than this many files reach Cuso only through the app. */
export const CUSO_EMAIL_ATTACHMENT_MAX_COUNT = 5;
/** Per file. Resend takes mail up to 40 MB, so five files bound the total. */
export const CUSO_EMAIL_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;

export interface KeptEmailAttachment extends ReceivedEmailAttachment {
  filename: string;
  /** The type the file is stored as: active types become plain text. */
  contentType: string;
}

/**
 * The attachments an email brings into Cuso's room, as chat attachments:
 * types on the user-upload list (no executables), each under the size cap, at
 * most `CUSO_EMAIL_ATTACHMENT_MAX_COUNT`. The file name decides the type, so a
 * file without a known extension is left out. Inline images (signature logos,
 * pasted screenshots in the body) are dropped without a word; every other
 * file left out is named, so Cuso can say so.
 */
export function pickEmailAttachments(
  attachments: readonly ReceivedEmailAttachment[],
): { kept: KeptEmailAttachment[]; leftOut: string[] } {
  const kept: KeptEmailAttachment[] = [];
  const leftOut: string[] = [];
  for (const attachment of attachments) {
    if (attachment.inline && attachment.contentType.startsWith("image/"))
      continue;
    const name =
      attachment.filename?.trim() || `a file (${attachment.contentType})`;
    // The sender's type is not passed on: it would let "setup.exe" in as a PDF.
    // SVG is the one type the shared check never infers from a name alone.
    const filename = attachment.filename ?? "";
    const resolved = resolveUserUploadContentType(
      filename,
      /\.svg\s*$/i.test(filename) ? "image/svg+xml" : "",
    );
    if (
      !resolved ||
      attachment.size > CUSO_EMAIL_ATTACHMENT_MAX_BYTES ||
      kept.length >= CUSO_EMAIL_ATTACHMENT_MAX_COUNT
    ) {
      leftOut.push(name);
      continue;
    }
    kept.push({
      ...attachment,
      filename: attachment.filename?.trim() || "attachment",
      contentType: isActiveContentType(resolved) ? "text/plain" : resolved,
    });
  }
  return { kept, leftOut };
}
