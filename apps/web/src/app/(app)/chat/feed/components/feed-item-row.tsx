"use client";

import type {
  ChatFeedItem,
  ChatRoomCoworkerParticipant,
} from "@sokosumi/core-client";
import { Check } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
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
  const t = useTranslations("App.Channels.Signals");
  const router = useRouter();
  const [replying, setReplying] = useState(false);
  // The reply sent from this row. A link to a reply opens its Thread, so the
  // Thread bar goes there.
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
        showThreadButton={sentReplyId != null}
        onOpenThread={() => {
          if (sentReplyId) {
            router.push(chatRoomMessageHref(item.room.id, sentReplyId));
          }
        }}
        showQuoteButton={false}
      />
      <div className="flex items-center gap-1">
        {replying ? null : (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setReplying(true)}
          >
            {t("Briefing.reply")}
          </Button>
        )}
        {canMarkFeedMessageDone(message, currentUserId) ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => onDone(message)}
          >
            <Check aria-hidden />
            {t("done")}
          </Button>
        ) : null}
      </div>
      {replying ? (
        <FeedReplyComposer
          item={item}
          scope={scope}
          currentUserId={currentUserId}
          onSent={(reply) => {
            setSentReplyId(reply.id);
            setReplying(false);
          }}
        />
      ) : null}
    </li>
  );
}
