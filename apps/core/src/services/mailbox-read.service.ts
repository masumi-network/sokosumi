import { waitUntil } from "@vercel/functions";

import {
  listInboxThreadMessages,
  listInboxThreads,
} from "@/clients/email.client";
import { serviceUnavailable, tooManyRequests } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { recordCoreWarning, runAsBackgroundWork } from "@/lib/evlog";
import type { MailboxCaller } from "@/lib/mailbox/access";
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
}

interface CachedThread {
  emails: Omit<MailboxThreadEmail, "senderCheck" | "guard">[];
}

const THREAD_EMAIL_PAGE = 100;
/** A thread longer than this is cut to its newest emails. */
const THREAD_MAX_PAGES = 5;

/**
 * A thread's emails, oldest first, read through the Mailbox's own inbox, so
 * another inbox's thread answers 404 and only this inbox's email ids appear
 * (spec T2). Null when Resend does not know the thread in this inbox.
 */
export async function readMailboxThread(
  mailbox: { id: string; resendInboxId: string },
  threadId: string,
): Promise<MailboxThreadEmail[] | null> {
  let thread: CachedThread | null;
  try {
    thread = await cachedRead<CachedThread>({
      key: threadCacheKey(mailbox.id, threadId),
      freshMs: MAILBOX_THREAD_FRESH_MS,
      mailboxId: mailbox.id,
      write: (value) => writeCachedThread(mailbox.id, threadId, value),
      load: async () => {
        const emails: CachedThread["emails"] = [];
        let after: string | undefined;
        for (let page = 0; page < THREAD_MAX_PAGES; page += 1) {
          if (page > 0) await takeSlotOr429();
          const result = await listInboxThreadMessages({
            inboxId: mailbox.resendInboxId,
            threadId,
            limit: THREAD_EMAIL_PAGE,
            ...(after ? { after } : {}),
          }).catch((error: unknown) => {
            if (isNotFound(error)) return null;
            throw error;
          });
          if (!result) return null;
          for (const email of result.data)
            emails.push({
              id: email.id,
              direction: email.direction,
              from: email.from,
              replyTo: email.reply_to,
              to: email.to,
              cc: email.cc,
              subject: email.subject ?? "",
              text: email.text?.trim()
                ? email.text
                : htmlToText(email.html ?? ""),
              receivedAt: email.received_at,
            });
          after = result.data.at(-1)?.id;
          if (!result.has_more || !after) break;
        }
        return emails.length > 0 ? { emails } : null;
      },
    });
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
  if (!thread || thread.emails.length === 0) return null;
  const rows = await prisma.mailboxEmail.findMany({
    where: {
      mailboxId: mailbox.id,
      resendEmailId: { in: thread.emails.map((email) => email.id) },
    },
    select: { resendEmailId: true, senderCheck: true, guard: true },
  });
  const byId = new Map(rows.map((row) => [row.resendEmailId, row]));
  return thread.emails
    .map((email) => {
      const row = byId.get(email.id);
      return {
        ...email,
        senderCheck:
          email.direction === "outbound"
            ? null
            : ((row?.senderCheck ?? "unchecked") as MailboxSenderCheck),
        guard: row?.guard ?? null,
      };
    })
    .toSorted(
      (a, b) =>
        a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id),
    );
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    error.statusCode === 404
  );
}
