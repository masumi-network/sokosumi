"use client";

import type { ChatFeed } from "@sokosumi/core-client";
import { Inbox, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  ChatEmptyState,
  ChatUnreadViewHeader,
} from "@/app/chat/components/chat-unread-view-header";
import { ThreadListLoadMore } from "@/components/chat/thread-list-load-more";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";

import { FeedItemRow } from "./feed-item-row";
import { groupFeedPages } from "./group-feed-items";
import { useChatFeed } from "./use-chat-feed";
import { useFeedDone } from "./use-feed-item-actions";

interface FeedViewProps {
  /** Core's first page at request time, or null when that read failed. */
  initialPage: ChatFeed | null;
  currentUserId: string;
  organizationId: string | null;
}

/** The Feed page: messages that need the reader, newest first. */
export function FeedView({
  initialPage,
  currentUserId,
  organizationId,
}: FeedViewProps) {
  const t = useTranslations("App.Channels.Feed");
  const query = useChatFeed({ initialPage, currentUserId, organizationId });
  const scope = { userId: currentUserId, workspaceId: organizationId };
  const { markDone, withDone } = useFeedDone();
  const items = (query.data?.pages ?? []).flatMap((page) => page.items);

  return (
    <div className="flex w-full flex-col gap-4 pb-4">
      <div className="flex flex-col gap-1">
        <ChatUnreadViewHeader title={t("title")} />
        <p className="text-muted-foreground text-sm">{t("description")}</p>
      </div>
      <div className={cn(HOLDER_CLASS, "flex flex-col gap-2")}>
        {query.isError && items.length === 0 ? (
          <div
            className={cn(
              HOLDER_ITEM_CLASS,
              "flex flex-col items-start gap-2 p-4",
            )}
          >
            <p className="text-muted-foreground text-sm">{t("loadError")}</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void query.refetch()}
            >
              {t("retry")}
            </Button>
          </div>
        ) : query.isPending ? (
          <div className={cn(HOLDER_ITEM_CLASS, "flex flex-col p-2")}>
            <Loader2
              className="text-muted-foreground size-5 animate-spin motion-reduce:animate-none"
              aria-label={t("listLabel")}
            />
          </div>
        ) : items.length === 0 ? (
          <div className={cn(HOLDER_ITEM_CLASS, "flex flex-col p-2")}>
            <ChatEmptyState
              icon={Inbox}
              title={t("empty")}
              description={t("emptyDescription")}
              testId="feed-empty"
            />
          </div>
        ) : (
          <>
            {/* Each item is its own card, so items read apart. The replies
                of one Thread on one page share a card; no card holds two
                Threads' replies. */}
            <ul
              aria-label={t("listLabel")}
              className="flex flex-col gap-2"
              data-testid="feed"
            >
              {groupFeedPages(
                (query.data?.pages ?? []).map((page) =>
                  page.items.map((item) => ({
                    ...item,
                    message: withDone(item.message),
                  })),
                ),
              ).map((group) => (
                <FeedItemRow
                  key={group.key}
                  group={group}
                  currentUserId={currentUserId}
                  scope={scope}
                  onDone={markDone}
                />
              ))}
            </ul>
            {query.hasNextPage ? (
              <ThreadListLoadMore
                boundaryKey={items.at(-1)?.message.id ?? ""}
                status={
                  query.isFetchingNextPage
                    ? "loading"
                    : query.isFetchNextPageError
                      ? "failed"
                      : "idle"
                }
                onLoad={() => void query.fetchNextPage()}
                labels={{
                  load: t("loadMore"),
                  error: t("loadError"),
                  retry: t("retry"),
                }}
              />
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
