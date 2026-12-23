import { waitUntil } from "@vercel/functions";

import {
  getInboxThreadMessage,
  listInboxThreadMessages,
  listInboxThreads,
  type ResendInboxMessagePage,
  streamReceivedEmailAttachment,
} from "@/clients/email.client";
import { notFound, serviceUnavailable, tooManyRequests } from "@/helpers/error";
import { CUSO_EMAIL_ATTACHMENT_MAX_BYTES } from "@/lib/cuso-email/attachments";
import prisma from "@/lib/db/prisma";
import { recordCoreWarning, runAsBackgroundWork } from "@/lib/evlog";
import type { MailboxCaller } from "@/lib/mailbox/access";
import {
  MAILBOX_ATTACHMENTS_READ,
  type MailboxAttachment,
  pickMailboxAttachments,
} from "@/lib/mailbox/attachments";
import {
  type CachedValue,
  MAILBOX_THREAD_FRESH_MS,
  MAILBOX_THREAD_LIST_FRESH_MS,
  readCachedValue,
  threadCacheKey,
  threadListCacheKey,
  writeCachedThread,
  writeCachedValue,
} from "@/lib/mailbox/cache";
import {
  MAILBOXES_PER_WORKSPACE,
  type MailboxAccess,
} from "@/lib/mailbox/config";
import {
  takeMailboxResendSlot,
  waitForMailboxResendSlot,
} from "@/lib/mailbox/limits";
import {
  PENDING_REPLY_PREFIX,
  REPLY_DRAFT_PREFIX,
} from "@/lib/mailbox/reply-draft";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { htmlToText } from "@/soko-bot-runner/local-tools";
import { countUnreadThreads, unreadThreads } from "./mailbox-unread.service";

export interface MailboxListItem {
  id: string;
  address: string;
  displayName: string;
  /** The caller's level, or null for a manager who cannot read it. */
  access: MailboxAccess | null;
  sharedWithEveryone: boolean;
  /** Threads with mail the caller has not read, 100 at most; null when they cannot read it. */
  unreadThreadCount: number | null;
}

/**
 * The live Mailboxes of the caller's Workspace that the caller reads;
 * managers also see the others (without read), the cap and the count.
 */
export async function listMailboxes({
  userId,
  canManage,
  mailboxes,
}: MailboxCaller) {
  const unread = await countUnreadThreads(
    userId,
    mailboxes.filter(({ access }) => access).map(({ id }) => id),
  );
  // The count decides access again: a read lost since the first check is none.
  const listed = mailboxes
    .map((mailbox) =>
      unread.has(mailbox.id) ? mailbox : { ...mailbox, access: null },
    )
    .filter(({ live, access }) => live && (access || canManage));
  if (listed.length === 0) throw notFound("Not Found");
  return {
    mailboxes: listed.map(
      ({
        id,
        address,
        displayName,
        access,
        sharedWithEveryone,
      }): MailboxListItem => ({
        id,
        address,
        displayName,
        access,
        sharedWithEveryone,
        unreadThreadCount: access ? (unread.get(id) ?? 0) : null,
      }),
    ),
    ...(canManage
      ? { cap: MAILBOXES_PER_WORKSPACE, count: mailboxes.length }
      : {}),
  };
}

export interface MailboxThreadSummary {
  id: string;
  subject: string;
  /** The full sender address as Resend shows it, never only a name. */
  from: string;
  receivedAt: string;
  emailCount: number;
  /**
   * Some recorded inbound email of the thread failed its sender check
   * (mismatch or unverified). It is the only thing Core says about a sender:
   * no response calls one verified or names a single email's check.
   */
  caution: boolean;
  /** It has mail the caller has not read. */
  unread: boolean;
}

export interface MailboxThreadPage {
  threads: MailboxThreadSummary[];
  nextCursor: string | null;
}

const THREAD_PAGE = 20;

async function takeSlotOr429(take = takeMailboxResendSlot) {
  if (!(await take()))
    throw tooManyRequests("Mailbox reads are busy; try again shortly", {
      retryAfterSeconds: 1,
      reportToSentry: false,
    });
}

