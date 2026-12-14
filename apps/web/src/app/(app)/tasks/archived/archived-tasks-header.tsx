import type { useTranslations } from "next-intl";
import { BackToTasksButton } from "@/app/tasks/components/back-to-tasks-button";
import { TaskTitleHeading } from "@/app/tasks/components/task-title-heading";

import { ArchivedSearchForm } from "./archived-search-form.client";

/**
 * Back link, heading and search of Archived. The page and its loading shell
 * both draw it, so the list below starts at the same place in each.
 */
export function ArchivedTasksHeader({
  t,
  query,
  searchInert = false,
}: {
  t: ReturnType<typeof useTranslations<"App.Tasks.Archived">>;
  query?: string;
  /** The loading shell's search: what is typed there would be lost when the page lands. */
  searchInert?: boolean;
}) {
  return (
    <>
      <BackToTasksButton label={t("back")} />
      <div className="flex flex-col gap-1">
        {/* The loading shell's heading stays still: focus lands once, on the page. */}
        {searchInert ? (
          <h1 className="text-xl font-semibold">{t("title")}</h1>
        ) : (
          <TaskTitleHeading
            focusKey="archived"
            title={t("title")}
            className="w-fit leading-normal tracking-normal"
          />
        )}
        <p className="text-muted-foreground text-sm">{t("description")}</p>
      </div>
      <ArchivedSearchForm
        query={query}
        placeholder={t("searchPlaceholder")}
        label={t("searchLabel")}
        inert={searchInert}
      />
    </>
  );
}
