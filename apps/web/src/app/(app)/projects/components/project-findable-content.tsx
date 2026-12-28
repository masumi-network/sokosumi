"use client";

import type { ComponentProps, ReactNode } from "react";
import { PageHeader } from "@/components/page-header";
import { SearchablePageContent } from "@/components/searchable-page-content";

/** The project's page header, with Find on this page over what stands below it. */
export function ProjectFindableContent({
  header,
  children,
}: {
  header: Omit<ComponentProps<typeof PageHeader>, "search">;
  children: ReactNode;
}) {
  return (
    <SearchablePageContent
      renderHeader={(search) => <PageHeader {...header} search={search} />}
    >
      {children}
    </SearchablePageContent>
  );
}
