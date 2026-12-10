"use client";

import type { ChatRoomMessage } from "@sokosumi/core-client";
import { type RefObject, useEffect, useEffectEvent, useState } from "react";
import { coreClient } from "@/lib/clients/core.browser.client";

const SEARCH_PAGE_SIZE = 50;

/**
 * Runs debounced room message search requests while `RoomSearchPanel` is open,
 * tracking request revisions so out-of-order or closed-panel responses are
 * dropped.
 */
export function useRoomSearchQuery(
  roomId: string,
  open: boolean,
  debouncedQuery: string,
  labels: { error: string },
  requestIdRef: RefObject<number>,
) {
  const [results, setResults] = useState<ChatRoomMessage[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const searchRoom = useEffectEvent(async (roomId: string, query: string) => {
    const requestId = ++requestIdRef.current;
    if (!query) {
      setResults([]);
      setError(null);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setError(null);

    try {
      const response = await coreClient.getChatRoomMessages(roomId, {
        q: query,
        limit: SEARCH_PAGE_SIZE,
      });
      if (requestId !== requestIdRef.current) {
        return;
      }
      setResults(response.data);
      setActiveIndex(0);
    } catch {
      if (requestId !== requestIdRef.current) {
        return;
      }
      setResults([]);
      setError(labels.error);
    } finally {
      if (requestId === requestIdRef.current) {
        setIsLoading(false);
      }
    }
  });

  useEffect(() => {
    if (!open) {
      return;
    }
    void searchRoom(roomId, debouncedQuery);
  }, [debouncedQuery, open, roomId]);

  function resetSearch(nextLoading: boolean) {
    setResults([]);
    setActiveIndex(0);
    setError(null);
    setIsLoading(nextLoading);
    requestIdRef.current += 1;
  }

  return {
    results,
    activeIndex,
    setActiveIndex,
    error,
    isLoading,
    resetSearch,
  };
}
