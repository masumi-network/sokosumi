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
 * Task page opens, and again when the hash changes on the same page.
 */
export function useTaskCommentHashJump(onJump: (eventId: string) => void) {
  const jump = useEffectEvent(onJump);

  useEffect(() => {
    function jumpToHash() {
      const eventId = taskCommentIdFromHash(window.location.hash);
      if (eventId) jump(eventId);
    }
    jumpToHash();
    window.addEventListener("hashchange", jumpToHash);
    return () => window.removeEventListener("hashchange", jumpToHash);
  }, []);
}
