import { ssrfSafeStreamFetch } from "@sokosumi/net";
import { type InboxMessageFolder, Resend } from "resend";

import {
  downloadReceivedEmailRaw,
  parseReceivedEmail,
  type ReceivedEmail,
} from "@/clients/email.client";
import { getEnv } from "@/config/env";
import type { MailboxFile } from "@/lib/mailbox/attachments";
import {
  takeMailboxAutosaveSlot,
  takeMailboxResendSlot,
  withRawDownloadSlot,
} from "@/lib/mailbox/resend-window";

/**
 * Every Mailbox call to Resend (docs/features/mailboxes). Each function takes
 * its own slot of the shared window before it asks, so a caller only says how
 * long it can wait, and each fails with a {@link MailboxResendError}.
 */

/** How long a call may wait for the window; 0 asks once and gives up. */
export interface Patience {
  waitSeconds: number;
  /** Nobody clicked: it asks out of the autosaves' share. */
  autosave?: boolean;
}

/**
 * What a failure means for the caller:
 * - `busy`: no slot came free in time (or Redis is down); Resend was not asked.
 * - `downloads-busy`: this instance runs its two raw downloads; not downloaded.
 * - `gone`: Resend does not know it.
 * - `taken`: the address of a new inbox has one already.
 * - `throttled`, `refused`: Resend answered and did nothing.
 * - `unclear`: anything else; Resend may have done it.
 */
export type MailboxResendFailure =
  | "busy"
  | "downloads-busy"
  | "gone"
  | "taken"
  | "throttled"
  | "refused"
  | "unclear";

/**
 * A Mailbox failure without content: no address, provider message, cause or
 * URL. The name (the provider's error class) and status stay for the logs.
 */
export class MailboxResendError extends Error {
  readonly statusCode: number | null;

  constructor(
    operation: string,
    readonly failure: MailboxResendFailure,
    source: { name?: unknown; statusCode?: unknown } = {},
  ) {
    super(`Resend ${operation} failed`);
    this.name = typeof source.name === "string" ? source.name : "Error";
    this.statusCode =
      typeof source.statusCode === "number" ? source.statusCode : null;
  }
}

export function isMailboxResendFailure(
  error: unknown,
  ...failures: MailboxResendFailure[]
): error is MailboxResendError {
  return (
    error instanceof MailboxResendError && failures.includes(error.failure)
  );
}

/** Resend refuses what the email holds or whom it goes to, so nothing went out. */
export const isEmailRefusal = (error: unknown): boolean =>
  isMailboxResendFailure(error, "refused") &&
  (error.statusCode === 400 ||
    error.statusCode === 413 ||
    error.statusCode === 422);

const REFUSED = new Set([400, 401, 403, 413, 422]);

function failed(operation: string, source: unknown): MailboxResendError {
  const fields = (source ?? {}) as { name?: unknown; statusCode?: unknown };
  const status = fields.statusCode;
  let failure: MailboxResendFailure = "unclear";
  if (status === 404) failure = "gone";
  else if (status === 429) failure = "throttled";
  else if (typeof status === "number" && REFUSED.has(status))
    failure = "refused";
  return new MailboxResendError(operation, failure, fields);
}

/**
 * An inbox create takes no idempotency key, so its 409 names a taken address
 * and every other 4xx but a timeout proves no inbox was made. A reply's 409
 * may be its own earlier request, still running: that one stays unclear.
 */
function createFailed(operation: string, source: unknown): MailboxResendError {
  const error = failed(operation, source);
  const status = error.statusCode ?? 0;
  if (status === 409) return new MailboxResendError(operation, "taken", error);
  if (
    error.failure === "unclear" &&
    status >= 400 &&
    status < 500 &&
    status !== 408
  )
    return new MailboxResendError(operation, "refused", error);
  return error;
}

let resendClient: Resend | null = null;

/**
 * Mailbox calls carry addresses and signed URLs, so they never reach the
 * SDK's `RESEND_DEBUG` log, which prints the request path and provider error.
 * shortcut: overrides resend@6.40.1's private `debug` field; the canary test
 * in mailbox-resend.client.test.ts fails if an upgrade renames it.
 */
function resend(): Resend {
  if (!resendClient) {
    resendClient = new Resend(getEnv().RESEND_API_KEY);
    Object.defineProperty(resendClient, "debug", { value: false });
  }
  return resendClient;
}

