"use client";

import { useEffect, useEffectEvent } from "react";

const COMMENT_HASH_PREFIX = "#comment-";
/**
 * Without the Navigation API nothing announces a router `pushState`, so the
 * hash is compared on this interval while the Task is open. One string compare.
 */
const HASH_POLL_MS = 250;

/** The hash a link to one Task comment ends with. */
export function taskCommentHash(eventId: string): string {
  return `${COMMENT_HASH_PREFIX}${eventId}`;
}

/**
 * The comment a hash names. Next's router can write a same-page link's
 * fragment twice (`#comment-a#comment-a`), so the last one counts.
 */
export function taskCommentIdFromHash(hash: string): string | null {
  if (!hash.startsWith(COMMENT_HASH_PREFIX)) return null;
  const last = hash.lastIndexOf(COMMENT_HASH_PREFIX);
  return hash.slice(last + COMMENT_HASH_PREFIX.length) || null;
}

/**
 * Calls `onJump` with the comment a `#comment-<id>` link names: once when the
 * Task page opens, and again each time the hash changes on the same page.
 *
 * Next's router writes a same-page link with `pushState` inside an insertion
 * effect, where React forbids updates, and fires no `hashchange`. So every
 * check runs on a later task, after the router commits: on the Navigation
 * API's `currententrychange` where the browser has it, otherwise on a short
 * interval, plus `hashchange` and `popstate`. A URL rewrite that keeps the
 * hash (canonical path, refresh) does not jump.
 */
export function useTaskCommentHashJump(onJump: (eventId: string) => void) {
  const jump = useEffectEvent(onJump);

  useEffect(() => {
    let lastHash = "";
    let timer: ReturnType<typeof setTimeout> | undefined;

    function jumpToHash() {
      const { hash } = window.location;
      if (hash === lastHash) return;
      lastHash = hash;
      const eventId = taskCommentIdFromHash(hash);
      if (eventId) jump(eventId);
    }
    // One pending check at a time; the cleanup clears it.
    function schedule(check: () => void, delay: number) {
      clearTimeout(timer);
      timer = setTimeout(check, delay);
    }
    function checkLater() {
      schedule(jumpToHash, 0);
    }

    jumpToHash();
    const listeners = new AbortController();
    const { signal } = listeners;
    const navigation = "navigation" in window ? window.navigation : null;
    window.addEventListener("hashchange", checkLater, { signal });
    window.addEventListener("popstate", checkLater, { signal });
    let poll: ReturnType<typeof setInterval> | undefined;
    if (navigation) {
      navigation.addEventListener("currententrychange", checkLater, { signal });
    } else {
      poll = setInterval(jumpToHash, HASH_POLL_MS);
    }
    return () => {
      clearInterval(poll);
      clearTimeout(timer);
      listeners.abort();
    };
  }, []);
}
