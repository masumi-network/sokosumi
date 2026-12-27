"use client";

import { useState } from "react";
import type {
  CoworkerFilterOption,
  HistoryFilters,
  HistoryType,
  ProjectFilterOption,
} from "@/app/history/utils/history-filters";
import { PageHeader } from "@/components/page-header";

import { HistoryExportMenu } from "./history-export-menu";
import { HistorySearch } from "./history-search";
import {
  HistoryActiveFilters,
  HistoryViewFilters,
} from "./history-view-filters";

interface HistoryToolbarProps {
  title: string;
  /** No record in this scope and no filter set: there is nothing to search or export. */
  firstUse?: boolean;
  activeOrganizationId: string | null;
  filters: HistoryFilters;
  projectOptions: ProjectFilterOption[];
  coworkerOptions?: CoworkerFilterOption[];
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
      coworkerLabel?: string;
      typeOptions: Record<HistoryType, string>;
    };
  };
}

/** The page's header: export and search beside the title, filters below it. */
export function HistoryToolbar({
  title,
  firstUse = false,
  activeOrganizationId,
  filters,
  projectOptions,
  coworkerOptions = [],
  resultsCountLabel,
  labels,
}: HistoryToolbarProps) {
  // Removing the Search chip or Clear all remounts the search box, which drops
  // its pending debounced write so typing cannot bring the search back.
  const [searchResets, setSearchResets] = useState(0);

  return (
    <div data-history-toolbar>
      <PageHeader
        title={title}
        actions={firstUse ? null : <HistoryExportMenu filters={filters} />}
        search={
          firstUse ? null : (
            <HistorySearch
              key={searchResets}
              activeOrganizationId={activeOrganizationId}
              projectOptions={projectOptions}
              labels={labels.search}
            />
          )
        }
        tabs={
          firstUse ? null : (
            <p
              className="text-muted-foreground shrink-0 text-sm md:hidden"
              aria-live="polite"
            >
              {resultsCountLabel}
            </p>
          )
        }
        filters={
          // Your own list can be empty while the workspace's is not: the
          // scope filter stays in an organization.
          firstUse && !activeOrganizationId ? null : (
            <div data-history-filters className="flex shrink-0 items-center">
              <HistoryViewFilters
                activeOrganizationId={activeOrganizationId}
                projectOptions={projectOptions}
                coworkerOptions={coworkerOptions}
                labels={labels.filters}
              />
            </div>
          )
        }
      />
      <div className="pb-4 empty:hidden">
        <HistoryActiveFilters
          onSearchReset={() => setSearchResets((count) => count + 1)}
          activeOrganizationId={activeOrganizationId}
          projectOptions={projectOptions}
          coworkerOptions={coworkerOptions}
          labels={labels.filters}
        />
      </div>
    </div>
  );
}
