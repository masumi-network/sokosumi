"use client";

import { useRefreshMailboxUnread } from "@/app/components/sidebar/components/mailbox-unread.client";
import { useOptionalNotifications } from "@/contexts/notification-provider";
import { useMarkMailboxThreadRead } from "@/hooks/effects/use-mark-mailbox-thread-read";

/** Rendered only while the thread has unread mail or an unread alert; showing it reads both. */
export function MarkThreadRead(props: {
  mailboxId: string;
  threadId: string;
  through: string;
}) {
  const refresh = useRefreshMailboxUnread();
  const notifications = useOptionalNotifications();
  useMarkMailboxThreadRead({
    ...props,
    onRead: () => {
      refresh();
      if (notifications?.unreadCount) void notifications.refetch();
    },
  });
  return null;
}
