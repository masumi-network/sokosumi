import { createHash, randomBytes } from "node:crypto";
import { z } from "@hono/zod-openapi";
import { ssrfSafeFetch, ssrfSafeStreamFetch } from "@sokosumi/net";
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
function evalEmailId(idempotencyKey: string | undefined): { id: string } {
  const receipt =
    idempotencyKey === undefined
      ? randomBytes(8)
      : createHash("sha256").update(idempotencyKey).digest().subarray(0, 8);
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
  if (isEvalEmail()) return evalEmailId(input.idempotencyKey);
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
  if (isEvalEmail())
    return inputs.map((input) => evalEmailId(input.idempotencyKey));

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
  subject: z.string().nullish(),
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
  subject: string;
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
    subject: email.subject ?? "",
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

/** Far more files than reach Cuso (`CUSO_EMAIL_ATTACHMENT_MAX_COUNT`). */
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

/**
 * A reply in a Resend Inbox thread (ADR 0094). Resend sets `In-Reply-To`,
 * `References` and the `Re:` subject, and sends it from the inbox's address
 * and `from_name`. Its idempotency key makes a retried reply return the first
 * one's id for a day instead of sending again.
 */
export async function replyInInboxThread(input: {
  inboxId: string;
  threadId: string;
  /** The email it answers. */
  emailId: string;
  html: string;
  text: string;
  headers: Record<string, string>;
  idempotencyKey: string;
}): Promise<{ id: string }> {
  if (isEvalEmail()) return evalEmailId(input.idempotencyKey);
  const { idempotencyKey, ...payload } = input;
  const { data, error } = await resend().inboxes.threads.emails.reply(payload, {
    idempotencyKey,
  });
  if (error) throwResendError(error);
  if (!data?.id) throw new Error("Resend inbox reply returned no id");
  return { id: data.id };
}

/**
 * Starts a Resend Inbox thread: a draft, then its send, each with its own
 * idempotency key so a retry sends it once. Returns the sent email's id; the
 * send result names no thread (ADR 0094).
 */
export async function startInboxThread(input: {
  inboxId: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
  /** Derived per call: `<key>:draft` and `<key>:send`. */
  idempotencyKey: string;
}): Promise<{ id: string }> {
  if (isEvalEmail()) return evalEmailId(input.idempotencyKey);
  const { inboxId, headers, idempotencyKey } = input;
  const draft = await resend().inboxes.drafts.create(
    {
      inboxId,
      to: input.to,
      subject: input.subject,
      html: input.html,
      text: input.text,
    },
    { idempotencyKey: `${idempotencyKey}:draft` },
  );
  if (draft.error) throwResendError(draft.error);
  if (!draft.data?.id) throw new Error("Resend inbox draft returned no id");
  const sent = await resend().inboxes.drafts.send(
    { inboxId, draftId: draft.data.id, headers },
    { idempotencyKey: `${idempotencyKey}:send` },
  );
  if (sent.error) throwResendError(sent.error);
  if (!sent.data?.id) throw new Error("Resend inbox draft send returned no id");
  return { id: sent.data.id };
}

export interface InboxThreadEmail {
  id: string;
  direction: "inbound" | "outbound";
  receivedAt: string;
}

const INBOX_THREAD_PAGE = 100;

/** A Resend Inbox thread's emails, oldest first, every page of them. */
export async function listInboxThreadEmails(
  inboxId: string,
  threadId: string,
): Promise<InboxThreadEmail[]> {
  const emails: InboxThreadEmail[] = [];
  let after: string | undefined;
  for (;;) {
    const { data, error } = await resend().inboxes.threads.emails.list({
      inboxId,
      threadId,
      limit: INBOX_THREAD_PAGE,
      ...(after ? { after } : {}),
    });
    if (error) throwResendError(error);
    const page = data?.data ?? [];
    for (const email of page)
      emails.push({
        id: email.id,
        direction: email.direction,
        receivedAt: email.received_at,
      });
    after = page.at(-1)?.id;
    if (!data?.has_more || !after) break;
  }
  return emails.toSorted(
    (a, b) =>
      a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id),
  );
}

/** The labels of a Resend Inbox, by name. */
export async function listInboxLabels(
  inboxId: string,
): Promise<Record<string, string>> {
  const { data, error } = await resend().inboxes.labels.list({ inboxId });
  if (error) throwResendError(error);
  return Object.fromEntries(
    (data?.data ?? []).map((label) => [label.name, label.id]),
  );
}

export async function createInboxLabel(
  inboxId: string,
  name: string,
): Promise<string> {
  const { data, error } = await resend().inboxes.labels.create({
    inboxId,
    name,
  });
  if (error) throwResendError(error);
  if (!data?.id) throw new Error("Resend inbox label create returned no id");
  return data.id;
}

