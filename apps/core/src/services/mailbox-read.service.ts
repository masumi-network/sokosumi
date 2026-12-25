import { waitUntil } from "@vercel/functions";
import { HTTPException } from "hono/http-exception";

import {
  EMPTY_MAILBOX_DRAFT,
  getInbox,
  getInboxThreadMessage,
  isMailboxResendFailure,
  listInboxDrafts,
  listInboxThreadMessages,
  listInboxThreads,
  type Patience,
  type ResendInboxMessagePage,
  type ResendThreadFolder,
  searchInboxThreads,
  streamReceivedEmailAttachment,
} from "@/clients/mailbox-resend.client";
import { getEnv } from "@/config/env";
import {
  notFound,
  serviceUnavailable,
  tooManyRequests,
  unprocessableEntity,
} from "@/helpers/error";
import { CUSO_EMAIL_ATTACHMENT_MAX_BYTES } from "@/lib/cuso-email/attachments";
import prisma from "@/lib/db/prisma";
import { recordCoreWarning, runAsBackgroundWork } from "@/lib/evlog";
import type { MailboxCaller } from "@/lib/mailbox/access";
import {
  MAILBOX_ATTACHMENTS_READ,
  type MailboxAttachment,
  mailboxForwardFiles,
  pickMailboxAttachments,
} from "@/lib/mailbox/attachments";
import {
  type CachedValue,
  draftListCacheKey,
  listCacheKey,
  MAILBOX_DRAFT_LIST_FRESH_MS,
  MAILBOX_LIST_FOLDERS,
  MAILBOX_THREAD_FRESH_MS,
  MAILBOX_THREAD_LIST_FRESH_MS,
  type MailboxList,
  readCachedValue,
  threadCacheKey,
  writeCachedThread,
  writeCachedValue,
} from "@/lib/mailbox/cache";
import {
  MAILBOXES_PER_WORKSPACE,
  type MailboxAccess,
  type MailboxDeliveryProblem,
  type MailboxThreadFolder,
} from "@/lib/mailbox/config";
import { draftsBeingSent, threadReplies } from "@/lib/mailbox/reply-draft";
import {
  type SavedDraftInfo,
  savedDraftInfo,
  savedDraftsByResendId,
  savedReplyDrafts,
} from "@/lib/mailbox/saved-draft";
import {
  openSearchCursor,
  sealSearchCursor,
} from "@/lib/mailbox/search-cursor";
import { shownName } from "@/lib/mailbox/shown-name";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { htmlToText } from "@/soko-bot-runner/local-tools";
import {
  type MailboxComposePause,
  mailboxComposePauses,
  mailboxEmailDelivery,
} from "./mailbox-delivery.service";
import { adoptResendDrafts } from "./mailbox-draft-sync.service";
import { currentThreadFolder, keptFolder } from "./mailbox-folder.service";
import {
  listMailboxThreadNotes,
  type MailboxThreadNote,
} from "./mailbox-note.service";
import { hasUnreadMailboxNotification } from "./mailbox-notification.service";
import {
  type MailboxThreadState,
  mailboxThreadStates,
  OPEN_THREAD,
} from "./mailbox-thread.service";
import {
  countUnreadThreads,
  threadReadUntil,
  unreadThreads,
} from "./mailbox-unread.service";

export interface MailboxListItem {
  id: string;
  address: string;
  displayName: string;
  /** The caller's level, or null for a manager who cannot read it. */
  access: MailboxAccess | null;
  sharedWithEveryone: boolean;
  /** They may write a new email from it. */
  canCompose: boolean;
  /** They may add files to a reply or a new email. */
  canAttach: boolean;
  /** Why those who may write new emails cannot right now; replies go on. */
  composePause: MailboxComposePause | null;
  /** Threads with mail the caller has not read, 100 at most; null when they cannot read it. */
  unreadThreadCount: number | null;
  /** The caller switched new-mail alerts on. */
  newMailAlerts: boolean;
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
  const composeEnabled = getEnv().MAILBOX_COMPOSE_ENABLED;
  const composable = composeEnabled
    ? mailboxes.filter(({ access }) => access === "reply")
    : [];
  const readable = mailboxes.filter(({ access }) => access).map(({ id }) => id);
  const [unread, pauses, alerting] = await Promise.all([
    countUnreadThreads(userId, readable),
    composable.length > 0
      ? mailboxComposePauses(
          prisma,
          composable.map(({ id }) => id),
        )
      : new Map<string, MailboxComposePause>(),
    readable.length > 0
      ? prisma.mailboxNewMailSubscription.findMany({
          where: { mailboxId: { in: readable }, member: { userId } },
          select: { mailboxId: true },
        })
      : [],
  ]);
  const alertingIds = new Set(alerting.map(({ mailboxId }) => mailboxId));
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
        canCompose: access === "reply" && composeEnabled,
        canAttach: access === "reply",
        composePause: (access === "reply" && pauses.get(id)) || null,
        unreadThreadCount: access ? (unread.get(id) ?? 0) : null,
        newMailAlerts: access !== null && alertingIds.has(id),
      }),
    ),
    ...(canManage
      ? { cap: MAILBOXES_PER_WORKSPACE, count: mailboxes.length }
      : {}),
  };
}

