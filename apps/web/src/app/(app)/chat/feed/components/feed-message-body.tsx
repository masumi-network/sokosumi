"use client";

import type {
  ChatFeedItem,
  ChatRoomCoworkerParticipant,
} from "@sokosumi/core-client";
import { buildChatMessagePreview } from "@sokosumi/utils";
import { Check } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { messageSender } from "@/app/chat/components/room-helpers";
import { ChatMessageRow } from "@/app/chat/components/room-message-row";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { chatRoomMessageHref } from "@/lib/utils/notification-href";
import type { ChatQueryScopeInput } from "@/queries/chat";

import { FeedReplyComposer } from "./feed-reply-composer";
import { canMarkFeedMessageDone } from "./use-feed-item-actions";

/** The Feed reads no room roster; mentions of coworkers show as written. */
const NO_COWORKERS = new Map<string, ChatRoomCoworkerParticipant>();

/**
 * Lines the row's actions up with the message text: the avatar rail (w-8)
 * plus its gap-3.5. The reply composer takes the same inset from md up.
 */
const MESSAGE_TEXT_INSET_CLASS = "pl-11.5";

/**
 * The sender and the start of the text: what Reply and Done act on. The
 * shared preview cuts a long message and prints a mention by its slug; a
 * message with only a quote shows the start of the quote, and a quote of
 * only a file shows the file's name.
 */
function actionSummary(message: ChatFeedItem["message"]): string {
  const sender = messageSender(message).name;
  const text =
    buildChatMessagePreview(message.content) ||
    buildChatMessagePreview(message.quote?.snippet ?? "") ||
    message.quote?.attachments?.[0]?.fileName;
  return text ? `${sender}: ${text}` : sender;
}

/**
 * One Feed message as its room draws it, and what the reader can do about it
 * here: reply in its Thread, or mark it done.
 */
export function FeedMessageBody({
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
  const composerBox = useRef<HTMLDivElement>(null);
  const [replying, setReplying] = useState(false);
  // Once opened, the composer stays mounted while closed: a send still in
  // flight can then hand a failed draft back, and the next draft stays.
  const [composerOpened, setComposerOpened] = useState(false);
  // Reply asks for focus; the room read can finish after the reader moved on,
  // so leaving the row takes the ask back.
  const [focusAsked, setFocusAsked] = useState(false);
  // The reply sent from this row. A link to a reply opens its Thread.
  const [sentReplyId, setSentReplyId] = useState<string | null>(null);
  // A send closes the composer only if the reader left it open since: a
  // close and reopen while it saves starts a new reply that must stay open.
  const closeOnSent = useRef(false);
  // A Done pressed here is said out loud; the signal bar shows it on screen.
  const [doneHere, setDoneHere] = useState(false);
  const message = item.message;
  const summaryId = `feed-action-summary-${message.id}`;

  return (
    <div
      className="flex flex-col gap-1"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setFocusAsked(false);
        }
      }}
    >
      <ChatMessageRow
        message={message}
        coworkersById={NO_COWORKERS}
        coworkersBySlug={NO_COWORKERS}
        currentUserId={currentUserId}
        showThreadButton={false}
        showQuoteButton={false}
      />
      <div
        className={cn(
          "flex flex-wrap items-center gap-1",
          MESSAGE_TEXT_INSET_CLASS,
        )}
      >
        <Button
          ref={replyButton}
          type="button"
          size="sm"
          variant="ghost"
          aria-expanded={replying}
          // A card can hold several replies; each action's description says
          // which message it acts on. A short summary, not the whole message,
          // so a long answer is not read again on each action.
          aria-describedby={summaryId}
          onClick={() => {
            // Safari does not focus a clicked button; closing would drop
            // focus from the hidden editor to the page.
            replyButton.current?.focus();
            closeOnSent.current = false;
            // A new reply starts without the last one's confirmation.
            if (!replying) setSentReplyId(null);
            setComposerOpened(true);
            setFocusAsked(true);
            setReplying(!replying);
          }}
        >
          {t("Signals.Briefing.reply")}
        </Button>
        {canMarkFeedMessageDone(message, currentUserId) ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-describedby={summaryId}
            onClick={() => {
              // Done goes away once pressed; the reader stays on this row.
              replyButton.current?.focus();
              setDoneHere(true);
              onDone(message);
            }}
          >
            <Check aria-hidden />
            {t("Signals.done")}
          </Button>
        ) : null}
        {/* Hidden, so it is read only as the actions' description. */}
        <span id={summaryId} hidden>
          {actionSummary(message)}
        </span>
        {/* Apart from the reply's confirmation: a status region is read whole. */}
        <span role="status" className="sr-only">
          {doneHere && message.signal?.loopClosedAt != null
            ? t("Signals.loopClosed")
            : null}
        </span>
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
      {composerOpened ? (
        <div
          ref={composerBox}
          hidden={!replying}
          // A phone row is too narrow to give up the avatar rail to the editor.
          className="md:pl-11.5"
        >
          <FeedReplyComposer
            item={item}
            scope={scope}
            currentUserId={currentUserId}
            focusOnMount={replying && focusAsked}
            onSendStart={() => {
              closeOnSent.current = true;
            }}
            onSent={(reply) => {
              setSentReplyId(reply.id);
              if (!closeOnSent.current) return;
              closeOnSent.current = false;
              // The sent reply closes the composer; focus leaves the hidden
              // editor for Reply, unless the reader already moved on.
              if (composerBox.current?.contains(document.activeElement)) {
                replyButton.current?.focus();
              }
              setReplying(false);
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