async function takeSlot(
  operation: string,
  { waitSeconds, autosave }: Patience,
) {
  const take = autosave ? takeMailboxAutosaveSlot : takeMailboxResendSlot;
  if (!(await take(waitSeconds)))
    throw new MailboxResendError(operation, "busy");
}

/** An SDK call whose throw (an abort can) reads like its other failures. */
async function answered<T>(
  request: () => Promise<{ data: T | null; error: unknown }>,
): Promise<{ data: T | null; error: unknown }> {
  try {
    return await request();
  } catch (error) {
    return { data: null, error };
  }
}

/** `beforeCall` runs between the slot and the request, and may throw. */
interface LastLook extends Patience {
  beforeCall?: () => Promise<unknown>;
}

/** One slot, then one request. */
async function ask<T>(
  operation: string,
  options: LastLook,
  request: () => Promise<{ data: T | null; error: unknown }>,
  fail = failed,
): Promise<T> {
  await takeSlot(operation, options);
  await options.beforeCall?.();
  const { data, error } = await answered(request);
  if (error || !data) throw fail(operation, error);
  return data;
}

export type ResendInbox = NonNullable<
  Awaited<ReturnType<Resend["inboxes"]["get"]>>["data"]
>;

const INBOX_READ_TIMEOUT_MS = 10_000;

export function getInbox(
  idOrEmail: string,
  patience: Patience,
): Promise<ResendInbox> {
  return ask("inbox get", patience, () =>
    resend().inboxes.get(idOrEmail, {
      signal: AbortSignal.timeout(INBOX_READ_TIMEOUT_MS),
    }),
  );
}

/** One page of the Resend team's inboxes; the caller pages with `after`. */
export function listInboxes(
  options: Parameters<Resend["inboxes"]["list"]>[0],
  patience: Patience,
) {
  return ask("inbox list", patience, () => resend().inboxes.list(options));
}

/** An inbox's built-in agent settings, which a Mailbox requires empty. */
export function getInboxAgent(inboxId: string, patience: Patience) {
  return ask("inbox agent get", patience, () =>
    resend().inboxes.agent.get({ inboxId }),
  );
}

/**
 * A change an admin asked for. `beforeCall` rechecks that they still may: it
 * runs after the wait and just before Resend is asked, and throws to ask
 * nothing. Its own error reaches the caller unchanged.
 */
export interface AdminCall extends Patience {
  beforeCall: () => Promise<unknown>;
}

const ADMIN_CALL_TIMEOUT_MS = 15_000;

/**
 * Resend takes no idempotency key for an inbox create, so never repeat one
 * whose failure is `unclear`: it may have created the inbox.
 */
export async function createInbox(
  input: Parameters<Resend["inboxes"]["create"]>[0],
  options: AdminCall,
): Promise<{ id: string }> {
  const { id } = await ask(
    "inbox create",
    options,
    () =>
      resend().inboxes.create(input, {
        signal: AbortSignal.timeout(ADMIN_CALL_TIMEOUT_MS),
      }),
    createFailed,
  );
  if (!id) throw createFailed("inbox create", null);
  return { id };
}

export async function deleteInbox(
  inboxId: string,
  options: AdminCall,
): Promise<void> {
  await ask("inbox delete", options, async () => {
    const { error } = await resend().inboxes.remove(inboxId, {
      signal: AbortSignal.timeout(ADMIN_CALL_TIMEOUT_MS),
    });
    return { data: true, error };
  });
}

/** One page of an inbox's threads; the caller pages with `after`. */
export function listInboxThreads(
  options: Parameters<Resend["inboxes"]["threads"]["list"]>[0],
  patience: Patience,
) {
  return ask("inbox thread list", patience, () =>
    resend().inboxes.threads.list(options),
  );
}

/**
 * One page of the threads with an email that matches; paged with `after`.
 * `beforeCall` runs after the wait, as for {@link AdminCall}.
 */
export function searchInboxThreads(
  search: Parameters<Resend["inboxes"]["threads"]["search"]>[0],
  options: Patience & { beforeCall: () => Promise<unknown> },
) {
  return ask("inbox thread search", options, () =>
    resend().inboxes.threads.search(search, {
      signal: AbortSignal.timeout(INBOX_READ_TIMEOUT_MS),
    }),
  );
}

/** A thread is in one folder; `sent` holds those with no received mail and cannot be chosen. */
export type ResendThreadFolder = InboxMessageFolder;

/** A thread of this inbox, with the folder it is in now. */
export function getInboxThread(
  input: { inboxId: string; threadId: string },
  patience: Patience,
  timeoutMs = INBOX_READ_TIMEOUT_MS,
) {
  return ask("inbox thread get", patience, () =>
    resend().inboxes.threads.get(input, {
      signal: AbortSignal.timeout(timeoutMs),
    }),
  );
}