export interface MailboxThreadSummary extends MailboxThreadState {
  id: string;
  subject: string;
  /** The full sender address as Resend shows it, never only a name. */
  from: string;
  /** The recipients of its newest email. */
  to: string[];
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
  /** Resend no longer has the Mailbox's inbox, so there is nothing to list. */
  inboxDeleted?: true;
}

const THREAD_PAGE = 20;
/** Resend's largest page, and how many of them one filtered answer may read. */
const VIEW_SCAN_PAGE = 100;
const VIEW_SCAN_CALLS = 3;

/** There is a cached copy to show: never wait for the window. */
const POLL: Patience = { waitSeconds: 0 };
/** Someone waits with nothing to show: ask again next second instead of failing. */
const CLICK: Patience = { waitSeconds: 2 };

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

/** Core's own limits were full: Resend did not fail. */
const isBusy = (error: unknown) =>
  isMailboxResendFailure(error, "busy", "downloads-busy");
const isGone = (error: unknown) => isMailboxResendFailure(error, "gone");

/**
 * A cold read Resend failed: logged without content and answered 503, an
 * expected failure that never reaches Sentry (spec T16). A full window
 * answers 429; `gone`, and an answer `run` chose itself, pass through.
 */
async function coldRead<T>(
  mailboxId: string,
  run: () => Promise<T>,
  busyMessage = "Mailbox reads are busy; try again shortly",
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isGone(error) || error instanceof HTTPException) throw error;
    if (isBusy(error))
      throw tooManyRequests(busyMessage, {
        retryAfterSeconds: 1,
        reportToSentry: false,
      });
    throw readFailed(mailboxId, error);
  }
}

function readFailed(mailboxId: string, error: unknown) {
  warnRead(mailboxId, error);
  return serviceUnavailable("Could not read this Mailbox; try again shortly", {
    retryAfterSeconds: 5,
    reportToSentry: false,
  });
}

/** Whether Resend itself says the inbox is gone; a thread list's 404 does not. */
async function isInboxDeleted(mailbox: {
  id: string;
  resendInboxId: string;
}): Promise<boolean> {
  try {
    await coldRead(mailbox.id, () => getInbox(mailbox.resendInboxId, CLICK));
    return false;
  } catch (error) {
    if (isGone(error)) return true;
    throw error;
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
  load: (patience: Patience) => Promise<T | null>;
  write?: (value: T) => Promise<void>;
  /** A cached copy known to miss something: asked again now, kept if that fails. */
  isBehind?: (cached: CachedValue<T>) => boolean;
}): Promise<T | null> {
  const cached = await readCachedValue<T>(input.key).catch(() => null);
  const write =
    input.write ?? ((value: T) => writeCachedValue(input.key, value));
  const refresh = async (patience: Patience) => {
    const value = await input.load(patience);
    if (value !== null) await write(value).catch(() => {});
    return value;
  };
  if (cached && input.isBehind?.(cached)) {
    try {
      return (await refresh(POLL)) ?? cached.value;
    } catch (error) {
      if (isGone(error)) throw error;
      if (!isBusy(error)) warnRead(input.mailboxId, error);
      return cached.value;
    }
  }
  if (cached) {
    if (Date.now() - cached.at > input.freshMs) {
      const background = runAsBackgroundWork(() =>
        refresh(POLL).catch((error: unknown) => {
          if (isBusy(error)) return;
          warnRead(input.mailboxId, error);
        }),
      );
      if (process.env.VERCEL) waitUntil(background);
    }
    return cached.value;
  }
  return coldRead(input.mailboxId, () => refresh(CLICK));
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
  to: string[];
  received_at: string;
  email_count: number;
  folder: ResendThreadFolder;
}

interface ProviderThreadPage {
  threads: ProviderThread[];
  nextCursor: string | null;
}

/** Of a Resend thread, only what a summary shows. */
const providerThread = (thread: ProviderThread): ProviderThread => ({
  id: thread.id,
  subject: thread.subject,
  from: thread.from,
  to: thread.to,
  received_at: thread.received_at,
  email_count: thread.email_count,
  folder: thread.folder,
});

/** `open` and `done` are everyone's; `mine` is what the caller is assigned, done or not. */
export type MailboxThreadView = "open" | "mine" | "done";

type ReadableInbox = { id: string; resendInboxId: string };

