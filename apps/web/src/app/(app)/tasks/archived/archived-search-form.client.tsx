"use client";

import { PageQuerySearchField } from "@/components/page-query-search-field";
import { PageSearchField } from "@/components/page-search-field";

import { ARCHIVED_SEARCH_MAX_LENGTH } from "./archived-search";

/** The Archived search in the page header; its `q` re-renders the list. */
export function ArchivedSearchForm({
  query = "",
  placeholder,
  inert = false,
}: {
  query?: string;
  placeholder: string;
  /** The loading shell's copy: with a query, that load is the search. */
  inert?: boolean;
}) {
  return inert ? (
    <div inert className="contents">
      <PageSearchField
        inHeader
        loading={query !== ""}
        onValueChange={() => {}}
        placeholder={placeholder}
        value={query}
      />
    </div>
  ) : (
    <PageQuerySearchField
      inHeader
      maxLength={ARCHIVED_SEARCH_MAX_LENGTH}
      placeholder={placeholder}
    />
  );
}
