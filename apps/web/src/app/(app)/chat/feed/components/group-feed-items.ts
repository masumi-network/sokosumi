import type { ChatFeedItem } from "@sokosumi/core-client";

/** The strongest reason first, as Core orders them. */
const REASON_ORDER: ChatFeedItem["reason"][] = [
  "mention",
  "asked",
  "answer",
  "direct",
];

export interface FeedItemGroup {
  key: string;
  /** Oldest first, so a Thread reads in the order it was written. */
  items: ChatFeedItem[];
  /** The strongest reason among the items; none while an older Core rolls. */
  reason: ChatFeedItem["reason"] | undefined;
}

/**
 * Puts the Feed's replies in one Thread into one group, where its newest
 * reply sits. Every other message is a group of its own.
 */
export function groupFeedItems(items: ChatFeedItem[]): FeedItemGroup[] {
  const groups: FeedItemGroup[] = [];
  const byKey = new Map<string, FeedItemGroup>();

  for (const item of items) {
    const threadId = item.message.parentMessageId;
    const key =
      threadId == null
        ? `${item.lane}:${item.message.id}`
        : `${item.lane}:${item.room.id}:thread:${threadId}`;
    const existing = byKey.get(key);
    if (existing) {
      // The Feed is newest first; an older reply goes before the rest.
      existing.items.unshift(item);
      existing.reason = strongerReason(existing.reason, item.reason);
      continue;
    }
    const group = { key, items: [item], reason: item.reason };
    groups.push(group);
    byKey.set(key, group);
  }

  return groups;
}

function strongerReason(
  a: ChatFeedItem["reason"] | undefined,
  b: ChatFeedItem["reason"] | undefined,
) {
  if (!a) return b;
  if (!b) return a;
  return REASON_ORDER.indexOf(b) < REASON_ORDER.indexOf(a) ? b : a;
}