function warnRead(mailboxId: string, error: unknown) {
  recordCoreWarning(
    { operation: "mailbox_read", mailboxId },
    {
      message: "Could not refresh a Mailbox from Resend",
      why: "Resend failed or timed out",
      fix: "None needed: the next read asks again.",
    },
    { failure: messageSafeErrorFields(error) },
  );
}

function isRetryLater(error: unknown): boolean {
  return error instanceof Error && "status" in error && error.status === 429;
}

/**
 * A cold read Resend failed: logged without content and answered 503, an
 * expected failure that never reaches Sentry (spec T16). A 429 from the
 * window and a 404 pass through.
 */
export async function coldRead<T>(
  mailboxId: string,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isRetryLater(error) || isNotFound(error)) throw error;
    warnRead(mailboxId, error);
    throw serviceUnavailable("Could not read this Mailbox; try again shortly", {
      retryAfterSeconds: 5,
      reportToSentry: false,
    });
  }
}

/**
 * Serves the cached copy when there is one and refreshes a stale one in the
 * background; a cold read waits on Resend once (docs/agents/polled-reads.md).
 * Redis down: the window fails closed, so the read answers 429. A null load
 * (Resend does not know it yet) is not cached, so it resolves once it exists.
 */
async function cachedRead<T>(input: {
  key: string;
  freshMs: number;
  mailboxId: string;
  load: () => Promise<T | null>;
  write?: (value: T) => Promise<void>;
  /** A cached copy known to miss something: asked again now, kept if that fails. */
  isBehind?: (cached: CachedValue<T>) => boolean;
}): Promise<T | null> {
  const cached = await readCachedValue<T>(input.key).catch(() => null);
  const write =
    input.write ?? ((value: T) => writeCachedValue(input.key, value));
  const refresh = async () => {
    await takeSlotOr429();
    const value = await input.load();
    if (value !== null) await write(value).catch(() => {});
    return value;
  };
  if (cached && input.isBehind?.(cached)) {
    try {
      return (await refresh()) ?? cached.value;
    } catch (error) {
      if (isNotFound(error)) throw error;
      if (!isRetryLater(error)) warnRead(input.mailboxId, error);
      return cached.value;
    }
  }
  if (cached) {
    if (Date.now() - cached.at > input.freshMs) {
      const background = runAsBackgroundWork(() =>
        refresh().catch((error: unknown) => {
          if (isRetryLater(error)) return;
          warnRead(input.mailboxId, error);
        }),
      );
      if (process.env.VERCEL) waitUntil(background);
    }
    return cached.value;
  }
  return coldRead(input.mailboxId, refresh);
}

/** Threads of the page with a recorded inbound email that failed its sender check. */
async function cautionThreads(
  mailboxId: string,
  threadIds: string[],
): Promise<Set<string>> {
  const rows = await prisma.mailboxEmail.findMany({
    where: {
      mailboxId,
      resendThreadId: { in: threadIds },
      direction: "inbound",
      senderCheck: { in: ["mismatch", "unverified"] },
    },
    select: { resendThreadId: true },
    distinct: ["resendThreadId"],
  });
  return new Set(rows.map((row) => row.resendThreadId));
}

interface ProviderThread {
  id: string;
  subject: string | null;
  from: string | null;
  received_at: string;
  email_count: number;
}

interface ProviderThreadPage {
  threads: ProviderThread[];
  nextCursor: string | null;
}

/**
 * One page of a Mailbox's threads, newest first, with Core's sender checks.
 * The inbox id comes from the Mailbox row, never the request.
 */