/**
 * Moves a thread of this inbox. A failure that is `unclear` may have moved it;
 * repeating a move is safe.
 */
export function moveInboxThread(
  input: {
    inboxId: string;
    threadId: string;
    folder: Exclude<ResendThreadFolder, "sent">;
  },
  options: Patience & { beforeCall: () => Promise<unknown> },
) {
  return ask("inbox thread move", options, () =>
    resend().inboxes.threads.update(input, {
      signal: AbortSignal.timeout(INBOX_READ_TIMEOUT_MS),
    }),
  );
}

export type ResendInboxMessagePage = NonNullable<
  Awaited<ReturnType<Resend["inboxes"]["threads"]["emails"]["list"]>>["data"]
>;

/**
 * One page of a thread's emails read through its inbox: the emails that
 * inbox received or sent, which is what proves an email belongs to a Mailbox
 * (spec T2). The caller pages with `after`.
 */
export function listInboxThreadMessages(
  options: Parameters<Resend["inboxes"]["threads"]["emails"]["list"]>[0],
  patience: Patience,
): Promise<ResendInboxMessagePage> {
  return ask("inbox thread email list", patience, () =>
    resend().inboxes.threads.emails.list(options),
  );
}

/**
 * One email of a thread read through its inbox, which proves the inbox has it
 * (spec T2): the inbox, thread and email ids are all in the request path.
 */
export function getInboxThreadMessage(
  input: Parameters<Resend["inboxes"]["threads"]["emails"]["get"]>[0],
  patience: Patience,
): Promise<ResendInboxMessagePage["data"][number]> {
  return ask("inbox thread email get", patience, () =>
    resend().inboxes.threads.emails.get(input),
  );
}

/** A received email with its headers and the signed URL of its original MIME. */
export async function getMailboxReceivedEmail(
  id: string,
  patience: Patience,
): Promise<ReceivedEmail> {
  const operation = "received email get";
  const data = await ask(operation, patience, () =>
    resend().emails.receiving.get(id),
  );
  try {
    return parseReceivedEmail(data);
  } catch {
    // The parse error can quote the email.
    throw failed(operation, null);
  }
}

/**
 * Downloads a received email's original MIME and hands it to `read`. The
 * download takes a slot of its own, beside the one its lookup took, and two at
 * most run on an instance, `read` included. What `read` throws passes through.
 */
export async function readMailboxRawEmail<T>(
  url: string,
  patience: Patience,
  read: (raw: Buffer) => T | Promise<T>,
): Promise<T> {
  const operation = "raw download";
  await takeSlot(operation, patience);
  const run = await withRawDownloadSlot(async () =>
    read(
      // A download failure can quote the signed URL.
      await downloadReceivedEmailRaw(url).catch((error: unknown) => {
        throw failed(operation, error);
      }),
    ),
  );
  if (!run) throw new MailboxResendError(operation, "downloads-busy");
  return run.result;
}

/**
 * A received email's attachment as a live response, capped at `maxBytes`.
 * One slot pays for both the lookup of its signed URL and the download, unlike
 * a raw email, whose two steps are two calls here. The caller pipes the body,
 * never shows the signed URL, and owns the signal: aborting it closes the
 * upstream download.
 */
