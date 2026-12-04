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
let scheduler: ChatRefreshScheduler | null = null;

function startRecheck(queryClient: QueryClient): ChatRefreshScheduler {
  const next = createChatRefreshScheduler({
    // Shown cards only: a link with no card has nothing to withdraw.
    // A Document also asks its own "no card" links again, so a Task shared
    // while it is open shows up.
    refresh: () =>
      queryClient.invalidateQueries({
        queryKey: chatQueryKeys.anyTaskLinkCard(),
        predicate: (query) =>
          query.state.data != null ||
          query.observers.some((o) => o.options.meta?.[RECHECK_EMPTY]),
      }),
    healthy: true,
    fallbackIntervalMs: CHAT_HEALTHY_REFRESH_MS,
    refreshOnForeground: true,
  });
  next.start();
  return next;
}

/** A query option `meta` key: also re-ask this card when it was "no card". */
export const RECHECK_EMPTY = "recheckEmpty";

/** Keeps the shown Task link cards re-checked while any is mounted. */
export function useTaskLinkCardRecheck(): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    mounted += 1;
    scheduler ??= startRecheck(queryClient);
    return () => {
      mounted -= 1;
      if (mounted === 0) {
        scheduler?.stop();
        scheduler = null;
      }
    };
  }, [queryClient]);
}
