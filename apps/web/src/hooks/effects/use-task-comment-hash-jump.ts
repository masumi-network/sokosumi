"use client";

import { useEffect, useEffectEvent } from "react";

const COMMENT_HASH_PREFIX = "#comment-";
/** How long a link click is watched for the router to write its URL. */
const CLICK_WATCH_MS = 1000;
const CLICK_POLL_MS = 50;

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
 *
 * Next's router writes a same-page link with `pushState` inside an insertion
 * effect, where React forbids updates, and fires no `hashchange`. So every
 * check runs on a later task, after the router commits: on the Navigation
 * API's `currententrychange` where the browser has it, otherwise after a click
 * (watched briefly until the URL changes) and on `popstate`. A URL rewrite that
 * keeps the hash (canonical path, refresh) does not jump.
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
    function checkLater() {
      clearTimeout(timer);
      timer = setTimeout(jumpToHash, 0);
    }
    function watchAfterClick() {
      clearTimeout(timer);
      const until = Date.now() + CLICK_WATCH_MS;
      const tick = () => {
        if (window.location.hash !== lastHash || Date.now() > until) {
          jumpToHash();
          return;
        }
        timer = setTimeout(tick, CLICK_POLL_MS);
      };
      timer = setTimeout(tick, 0);
    }

    jumpToHash();
    const navigation = "navigation" in window ? window.navigation : null;
    window.addEventListener("hashchange", checkLater);
    window.addEventListener("popstate", checkLater);
    if (navigation) {
      navigation.addEventListener("currententrychange", checkLater);
    } else {
      document.addEventListener("click", watchAfterClick);
    }
    return () => {
      clearTimeout(timer);
      window.removeEventListener("hashchange", checkLater);
      window.removeEventListener("popstate", checkLater);
      navigation?.removeEventListener("currententrychange", checkLater);
      document.removeEventListener("click", watchAfterClick);
    };
  }, []);
}
