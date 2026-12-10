"use client";

import type { ReactNode } from "react";
import { SearchablePageContent } from "@/components/searchable-page-content";

/**
 * Find on this page without a row of its own: the field stays out of sight until the icon in the title row (or
 * Ctrl+F) focuses it, and stays in view while it holds a query. sr-only, not hidden: the icon focuses the field
 * inside its tap, so a phone opens the keyboard.
 */
export function SeoSearchableContent({ children }: { children: ReactNode }) {
  return (
    <SearchablePageContent
      renderHeader={(search) => (
        <div
          data-page-search-toolbar
          className="@container/page-toolbar flex flex-wrap items-center gap-2 pb-4 not-focus-within:has-[input:placeholder-shown]:sr-only"
        >
          {search}
        </div>
      )}
    >
      {children}
    </SearchablePageContent>
  );
}