/** One Resend page of a list's threads; the first one is cached. */
async function providerThreads(
  mailbox: ReadableInbox,
  list: MailboxList,
  cursor: string | undefined,
): Promise<ProviderThreadPage> {
  const load = async (patience: Patience): Promise<ProviderThreadPage> => {
    const page = await listInboxThreads(
      {
        inboxId: mailbox.resendInboxId,
        limit: list === "sent" ? THREAD_PAGE : VIEW_SCAN_PAGE,
        folders: [...MAILBOX_LIST_FOLDERS[list]],
        ...(cursor ? { after: cursor } : {}),
      },
      patience,
    );
    const threads = page.data.map(providerThread);
    return {
      threads,
      nextCursor: page.has_more ? (threads.at(-1)?.id ?? null) : null,
    };
  };
  const page = cursor
    ? await coldRead(mailbox.id, () => load(CLICK))
    : await cachedRead({
        key: listCacheKey(mailbox.id, list),
        freshMs: MAILBOX_THREAD_LIST_FRESH_MS,
        mailboxId: mailbox.id,
        load,
      });
  return page ?? { threads: [], nextCursor: null };
}

type ScannedThreads = ProviderThreadPage & {
  states: Map<string, MailboxThreadState>;
  /** The thread `nextCursor` names. */
  last?: ProviderThread;
};

/**
 * Up to a page of the threads that `matching` keeps of those `read` finds,
 * with the state of each.
 * Resend cannot filter by what Core knows, so this reads on and stops after a
 * few calls: the answer may be short or empty and still have a next cursor,
 * the last thread examined.
 */
async function scannedThreads(
  mailboxId: string,
  cursor: string | undefined,
  read: (after: string | undefined) => Promise<ProviderThreadPage>,
  matching: (
    threads: ProviderThread[],
  ) => Promise<(thread: ProviderThread, state: MailboxThreadState) => boolean>,
): Promise<ScannedThreads> {
  const threads: ProviderThread[] = [];
  const states: ScannedThreads["states"] = new Map();
  let after = cursor;
  let last: ProviderThread | undefined;
  for (let call = 0; call < VIEW_SCAN_CALLS; call += 1) {
    let page: ProviderThreadPage;
    try {
      page = await read(after);
    } catch (error) {
      // What the earlier calls found stands; the cursor goes on from there.
      if (call === 0) throw error;
      break;
    }
    const [matches, found] = await Promise.all([
      matching(page.threads),
      mailboxThreadStates(
        mailboxId,
        page.threads.map(({ id }) => id),
      ),
    ]);
    for (const [id, state] of found) states.set(id, state);
    for (const thread of page.threads) {
      if (!matches(thread, states.get(thread.id) ?? OPEN_THREAD)) continue;
      threads.push(thread);
      if (threads.length === THREAD_PAGE)
        return {
          threads,
          states,
          last: thread,
          nextCursor:
            thread === page.threads.at(-1) ? page.nextCursor : thread.id,
        };
    }
    if (page.nextCursor === null) return { threads, states, nextCursor: null };
    after = page.nextCursor;
    last = page.threads.at(-1);
  }
  return { threads, states, last, nextCursor: after ?? null };
}

/**
 * One page of a Mailbox's threads, newest first, with Core's sender checks and
 * state. `inbox` holds received mail only, `sent` the threads without any. A
 * `view` filters: `open` the inbox, `mine` and `done` the archive too, so
 * archiving hides no assigned work. The other folders can hold threads with
 * sent mail only; without `withSentOnly` one shows, also in `mine`, only when
 * Core recorded mail received in it. The inbox id comes from the Mailbox row, never the request.
 */
export async function listMailboxThreads(
  mailbox: ReadableInbox,
  userId: string,
  cursor: string | undefined,
  {
    folder = "inbox",
    view,
    withSentOnly = false,
  }: {
    folder?: "inbox" | "sent" | MailboxThreadFolder;
    view?: MailboxThreadView;
    withSentOnly?: boolean;
  } = {},
): Promise<MailboxThreadPage> {
  const list = view === "mine" || view === "done" ? "received" : folder;
  // Elsewhere the cursor can stand on a thread the caller is not shown.
  const sealed = list !== "inbox" && list !== "received" && list !== "sent";
  // These lists' cursors are thread ids in every release, so a page opened
  // before a deploy or a rollback goes on; only a hidden thread's is sealed.
  const start = sealed
    ? await openedCursor(mailbox.id, cursor)
    : cursor && ((await openSearchCursor(mailbox.id, cursor)) ?? cursor);
  let last: ProviderThread | undefined;
  const page = await summarizedThreads(mailbox, userId, async () => {
    const found = await scannedThreads(
      mailbox.id,
      start,
      (after) =>
        providerThreads(
          mailbox,
          // The cursor's thread may be in the archive: moved there since, or
          // listed here by an earlier release.
          list === "inbox" && after ? "received" : list,
          after,
        ),
      async (threads) => {
        if (view === "done") return (_, { done }) => done;
        if (folder === "inbox" && view !== "mine")
          return (thread, { done }) =>
            thread.folder !== "archive" && !(view && done);
        const isMine = (assignee: { id: string } | null) =>
          view !== "mine" || assignee?.id === userId;
        if (withSentOnly || folder === "sent")
          return (_, { assignee }) => isMine(assignee);
        const received = await receivedThreads(
          mailbox.id,
          threads.map(({ id }) => id),
        );
        // What `mine` takes from the inbox was received, with or without a record.
        return (thread, { assignee }) =>
          isMine(assignee) &&
          ((view === "mine" && thread.folder !== "archive") ||
            received.has(thread.id));
      },
    );
    last = found.last;
    return found;
  });
  const hidden =
    last?.folder === "archive" &&
    !withSentOnly &&
    !(await receivedThreads(mailbox.id, [last.id])).has(last.id);
  return sealed || hidden ? await withSealedCursor(mailbox.id, page) : page;
}

