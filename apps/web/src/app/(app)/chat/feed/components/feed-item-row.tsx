"use client";

import type {
  ChatFeedItem,
  ChatRoomCoworkerParticipant,
} from "@sokosumi/core-client";
import { Check } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { ChatMessageRow } from "@/app/chat/components/room-message-row";
import { Button } from "@/components/ui/button";
import { chatRoomMessageHref } from "@/lib/utils/notification-href";
import type { ChatQueryScopeInput } from "@/queries/chat";

import { FeedReplyComposer } from "./feed-reply-composer";
import { FeedSourceLine } from "./feed-source-line";
import { canMarkFeedMessageDone } from "./use-feed-item-actions";

/** The Feed reads no room roster; mentions of coworkers show as written. */
const NO_COWORKERS = new Map<string, ChatRoomCoworkerParticipant>();

/**
 * One Feed message: where it was said, the message as its room draws it,
 * and what the reader can do about it here: reply in its Thread, or mark it
 * done.
 */
export function FeedItemRow({
  item,
  currentUserId,
  scope,
  onDone,
}: {
  item: ChatFeedItem;
  currentUserId: string;
  scope: ChatQueryScopeInput;
  onDone: (message: ChatFeedItem["message"]) => void;
}) {
  const t = useTranslations("App.Channels");
  const replyButton = useRef<HTMLButtonElement>(null);
  const [replying, setReplying] = useState(false);
  // The reply sent from this row. A link to a reply opens its Thread.
  const [sentReplyId, setSentReplyId] = useState<string | null>(null);
  const message = item.message;

  return (
    <li className="flex flex-col gap-1">
      <FeedSourceLine item={item} currentUserId={currentUserId} />
      <ChatMessageRow
        message={message}
        coworkersById={NO_COWORKERS}
        coworkersBySlug={NO_COWORKERS}
        currentUserId={currentUserId}
        showThreadButton={false}
        showQuoteButton={false}
      />
      <div className="flex flex-wrap items-center gap-1">
        <Button
          ref={replyButton}
          type="button"
          size="sm"
          variant="ghost"
          aria-expanded={replying}
          onClick={() => setReplying((open) => !open)}
        >
          {t("Signals.Briefing.reply")}
        </Button>
        {canMarkFeedMessageDone(message, currentUserId) ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              // Done goes away once pressed; the reader stays on this row.
              replyButton.current?.focus();
              onDone(message);
            }}
          >
            <Check aria-hidden />
            {t("Signals.done")}
          </Button>
        ) : null}
        <span role="status" className="text-muted-foreground px-2 text-sm">
          {sentReplyId ? (
            <>
              {t("Feed.replySent")}{" "}
              <Link
                href={chatRoomMessageHref(item.room.id, sentReplyId)}
                className="text-foreground underline underline-offset-2"
              >
                {t("Thread.open")}
              </Link>
            </>
          ) : null}
        </span>
      </div>
      {replying ? (
        <FeedReplyComposer
          item={item}
          scope={scope}
          currentUserId={currentUserId}
          onSent={(reply) => setSentReplyId(reply.id)}
        />
      ) : null}
    </li>
  );
}
