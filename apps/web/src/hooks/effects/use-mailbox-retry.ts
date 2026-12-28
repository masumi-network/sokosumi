"use client";

import { useEffect, useEffectEvent, useState } from "react";

/** Waits before each try by itself; after the last one the reader decides. */
export const MAILBOX_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000];
/** A failure this long after the last try starts over. */
export const MAILBOX_RETRY_FORGET_MS = 60_000;

/** Of the page last tried. Kept outside React: a try that fails mounts the error page anew. */
let tries = { href: "", count: 0, at: Number.NEGATIVE_INFINITY };

/**
 * Tries a failed Mailbox page again after a growing pause, and says whether it
 * still does. An effect, because it runs the browser's timer.
 */
export function useMailboxRetry(
  error: unknown,
  retry: () => void,
  isEnabled: boolean,
): boolean {
  const [isRetrying, setIsRetrying] = useState(isEnabled);
  const handleRetry = useEffectEvent(retry);

  useEffect(() => {
    void error;
    const { href } = window.location;
    if (tries.href !== href || Date.now() - tries.at > MAILBOX_RETRY_FORGET_MS)
      tries = { href, count: 0, at: Number.NEGATIVE_INFINITY };
    const delay = isEnabled ? MAILBOX_RETRY_DELAYS_MS[tries.count] : undefined;
    setIsRetrying(delay !== undefined);
    if (delay === undefined) return;
    const timer = setTimeout(() => {
      tries = { href, count: tries.count + 1, at: Date.now() };
      handleRetry();
    }, delay);
    return () => clearTimeout(timer);
  }, [error, isEnabled]);

  return isRetrying;
}