async function openedCursor(mailboxId: string, cursor: string | undefined) {
  const opened = cursor && (await openSearchCursor(mailboxId, cursor));
  if (opened === null) throw unprocessableEntity("Unknown cursor");
  return opened;
}

async function withSealedCursor(
  mailboxId: string,
  page: MailboxThreadPage,
): Promise<MailboxThreadPage> {
  return {
    ...page,
    nextCursor:
      page.nextCursor && (await sealSearchCursor(mailboxId, page.nextCursor)),
  };
}

/** Those of the threads Core recorded a received email in. */
async function receivedThreads(
  mailboxId: string,
  threadIds: string[],
): Promise<Set<string>> {
  if (threadIds.length === 0) return new Set();
  const rows = await prisma.mailboxEmail.findMany({
    where: {
      mailboxId,
      resendThreadId: { in: threadIds },
      direction: "inbound",
    },
    select: { resendThreadId: true },
    distinct: ["resendThreadId"],
  });
  return new Set(rows.map((row) => row.resendThreadId));
}

/**
 * One page of the Mailbox's threads with an email that matches `q`, newest
 * first, our own replies included. Resend searches; never cached. Without
 * `withSentOnly` a thread shows only when it is known to hold received mail.
 * Resend files one there under `inbox`, but an archived one may hold only sent
 * mail, so that needs Core's own record. A folder we do not know shows to
 * nobody. `recheck` throws once the caller may not search any more; it runs
 * after each wait for Resend's window, just before Resend is asked.
 */
export async function searchMailboxThreads(
  mailbox: ReadableInbox,
  userId: string,
  q: string,
  cursor: string | undefined,
  withSentOnly: boolean,
  recheck: () => Promise<unknown>,
): Promise<MailboxThreadPage> {
  const start = await openedCursor(mailbox.id, cursor);
  const page = await summarizedThreads(mailbox, userId, () =>
    scannedThreads(
      mailbox.id,
      start,
      (after) =>
        coldRead(mailbox.id, async () => {
          try {
            const { data, has_more } = await searchInboxThreads(
              {
                inboxId: mailbox.resendInboxId,
                query: q,
                limit: withSentOnly ? THREAD_PAGE : VIEW_SCAN_PAGE,
                // An email matches only when its own folder is named: without
                // `sent`, words in our replies would not be found.
                folders: ["inbox", "archive", "sent"],
                ...(after ? { after } : {}),
              },
              { ...CLICK, beforeCall: recheck },
            );
            return {
              threads: data.map(providerThread),
              nextCursor: has_more ? (data.at(-1)?.id ?? null) : null,
            };
          } catch (error) {
            if (
              isMailboxResendFailure(error, "refused") &&
              (error.statusCode === 400 || error.statusCode === 422)
            )
              throw unprocessableEntity("Resend does not take this search");
            throw error;
          }
        }),
      async (threads) => {
        // Resend's search may lag behind a move Core knows of.
        const removed = (state: MailboxThreadState) =>
          state.folder === "spam" || state.folder === "trash";
        if (withSentOnly)
          return ({ folder }, state) =>
            !removed(state) &&
            (folder === "inbox" || folder === "archive" || folder === "sent");
        const received = await receivedThreads(
          mailbox.id,
          threads.flatMap(({ id, folder }) =>
            folder === "archive" ? [id] : [],
          ),
        );
        return ({ id, folder }, state) =>
          !removed(state) &&
          (folder === "inbox" || (folder === "archive" && received.has(id)));
      },
    ),
  );
  return await withSealedCursor(mailbox.id, page);
}

