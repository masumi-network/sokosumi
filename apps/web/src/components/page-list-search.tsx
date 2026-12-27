"use client";

import { createContext, type ReactNode, useContext } from "react";
import { usePageListSearchHits } from "@/hooks/effects/use-page-list-search-hits";
import { usePageSearchAutoLoadMore } from "@/hooks/effects/use-page-search-auto-load-more";
import { usePageSearchPartialMarker } from "@/hooks/effects/use-page-search-partial-marker";
import { rankPageItems } from "@/lib/utils/page-search";

export const PageListSearchContext = createContext<{
  query: string;
  /** A deep link can open the page with a search already filled in. */
  setQuery?: (value: string) => void;
  register: (hits: number, hasMore: boolean) => () => void;
  /** What the registered lists show together, for the field's own status. */
  hits?: number;
  partial?: boolean;
} | null>(null);

export function usePageSearchQuery() {
  return useContext(PageListSearchContext)?.query.trim() ?? "";
}

export function usePageSearchControl() {
  const context = useContext(PageListSearchContext);
  return {
    query: context?.query.trim() ?? "",
    /** What every list on the page shows together. */
    hits: context?.hits ?? 0,
    /** A list still has rows it did not read, so no match is not final. */
    partial: context?.partial ?? false,
    clear: context?.setQuery ? () => context.setQuery?.("") : null,
  };
}

/** Lists under one dashboard share its field. Outside the page they keep their normal contents. */
export function usePageListSearch<T>(
  items: readonly T[],
  fieldsFor: Parameters<typeof rankPageItems<T>>[2],
) {
  const context = useContext(PageListSearchContext);
  const query = context?.query.trim();
  const register = context?.register;
  const visible = query ? rankPageItems(items, query, fieldsFor) : items;
  usePageListSearchHits(register, visible.length);
  return visible;
}

// Server components supply rendered rows so their translations and actions stay on the server.
export function PageSearchRows({
  rows,
}: {
  rows: {
    primary: (string | null | undefined)[];
    secondary?: (string | null | undefined)[];
    content: ReactNode;
  }[];
}) {
  return usePageListSearch(rows, (row) => row).map((row) => row.content);
}

/** Reuse the list's existing pager while a query is active. Retry failures through its normal button. */
export function usePageSearchPagination(
  cursor: string | null | undefined,
  busy: boolean,
  loadMore: () => unknown,
  /** The list itself is still loading, or did not load. */
  unread = false,
) {
  const context = useContext(PageListSearchContext);
  const searching = Boolean(context?.query.trim());
  const register = context?.register;
  const partial = Boolean(cursor) || unread;
  usePageSearchPartialMarker(register, partial);
  usePageSearchAutoLoadMore(searching, cursor, busy, loadMore);
}
