import { createHash, randomBytes } from "node:crypto";
import { z } from "@hono/zod-openapi";
import { ssrfSafeFetch } from "@sokosumi/net";
import { Resend } from "resend";

import { getEnv } from "@/config/env";
import { evalWorldWorkspace } from "@/lib/evals/eval-world-context";

let resendClient: Resend | null = null;

/**
 * Built on first use rather than at import. The notification helpers every
 * route loads import this module, and a client built at import would read
 * the key in every test that mocks the environment for something else.
 */
function resend(): Resend {
  if (!resendClient) {
    resendClient = new Resend(getEnv().RESEND_API_KEY);
  }
  return resendClient;
}

export const RESEND_BATCH_MAX_SIZE = 100;

/**
 * An email of the eval world, never handed to Resend: one sent while a
 * registered eval lane's turn runs (the eval-world mark, set only after the
 * lane check). Decided by the lane, never by what an address looks like:
 * outside a lane every email takes the real path unchanged.
 */
function isEvalEmail(): boolean {
  return evalWorldWorkspace() !== null;
}

/** A simulated receipt. An explicit idempotency key identifies retries. */
function evalEmailId(input: SendEmailInput): { id: string } {
  const receipt =
    input.idempotencyKey === undefined
      ? randomBytes(8)
      : createHash("sha256")
          .update(input.idempotencyKey)
          .digest()
          .subarray(0, 8);
  return { id: `eval-email-${receipt.toString("hex")}` };
}

export function verifyEmailWebhook(
  options: Parameters<Resend["webhooks"]["verify"]>[0],
) {
  return resend().webhooks.verify(options);
}

export interface SendEmailInput {
  to: string | string[];
  subject: string;
  html: string;
  tag: string;
  from?: string;
  replyTo?: string;
  text?: string;
  headers?: Record<string, string>;
  bcc?: string | string[];
  /**
   * When Resend should send it, as an ISO instant. Absent means now.
   *
   * Resend holds a scheduled email for up to 30 days and gives it an id at
   * once, so the caller can cancel it by that id before it leaves.
   */
  scheduledAt?: string;
  /**
   * A key Resend keeps for a day, so a retried send of the same email is
   * answered with the first send's id rather than sent again.
   */
  idempotencyKey?: string;
}

function toResendPayload(input: SendEmailInput) {
  return {
    from: input.from ?? `Sokosumi <${getEnv().RESEND_FROM_EMAIL}>`,
    to: input.to,
    subject: input.subject,
    html: input.html,
    ...(input.replyTo !== undefined ? { replyTo: input.replyTo } : {}),
    ...(input.text !== undefined ? { text: input.text } : {}),
    ...(input.headers !== undefined ? { headers: input.headers } : {}),
    ...(input.bcc !== undefined ? { bcc: input.bcc } : {}),
    ...(input.scheduledAt !== undefined
      ? { scheduledAt: input.scheduledAt }
      : {}),
    tags: [{ name: "category", value: input.tag }],
  };
}

function throwResendError(error: {
  message: string;
  name: string;
  statusCode: number | null;
}): never {
  throw Object.assign(new Error(error.message), {
    name: error.name,
    statusCode: error.statusCode,
    cause: error,
  });
}

export async function sendEmail(
  input: SendEmailInput,
): Promise<{ id: string }> {
  if (isEvalEmail()) return evalEmailId(input);
  const payload = toResendPayload(input);
  const { data, error } =
    input.idempotencyKey === undefined
      ? await resend().emails.send(payload)
      : await resend().emails.send(payload, {
          idempotencyKey: input.idempotencyKey,
        });

  if (error) {
    throwResendError(error);
  }

  if (!data?.id) {
    throw new Error("Resend email send returned no id");
  }

  return { id: data.id };
}

/**
 * Take back a scheduled email before Resend sends it.
 *
 * Throws when Resend refuses, which includes an email that has already left:
 * the caller decides what a refusal costs, and here it costs nothing but the
 * email the reader was going to get anyway.
 */
export async function cancelEmail(id: string): Promise<void> {
  // An eval email was never handed to Resend, so there is nothing to take back.
  if (isEvalEmail()) return;
  const { error } = await resend().emails.cancel(id);

  if (error) {
    throwResendError(error);
  }
}

export async function sendEmails(
  inputs: SendEmailInput[],
): Promise<{ id: string }[]> {
  if (inputs.length === 0) {
    return [];
  }
  if (isEvalEmail()) return inputs.map((input) => evalEmailId(input));

  const ids: { id: string }[] = [];

  for (
    let offset = 0;
    offset < inputs.length;
    offset += RESEND_BATCH_MAX_SIZE
  ) {
    const chunk = inputs.slice(offset, offset + RESEND_BATCH_MAX_SIZE);
    const { data, error } = await resend().batch.send(
      chunk.map((input) => toResendPayload(input)),
    );

    if (error) {
      throwResendError(error);
    }

    const results = data?.data;
    if (!results || results.length !== chunk.length) {
      throw new Error("Resend batch send returned unexpected result length");
    }

    for (const item of results) {
      if (!item?.id) {
        throw new Error("Resend batch send returned no id");
      }
      ids.push({ id: item.id });
    }
  }

  return ids;
}