/** A page of threads as `read` finds it in Resend, with what Core knows of each. */
async function summarizedThreads(
  mailbox: ReadableInbox,
  userId: string,
  read: () => Promise<ScannedThreads>,
): Promise<MailboxThreadPage> {
  let page: ScannedThreads;
  try {
    page = await read();
  } catch (error) {
    if (!isGone(error)) throw error;
    if (await isInboxDeleted(mailbox))
      return { threads: [], nextCursor: null, inboxDeleted: true };
    throw readFailed(mailbox.id, error);
  }
  const threadIds = page.threads.map((thread) => thread.id);
  const [caution, unread, drafts] = await Promise.all([
    cautionThreads(mailbox.id, threadIds),
    unreadThreads(userId, mailbox.id, threadIds),
    savedReplyDrafts(mailbox.id, { resendThreadId: { in: threadIds } }),
  ]);
  return {
    threads: page.threads.map((thread) => ({
      id: thread.id,
      subject: thread.subject ?? "",
      from: thread.from ?? "",
      to: thread.to,
      receivedAt: thread.received_at,
      emailCount: thread.email_count,
      caution: caution.has(thread.id),
      unread: unread.has(thread.id),
      ...(page.states.get(thread.id) ?? OPEN_THREAD),
      folder: keptFolder(thread.folder),
      draft: drafts.find(({ threadId }) => threadId === thread.id) ?? null,
    })),
    nextCursor: page.nextCursor,
  };
}

/** Whether the Mailbox has the thread: by Core's rows, else, for mail from before it was connected, in Resend. */
export async function mailboxHasThread(
  mailbox: ReadableInbox,
  threadId: string,
): Promise<boolean> {
  const row = await prisma.mailboxEmail.findFirst({
    where: { mailboxId: mailbox.id, resendThreadId: threadId },
    select: { id: true },
  });
  if (row) return true;
  const page = await coldReadOrNull(mailbox.id, () =>
    listInboxThreadMessages(
      { inboxId: mailbox.resendInboxId, threadId, limit: 1 },
      CLICK,
    ),
  );
  return Boolean(page?.data.length);
}

export interface MailboxThreadEmail {
  id: string;
  direction: "inbound" | "outbound";
  from: string;
  /** Shown when it differs from `from`. */
  replyTo: string[];
  to: string[];
  cc: string[];
  /** Only on emails sent from the Mailbox. */
  bcc: string[];
  subject: string;
  /** Plain text; an HTML-only email is converted to text, loading nothing. */
  text: string;
  receivedAt: string;
  guard: string | null;
  /** Who sent a reply from the app; null for any other email. */
  sentByName: string | null;
  /** Why an email sent from the Mailbox failed; null when no failure is known. */
  deliveryProblem: MailboxDeliveryProblem | null;
  /** Which of its recipients it did not reach; empty when Core cannot tell. */
  failedRecipients: { address: string; problem: MailboxDeliveryProblem }[];
  /** Every recipient's mail server accepted it, and no failure is known. */
  delivered: boolean;
  /**
   * That person, when the caller may write to them: someone else who is still
   * a member of the Mailbox's Organization, as the caller is.
   */
  sentByUserId: string | null;
  /** New to the caller, by the rule that makes its thread unread. */
  unread: boolean;
  /** It has a formatted version, read on its own by `readMailboxEmailHtml`. */
  hasHtml: boolean;
  attachments: MailboxAttachment[];
  /** Names of the files that cannot be downloaded. */
  attachmentsLeftOut: string[];
  /** Every file a forward sends; one that is not allowed stops it. */
  forwardFiles: { filename: string; allowed: boolean }[];
  /** Some field was too long and is cut. */
  truncated: boolean;
}

/** A reply or forward sent from the app that Resend does not list in the thread. */
export interface UnlistedMailboxReply {
  id: string;
  sentByName: string;
  sentAt: string;
  /** False: whether it went out is not known. */
  confirmed: boolean;
  forward: boolean;
}

export interface MailboxThreadEmailPage extends MailboxThreadState {
  emails: MailboxThreadEmail[];
  /** On the last page only. */
  unlisted: UnlistedMailboxReply[];
  /** Pass it to read the newer emails after this page. */
  nextCursor: string | null;
  /**
   * On the last page only: the thread's newest unread email, to mark it read
   * through, but no later than the newest email shown. The newest shown when only
   * an alert about the thread is unread. Null when nothing is unread.
   */
  unreadThrough: string | null;
  /**
   * On the last page only: the id of the newest received email shown, to mark
   * the thread done through. Null when it has none.
   */
  doneThrough: string | null;
  /** Not on a done thread, outside the inbox, or without received mail since their access began. */
  canMarkUnread: boolean;
  /** Written between this page's first email and the next page's; the first page has all earlier ones too, the last all later ones. */
  notes: MailboxThreadNote[];
  /** Saved replies to its emails, newest first. */
  drafts: SavedDraftInfo[];
}

interface ProviderEmailPage {
  emails: Omit<
    MailboxThreadEmail,
    | "guard"
    | "sentByName"
    | "deliveryProblem"
    | "failedRecipients"
    | "delivered"
    | "sentByUserId"
    | "unread"
  >[];
  nextCursor: string | null;
  /** When the next page's first email came. Missing on the last page. */
  nextStartsAt?: string;
}

