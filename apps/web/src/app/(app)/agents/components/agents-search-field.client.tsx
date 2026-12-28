"use client";

import { useQueryState } from "nuqs";
import { useContext } from "react";

import { PageListSearchContext } from "@/components/page-list-search";
import { PageListSearchField } from "@/components/page-list-search-field";
import { useSeedPageSearch } from "@/hooks/effects/use-seed-page-search";

/** The Agents search, kept in `?query=` so a link, a reload and Back filter. */
export function AgentsSearchField({ placeholder }: { placeholder: string }) {
  const [urlQuery, setUrlQuery] = useQueryState("query", {
    defaultValue: "",
    clearOnDefault: true,
  });
  const context = useContext(PageListSearchContext);
  useSeedPageSearch(urlQuery, context?.setQuery);
  return (
    <PageListSearchField
      placeholder={placeholder}
      onQueryChange={(value) => void setUrlQuery(value)}
    />
  );
}
