"use client";

import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import {
  CHAT_HEALTHY_REFRESH_MS,
  type ChatRefreshScheduler,
  createChatRefreshScheduler,
} from "@/components/chat/chat-refresh-scheduler";
import { chatQueryKeys } from "@/queries/chat";

/**
 * One scheduler for every Task link card on screen, not a timer per card:
 * the chat refresh scheduler's foreground gate, coalescing and shared read
 * throttle decide when the shown cards re-check their access.
 */
let mounted = 0;
/** Mounted callers that also want "no card" answers asked again. */
let emptyWanted = 0;
let scheduler: ChatRefreshScheduler | null = null;

function startRecheck(queryClient: QueryClient): ChatRefreshScheduler {
  const next = createChatRefreshScheduler({
    // Shown cards only: a link with no card has nothing to withdraw.
    // A Document also asks its on-screen "no card" links again, so a Task
    // shared while it is open shows up.
    refresh: () =>
      queryClient.invalidateQueries({
        queryKey: chatQueryKeys.anyTaskLinkCard(),
        predicate: (query) =>
          query.state.data != null ||
          (emptyWanted > 0 && query.getObserversCount() > 0),
      }),
    healthy: true,
    fallbackIntervalMs: CHAT_HEALTHY_REFRESH_MS,
    refreshOnForeground: true,
  });
  next.start();
  return next;
}

/**
 * Keeps the shown Task link cards re-checked while any is mounted.
 * `withEmpty` also re-asks observed links that had no card.
 */
export function useTaskLinkCardRecheck(withEmpty = false): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    mounted += 1;
    if (withEmpty) emptyWanted += 1;
    scheduler ??= startRecheck(queryClient);
    return () => {
      mounted -= 1;
      if (withEmpty) emptyWanted -= 1;
      if (mounted === 0) {
        scheduler?.stop();
        scheduler = null;
      }
    };
  }, [queryClient, withEmpty]);
}
