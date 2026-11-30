"use client";

import type { ChatFeedItem } from "@sokosumi/core-client";
import {
  AtSign,
  Bot,
  CircleHelp,
  type LucideIcon,
  UserRound,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import type { ChatQueryScopeInput } from "@/queries/chat";

import { FeedBeforeLine } from "./feed-before-line";
import { FeedMessageBody } from "./feed-message-body";
import { FeedSourceLine } from "./feed-source-line";
import type { FeedItemGroup } from "./group-feed-items";

/** One icon per reason, so a phone can show the reason without its words. */
const REASON_ICONS: Record<ChatFeedItem["reason"], LucideIcon> = {
  mention: AtSign,
  asked: CircleHelp,
  answer: Bot,
  direct: UserRound,
};

/**
 * One Feed message, or one Thread's replies, as a card: where it was said and why it needs the
 * reader, the message to read before it, the message as its room draws it,
 * and what the reader can do about it here: reply in its Thread, or mark it
 * done.
 * Replies in one Thread share a card: one header and one Thread start, then
 * each reply, oldest first, with its own actions.
 */
export function FeedItemRow({
  group,
  currentUserId,
  scope,
  onDone,
}: {
  group: FeedItemGroup;
  currentUserId: string;
  scope: ChatQueryScopeInput;
  onDone: (message: ChatFeedItem["message"]) => void;
}) {
  const t = useTranslations("App.Channels");
  const first = group.items[0];
  const newest = group.items.at(-1);
  if (!first || !newest) return null;
  const ReasonIcon = group.reason ? REASON_ICONS[group.reason] : null;

  return (
    <li className={cn(HOLDER_ITEM_CLASS, "flex flex-col")}>
      <div className="border-border flex items-center gap-2 border-b px-3 py-2">
        <FeedSourceLine item={newest} currentUserId={currentUserId} />
        {/* A Core older than this Web sends no reason while a deploy rolls. */}
        {ReasonIcon ? (
          <Badge
            variant="outline"
            className="text-muted-foreground ml-auto"
            data-testid="feed-reason"
          >
            <ReasonIcon aria-hidden />
            {/* A phone shows the icon only, so the room name keeps its room;
                screen readers always read the words. */}
            <span className="sr-only sm:not-sr-only">
              {t(`Feed.Reason.${group.reason}`)}
            </span>
          </Badge>
        ) : null}
      </div>
      <div className="flex flex-col gap-1 p-2">
        {first.before ? (
          // Like the composer: on a phone the line takes the avatar rail too.
          <div className="md:pl-11.5">
            <FeedBeforeLine
              before={first.before}
              inThread={first.message.parentMessageId != null}
            />
          </div>
        ) : null}
        <div className="divide-border flex flex-col divide-y">
          {group.items.map((item) => (
            <div
              key={item.message.id}
              // The lines reach the card's edges, as the message's hover does.
              className="-mx-2 px-2 py-1 first:pt-0 last:pb-0"
            >
              <FeedMessageBody
                item={item}
                currentUserId={currentUserId}
                scope={scope}
                onDone={onDone}
              />
            </div>
          ))}
        </div>
      </div>
    </li>
  );
}