/** Adds labels to a thread; the thread keeps its other labels. */
export async function addInboxThreadLabels(input: {
  inboxId: string;
  threadId: string;
  labelIds: string[];
}): Promise<void> {
  const { error } = await resend().inboxes.threads.labels.add({
    inboxId: input.inboxId,
    threadId: input.threadId,
    labels: input.labelIds,
  });
  if (error) throwResendError(error);
}

export async function removeInboxThreadLabel(input: {
  inboxId: string;
  threadId: string;
  labelId: string;
}): Promise<void> {
  const { error } = await resend().inboxes.threads.labels.remove(input);
  if (error) throwResendError(error);
}

// Mailbox inboxes (docs/features/mailboxes).

let mailboxResendClient: Resend | null = null;

/**
 * Mailbox calls carry addresses and signed URLs, so they never reach the
 * SDK's `RESEND_DEBUG` log, which prints the request path and provider error.
 * shortcut: overrides resend@6.40.1's private `debug` field; the canary test
 * in email.client.mailbox.test.ts fails if an upgrade renames it.
 */
function mailboxResend(): Resend {
  if (!mailboxResendClient) {
    mailboxResendClient = new Resend(getEnv().RESEND_API_KEY);
    Object.defineProperty(mailboxResendClient, "debug", { value: false });
  }
  return mailboxResendClient;
}

/**
 * A Mailbox failure without content: no address, provider message, cause or
 * URL. The name (the provider's error class) and status stay for
 * classification.
 */
function mailboxError(
  operation: string,
  failure: { name?: unknown; statusCode?: unknown },
): Error {
  return Object.assign(new Error(`Resend ${operation} failed`), {
    name: typeof failure.name === "string" ? failure.name : "Error",
    statusCode:
      typeof failure.statusCode === "number" ? failure.statusCode : null,
  });
}

export type ResendInbox = NonNullable<
  Awaited<ReturnType<Resend["inboxes"]["get"]>>["data"]
>;

export async function getInbox(idOrEmail: string): Promise<ResendInbox> {
  const { data, error } = await mailboxResend().inboxes.get(idOrEmail);
  if (error) throw mailboxError("inbox get", error);
  if (!data) throw new Error("Resend inbox get returned no inbox");
  return data;
}

export type ResendInboxPage = NonNullable<
  Awaited<ReturnType<Resend["inboxes"]["list"]>>["data"]
>;

/** One page of the Resend team's inboxes; the caller pages with `after`. */
export async function listInboxes(
  options: Parameters<Resend["inboxes"]["list"]>[0],
): Promise<ResendInboxPage> {
  const { data, error } = await mailboxResend().inboxes.list(options);
  if (error) throw mailboxError("inbox list", error);
  if (!data) throw new Error("Resend inbox list returned no page");
  return data;
}

/**
 * Resend takes no idempotency key for an inbox create, so never repeat one:
 * a failure without a status, an aborted request included, may have created
 * the inbox.
 */
export async function createInbox(
  input: Parameters<Resend["inboxes"]["create"]>[0],
  signal: AbortSignal,
): Promise<{ id: string }> {
  const { data, error } = await mailboxResend().inboxes.create(input, {
    signal,
  });
  if (error) throw mailboxError("inbox create", error);
  if (!data?.id) throw new Error("Resend inbox create returned no id");
  return { id: data.id };
}

export async function deleteInbox(
  inboxId: string,
  signal: AbortSignal,
): Promise<void> {
  const { error } = await mailboxResend().inboxes.remove(inboxId, { signal });
  if (error) throw mailboxError("inbox delete", error);
}

export type ResendInboxThreadPage = NonNullable<
  Awaited<ReturnType<Resend["inboxes"]["threads"]["list"]>>["data"]
>;

/** One page of an inbox's threads; the caller pages with `after`. */
export async function listInboxThreads(
  options: Parameters<Resend["inboxes"]["threads"]["list"]>[0],
): Promise<ResendInboxThreadPage> {
  const { data, error } = await mailboxResend().inboxes.threads.list(options);
  if (error) throw mailboxError("inbox thread list", error);
  if (!data) throw new Error("Resend inbox thread list returned no page");
  return data;
}

export type ResendInboxThread = NonNullable<
  Awaited<ReturnType<Resend["inboxes"]["threads"]["get"]>>["data"]
>;

/**
 * A thread read through its inbox: the inbox id is in the request path. Whether
 * Resend answers 404 for another inbox's thread id is ticket 01's owner check.
 */
export async function getInboxThread(input: {
  inboxId: string;
  threadId: string;
}): Promise<ResendInboxThread> {
  const { data, error } = await mailboxResend().inboxes.threads.get(input);
  if (error) throw mailboxError("inbox thread get", error);
  if (!data) throw new Error("Resend inbox thread get returned no thread");
  return data;
}

export type ResendInboxAgent = NonNullable<
  Awaited<ReturnType<Resend["inboxes"]["agent"]["get"]>>["data"]
>;

/** An inbox's built-in agent settings, which a Mailbox requires empty. */
export async function getInboxAgent(
  inboxId: string,
): Promise<ResendInboxAgent> {
  const { data, error } = await mailboxResend().inboxes.agent.get({ inboxId });
  if (error) throw mailboxError("inbox agent get", error);
  if (!data) throw new Error("Resend inbox agent get returned no settings");
  return data;
}