export async function listMailboxThreads(
  mailbox: { id: string; resendInboxId: string },
  userId: string,
  cursor: string | undefined,
): Promise<MailboxThreadPage> {
  const load = async (): Promise<ProviderThreadPage> => {
    const page = await listInboxThreads({
      inboxId: mailbox.resendInboxId,
      limit: THREAD_PAGE,
      ...(cursor ? { after: cursor } : {}),
    });
    const threads: ProviderThread[] = page.data.map((thread) => ({
      id: thread.id,
      subject: thread.subject,
      from: thread.from,
      received_at: thread.received_at,
      email_count: thread.email_count,
    }));
    return {
      threads,
      nextCursor: page.has_more ? (threads.at(-1)?.id ?? null) : null,
    };
  };
  const page = cursor
    ? await coldRead(mailbox.id, () => takeSlotOr429().then(load))
    : await cachedRead({
        key: threadListCacheKey(mailbox.id),
        freshMs: MAILBOX_THREAD_LIST_FRESH_MS,
        mailboxId: mailbox.id,
        load,
      });
  if (!page) return { threads: [], nextCursor: null };
  const threadIds = page.threads.map((thread) => thread.id);
  const [caution, unread] = await Promise.all([
    cautionThreads(mailbox.id, threadIds),
    unreadThreads(userId, mailbox.id, threadIds),
  ]);
  return {
    threads: page.threads.map((thread) => ({
      id: thread.id,
      subject: thread.subject ?? "",
      from: thread.from ?? "",
      receivedAt: thread.received_at,
      emailCount: thread.email_count,
      caution: caution.has(thread.id),
      unread: unread.has(thread.id),
    })),
    nextCursor: page.nextCursor,
  };
}

export interface MailboxThreadEmail {
  id: string;
  direction: "inbound" | "outbound";
  from: string;
  /** Shown when it differs from `from`. */
  replyTo: string[];
  to: string[];
  cc: string[];
  subject: string;
  /** Plain text; an HTML-only email is converted to text, loading nothing. */
  text: string;
  receivedAt: string;
  guard: string | null;
  /** Who sent a reply from the app; null for any other email. */
  sentByName: string | null;
  /** It has a formatted version, read on its own by `readMailboxEmailHtml`. */
  hasHtml: boolean;
  attachments: MailboxAttachment[];
  /** Names of the files that cannot be downloaded. */
  attachmentsLeftOut: string[];
  /** Some field was too long and is cut. */
  truncated: boolean;
}

/** A reply sent from the app that Resend does not list in the thread. */
export interface UnlistedMailboxReply {
  id: string;
  sentByName: string;
  sentAt: string;
  /** False: whether it went out is not known. */
  confirmed: boolean;
}

export interface MailboxThreadEmailPage {
  emails: MailboxThreadEmail[];
  /** On the last page only. */
  unlisted: UnlistedMailboxReply[];
  /** Pass it to read the newer emails after this page. */
  nextCursor: string | null;
  /**
   * The caller's newest unread email when this was read, to mark the thread
   * read through; null when nothing is unread.
   */
  unreadThrough: string | null;
}

interface ProviderEmailPage {
  emails: Omit<MailboxThreadEmail, "guard" | "sentByName">[];
  nextCursor: string | null;
}

/** How long a sent reply is looked for in Resend's list, and how often. */
const RECENT_REPLY_MS = 60 * 60_000;
const RECENT_REPLY_READ_MS = 10_000;
/** A younger pending reply may simply be on its way. */
const REPLY_IN_FLIGHT_MS = 15_000;

/** The thread's replies from the app that a read must account for. */
function recentReplies(mailboxId: string, threadId: string) {
  return prisma.mailboxEmail.findMany({
    where: {
      mailboxId,
      resendThreadId: threadId,
      direction: "outbound",
      OR: [
        { resendEmailId: { startsWith: PENDING_REPLY_PREFIX } },
        {
          receivedAt: { gte: new Date(Date.now() - RECENT_REPLY_MS) },
          NOT: { resendEmailId: { startsWith: REPLY_DRAFT_PREFIX } },
        },
      ],
    },
    select: {
      id: true,
      resendEmailId: true,
      receivedAt: true,
      sentBy: { select: { name: true } },
    },
    orderBy: { receivedAt: "asc" },
  });
}

const THREAD_EMAIL_PAGE = 50;
/**
 * JSON bytes of one page, well under Vercel's 4.5 MB response limit. One
 * email alone may exceed it: the caps below keep that under 1.6 MB even when
 * every character takes JSON's six bytes.
 */
const THREAD_PAGE_BYTES = 1_000_000;
const EMAIL_TEXT_CHARS = 100_000;
const EMAIL_HEADER_CHARS = 1_000;
const EMAIL_HEADER_ADDRESSES = 50;