/** How long a sent reply is looked for in Resend's list, and how often. */
const RECENT_REPLY_MS = 60 * 60_000;
const RECENT_REPLY_READ_MS = 10_000;
/** A younger pending reply may simply be on its way. */
const REPLY_IN_FLIGHT_MS = 15_000;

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
    // An older answer, or an incoming email, may name none.
    bcc: addresses(email.bcc ?? []),
    subject: cut(email.subject ?? "", EMAIL_HEADER_CHARS),
    // The HTML is cut first: its conversion slows with the square of its length.
    text: email.text?.trim()
      ? cut(email.text, EMAIL_TEXT_CHARS)
      : htmlToText(cut(email.html ?? "", EMAIL_TEXT_CHARS)),
    receivedAt: email.received_at,
    hasHtml: Boolean(email.html?.trim()),
    attachments,
    attachmentsLeftOut: leftOut,
    forwardFiles: mailboxForwardFiles(email),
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
  readFolder = currentThreadFolder,
): Promise<MailboxThreadEmailPage | null> {
  const load = async (
    patience: Patience,
  ): Promise<ProviderEmailPage | null> => {
    const result = await listInboxThreadMessages(
      {
        inboxId: mailbox.resendInboxId,
        threadId,
        // One more than a page shows, to know where the next one starts.
        limit: THREAD_EMAIL_PAGE + 1,
        ...(cursor ? { after: cursor } : {}),
      },
      patience,
    );
    const emails: ProviderEmailPage["emails"] = [];
    let bytes = 0;
    for (const message of result.data.slice(0, THREAD_EMAIL_PAGE)) {
      const email = boundedEmail(message);
      bytes += Buffer.byteLength(JSON.stringify(email));
      if (emails.length > 0 && bytes > THREAD_PAGE_BYTES) break;
      emails.push(email);
    }
    const last = emails.at(-1);
    if (!last) return null;
    const more = result.has_more || emails.length < result.data.length;
    return {
      emails,
      nextCursor: more ? last.id : null,
      nextStartsAt: result.data[emails.length]?.received_at,
    };
  };
  const [replies, reading] = await Promise.all([
    threadReplies(
      prisma,
      { mailboxId: mailbox.id, resendThreadId: threadId },
      new Date(Date.now() - RECENT_REPLY_MS),
    ),
    threadReadUntil(userId, mailbox.id, threadId),
  ]);
  let page: ProviderEmailPage | null;
  try {
    page = cursor
      ? await coldRead(mailbox.id, () => load(CLICK))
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
                Date.now() - reply.sentAt.getTime() < RECENT_REPLY_MS &&
                !value.emails.some(({ id }) => id === reply.emailId),
            ),
          load,
        });
  } catch (error) {
    if (isGone(error)) return null;
    throw error;
  }
  if (!page) return null;
  const pageStart = cursor ? Date.parse(page.emails[0]?.receivedAt ?? "") : 0;
  const [rows, unread, alerted, states, drafts, notes, current] =
    await Promise.all([
      prisma.mailboxEmail.findMany({
        where: {
          mailboxId: mailbox.id,
          resendEmailId: { in: page.emails.map((email) => email.id) },
        },
        select: {
          resendEmailId: true,
          direction: true,
          guard: true,
          deliveryProblem: true,
          deliveredAt: true,
          recipients: {
            select: { recipient: true, problem: true, deliveredAt: true },
          },
          receivedAt: true,
          sentBy: {
            select: {
              id: true,
              name: true,
              members: {
                where: {
                  organization: {
                    workspace: { mailboxes: { some: { id: mailbox.id } } },
                  },
                },
                select: { id: true },
                take: 1,
              },
            },
          },
        },
      }),
      // Only the last page marks the thread read: its reader is at the end.
      page.nextCursor === null
        ? unreadThreads(userId, mailbox.id, [threadId])
        : null,
      page.nextCursor === null &&
        hasUnreadMailboxNotification(
          { mailboxId: mailbox.id, threadId },
          userId,
        ),
      mailboxThreadStates(mailbox.id, [threadId]),
      savedReplyDrafts(mailbox.id, { resendThreadId: { in: [threadId] } }),
      // Read beside the cached page, so no note is ever in Redis.
      listMailboxThreadNotes({ mailboxId: mailbox.id, threadId }, userId, {
        from: new Date(pageStart),
        before: page.nextStartsAt ? new Date(page.nextStartsAt) : undefined,
      }),
      readFolder(mailbox.resendInboxId, threadId),
    ]);
  const state = states.get(threadId) ?? OPEN_THREAD;
  // The list shows Resend's folder, so the thread must not say another one.
  const folder = current ? keptFolder(current) : state.folder;
  const newestUnread = unread?.get(threadId);
  const recorded = new Map(rows.map((row) => [row.resendEmailId, row]));
  // As in `unreadEmails`: recorded, inbound and past the loop guards.
  const isUnread = (emailId: string) => {
    const row = recorded.get(emailId);
    return (
      row?.direction === "inbound" &&
      row.guard === null &&
      state.folder === null &&
      reading !== null &&
      row.receivedAt > reading.readUntil
    );
  };
  const senderName = (emailId: string) => {
    const sender = recorded.get(emailId)?.sentBy;
    return sender ? shownName(sender.name) : null;
  };
  const messageable = (emailId: string) => {
    const sender = recorded.get(emailId)?.sentBy;
    return sender && sender.id !== userId && sender.members.length > 0
      ? sender.id
      : null;
  };
  const shown = page.emails.map(({ id, direction, receivedAt }) => ({
    id,
    direction,
    at: recorded.get(id)?.receivedAt ?? new Date(receivedAt),
  }));
  const newestShown = Math.max(...shown.map(({ at }) => at.getTime()));
  const received: { id: string; at: Date }[] = shown.filter(
    ({ direction }) => direction === "inbound",
  );
  // Fifty of our own emails can fill the last page: its newest received one is
  // on an earlier page, and Core's rows know when it came.
  if (page.nextCursor === null && cursor && received.length === 0) {
    const earlier = await prisma.mailboxEmail.findFirst({
      where: {
        mailboxId: mailbox.id,
        resendThreadId: threadId,
        direction: "inbound",
        receivedAt: { lte: new Date(newestShown) },
      },
      orderBy: { receivedAt: "desc" },
      select: { resendEmailId: true, receivedAt: true },
    });
    if (earlier)
      received.push({ id: earlier.resendEmailId, at: earlier.receivedAt });
  }
  const missing = replies.filter(
    ({ emailId }) => emailId === null || !recorded.has(emailId),
  );
  return {
    emails: page.emails
      .map((email) => ({
        ...email,
        guard: recorded.get(email.id)?.guard ?? null,
        sentByName: senderName(email.id),
        ...mailboxEmailDelivery(mailbox.id, email, recorded.get(email.id)),
        sentByUserId: messageable(email.id),
        unread: isUnread(email.id),
      }))
      .toSorted(
        (a, b) =>
          a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id),
      ),
    unlisted:
      page.nextCursor === null
        ? missing.flatMap((reply) => {
            const confirmed = reply.emailId !== null;
            const at = reply.sentAt.getTime();
            if (
              reply.sentByName === null ||
              at < pageStart ||
              (!confirmed && Date.now() - at < REPLY_IN_FLIGHT_MS)
            )
              return [];
            return [
              {
                id: reply.id,
                sentByName: shownName(reply.sentByName),
                sentAt: reply.sentAt.toISOString(),
                confirmed,
                forward: reply.forward,
              },
            ];
          })
        : [],
    nextCursor: page.nextCursor,
    unreadThrough: newestUnread
      ? new Date(Math.min(newestUnread.getTime(), newestShown)).toISOString()
      : alerted
        ? new Date(newestShown).toISOString()
        : null,
    doneThrough:
      page.nextCursor === null
        ? (received.toSorted((a, b) => b.at.getTime() - a.at.getTime())[0]
            ?.id ?? null)
        : null,
    canMarkUnread: folder === null && (reading?.canMarkUnread ?? false),
    notes,
    drafts,
    ...state,
    folder,
  };
}