export type EmailDomain = NonNullable<
  Awaited<ReturnType<Resend["domains"]["get"]>>["data"]
>;

/** Registers a sending domain. Resend answers with the DNS records to publish. */
export async function createEmailDomain(name: string) {
  const { data, error } = await resend().domains.create({ name });
  if (error) throwResendError(error);
  if (!data) throw new Error("Resend domain create returned no domain");
  return data;
}

export async function getEmailDomain(id: string): Promise<EmailDomain> {
  const { data, error } = await resend().domains.get(id);
  if (error) throwResendError(error);
  if (!data) throw new Error("Resend domain get returned no domain");
  return data;
}

/** Asks Resend to look up the domain's DNS records again. */
export async function verifyEmailDomain(id: string): Promise<void> {
  const { error } = await resend().domains.verify(id);
  if (error) throwResendError(error);
}

export async function removeEmailDomain(id: string): Promise<void> {
  const { error } = await resend().domains.remove(id);
  if (error) throwResendError(error);
}

const authVerdictSchema = z.string().nullish();

// resend@6.40.1 does not type `authentication`; Resend's docs return it. A
// shape we do not know is kept as no verdict: it is only logged (ADR 0093).
const receivedEmailSchema = z.object({
  id: z.string().min(1),
  from: z.string(),
  to: z.array(z.string()),
  received_for: z.array(z.string()).nullish(),
  subject: z.string().nullish(),
  message_id: z.string().nullish(),
  headers: z.record(z.string(), z.string()).nullish(),
  text: z.string().nullish(),
  html: z.string().nullish(),
  raw: z.object({ download_url: z.url() }).nullish(),
  authentication: z
    .object({
      spf: authVerdictSchema,
      dkim: authVerdictSchema,
      dmarc: authVerdictSchema,
    })
    .nullish()
    .catch(null),
  attachments: z.array(z.unknown()).nullish(),
});

export interface ReceivedEmail {
  id: string;
  from: string;
  to: string[];
  /** The envelope recipients, which keep a plus-address the To header may not. */
  receivedFor: string[];
  subject: string;
  messageId: string | null;
  /** One value per header name: repeated headers collapse, so never verify from it. */
  headers: Record<string, string>;
  text: string;
  html: string;
  /** A signed URL to the original MIME, valid about an hour; null when Resend has none. */
  rawDownloadUrl: string | null;
  authentication: {
    spf?: string | null;
    dkim?: string | null;
    dmarc?: string | null;
  } | null;
  attachmentCount: number;
}

/** An email Resend received for us (`GET /emails/receiving/{id}`). */
export async function getReceivedEmail(id: string): Promise<ReceivedEmail> {
  const { data, error } = await resend().emails.receiving.get(id);
  if (error) throwResendError(error);
  const email = receivedEmailSchema.parse(data);
  return {
    id: email.id,
    from: email.from,
    to: email.to,
    receivedFor: email.received_for ?? [],
    subject: email.subject ?? "",
    messageId: email.message_id ?? null,
    headers: email.headers ?? {},
    text: email.text ?? "",
    html: email.html ?? "",
    rawDownloadUrl: email.raw?.download_url ?? null,
    authentication: email.authentication ?? null,
    attachmentCount: email.attachments?.length ?? 0,
  };
}

export interface ReceivedEmailAttachment {
  id: string;
  filename: string | null;
  size: number;
  contentType: string;
  /** Shown in the body (a signature logo, a pasted image), not attached. */
  inline: boolean;
  /** A signed URL, valid about an hour. */
  downloadUrl: string;
}

/** Resend accepts inbound mail up to 40 MB, so no email holds more files. */
const RECEIVED_ATTACHMENT_PAGE = 100;

/** The files of an email Resend received for us, with download URLs. */
export async function listReceivedEmailAttachments(
  emailId: string,
): Promise<ReceivedEmailAttachment[]> {
  const { data, error } = await resend().emails.receiving.attachments.list({
    emailId,
    limit: RECEIVED_ATTACHMENT_PAGE,
  });
  if (error) throwResendError(error);
  return (data?.data ?? []).map((attachment) => ({
    id: attachment.id,
    filename: attachment.filename ?? null,
    size: attachment.size,
    contentType: attachment.content_type,
    inline: attachment.content_disposition === "inline",
    downloadUrl: attachment.download_url,
  }));
}

/** Resend accepts inbound mail up to 40 MB, attachments included. */
const RAW_EMAIL_MAX_BYTES = 40 * 1024 * 1024;

/** The original MIME of a received email, from its signed download URL. */
export async function downloadReceivedEmailRaw(url: string): Promise<Buffer> {
  return downloadReceivedEmailFile(url, RAW_EMAIL_MAX_BYTES);
}

/** A received email's file (raw MIME or attachment) from its signed URL. */
export async function downloadReceivedEmailFile(
  url: string,
  maxBytes: number,
): Promise<Buffer> {
  const response = await ssrfSafeFetch(url, {
    maxResponseBytes: maxBytes,
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw Object.assign(new Error("Resend received email download failed"), {
      name: "ResendReceivedEmailDownloadError",
      statusCode: response.status,
    });
  }
  return Buffer.from(await response.arrayBuffer());
}
