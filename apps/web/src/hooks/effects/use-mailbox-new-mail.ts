"use client";

import { useEffect, useEffectEvent, useRef } from "react";

/**
 * Calls `onNewMail` when the polled unread count of a Mailbox goes up. An
 * effect, because the count comes from the server's poll, not from an event here.
 */
export function useMailboxNewMail(count: number, onNewMail: () => void): void {
  const lastCount = useRef(count);
  const handleNewMail = useEffectEvent(onNewMail);

  useEffect(() => {
    const hasNewMail = count > lastCount.current;
    lastCount.current = count;
    if (hasNewMail) handleNewMail();
  }, [count]);
}
