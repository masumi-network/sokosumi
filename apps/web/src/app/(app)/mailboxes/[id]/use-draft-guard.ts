"use client";

import { useRef, useState } from "react";

import { useEventListener } from "@/hooks/effects/use-event-listener";

/**
 * Asks before a draft is lost: to its own Discard button, to a link to another
 * Mailbox page, or with the tab. While it is being sent, links stay free.
 */
export function useDraftGuard(
  isDirty: boolean,
  isSending: boolean,
  /** Clears the form. `isLeaving`: a link then opens its own page. */
  discard: (isLeaving: boolean) => void,
) {
  const [isDiscarding, setIsDiscarding] = useState(false);
  const link = useRef<HTMLAnchorElement | null>(null);
  const isConfirmed = useRef(false);

  useEventListener(isDirty ? "window" : null, "beforeunload", (event) => {
    event.preventDefault();
  });
  useEventListener(
    isDirty && !isSending ? "window" : null,
    "click",
    (event) => {
      if (
        isConfirmed.current ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        // The form above or below asks already.
        event.defaultPrevented
      )
        return;
      const target =
        event.target instanceof Element
          ? event.target.closest("a[href]")
          : null;
      if (
        !(target instanceof HTMLAnchorElement) ||
        target.target ||
        target.hasAttribute("download")
      )
        return;
      const url = new URL(target.href);
      if (
        url.origin !== window.location.origin ||
        !/^\/mailboxes(\/|$)/.test(url.pathname) ||
        url.href === window.location.href
      )
        return;
      // `next/link` leaves a prevented click alone.
      event.preventDefault();
      link.current = target;
      setIsDiscarding(true);
    },
    true,
  );

  return {
    isDiscarding,
    setIsDiscarding(isOpen: boolean) {
      if (isOpen) link.current = null;
      setIsDiscarding(isOpen);
    },
    handleDiscard() {
      const next = link.current;
      setIsDiscarding(false);
      discard(next !== null);
      // This form lets the click through; another one with a draft still asks.
      isConfirmed.current = true;
      next?.click();
      isConfirmed.current = false;
    },
  };
}
