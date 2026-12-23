"use client";

import { useRefreshMailboxUnread } from "@/app/components/sidebar/components/mailbox-unread.client";
import { useMarkMailboxThreadRead } from "@/hooks/effects/use-mark-mailbox-thread-read";

/** Rendered only while the thread has unread mail; showing it reads it. */
export function MarkThreadRead(props: {
  mailboxId: string;
  threadId: string;
  through: string;
}) {
  const refresh = useRefreshMailboxUnread();
  useMarkMailboxThreadRead({ ...props, onRead: refresh });
  return null;
}