/** Whether the thread holds received mail: by Core's rows, else, for mail from before the Mailbox was connected, by its first page. */
export async function threadHoldsReceivedMail(
  mailbox: ReadableInbox,
  userId: string,
  threadId: string,
): Promise<boolean> {
  if ((await receivedThreads(mailbox.id, [threadId])).size > 0) return true;
  const page = await readMailboxThread(
    mailbox,
    userId,
    threadId,
    undefined,
    // The folder does not matter here, so it takes no call.
    async () => null,
  );
  return Boolean(page?.emails.some(({ direction }) => direction === "inbound"));
}

/** Resend's largest page of drafts. */
const DRAFT_PAGE = 100;
/** Longer than any create, save or send of ours takes. */
const DRAFT_SETTLED_MS = 5 * 60_000;

interface ProviderDraft {
  id: string;
  to: string[];
  subject: string;
  snippet: string;
}

export interface MailboxDraftList {
  drafts: (SavedDraftInfo &
    Omit<ProviderDraft, "id"> & {
      threadId: string | null;
    })[];
  hasMore: boolean;
  inboxDeleted?: true;
}

/**
 * Resend's newest drafts, and a row for each one Core did not know: written in
 * Resend, and found here whether or not its webhook reports drafts.
 */
async function readProviderDrafts(
  mailbox: ReadableInbox,
  patience: Patience,
): Promise<{ drafts: ProviderDraft[]; hasMore: boolean }> {
  // Before Resend answers: one sent or discarded meanwhile is not new.
  const known = new Set(
    (
      await prisma.mailboxSavedDraft.findMany({
        where: { mailboxId: mailbox.id },
        select: { resendDraftId: true },
      })
    ).map(({ resendDraftId }) => resendDraftId),
  );
  // shortcut: only the newest 100 drafts, add Resend's cursor when a Mailbox has more.
  const page = await listInboxDrafts(
    { inboxId: mailbox.resendInboxId, limit: DRAFT_PAGE },
    patience,
  );
  const found = page.data.filter(
    (draft) =>
      !known.has(draft.id) &&
      // A newer one may be ours, on its way out or into its row.
      Date.now() - Date.parse(draft.updated_at) > DRAFT_SETTLED_MS &&
      // A first save of ours that nobody confirmed left it empty.
      !(
        draft.subject === EMPTY_MAILBOX_DRAFT.subject &&
        !draft.to?.length &&
        !draft.snippet &&
        draft.attachments.length === 0
      ),
  );
  if (found.length > 0)
    try {
      const sending = await draftsBeingSent(
        prisma,
        mailbox.id,
        found.map(({ id }) => id),
      );
      await adoptResendDrafts(
        { id: mailbox.id, resendInboxId: mailbox.resendInboxId },
        found.filter(({ id }) => !sending.has(id)),
      );
    } catch (error) {
      // The others still show; the next refresh tries again.
      warnRead(mailbox.id, error);
    }
  return {
    drafts: page.data.map(({ id, to, subject, snippet }) => ({
      id,
      to: to ?? [],
      subject: subject ?? "",
      snippet: snippet ?? "",
    })),
    hasMore: page.has_more,
  };
}

