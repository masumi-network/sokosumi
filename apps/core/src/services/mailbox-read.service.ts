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
  senderCheck: MailboxSenderCheck;
  /** Every inbound email hit a loop guard: auto-reply, bulk or a machine. */
  automated: boolean;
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

/** Worst first: a thread shows the worst check of its inbound emails. */
const SENDER_CHECK_ORDER: MailboxSenderCheck[] = [
  "mismatch",
  "unverified",
  "unchecked",
  "verified",
];

/**
 * The sender mark and fold of each listed thread (spec T3). Resend's summary
 * names no email id, so a mark applies only when Core holds a row for every
 * email the summary counts and none is newer than the summary: then the
 * email it shows is one Core checked. Otherwise the thread is unchecked.
 */
async function threadMarks(
  mailboxId: string,
  threads: ProviderThread[],
  fetchedAt: number,
) {
  const groups = await prisma.mailboxEmail.groupBy({
    by: ["resendThreadId", "direction", "senderCheck", "guard"],
    where: {
      mailboxId,
      resendThreadId: { in: threads.map((thread) => thread.id) },
    },
    _count: { _all: true },
    _max: { receivedAt: true },
  });
  const marks = new Map<
    string,
    { senderCheck: MailboxSenderCheck; automated: boolean }
  >();
  for (const thread of threads) {
    const rows = groups.filter((group) => group.resendThreadId === thread.id);
    const recorded = rows.reduce((sum, group) => sum + group._count._all, 0);
    const newest = Math.max(
      0,
      ...rows.map((group) => group._max.receivedAt?.getTime() ?? 0),
    );
    const inbound = rows.filter((group) => group.direction === "inbound");
    const proven =
      recorded === thread.email_count &&
      newest <= fetchedAt &&
      inbound.length > 0;
    marks.set(
      thread.id,
      proven
        ? {
            senderCheck:
              SENDER_CHECK_ORDER.find((check) =>
                inbound.some((group) => group.senderCheck === check),
              ) ?? "unchecked",
            automated: inbound.every((group) => group.guard !== null),
          }
        : { senderCheck: "unchecked", automated: false },
    );
  }
  return marks;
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
  /** When Core asked Resend; absent on a copy cached before it was kept. */
  fetchedAt?: number;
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
    const fetchedAt = Date.now();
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
      fetchedAt,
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
  const marks = await threadMarks(
    mailbox.id,
    page.threads,
    page.fetchedAt ?? 0,
  );
  return {
    threads: page.threads.map((thread) => ({
      id: thread.id,
      subject: thread.subject ?? "",
      from: thread.from ?? "",
      receivedAt: thread.received_at,
      emailCount: thread.email_count,
      senderCheck: marks.get(thread.id)?.senderCheck ?? "unchecked",
      automated: marks.get(thread.id)?.automated ?? false,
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
