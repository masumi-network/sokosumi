"use client";

import { type RefObject, useEffect, useEffectEvent } from "react";

/**
 * Synchronizes the Trends page with the `#trend-watchlist` URL fragment and
 * focuses the watchlist handle input after switching into the Watchlist tab.
 */
export function useTrendsWatchlistJump({
  hash,
  onHashMatch,
  focusSeq,
  watchlistVisible,
  inputRef,
}: {
  hash: string;
  onHashMatch: () => void;
  focusSeq: number;
  watchlistVisible: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
}): void {
  const handleHashMatch = useEffectEvent(onHashMatch);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const check = () => {
      if (window.location.hash === hash) {
        handleHashMatch();
      }
    };
    check();
    window.addEventListener("hashchange", check);
    return () => {
      window.removeEventListener("hashchange", check);
    };
  }, [hash]);

  useEffect(() => {
    if (focusSeq === 0 || !watchlistVisible) return;
    const input = inputRef.current;
    if (!input || input.disabled) return;
    if (typeof input.scrollIntoView === "function") {
      input.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    input.focus();
  }, [focusSeq, watchlistVisible, inputRef]);
}
