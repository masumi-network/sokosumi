import { waitUntil } from "@vercel/functions";

import {
  listInboxThreadMessages,
  listInboxThreads,
  type ResendInboxMessagePage,
} from "@/clients/email.client";
import { serviceUnavailable, tooManyRequests } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { recordCoreWarning, runAsBackgroundWork } from "@/lib/evlog";
import type { MailboxCaller } from "@/lib/mailbox/access";
import { parseSingleSender, verifiedSenderHash } from "@/lib/mailbox/address";
import {
  MAILBOX_THREAD_FRESH_MS,
  MAILBOX_THREAD_LIST_FRESH_MS,
  readCachedValue,
  threadCacheKey,
  threadListCacheKey,
  writeCachedThread,
  writeCachedValue,
} from "@/lib/mailbox/cache";
import {
  LIVE_MAILBOX_WHERE,
  MAILBOX_STATE,
  MAILBOXES_PER_WORKSPACE,
  type MailboxAccess,
  type MailboxSenderCheck,
} from "@/lib/mailbox/config";
import { takeMailboxResendSlot } from "@/lib/mailbox/limits";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { htmlToText } from "@/soko-bot-runner/local-tools";

export interface MailboxListItem {
  id: string;
  address: string;
  displayName: string;
  /** The caller's level, or null for a manager who is not on the roster. */
  access: MailboxAccess | null;
}

/**
 * The live Mailboxes of the caller's Workspace that the caller is on;
 * managers also see the others (without read), the cap and the count.
 */
export async function listMailboxes(caller: MailboxCaller) {
  const rows = await prisma.mailbox.findMany({
    where: {
      workspaceId: caller.workspaceId,
      state: { not: MAILBOX_STATE.CLOSED },
    },
    select: {
      id: true,
      address: true,
      displayName: true,
      state: true,
      members: { where: { userId: caller.userId }, select: { access: true } },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const mailboxes: MailboxListItem[] = rows.flatMap((row) => {
    const access = (row.members[0]?.access ?? null) as MailboxAccess | null;
    const live = row.state === LIVE_MAILBOX_WHERE.state;
    if (!live || (!access && !caller.canManage)) return [];
    return [
      {
        id: row.id,
        address: row.address,
        displayName: row.displayName,
        access,
      },
    ];
  });
  return {
    mailboxes,
    ...(caller.canManage
      ? { cap: MAILBOXES_PER_WORKSPACE, count: rows.length }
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
   * (mismatch or unverified). The list never marks a sender verified: the
   * summary names no email id, so only the thread view, per email, can.
   */
  caution: boolean;
}

export interface MailboxThreadPage {
  threads: MailboxThreadSummary[];
  nextCursor: string | null;
}

const THREAD_PAGE = 20;

async function takeSlotOr429() {
  if (!(await takeMailboxResendSlot()))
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
async function coldRead<T>(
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
  const caution = await cautionThreads(
    mailbox.id,
    page.threads.map((thread) => thread.id),
  );
  return {
    threads: page.threads.map((thread) => ({
      id: thread.id,
      subject: thread.subject ?? "",
      from: thread.from ?? "",
      receivedAt: thread.received_at,
      emailCount: thread.email_count,
      caution: caution.has(thread.id),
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
  /** Null for an email the Mailbox sent. */
  senderCheck: MailboxSenderCheck | null;
  guard: string | null;
  /** Some field was too long and is cut. */
  truncated: boolean;
}

export interface MailboxThreadEmailPage {
  emails: MailboxThreadEmail[];
  /** Pass it to read the newer emails after this page. */
  nextCursor: string | null;
}

interface ProviderEmailPage {
  emails: Omit<MailboxThreadEmail, "senderCheck" | "guard">[];
  nextCursor: string | null;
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
    truncated,
  };
}

/**
 * The mark of one inbound email. `verified` holds only for the address DKIM
 * verified: Resend's thread read must show that same address (spec T3).
 */
function shownSenderCheck(
  email: { id: string; from: string },
  row: { senderCheck: string; verifiedFromHash: string | null } | undefined,
): MailboxSenderCheck {
  if (!row) return "unchecked";
  if (row.senderCheck !== "verified")
    return row.senderCheck as MailboxSenderCheck;
  if (!row.verifiedFromHash) return "unchecked";
  const shown = parseSingleSender(email.from);
  return shown &&
    verifiedSenderHash(email.id, shown.address) === row.verifiedFromHash
    ? "verified"
    : "mismatch";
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
  let page: ProviderEmailPage | null;
  try {
    page = cursor
      ? await coldRead(mailbox.id, () => takeSlotOr429().then(load))
      : await cachedRead({
          key: threadCacheKey(mailbox.id, threadId),
          freshMs: MAILBOX_THREAD_FRESH_MS,
          mailboxId: mailbox.id,
          write: (value) => writeCachedThread(mailbox.id, threadId, value),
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
      senderCheck: true,
      verifiedFromHash: true,
      guard: true,
    },
  });
  const byId = new Map(rows.map((row) => [row.resendEmailId, row]));
  return {
    emails: page.emails
      .map((email) => {
        const row = byId.get(email.id);
        return {
          ...email,
          senderCheck:
            email.direction === "outbound"
              ? null
              : shownSenderCheck(email, row),
          guard: row?.guard ?? null,
        };
      })
      .toSorted(
        (a, b) =>
          a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id),
      ),
    nextCursor: page.nextCursor,
  };
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    error.statusCode === 404
  );
}
