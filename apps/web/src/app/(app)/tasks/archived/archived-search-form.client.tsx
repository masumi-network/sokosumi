"use client";

import Form from "next/form";
import { useState } from "react";
import { SearchFieldIcon } from "@/components/search-field-icon";
import { Input } from "@/components/ui/input";

import { ARCHIVED_SEARCH_MAX_LENGTH } from "./archived-search";

/**
 * The Archived search field. The GET navigation re-renders the page with the new
 * `query`, so the field spins from submit until `query` matches what was sent.
 */
export function ArchivedSearchForm({
  query,
  placeholder,
  label,
  inert = false,
}: {
  query?: string;
  placeholder: string;
  label: string;
  inert?: boolean;
}) {
  const [submitted, setSubmitted] = useState<string | null>(null);
  // Any new `query` ends the wait, including Back to an older search.
  const [shownQuery, setShownQuery] = useState(query);
  if (shownQuery !== query) {
    setShownQuery(query);
    setSubmitted(null);
  }
  // The inert copy is the loading shell: with a query, that load is the search.
  const loading =
    (inert && Boolean(query?.trim())) ||
    (submitted !== null && submitted.trim() !== (query ?? "").trim());

  return (
    <Form
      action="/tasks/archived"
      role="search"
      className="relative"
      inert={inert}
      onSubmit={(event) => {
        const value = new FormData(event.currentTarget).get("q");
        setSubmitted(typeof value === "string" ? value : "");
      }}
    >
      <SearchFieldIcon
        loading={loading}
        className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
      />
      <Input
        type="search"
        name="q"
        defaultValue={query}
        maxLength={ARCHIVED_SEARCH_MAX_LENGTH}
        placeholder={placeholder}
        aria-label={label}
        aria-busy={loading || undefined}
        className="pl-9"
      />
    </Form>
  );
}
