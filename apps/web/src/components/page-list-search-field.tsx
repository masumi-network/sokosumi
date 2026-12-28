"use client";

import { useTranslations } from "next-intl";
import { useContext } from "react";
import { PageListSearchContext } from "@/components/page-list-search";
import { PageSearchField } from "@/components/page-search-field";
import { usePageSearchToolbarReset } from "@/hooks/effects/use-page-search-toolbar-reset";

/**
 * The header search of a page whose lists filter themselves with
 * `usePageListSearch`. It stands anywhere under `SearchablePageContent`, which
 * wraps every app page.
 */
export function PageListSearchField({
  placeholder,
  onQueryChange,
}: {
  placeholder?: string;
  /** What the person typed, for a page that keeps it in its URL. */
  onQueryChange?: (value: string) => void;
}) {
  const t = useTranslations("App.PageSearch");
  const context = useContext(PageListSearchContext);
  const query = context?.query ?? "";
  // The query outlives the page in the app shell: the next page starts empty.
  usePageSearchToolbarReset(() => context?.setQuery?.(""));
  return (
    <>
      {query.trim() ? (
        <span
          role="status"
          className="text-muted-foreground shrink-0 text-sm tabular-nums"
        >
          {t(context?.partial ? "loadedResults" : "results", {
            count: context?.hits ?? 0,
          })}
        </span>
      ) : null}
      <PageSearchField
        inHeader
        placeholder={placeholder ?? t("filter")}
        value={query}
        onValueChange={(value) => {
          context?.setQuery?.(value);
          onQueryChange?.(value);
        }}
      />
    </>
  );
}
