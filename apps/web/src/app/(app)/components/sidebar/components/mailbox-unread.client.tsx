"use client";

import type { MailboxList } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { createContext, type ReactNode, use } from "react";
import { RowCountMark } from "@/components/chat/mention-count-pill";
import { ROOM_COUNT_CAP } from "@/components/chat/room-count-label";
import {
  CoreApiRequestError,
  coreClient,
} from "@/lib/clients/core.browser.client";
import type { MailboxNavigation } from "@/lib/services/mailbox.service";
import { useScopedQuery } from "@/queries/scoped-queries";
import type { SidebarDestinationScope } from "./sidebar-destination-memory";

/** Mailboxes have no realtime: an open tab asks this often, a hidden one never. */
const POLL_MS = 60_000;
/** A tab return asks again at most once per 30 s (docs/agents/web-ui.md). */
const FRESH_MS = 30_000;

type UnreadCounts = Readonly<Record<string, number>>;

function unreadCounts(
  mailboxes: readonly Pick<
    MailboxList["mailboxes"][number],
    "id" | "unreadThreadCount"
  >[],
): UnreadCounts {
  return Object.fromEntries(
    // A Core deployed before this page sends no count.
    mailboxes.map(({ id, unreadThreadCount }) => [id, unreadThreadCount ?? 0]),
  );
}

async function readUnreadCounts(): Promise<UnreadCounts> {
  try {
    return unreadCounts((await coreClient.getMailboxes()).data.mailboxes);
  } catch (error) {
    // The reader lost their last Mailbox: nothing is unread any more.
    if (error instanceof CoreApiRequestError && error.status === 404) return {};
    throw error;
  }
}

const MailboxUnreadContext = createContext<{
  counts: UnreadCounts;
  /** The counts were asked for since the page loaded, so an absent Mailbox is one the reader lost. */
  polled: boolean;
  refresh: () => void;
} | null>(null);

/** Keeps the unread counts of the reader's Mailboxes current while the app is open. */
export function MailboxUnreadProvider({
  scope,
  mailboxes,
  children,
}: {
  scope: SidebarDestinationScope;
  mailboxes: MailboxNavigation;
  children: ReactNode;
}) {
  const initial = unreadCounts(mailboxes.openable);
  const { data, refetch, isFetchedAfterMount } = useScopedQuery({
    scope,
    queryKey: ["mailbox-unread"],
    queryFn: readUnreadCounts,
    initialData: initial,
    enabled: mailboxes.openable.length > 0,
    staleTime: FRESH_MS,
    refetchOnWindowFocus: true,
    refetchInterval: POLL_MS,
  });
  return (
    <MailboxUnreadContext
      value={{
        counts: data ?? initial,
        polled: isFetchedAfterMount,
        refresh: () => void refetch(),
      }}
    >
      {children}
    </MailboxUnreadContext>
  );
}

/** Asks for the counts again, after the reader read something. */
export function useRefreshMailboxUnread(): () => void {
  const context = use(MailboxUnreadContext);
  return context?.refresh ?? (() => {});
}

/** One Mailbox's current unread threads, as last polled. */
export function useMailboxUnreadThreads(mailboxId: string): number {
  return use(MailboxUnreadContext)?.counts[mailboxId] ?? 0;
}

/** The Mailboxes the reader can open, each with its current unread count. */
export function useMailboxesWithUnread(
  mailboxes: MailboxNavigation | undefined,
): MailboxNavigation | undefined {
  const context = use(MailboxUnreadContext);
  if (!mailboxes || !context) return mailboxes;
  return {
    ...mailboxes,
    openable: mailboxes.openable.map((mailbox) => ({
      ...mailbox,
      unreadThreadCount: context.counts[mailbox.id] ?? 0,
    })),
  };
}

/** The same count as the navigation's, on a page the server rendered with `count`. */
export function MailboxPageUnreadCount({
  mailboxId,
  count,
}: {
  mailboxId: string;
  count: number;
}) {
  const context = use(MailboxUnreadContext);
  return (
    <MailboxUnreadCount
      count={context?.counts[mailboxId] ?? (context?.polled ? 0 : count)}
    />
  );
}

/** A Mailbox's unread threads: the muted number a chat row draws, and the words for it. */
export function MailboxUnreadCount({ count }: { count: number }) {
  const t = useTranslations("App.Sidebar.Content.MenuItems");
  if (count <= 0) return null;
  return (
    <>
      <span className="sr-only">
        ,{" "}
        {count > ROOM_COUNT_CAP
          ? t("unreadMailThreadsCapped", { max: ROOM_COUNT_CAP })
          : t("unreadMailThreads", { count })}
      </span>
      <span aria-hidden className="ms-auto flex shrink-0 items-center">
        <RowCountMark mentionCount={0} count={count} />
      </span>
    </>
  );
}