export async function streamReceivedEmailAttachment(
  input: {
    emailId: string;
    attachmentId: string;
    maxBytes: number;
    signal: AbortSignal;
  },
  patience: Patience,
): Promise<Response> {
  const { download_url: url } = await ask("attachment get", patience, () =>
    resend().emails.receiving.attachments.get({
      emailId: input.emailId,
      id: input.attachmentId,
    }),
  );
  if (!url) throw failed("attachment get", null);
  const operation = "attachment download";
  // An SSRF or URL parse failure can quote the signed URL.
  const response = await ssrfSafeStreamFetch(url, {
    maxResponseBytes: input.maxBytes,
    signal: input.signal,
  }).catch((error: unknown) => {
    throw failed(operation, error);
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw failed(operation, {
      name: "ResendReceivedEmailDownloadError",
      statusCode: response.status,
    });
  }
  return response;
}

export interface MailboxReply {
  inboxId: string;
  threadId: string;
  emailId: string;
  cc?: string[];
  bcc?: string[];
  text: string;
  attachments?: MailboxFile[];
  idempotencyKey: string;
}

/** Resend quotes the original, sends its files and writes the "Fwd:" subject. */
export interface MailboxForward {
  inboxId: string;
  threadId: string;
  emailId: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  text?: string;
  idempotencyKey: string;
}

/** The email a draft answers. */
interface DraftedReply {
  threadId: string;
  replyToEmailId: string;
}

export interface MailboxDraft {
  inboxId: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  text?: string;
  attachments?: MailboxFile[];
}

/**
 * Saves an email as a draft in the inbox, which sends nothing. With an
 * idempotency key, a repeat within a day answers the same id, also once that
 * draft is deleted, and a different draft is refused. An email has one reply
 * draft: for a second one Resend answers the first one's id and changes
 * nothing in it.
 */
export async function createMailboxDraft(
  draft: MailboxDraft & (DraftedReply | { threadId?: never }),
  patience: LastLook,
  idempotencyKey?: string,
): Promise<{ id: string }> {
  return ask("inbox draft create", patience, () =>
    resend().inboxes.drafts.create(
      // The SDK's type wants one content field, which a file alone is not.
      { ...draft, text: draft.text ?? null },
      { signal: AbortSignal.timeout(SEND_ATTEMPT_MS), idempotencyKey },
    ),
  );
}

/**
 * What a new email's draft is made with; its first save then writes the text.
 * Resend answers a repeated create with the same draft only when the request
 * is the same, and by then the person may have typed more. Changing this needs
 * a new key.
 */
export const EMPTY_MAILBOX_DRAFT = { subject: "New email" };

/** The newest unsent drafts of an inbox, without their full text. */
export function listInboxDrafts(
  options: { inboxId: string; limit: number },
  patience: Patience,
) {
  return ask("inbox draft list", patience, () =>
    resend().inboxes.drafts.list(options),
  );
}

interface DraftIds {
  inboxId: string;
  draftId: string;
}

/** A draft with its content. `email_id` is set once it is out. */
export type ResendDraft = NonNullable<
  Awaited<ReturnType<Resend["inboxes"]["drafts"]["get"]>>["data"]
>;

export function getMailboxDraft(
  draft: DraftIds,
  patience: Patience,
): Promise<ResendDraft> {
  return ask("inbox draft get", patience, () =>
    resend().inboxes.drafts.get(draft),
  );
}

/**
 * Changes only the fields it is given, but a `text` also drops any HTML. The
 * files are one field: the given ones replace all. 409 once the draft is out.
 */
export async function updateMailboxDraft(
  draft: DraftIds & {
    to?: string[];
    cc: string[];
    bcc: string[];
    /** Null clears it, like `text`. */
    subject?: string | null;
    text: string | null;
    attachments?: MailboxFile[];
  },
  patience: LastLook,
): Promise<void> {
  await ask("inbox draft update", patience, () =>
    resend().inboxes.drafts.update(draft, {
      signal: AbortSignal.timeout(SEND_ATTEMPT_MS),
    }),
  );
}

/** Deletes a draft that was not sent, so its text does not stay behind. */
export async function deleteMailboxDraft(
  draft: DraftIds,
  patience: LastLook,
): Promise<void> {
  await ask("inbox draft delete", patience, () =>
    resend().inboxes.drafts.remove(draft, {
      signal: AbortSignal.timeout(SEND_ATTEMPT_MS),
    }),
  );
}

/** `refused`: nothing went out. `unclear`: the reply may be out. */
export type MailboxReplyOutcome =
  | { id: string }
  | { refused: MailboxResendError }
  | { unclear: MailboxResendError };

const SEND_ATTEMPT_MS = 8_000;
const SEND_PAUSE_MS = 1_000;

/**
 * Takes the slot of a reply's first attempt and answers the function that
 * sends it, so the caller waits for the window before it takes its locks.
 * The slot pays for one reply: a second call throws and asks Resend nothing.
 */
export async function reserveMailboxReply(
  patience: Patience,
): Promise<
  (reply: MailboxReply, budgetMs: number) => Promise<MailboxReplyOutcome>
> {
  return reserveSend("inbox reply", patience, sendReply);
}

/** {@link reserveMailboxReply} for a forward. */
export async function reserveMailboxForward(
  patience: Patience,
): Promise<
  (forward: MailboxForward, budgetMs: number) => Promise<MailboxReplyOutcome>
> {
  return reserveSend("inbox forward", patience, sendForward);
}

export interface MailboxDraftSend extends DraftIds {
  /** It answers an email. */
  reply?: boolean;
  idempotencyKey: string;
}

/** {@link reserveMailboxReply} for a draft. */
export async function reserveMailboxDraftSend(
  patience: Patience,
): Promise<
  (draft: MailboxDraftSend, budgetMs: number) => Promise<MailboxReplyOutcome>
> {
  return reserveSend("inbox draft send", patience, (draft, signal) =>
    sendDraft(draft, signal, patience),
  );
}

type SendAnswer = { id: string } | { error: MailboxResendError };

async function reserveSend<T>(
  operation: string,
  patience: Patience,
  attempt: (email: T, signal: AbortSignal) => Promise<SendAnswer>,
): Promise<(email: T, budgetMs: number) => Promise<MailboxReplyOutcome>> {
  await takeSlot(operation, patience);
  let used = false;
  return async (email, budgetMs) => {
    if (used) throw new Error("A reservation sends one email");
    used = true;
    return sendUntilClear(
      (signal) => attempt(email, signal),
      budgetMs,
      patience,
    );
  };
}

/**
 * Sends until the outcome is clear or the budget is spent. An unclear answer
 * is asked again under the same key, which names the reply if it is out.
 */
async function sendUntilClear(
  attempt: (signal: AbortSignal) => Promise<SendAnswer>,
  budgetMs: number,
  { waitSeconds }: Patience,
): Promise<MailboxReplyOutcome> {
  const deadline = Date.now() + budgetMs;
  let unclear: MailboxResendError | undefined;
  for (;;) {
    const left = Math.min(SEND_ATTEMPT_MS, deadline - Date.now());
    const answer = await attempt(AbortSignal.timeout(left));
    if ("id" in answer) return answer;
    // After an unclear attempt, a refusal says nothing about that one.
    if (!unclear && answer.error.failure !== "unclear")
      return { refused: answer.error };
    unclear = answer.error;
    await new Promise((resolve) => setTimeout(resolve, SEND_PAUSE_MS));
    const slot = await takeMailboxResendSlot(waitSeconds);
    if (!slot || deadline - Date.now() < SEND_PAUSE_MS) return { unclear };
  }
}

/** No out-of-office answers a Mailbox. No `Auto-Submitted`: a person wrote this (RFC 3834). */
const REPLY_HEADERS = { "X-Auto-Response-Suppress": "OOF, AutoReply" };

/**
 * A person's plain-text reply from a Mailbox. Resend picks who To names from
 * the email it answers and sends from the inbox's address; only Cc and Bcc can
 * be named here. Never with `replyAll`: Resend would pick more people. The
 * idempotency key makes a repeat within a day return the first reply's id
 * instead of sending again. The signal ends the request itself; Resend may
 * still have taken it.
 */
async function sendReply(
  { idempotencyKey, ...payload }: MailboxReply,
  signal: AbortSignal,
): Promise<SendAnswer> {
  const { data, error } = await answered(() =>
    resend().inboxes.threads.emails.reply(
      {
        ...payload,
        headers: REPLY_HEADERS,
      },
      { idempotencyKey, signal },
    ),
  );
  return data?.id ? { id: data.id } : { error: failed("inbox reply", error) };
}

/** No headers, as for a new email: an out-of-office answer is worth reading. */
async function sendForward(
  { idempotencyKey, ...payload }: MailboxForward,
  signal: AbortSignal,
): Promise<SendAnswer> {
  const { data, error } = await answered(() =>
    resend().inboxes.threads.emails.forward(payload, {
      idempotencyKey,
      signal,
    }),
  );
  return data?.id ? { id: data.id } : { error: failed("inbox forward", error) };
}

/**
 * Sends a draft from the inbox's address. Resend sends one draft once, ever,
 * and answers 409 for one that is out or being sent; the draft then names the
 * email. A new one has no headers: an out-of-office answer to it is worth reading.
 */
async function sendDraft(
  { inboxId, draftId, reply, idempotencyKey }: MailboxDraftSend,
  signal: AbortSignal,
  patience: Patience,
): Promise<SendAnswer> {
  const { data, error } = await answered(() =>
    resend().inboxes.drafts.send(
      { inboxId, draftId, ...(reply && { headers: REPLY_HEADERS }) },
      { idempotencyKey, signal },
    ),
  );
  if (data?.id) return { id: data.id };
  const failure = failed("inbox draft send", error);
  if (failure.statusCode !== 409) return { error: failure };
  const draft = await getMailboxDraft({ inboxId, draftId }, patience).catch(
    () => null,
  );
  return draft?.email_id ? { id: draft.email_id } : { error: failure };
}
