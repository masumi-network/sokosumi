"use client";

import { useState } from "react";
import type {
  HistoryFilters,
  HistoryType,
  ProjectFilterOption,
} from "@/app/history/utils/history-filters";
import { PageSearchActions } from "@/components/page-search-actions";
import { cn } from "@/lib/utils";

import { HistoryExportMenu } from "./history-export-menu";
import { HistorySearch } from "./history-search";
import {
  HistoryActiveFilters,
  HistoryViewFilters,
} from "./history-view-filters";

interface HistoryToolbarProps {
  activeOrganizationId: string | null;
  filters: HistoryFilters;
  projectOptions: ProjectFilterOption[];
  resultsCount: number;
  resultsCountLabel: string;
  labels: {
    search: {
      placeholder: string;
      clear: string;
    };
    filters: {
      title: string;
      searchPlaceholder: string;
      emptyResults: string;
      all: string;
      scopeLabel: string;
      scopeOwned: string;
      scopeWorkspace: string;
      typeLabel: string;
      projectLabel: string;
      typeOptions: Record<HistoryType, string>;
    };
  };
}

export function HistoryToolbar({
  activeOrganizationId,
  filters,
  projectOptions,
  resultsCount,
  resultsCountLabel,
  labels,
}: HistoryToolbarProps) {
  // Removing the Search chip or Clear all remounts the search box, which drops
  // its pending debounced write so typing cannot bring the search back.
  const [searchResets, setSearchResets] = useState(0);

  return (
    <div data-history-toolbar className="flex flex-col gap-3">
      <div className="@container/page-toolbar flex flex-wrap items-center gap-2 sm:gap-3">
        {/* At zero the empty state below already says so; screen readers
            still hear the count change. */}
        <p
          className={cn(
            "text-muted-foreground shrink-0 text-sm md:hidden",
            resultsCount === 0 && "sr-only",
          )}
          aria-live="polite"
        >
          {resultsCountLabel}
        </p>
        <PageSearchActions>
          <HistorySearch
            key={searchResets}
            activeOrganizationId={activeOrganizationId}
            projectOptions={projectOptions}
            labels={labels.search}
          />
          <div
            data-history-filters
            className="flex shrink-0 items-center gap-2"
          >
            <HistoryExportMenu filters={filters} />
            <HistoryViewFilters
              activeOrganizationId={activeOrganizationId}
              projectOptions={projectOptions}
              labels={labels.filters}
            />
          </div>
        </PageSearchActions>
      </div>
      <HistoryActiveFilters
        onSearchReset={() => setSearchResets((count) => count + 1)}
        activeOrganizationId={activeOrganizationId}
        projectOptions={projectOptions}
        labels={labels.filters}
      />
    </div>
  );
}
