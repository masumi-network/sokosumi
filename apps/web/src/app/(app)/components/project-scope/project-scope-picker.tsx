"use client";

import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { createPortal } from "react-dom";

import { ProjectAvatar } from "@/app/projects/components/project-avatar";
import { PageEmpty } from "@/components/common/page-empty";
import { type ListColumn, ListRow, ListTable } from "@/components/list-table";
import { PageHeader } from "@/components/page-header";
import { PageSearchField } from "@/components/page-search-field";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

import { useProjectScopeSwitch } from "./use-project-scope";
import { useScopeProjects } from "./use-scope-projects";

/** The pages with their own line on why they need a project. */
export type ProjectPickerPage =
  | "ads"
  | "competitors"
  | "newsletter"
  | "social"
  | "tiktok";

/**
 * The one screen a project-only page shows before it knows its project: the
 * workspace's projects, or why to create the first one. The page's title,
 * New project and the search sit where every page has them.
 */
export function ProjectScopePicker({
  body,
  headerSlot,
  onCreate,
  onSelect,
  page,
  pageTitle,
  testId,
}: {
  body: string;
  /** A tabbed page keeps its own header; the controls go into this node. */
  headerSlot?: HTMLElement | null;
  onCreate: (opener: HTMLButtonElement) => void;
  onSelect?: (projectId: string) => void;
  page?: ProjectPickerPage;
  /** Renders the page's header. A page that has its own leaves it out. */
  pageTitle?: string;
  testId?: string;
}) {
  const headingId = useId();
  const t = useTranslations("App.ProjectScope");
  const tSearch = useTranslations("App.PageSearch");
  const [search, setSearch] = useState("");
  const scope = useProjectScopeSwitch();
  const projects = useScopeProjects({ search, selectedProjectId: null });
  const select = onSelect ?? scope.select;

  const failed = projects.isError && projects.rows.length === 0;
  const empty =
    !projects.isPending &&
    !projects.isSearching &&
    projects.rows.length === 0 &&
    !failed;
  // Nothing to search and no second Create button until there are projects.
  const listed = !projects.isPending && !failed && !empty;

  const actions = listed ? (
    <Button
      type="button"
      variant="outline"
      onClick={(event) => onCreate(event.currentTarget)}
    >
      <Plus aria-hidden />
      {t("picker.new")}
    </Button>
  ) : null;
  // A failed search keeps its field: it is the way back.
  const searchField =
    listed || search ? (
      <PageSearchField
        inHeader
        placeholder={t("picker.search")}
        value={search}
        loading={projects.isSearchPending}
        onValueChange={setSearch}
      />
    ) : null;

  const columns: ListColumn<"pinned">[] = [
    {
      id: "pinned",
      label: t("pinned"),
      className: "hidden w-36 @xl/list:table-cell",
    },
  ];

  return (
    <>
      {pageTitle ? (
        <PageHeader title={pageTitle} actions={actions} search={searchField} />
      ) : null}
      {headerSlot
        ? createPortal(
            <>
              {actions}
              {searchField}
            </>,
            headerSlot,
          )
        : null}
      {failed ? (
        <PageEmpty
          kind="error"
          title={t("picker.errorTitle")}
          description={t("picker.errorBody")}
          action={
            <Button type="button" variant="outline" onClick={projects.refetch}>
              {t("retry")}
            </Button>
          }
        />
      ) : empty ? (
        <div data-testid={testId}>
          <PageEmpty
            kind="first"
            title={t("picker.none")}
            description={t(`picker.why.${page ?? "default"}`)}
            action={
              <Button
                type="button"
                variant="primary"
                data-testid="project-scope-select-button"
                onClick={(event) => onCreate(event.currentTarget)}
              >
                <Plus aria-hidden />
                {t("picker.new")}
              </Button>
            }
          />
        </div>
      ) : (
        <section
          aria-labelledby={headingId}
          className="flex min-w-0 flex-col gap-3"
          data-testid={testId}
        >
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div className="flex min-w-0 flex-col gap-1">
              <h2 id={headingId} className="text-sm font-semibold">
                {t("picker.title")}
              </h2>
              <p className="text-muted-foreground max-w-prose text-sm text-pretty">
                {body}
              </p>
            </div>
            {pageTitle || headerSlot !== undefined ? null : (
              <div className="ms-auto flex items-center gap-2">
                {actions}
                {searchField}
              </div>
            )}
          </div>
          {projects.isPending ? (
            <div role="status" aria-label={t("loading")}>
              <Skeleton className="h-44 w-full rounded-xl" />
            </div>
          ) : projects.rows.length === 0 && projects.isSearchPending ? (
            <div role="status" aria-label={t("searching")}>
              <Skeleton className="h-44 w-full rounded-xl" />
            </div>
          ) : projects.rows.length === 0 ? (
            <PageEmpty
              kind="none"
              title={tSearch("noMatches")}
              description={tSearch("noMatchesDescription", {
                query: search.trim(),
              })}
              action={
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setSearch("")}
                >
                  {tSearch("clear")}
                </Button>
              }
            />
          ) : (
            <ListTable label={t("all")} title={t("label")} columns={columns}>
              {projects.rows.map((project) => (
                <ListRow
                  key={project.id}
                  columns={columns}
                  title={project.name}
                  lead={
                    <ProjectAvatar
                      name={project.name}
                      logo={project.logo}
                      className="size-5 rounded-sm text-xs"
                    />
                  }
                  onOpen={() => select(project.id)}
                  cells={{
                    pinned: projects.pinnedIds.has(project.id)
                      ? t("pinned")
                      : null,
                  }}
                />
              ))}
            </ListTable>
          )}
        </section>
      )}
    </>
  );
}
