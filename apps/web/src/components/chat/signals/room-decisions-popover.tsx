"use client";

import type { ChatRoom, ChatRoomMessage } from "@sokosumi/core-client";
import { buildChatMessagePreview } from "@sokosumi/utils";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Gavel } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { listChatRoomDecisionsAction } from "@/app/chat/signal-actions";
import { chatMessageSenderName } from "@/components/chat/signals/signal-chips";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { POPOVER_ROW_CLASS } from "@/components/ui/popover-row-classes";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { chatQueryKeys } from "@/queries/chat";

interface RoomDecisionsPopoverProps {
  room: ChatRoom;
  onJumpToMessage: (message: ChatRoomMessage) => void;
  /**
   * Opened from elsewhere (the mobile header's menu): the log anchors on this
   * instead of its own button, and the caller owns `open`. Closing returns
   * focus to the anchor's button.
   */
  anchor?: {
    node: ReactNode;
    open: boolean;
    onOpenChange: (open: boolean) => void;
  };
}

/**
 * A channel's decision log: every message Jev read as a decision made,
 * newest first, with readers' corrections applied. Each entry jumps to its
 * message. The list mounts only while open, so a closed header costs nothing.
 */
export function RoomDecisionsPopover({
  room,
  onJumpToMessage,
  anchor,
}: RoomDecisionsPopoverProps) {
  const t = useTranslations("App.Channels.Signals");
  const [ownOpen, setOwnOpen] = useState(false);
  const open = anchor?.open ?? ownOpen;
  const setOpen = anchor?.onOpenChange ?? setOwnOpen;
  const anchorRef = useRef<HTMLDivElement>(null);
  // A trigger's restore skips a close by outside click; match it.
  const interactedOutsideRef = useRef(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {anchor ? (
        <PopoverAnchor ref={anchorRef} className="flex">
          {anchor.node}
        </PopoverAnchor>
      ) : (
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("Decisions.open")}
            title={t("Decisions.open")}
            data-testid="room-decisions-trigger"
            className="size-10 md:size-8"
          >
            <Gavel className="size-4" />
          </Button>
        </PopoverTrigger>
      )}
      <PopoverContent
        align="end"
        onInteractOutside={() => {
          interactedOutsideRef.current = true;
        }}
        onCloseAutoFocus={
          anchor
            ? (event) => {
                event.preventDefault();
                if (interactedOutsideRef.current) {
                  interactedOutsideRef.current = false;
                  return;
                }
                anchorRef.current?.querySelector("button")?.focus();
              }
            : undefined
        }
        className="max-h-[min(32rem,70dvh)] w-96 max-w-[calc(100vw-2rem)] overflow-y-auto p-2"
        data-testid="room-decisions-panel"
      >
        <h2 className="px-2 pt-1 pb-2 text-sm font-semibold">
          {t("Decisions.title")}
        </h2>
        <DecisionsList
          room={room}
          onJump={(message) => {
            setOpen(false);
            onJumpToMessage(message);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

function DecisionsList({
  room,
  onJump,
}: {
  room: ChatRoom;
  onJump: (message: ChatRoomMessage) => void;
}) {
  const t = useTranslations("App.Channels.Signals");
  const format = useFormatter();
  const names = useMemo(
    () => new Map(room.userMembers.map((member) => [member.id, member.name])),
    [room.userMembers],
  );
  const query = useInfiniteQuery({
    queryKey: chatQueryKeys.roomDecisions(room.id),
    queryFn: async ({ pageParam }) => {
      const result = await listChatRoomDecisionsAction(room.id, pageParam);
      if (!result.ok) throw new Error(result.error.message ?? "");
      return result.value;
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const decisions = query.data?.pages.flatMap((page) => page.messages) ?? [];

  return (
    <>
      {query.isPending ? (
        <div className="flex flex-col gap-2 px-2 pb-2" aria-busy>
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : query.isError && decisions.length === 0 ? (
        <div className="flex flex-col items-start gap-2 px-2 pb-2">
          <p className="text-muted-foreground text-sm">{t("error")}</p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {t("retry")}
          </Button>
        </div>
      ) : decisions.length === 0 ? (
        <p className="text-muted-foreground px-2 pb-2 text-sm text-pretty">
          {t("Decisions.empty")}
        </p>
      ) : (
        <ul className="flex flex-col">
          {decisions.map((message) => (
            <li key={message.id}>
              <button
                type="button"
                className={cn(
                  POPOVER_ROW_CLASS,
                  "flex w-full flex-col gap-0.5 px-2 py-1.5 text-start",
                )}
                onClick={() => onJump(message)}
              >
                <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
                  <span className="truncate">
                    {chatMessageSenderName(message)}
                  </span>
                  <span aria-hidden>·</span>
                  <time dateTime={message.createdAt.toISOString()}>
                    {format.dateTime(message.createdAt, {
                      day: "numeric",
                      month: "short",
                    })}
                  </time>
                </span>
                <span className="line-clamp-3 text-sm text-pretty">
                  {buildChatMessagePreview(message.content, names)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {query.isFetchNextPageError ? (
        <div className="mt-1 flex items-center justify-between gap-2 px-2 py-1">
          <p className="text-muted-foreground text-xs">{t("error")}</p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            loading={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {t("retry")}
          </Button>
        </div>
      ) : query.hasNextPage ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="mt-1 w-full"
          loading={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {t("Decisions.loadOlder")}
        </Button>
      ) : null}
      {/* How to fix a wrong one, so only under a list that has one. */}
      {decisions.length > 0 ? (
        <p className="text-muted-foreground px-2 pt-2 text-xs text-pretty">
          {t("Decisions.note")}
        </p>
      ) : null}
    </>
  );
}
