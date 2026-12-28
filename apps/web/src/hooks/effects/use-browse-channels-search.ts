"use client";

import type { DiscoverableChatRoom } from "@sokosumi/core-client";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { listDiscoverableChannelsAction } from "@/app/chat/actions";

/**
 * Debounces discoverable channel searches while `BrowseChannelsDialog` is
 * open, canceling pending timers and ignoring stale responses on cleanup.
 */
export function useBrowseChannelsSearch(
  open: boolean,
  query: string,
  t: (key: "loadError") => string,
): {
  rooms: DiscoverableChatRoom[];
  isLoading: boolean;
  /** `isLoading`, plus the debounce before the request for `query` starts. */
  isSearching: boolean;
  clearRooms: () => void;
} {
  const [rooms, setRooms] = useState<DiscoverableChatRoom[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  // The query the shown rooms answer: until it matches, the search is still
  // running, including the debounce before the request starts.
  const [loadedQuery, setLoadedQuery] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }

    let cancelled = false;
    const timeoutId = window.setTimeout(async () => {
      setIsLoading(true);
      // A rejected action (network drop) answers the query as a failure, so
      // neither the list nor the field keeps spinning.
      const result = await listDiscoverableChannelsAction({ q: query }).catch(
        () => null,
      );
      if (cancelled) {
        return;
      }
      setIsLoading(false);
      setLoadedQuery(query);
      if (!result?.ok) {
        toast.error(result?.error.message || t("loadError"));
        setRooms([]);
        return;
      }
      setRooms(result.value);
    }, 200);

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, [open, query, t]);

  function clearRooms() {
    setRooms([]);
  }

  return {
    rooms,
    isLoading,
    isSearching: isLoading || (open && loadedQuery !== query),
    clearRooms,
  };
}
