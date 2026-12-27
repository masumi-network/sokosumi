"use client";

import { useTranslations } from "next-intl";
import { BackToTasksButton } from "@/app/tasks/components/back-to-tasks-button";
import { focusHeadingOnMount } from "@/app/tasks/components/task-title-heading";
import { PageHeader } from "@/components/page-header";

import { ArchivedSearchForm } from "./archived-search-form.client";

/**
 * Back link, heading and search of Archived. The page and its loading shell
 * both draw it, so the list below starts at the same place in each.
 */
export function ArchivedTasksHeader({
  query,
  searchable = true,
  searchInert = false,
}: {
  query?: string;
  /** False while nothing is archived: there is nothing to search. */
  searchable?: boolean;
  /** The loading shell's search: what is typed there would be lost when the page lands. */
  searchInert?: boolean;
}) {
  const t = useTranslations("App.Tasks.Archived");

  return (
    <>
      <BackToTasksButton label={t("back")} />
      <PageHeader
        className="pb-0"
        title={t("title")}
        // The loading shell's heading stays still: focus lands once, on the page.
        titleRef={searchInert ? undefined : focusHeadingOnMount}
        search={
          searchable ? (
            <ArchivedSearchForm
              query={query}
              placeholder={t("searchLabel")}
              inert={searchInert}
            />
          ) : undefined
        }
      />
    </>
  );
}
