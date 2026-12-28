"use client";

import type { SokosumiNetwork } from "@sokosumi/core-client";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useDebouncedCallback } from "use-debounce";
import {
  getHistorySearchScope,
  HISTORY_SEARCH_KINDS,
} from "@/app/components/history-search-corpus-filters";
import { useCoreNetwork } from "@/contexts/core-network-context";
import { getNetworkCoreClient } from "@/lib/clients/core.browser.client";
import { MAINNET } from "@/lib/network/network-choice";
import { networkQueryKey } from "@/lib/network/network-query-key";

export const HISTORY_SEARCH_PAGE_SIZE = 50;
export const HISTORY_SEARCH_DEBOUNCE_MS = 250;

interface UseHistorySearchCorpusOptions {
  open: boolean;
  activeOrganizationId: string | null;
  errorLabel: string;
}

export function historySearchCorpusQueryKey(
  activeOrganizationId: string | null,
  searchQuery: string,
  network: SokosumiNetwork = MAINNET,
) {
  const scope = getHistorySearchScope(activeOrganizationId);
  return networkQueryKey(network, [
    "history-search-corpus",
    activeOrganizationId,
    scope,
    searchQuery,
  ] as const);
}

export function useHistorySearchCorpus({
  open,
  activeOrganizationId,
  errorLabel,
}: UseHistorySearchCorpusOptions) {
  const network = useCoreNetwork();
  const scope = JSON.stringify([network, activeOrganizationId]);
  const [state, setState] = useState({
    scope,
    version: 0,
    query: "",
    debouncedQuery: "",
  });
  if (state.scope !== scope) {
    setState({
      scope,
      version: state.version + 1,
      query: "",
      debouncedQuery: "",
    });
  }
  const { query, debouncedQuery } =
    state.scope === scope ? state : { query: "", debouncedQuery: "" };

  const debouncedSetQuery = useDebouncedCallback(
    (value: string, owner: string, version: number) => {
      setState((current) =>
        current.scope === owner && current.version === version
          ? { ...current, debouncedQuery: value.trim() }
          : current,
      );
    },
    HISTORY_SEARCH_DEBOUNCE_MS,
  );

  function setQuery(value: string) {
    setState((current) =>
      current.scope === scope && current.version === state.version
        ? { ...current, query: value }
        : current,
    );
    debouncedSetQuery(value, scope, state.version);
  }

  function reset() {
    debouncedSetQuery.cancel();
    setState((current) => ({
      scope,
      version: current.version + 1,
      query: "",
      debouncedQuery: "",
    }));
  }

  const { data, isError, isFetching, isPending } = useQuery({
    queryKey: historySearchCorpusQueryKey(
      activeOrganizationId,
      debouncedQuery,
      network,
    ),
    queryFn: async (context) => {
      const response = await getNetworkCoreClient(network, context).getHistory({
        q: debouncedQuery || undefined,
        limit: HISTORY_SEARCH_PAGE_SIZE,
        scope: getHistorySearchScope(activeOrganizationId),
        types: [...HISTORY_SEARCH_KINDS],
      });
      return response.data;
    },
    enabled: open,
  });

  return {
    query,
    debouncedQuery,
    setQuery,
    history: data ?? [],
    error: isError ? errorLabel : null,
    isLoading: open && (isPending || isFetching),
    /** The read for `debouncedQuery` has no rows yet; a background refetch is not this. */
    isSearchPending: open && isPending,
    reset,
  };
}
