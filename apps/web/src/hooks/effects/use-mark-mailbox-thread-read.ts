"use client";

import { useEffect, useEffectEvent } from "react";
import { markMailboxThreadReadAction } from "@/lib/actions/mailbox/action";

/**
 * Marks a Mailbox thread read once it is on screen. An effect, not the page's
 * render: a prefetch renders the page too, and a tab opened in the background
 * shows nothing yet, so that one waits until the reader gets to it.
 */
export function useMarkMailboxThreadRead({
  mailboxId,
  threadId,
  through,
  onRead,
}: {
  mailboxId: string;
  threadId: string;
  /** The thread's `unreadThrough`. */
  through: string;
  onRead: () => void;
}): void {
  const handleRead = useEffectEvent(onRead);

  useEffect(() => {
    const markWhenShown = () => {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", markWhenShown);
      // A failure leaves the thread unread; the next visit tries again.
      void markMailboxThreadReadAction({ mailboxId, threadId, through }).then(
        (result) => {
          if (result.ok) handleRead();
        },
        () => {},
      );
    };
    document.addEventListener("visibilitychange", markWhenShown);
    markWhenShown();
    return () =>
      document.removeEventListener("visibilitychange", markWhenShown);
  }, [mailboxId, threadId, through]);
}
