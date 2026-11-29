"use client";

import { useEffect, useEffectEvent } from "react";

const COMMENT_HASH_PREFIX = "#comment-";

/** The hash a link to one Task comment ends with. */
export function taskCommentHash(eventId: string): string {
  return `${COMMENT_HASH_PREFIX}${eventId}`;
}

export function taskCommentIdFromHash(hash: string): string | null {
  if (!hash.startsWith(COMMENT_HASH_PREFIX)) return null;
  return hash.slice(COMMENT_HASH_PREFIX.length) || null;
}

/**
 * Calls `onJump` with the comment a `#comment-<id>` link names: once when the
 * Task page opens, and again each time the hash changes on the same page.
 * Next's router commits a same-page link with `pushState`, which fires no
 * `hashchange`, so the Navigation API's `currententrychange` covers that path.
 * A URL rewrite that keeps the hash (canonical path, refresh) does not jump.
 */
export function useTaskCommentHashJump(onJump: (eventId: string) => void) {
  const jump = useEffectEvent(onJump);

  useEffect(() => {
    let lastHash = "";
    function jumpToHash() {
      const { hash } = window.location;
      if (hash === lastHash) return;
      lastHash = hash;
      const eventId = taskCommentIdFromHash(hash);
      if (eventId) jump(eventId);
    }
    jumpToHash();
    const navigation = "navigation" in window ? window.navigation : null;
    window.addEventListener("hashchange", jumpToHash);
    navigation?.addEventListener("currententrychange", jumpToHash);
    return () => {
      window.removeEventListener("hashchange", jumpToHash);
      navigation?.removeEventListener("currententrychange", jumpToHash);
    };
  }, []);
}
