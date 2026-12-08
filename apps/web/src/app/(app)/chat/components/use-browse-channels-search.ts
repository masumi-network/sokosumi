"use client";

import type { DiscoverableChatRoom } from "@sokosumi/core-client";
import { useState } from "react";
import { toast } from "sonner";
import { listDiscoverableChannelsAction } from "@/app/chat/actions";
import { useTimeout } from "@/hooks/effects/use-timeout";
import { chatQueryKeys } from "@/queries/chat";
import { useScopedQuery } from "@/queries/scoped-queries";

const NO_ROOMS: DiscoverableChatRoom[] = [];
let nextBrowseChannelsVisitId = 0;

/**
 * Searches discoverable channels 200 ms after the query settles while
 * `BrowseChannelsDialog` is open. Each open is a new visit (`clearRooms` on
 * close starts the next), so a reopened dialog reads again from empty.
 */
export function useBrowseChannelsSearch(
  open: boolean,
  query: string,
  t: (key: "loadError") => string,
): {
  rooms: DiscoverableChatRoom[];
  isLoading: boolean;
  clearRooms: () => void;
} {
  const [visitId, setVisitId] = useState(() => ++nextBrowseChannelsVisitId);
  // The query the 200 ms timer last settled on this visit; `null` until the
  // first one, so opening waits as long as typing does.
  const [debouncedQuery, setDebouncedQuery] = useState<string | null>(null);
  useTimeout(() => setDebouncedQuery(query), open ? 200 : null, query);
  const [scope, ...queryKey] = chatQueryKeys.discoverableChannels(
    visitId,
    debouncedQuery ?? "",
  );
  const search = useScopedQuery({
    scope,
    queryKey,
    queryFn: async () => {
      const result = await listDiscoverableChannelsAction({
        q: debouncedQuery ?? "",
      });
      if (!result.ok) {
        throw new Error(result.error.message || t("loadError"));
      }
      return result.value;
    },
    enabled: open && debouncedQuery !== null,
    // One read per query and visit; an Activity reveal reads again, keeping
    // the rows meanwhile, as the effect did.
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnMount: "always",
    onError: (error) => toast.error(error.message),
  });

  function clearRooms() {
    setVisitId(++nextBrowseChannelsVisitId);
    setDebouncedQuery(null);
  }

  return {
    rooms: search.data ?? NO_ROOMS,
    isLoading: search.isLoading,
    clearRooms,
  };
}