/** The unsent drafts of a Mailbox, last changed first. Only for those who may reply. */
export async function listMailboxDrafts(
  mailbox: ReadableInbox,
): Promise<MailboxDraftList> {
  let page: Awaited<ReturnType<typeof readProviderDrafts>> | null;
  try {
    page = await cachedRead({
      key: draftListCacheKey(mailbox.id),
      freshMs: MAILBOX_DRAFT_LIST_FRESH_MS,
      mailboxId: mailbox.id,
      load: (patience) => readProviderDrafts(mailbox, patience),
    });
  } catch (error) {
    if (!isGone(error)) throw error;
    if (await isInboxDeleted(mailbox))
      return { drafts: [], hasMore: false, inboxDeleted: true };
    throw readFailed(mailbox.id, error);
  }
  const { drafts = [], hasMore = false } = page ?? {};
  // Never cached: one sent or discarded here has no row, so it is gone at once.
  const rows = await savedDraftsByResendId(
    mailbox.id,
    drafts.map(({ id }) => id),
  );
  return {
    drafts: drafts.flatMap(({ id, ...draft }) => {
      const row = rows.get(id);
      return row
        ? [{ ...draft, ...savedDraftInfo(row), threadId: row.resendThreadId }]
        : [];
    }),
    hasMore,
  };
}

/** {@link coldRead}, or null when Resend does not know it. */
export async function coldReadOrNull<T>(
  ...args: Parameters<typeof coldRead<T>>
): Promise<T | null> {
  try {
    return await coldRead(...args);
  } catch (error) {
    if (isGone(error)) return null;
    throw error;
  }
}

/** One email, asked for through the Mailbox's own inbox and thread, which proves it is there (spec T2). */
export function readInboxEmail(
  mailbox: { id: string; resendInboxId: string },
  threadId: string,
  emailId: string,
) {
  return coldReadOrNull(mailbox.id, () =>
    getInboxThreadMessage(
      { inboxId: mailbox.resendInboxId, threadId, emailId },
      CLICK,
    ),
  );
}

/**
 * When the thread received that email, or null when it did not: ours, another
 * thread's or invented. By Core's rows, else Resend's time, for mail from
 * before the Mailbox was connected.
 */
export async function receivedEmailTime(
  mailbox: ReadableInbox,
  threadId: string,
  emailId: string,
): Promise<Date | null> {
  const row = await prisma.mailboxEmail.findUnique({
    where: {
      mailboxId_resendEmailId: {
        mailboxId: mailbox.id,
        resendEmailId: emailId,
      },
    },
    select: { resendThreadId: true, direction: true, receivedAt: true },
  });
  if (row)
    return row.resendThreadId === threadId && row.direction === "inbound"
      ? row.receivedAt
      : null;
  const email = await readInboxEmail(mailbox, threadId, emailId);
  return email?.direction === "inbound" ? new Date(email.received_at) : null;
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
  const response = await coldReadOrNull(mailbox.id, () =>
    streamReceivedEmailAttachment(
      {
        emailId,
        attachmentId,
        maxBytes: CUSO_EMAIL_ATTACHMENT_MAX_BYTES,
        signal,
      },
      CLICK,
    ),
  );
  return response && { file, body: response.body };
}
