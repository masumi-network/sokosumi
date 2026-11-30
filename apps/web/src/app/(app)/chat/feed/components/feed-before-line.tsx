"use client";

import type { ChatRoomMessage } from "@sokosumi/core-client";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { pendingQuoteFromMessage } from "@/app/chat/components/room-helpers";
import { chatRoomMessageHref } from "@/lib/utils/notification-href";

/**
 * One dimmed line with the message to read before a Feed message: its
 * Thread start for a Thread reply, else the room's message before it.
 * A message with only files names its first file; one with only a quote
 * shows the quote.
 * Opens that message in its room, so the reader gets the full context in
 * one tap.
 */
export function FeedBeforeLine({
  before,
  inThread,
}: {
  before: ChatRoomMessage;
  inThread: boolean;
}) {
  const t = useTranslations("App.Channels.Feed");
  const { authorName, snippet, attachments } = pendingQuoteFromMessage(before);

  return (
    <Link
      href={chatRoomMessageHref(before.roomId, before.id)}
      className="text-muted-foreground bg-card-background hover:bg-card-background-hover flex min-w-0 items-baseline gap-1.5 rounded-md px-2 py-1 text-sm transition-colors outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      data-testid="feed-before-line"
    >
      <span className="shrink-0">
        {inThread ? t("threadStart") : t("before")}
        <span className="sr-only">:</span>
      </span>
      {/* The name keeps its width up to a cap, so a short name stays whole
          and a long one never pushes the text out of the card. */}
      <span className="text-foreground max-w-2/5 shrink-0 truncate font-medium">
        {authorName}
      </span>
      <span className="truncate">
        {snippet ||
          attachments[0]?.fileName ||
          before.quote?.snippet ||
          before.quote?.attachments?.[0]?.fileName}
      </span>
    </Link>
  );
}