/** The fields Core shows of one email, each cut to its cap. */
function boundedEmail(
  email: ResendInboxMessagePage["data"][number],
): ProviderEmailPage["emails"][number] {
  let truncated = false;
  const cut = (value: string, max: number) => {
    if (value.length <= max) return value;
    truncated = true;
    return value.slice(0, max).toWellFormed();
  };
  const addresses = (values: string[]) => {
    if (values.length > EMAIL_HEADER_ADDRESSES) truncated = true;
    return values
      .slice(0, EMAIL_HEADER_ADDRESSES)
      .map((value) => cut(value, EMAIL_HEADER_CHARS));
  };
  const { attachments, leftOut } = pickMailboxAttachments(email);
  if ((email.attachments?.length ?? 0) > MAILBOX_ATTACHMENTS_READ)
    truncated = true;
  return {
    id: email.id,
    direction: email.direction,
    from: cut(email.from, EMAIL_HEADER_CHARS),
    replyTo: addresses(email.reply_to),
    to: addresses(email.to),
    cc: addresses(email.cc),
    subject: cut(email.subject ?? "", EMAIL_HEADER_CHARS),
    // The HTML is cut first: its conversion slows with the square of its length.
    text: email.text?.trim()
      ? cut(email.text, EMAIL_TEXT_CHARS)
      : htmlToText(cut(email.html ?? "", EMAIL_TEXT_CHARS)),
    receivedAt: email.received_at,
    hasHtml: Boolean(email.html?.trim()),
    attachments,
    attachmentsLeftOut: leftOut,
    truncated,
  };
}

/**
 * One page of a thread's emails, oldest first, read through the Mailbox's
 * own inbox, so another inbox's thread answers 404 and only this inbox's
 * email ids appear (spec T2). Null when Resend does not know the thread, or
 * the cursor, in this inbox. A page is one Resend call, so a full window
 * fails that page only; the first page is cached.
 */
export async function readMailboxThread(
  mailbox: { id: string; resendInboxId: string },
  userId: string,
  threadId: string,
  cursor: string | undefined,
): Promise<MailboxThreadEmailPage | null> {
  const load = async (): Promise<ProviderEmailPage | null> => {
    const result = await listInboxThreadMessages({
      inboxId: mailbox.resendInboxId,
      threadId,
      limit: THREAD_EMAIL_PAGE,
      ...(cursor ? { after: cursor } : {}),
    });
    const emails: ProviderEmailPage["emails"] = [];
    let bytes = 0;
    for (const message of result.data) {
      const email = boundedEmail(message);
      bytes += Buffer.byteLength(JSON.stringify(email));
      if (emails.length > 0 && bytes > THREAD_PAGE_BYTES) break;
      emails.push(email);
    }
    const last = emails.at(-1);
    if (!last) return null;
    const more = result.has_more || emails.length < result.data.length;
    return { emails, nextCursor: more ? last.id : null };
  };
  // Before the mail: an email recorded meanwhile may not be shown, so it stays unread.
  const [replies, unread] = await Promise.all([
    recentReplies(mailbox.id, threadId),
    unreadThreads(userId, mailbox.id, [threadId]),
  ]);
  let page: ProviderEmailPage | null;
  try {
    page = cursor
      ? await coldRead(mailbox.id, () => takeSlotOr429().then(load))
      : await cachedRead({
          key: threadCacheKey(mailbox.id, threadId),
          freshMs: MAILBOX_THREAD_FRESH_MS,
          mailboxId: mailbox.id,
          write: (value) => writeCachedThread(mailbox.id, threadId, value),
          isBehind: ({ at, value }) =>
            Date.now() - at > RECENT_REPLY_READ_MS &&
            value.nextCursor === null &&
            replies.some(
              (reply) =>
                Date.now() - reply.receivedAt.getTime() < RECENT_REPLY_MS &&
                !value.emails.some(({ id }) => id === reply.resendEmailId),
            ),
          load,
        });
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
  if (!page) return null;
  const rows = await prisma.mailboxEmail.findMany({
    where: {
      mailboxId: mailbox.id,
      resendEmailId: { in: page.emails.map((email) => email.id) },
    },
    select: {
      resendEmailId: true,
      guard: true,
      sentBy: { select: { name: true } },
    },
  });
  const recorded = new Map(rows.map((row) => [row.resendEmailId, row]));
  const missing = replies.filter((reply) => !recorded.has(reply.resendEmailId));
  const pageStart = cursor ? Date.parse(page.emails[0]?.receivedAt ?? "") : 0;
  return {
    emails: page.emails
      .map((email) => ({
        ...email,
        guard: recorded.get(email.id)?.guard ?? null,
        sentByName: recorded.get(email.id)?.sentBy?.name ?? null,
      }))
      .toSorted(
        (a, b) =>
          a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id),
      ),
    unlisted:
      page.nextCursor === null
        ? missing.flatMap((reply) => {
            const confirmed =
              !reply.resendEmailId.startsWith(PENDING_REPLY_PREFIX);
            const at = reply.receivedAt.getTime();
            if (
              !reply.sentBy ||
              at < pageStart ||
              (!confirmed && Date.now() - at < REPLY_IN_FLIGHT_MS)
            )
              return [];
            return [
              {
                id: reply.id,
                sentByName: reply.sentBy.name,
                sentAt: reply.receivedAt.toISOString(),
                confirmed,
              },
            ];
          })
        : [],
    nextCursor: page.nextCursor,
    unreadThrough: unread.get(threadId)?.toISOString() ?? null,
  };
}