export type ResendInboxMessagePage = NonNullable<
  Awaited<ReturnType<Resend["inboxes"]["threads"]["emails"]["list"]>>["data"]
>;

/**
 * One page of a thread's emails read through its inbox: the emails that
 * inbox received or sent, which is what proves an email belongs to a Mailbox
 * (spec T2). The caller pages with `after`.
 */
export async function listInboxThreadMessages(
  options: Parameters<Resend["inboxes"]["threads"]["emails"]["list"]>[0],
): Promise<ResendInboxMessagePage> {
  const { data, error } =
    await mailboxResend().inboxes.threads.emails.list(options);
  if (error) throw mailboxError("inbox thread email list", error);
  if (!data) throw new Error("Resend inbox thread email list returned no page");
  return data;
}

/**
 * One email of a thread read through its inbox, which proves the inbox has it
 * (spec T2): the inbox, thread and email ids are all in the request path.
 */
export async function getInboxThreadMessage(
  input: Parameters<Resend["inboxes"]["threads"]["emails"]["get"]>[0],
): Promise<ResendInboxMessagePage["data"][number]> {
  const { data, error } =
    await mailboxResend().inboxes.threads.emails.get(input);
  if (error) throw mailboxError("inbox thread email get", error);
  if (!data) throw new Error("Resend inbox thread email get returned no email");
  return data;
}

/**
 * A person's plain-text reply from a Mailbox. Resend picks the recipient from
 * the email it answers and sends from the inbox's address; nothing here can
 * name one. The idempotency key makes a repeat within a day return the first
 * reply's id instead of sending again.
 */
export async function replyFromMailbox(input: {
  inboxId: string;
  threadId: string;
  emailId: string;
  text: string;
  idempotencyKey: string;
  /** Ends the request itself; Resend may still have taken it. */
  signal: AbortSignal;
}): Promise<{ id: string }> {
  const { idempotencyKey, signal, ...payload } = input;
  const { data, error } = await mailboxResend().inboxes.threads.emails.reply(
    {
      ...payload,
      // No out-of-office answers a Mailbox. No `Auto-Submitted`: a person wrote this (RFC 3834).
      headers: { "X-Auto-Response-Suppress": "OOF, AutoReply" },
    },
    { idempotencyKey, signal },
  );
  if (error) throw mailboxError("inbox reply", error);
  if (!data?.id) throw new Error("Resend inbox reply returned no id");
  return { id: data.id };
}

/** {@link getReceivedEmail} for a Mailbox: its failures carry no content. */
export async function getMailboxReceivedEmail(
  id: string,
): Promise<ReceivedEmail> {
  const { data, error } = await mailboxResend().emails.receiving.get(id);
  if (error) throw mailboxError("received email get", error);
  const parsed = receivedEmailSchema.safeParse(data);
  if (!parsed.success) throw new Error("Resend received email did not parse");
  const email = parsed.data;
  return {
    id: email.id,
    from: email.from,
    subject: email.subject ?? "",
    headers: email.headers ?? {},
    text: email.text ?? "",
    html: email.html ?? "",
    rawDownloadUrl: email.raw?.download_url ?? null,
    authentication: email.authentication ?? null,
    attachmentCount: email.attachments?.length ?? 0,
  };
}

/** {@link downloadReceivedEmailRaw} for a Mailbox: its failures never quote the signed URL. */
export async function downloadMailboxReceivedEmailRaw(
  url: string,
): Promise<Buffer> {
  return downloadReceivedEmailFile(url, RAW_EMAIL_MAX_BYTES).catch(
    (error: unknown) => {
      throw mailboxError("raw download", error instanceof Error ? error : {});
    },
  );
}

/**
 * A received email's attachment as a live response, capped at `maxBytes`.
 * The caller pipes the body, never shows the signed URL, and owns the
 * signal: aborting it closes the upstream download.
 */
export async function streamReceivedEmailAttachment(input: {
  emailId: string;
  attachmentId: string;
  maxBytes: number;
  signal: AbortSignal;
}): Promise<Response> {
  const { data, error } =
    await mailboxResend().emails.receiving.attachments.get({
      emailId: input.emailId,
      id: input.attachmentId,
    });
  if (error) throw mailboxError("attachment get", error);
  if (!data?.download_url)
    throw new Error("Resend attachment get returned no download URL");
  // An SSRF or URL parse failure can quote the signed URL.
  const response = await ssrfSafeStreamFetch(data.download_url, {
    maxResponseBytes: input.maxBytes,
    signal: input.signal,
  }).catch((error: unknown) => {
    throw mailboxError(
      "attachment download",
      error instanceof Error ? error : {},
    );
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw mailboxError("attachment download", {
      name: "ResendReceivedEmailDownloadError",
      statusCode: response.status,
    });
  }
  return response;
}
