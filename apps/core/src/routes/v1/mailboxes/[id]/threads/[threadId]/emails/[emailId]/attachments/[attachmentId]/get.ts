import { createRoute } from "@hono/zod-openapi";

import { notFound } from "@/helpers/error";
import { jsonErrorResponse } from "@/helpers/openapi";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { mailboxAttachmentParamsSchema } from "@/schemas/mailbox.schema";
import {
  contentDispositionFor,
  contentSecurityPolicyFor,
} from "@/services/file-content.service";
import { openMailboxAttachment } from "@/services/mailbox-read.service";
import { readMailboxThreadThrough } from "../../../../../../../context";

/** Inside Core's 300-second `maxDuration`, so a stalled download ends here. */
const DOWNLOAD_MS = 240_000;

const route = createRoute({
  method: "get",
  path: "/{id}/threads/{threadId}/emails/{emailId}/attachments/{attachmentId}",
  tags: ["Mailboxes"],
  description:
    "Download one attachment the thread lists, streamed from Resend and never stored: at most 10 MiB, always as an attachment, and files that could run as plain text. Read through the Mailbox's own inbox: an email of another inbox or thread, or of a thread the caller cannot open, a file of another email, and a file the thread leaves out are all 404. Only for people who read the Mailbox.",
  request: { params: mailboxAttachmentParamsSchema },
  responses: {
    200: {
      description: "Attachment bytes",
      content: { "*/*": { schema: { type: "string", format: "binary" } } },
    },
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    429: jsonErrorResponse("Too Many Requests"),
    503: jsonErrorResponse("Resend failed; try again shortly"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id, ...file } = c.req.valid("param");
    const refused = new AbortController();
    const signal = AbortSignal.any([
      c.req.raw.signal,
      refused.signal,
      AbortSignal.timeout(DOWNLOAD_MS),
    ]);
    const download = await readMailboxThreadThrough(
      c,
      id,
      file.threadId,
      (mailbox) => openMailboxAttachment(mailbox, { ...file, signal }),
    ).catch((error: unknown) => {
      // Access may have ended with the download already open.
      refused.abort();
      throw error;
    });
    if (!download) throw notFound("Not Found");
    // `readMailboxThreadThrough` already set `no-store`.
    return c.body(download.body ?? "", 200, {
      "content-type": download.file.contentType,
      "content-disposition": contentDispositionFor(
        download.file.filename,
        false,
      ),
      "x-content-type-options": "nosniff",
      "content-security-policy": contentSecurityPolicyFor(),
    });
  });
}