/** A click, not a poll: it waits for the next second instead of failing. */
const takeClickSlot = () => takeSlotOr429(() => waitForMailboxResendSlot(2));

/** What Resend answers for a click, or null when it does not know it. */
async function clickRead<T>(
  mailboxId: string,
  read: () => Promise<T>,
): Promise<T | null> {
  try {
    return await coldRead(mailboxId, async () => {
      await takeClickSlot();
      return read();
    });
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/** One email, asked for through the Mailbox's own inbox and thread, which proves it is there (spec T2). */
function readInboxEmail(
  mailbox: { id: string; resendInboxId: string },
  threadId: string,
  emailId: string,
) {
  return clickRead(mailbox.id, () =>
    getInboxThreadMessage({
      inboxId: mailbox.resendInboxId,
      threadId,
      emailId,
    }),
  );
}

/** Under Vercel's 4.5 MB response limit even at JSON's six bytes per character. */
const EMAIL_HTML_CHARS = 500_000;

/**
 * The HTML exactly as the sender wrote it: untrusted, so whoever renders it
 * must clean and sandbox it (spec T10). Null when the thread has no such email.
 */
export async function readMailboxEmailHtml(
  mailbox: { id: string; resendInboxId: string },
  threadId: string,
  emailId: string,
): Promise<{ html: string; truncated: boolean } | null> {
  const email = await readInboxEmail(mailbox, threadId, emailId);
  if (!email) return null;
  const html = email.html ?? "";
  return {
    html: html.slice(0, EMAIL_HTML_CHARS).toWellFormed(),
    truncated: html.length > EMAIL_HTML_CHARS,
  };
}

/**
 * One attachment as a live download, or null when this inbox's thread has no
 * such email, the email no such file, or the rules leave it out (spec T9).
 * The caller owns the signal: aborting it closes the download.
 */
export async function openMailboxAttachment(
  mailbox: { id: string; resendInboxId: string },
  input: {
    threadId: string;
    emailId: string;
    attachmentId: string;
    signal: AbortSignal;
  },
): Promise<{ file: MailboxAttachment; body: Response["body"] } | null> {
  const { threadId, emailId, attachmentId, signal } = input;
  const email = await readInboxEmail(mailbox, threadId, emailId);
  const file =
    email &&
    pickMailboxAttachments(email).attachments.find(
      ({ id }) => id === attachmentId,
    );
  if (!file) return null;
  const response = await clickRead(mailbox.id, () =>
    streamReceivedEmailAttachment({
      emailId,
      attachmentId,
      maxBytes: CUSO_EMAIL_ATTACHMENT_MAX_BYTES,
      signal,
    }),
  );
  return response && { file, body: response.body };
}

export function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    error.statusCode === 404
  );
}
