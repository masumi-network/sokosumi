"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useQueryState } from "nuqs";
import { type ReactNode, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { ListMobileCreateFab } from "@/app/components/list-mobile-create-fab";
import { LIST_MOBILE_CREATE_FAB_CLEARANCE } from "@/app/components/mobile-create-fab-geometry";
import { loadMoreProjects } from "@/app/projects/actions";
import {
  type ProjectsListProject,
  type ProjectsListState,
} from "@/app/projects/constants";
import { PageEmpty } from "@/components/common/page-empty";
import { ListTable } from "@/components/list-table";
import { PageHeader } from "@/components/page-header";
import {
  SearchResultsLoadingBar,
  searchResultsClass,
} from "@/components/search-results-loading";
import { Button } from "@/components/ui/button";
import { ButtonLoadingBar } from "@/components/ui/button-loading-bar";
import { cn } from "@/lib/utils";
import { previewSearchHits } from "@/lib/utils/page-search";

import { AddProjectButton } from "./add-project-button";
import {
  CreateProjectModal,
  CreateProjectModalProvider,
  useCreateProjectModal,
} from "./create-project-modal";
import type { ProjectDetailActionsLabels } from "./project-detail-actions";
import { type ProjectListColumn, ProjectListItem } from "./project-list-item";
import { ProjectsFilter, type ProjectsFilterLabels } from "./projects-filter";
import {
  ProjectsStateToggle,
  type ProjectsStateToggleLabels,
} from "./projects-state-toggle";

export interface ProjectsViewLabels {
  newProject: string;
  empty: {
    title: string;
    description: string;
  };
  emptyClosed: {
    title: string;
    description: string;
  };
  emptyHidden: {
    title: string;
    description: string;
  };
  /** The Open view when Hidden has projects too (Closed may). */
  noOpen: {
    title: string;
    description: string;
  };
  /** The Open view when every project in the workspace is Closed. */
  onlyClosed: {
    title: string;
    description: string;
    action: string;
  };
  loadMore: string;
  loadMoreError: string;
  lastActivity: string;
  created: string;
  pinned: string;
  closed: string;
  cmo: string;
  /**
   * Each project's menu: Pin or Unpin, Hide or Show, and Close. Its writes
   * revalidate the page, so a new Pin re-sorts the Open view.
   */
  actions: Omit<ProjectDetailActionsLabels, "edit">;
  state: ProjectsStateToggleLabels;
  filter: ProjectsFilterLabels;
  noMatches: string;
  /** A filter with no matches in this view, while another view has some. */
  noMatchesIn: Record<ProjectsListState, string>;
  elsewhere: string;
  showIn: Record<ProjectsListState, string>;
}

interface ListMessage {
  title: string;
  description?: string;
  actions?: { label: string; href: string }[];
}

interface ProjectsViewProps {
  projects: ProjectsListProject[];
  nextCursor: string | null;
  query: string;
  state: ProjectsListState;
  /** Empty, unfiltered Open view only: the other views that hold projects. */
  otherViews?: ProjectsListState[];
  /** Other views the filter matches when this one has none. */
  otherMatches?: ProjectsListState[];
  initialCreateProjectOpen: boolean;
  createProjectModalResetKey: string;
  labels: ProjectsViewLabels;
  /** Recent activity, under the list. The page passes it for Open only. */
  column?: ReactNode;
}

function ProjectsMobileCreateFabSlot() {
  const { handleOpen } = useCreateProjectModal();
  const t = useTranslations("App.Projects");

  return (
    <ListMobileCreateFab
      ariaLabel={t("createProjectFab")}
      onOpen={handleOpen}
    />
  );
}

function browseListKey(
  query: string,
  state: ProjectsListState,
  projects: ProjectsListProject[],
) {
  return `${query}|${state}|${projects
    .map(
      // A close's status changes without touching the project itself.
      (project) =>
        `${project.id}:${project.updatedAt}:${project.starredAt ?? ""}:${JSON.stringify(project.closeStatus ?? null)}`,
    )
    .join("|")}`;
}

export function ProjectsView({
  projects,
  nextCursor,
  query,
  state,
  otherViews = [],
  otherMatches = [],
  initialCreateProjectOpen,
  createProjectModalResetKey,
  labels,
  column,
}: ProjectsViewProps) {
  const t = useTranslations("App.Projects");
  const columns: ProjectListColumn[] = [
    {
      id: "tasks",
      label: t("list.stats.tasks"),
      className: "hidden w-36 @5xl/list:table-cell",
    },
    {
      id: "activity",
      label: labels.lastActivity,
      className: "hidden w-48 @xl/list:table-cell",
    },
  ];
  const listKey = browseListKey(query, state, projects);
  const [items, setItems] = useState(projects);
  const [cursor, setCursor] = useState(nextCursor);
  const [itemsKey, setItemsKey] = useState(listKey);
  const [isPending, startTransition] = useTransition();
  // The Open/Hidden/Closed switch and the filter refetch on the server; until
  // the new list arrives the old rows stay, so mark them as stale.
  const [isSwitching, startSwitch] = useTransition();
  // Reset appended pages when the server list changes, without remounting
  // the filter (a `key` on this view was stealing focus after every `q`).
  if (itemsKey !== listKey) {
    setItemsKey(listKey);
    setItems(projects);
    setCursor(nextCursor);
  }
  // The typed text leads the URL by the debounce; until the server list for it
  // lands, narrow the rows already loaded.
  const [typed] = useQueryState("q", { defaultValue: "" });
  const stale = typed.trim() !== query.trim();
  const shown = useMemo(
    () =>
      previewSearchHits(items, typed, stale, (project) => ({
        primary: [project.name],
        secondary: [project.identifier, project.briefing],
      })),
    [items, typed, stale],
  );
  const hasLoadedProjects = shown.length > 0;
  const staleClass = cn(
    "transition-opacity duration-150 motion-reduce:transition-none",
    isSwitching && "pointer-events-none opacity-50",
    searchResultsClass(stale && !isSwitching),
  );
  const isFiltering = query.length > 0 || typed.trim().length > 0;
  // While the typed text leads the server list, an empty preview means no loaded match, not the end of the list.
  const showEmptyState = !hasLoadedProjects && (cursor === null || stale);
  const emptyMessage: ListMessage | null = !showEmptyState
    ? null
    : isFiltering
      ? otherMatches.length > 0 && !stale
        ? {
            title: labels.noMatchesIn[state],
            description: labels.elsewhere,
            actions: otherMatches.map((other) => ({
              label: labels.showIn[other],
              href: projectsHref(other, query),
            })),
          }
        : { title: labels.noMatches }
      : state === "closed"
        ? labels.emptyClosed
        : state === "hidden"
          ? labels.emptyHidden
          : otherViews.length === 0
            ? labels.empty
            : otherViews.includes("hidden")
              ? {
                  ...labels.noOpen,
                  actions: otherViews.map((other) => ({
                    label: labels.showIn[other],
                    href: projectsHref(other, ""),
                  })),
                }
              : {
                  ...labels.onlyClosed,
                  actions: [
                    {
                      label: labels.onlyClosed.action,
                      href: projectsHref("closed", ""),
                    },
                  ],
                };

  // Nothing in any view: there is nothing to search or switch between yet.
  const isFirstUse = emptyMessage === labels.empty;

  function handleLoadMore() {
    if (!cursor || isPending) return;

    startTransition(async () => {
      try {
        const result = await loadMoreProjects({ cursor, query, state });
        setItems((prev) => appendUniqueProjects(prev, result.projects));
        setCursor(result.nextCursor);
      } catch {
        toast.error(labels.loadMoreError);
      }
    });
  }

  return (
    <CreateProjectModalProvider
      key={createProjectModalResetKey}
      initialOpen={initialCreateProjectOpen}
    >
      <div className={LIST_MOBILE_CREATE_FAB_CLEARANCE}>
        <PageHeader
          title={t("title")}
          // The first empty page holds the button itself.
          actions={
            isFirstUse ? null : (
              <AddProjectButton
                label={labels.newProject}
                className="hidden md:inline-flex"
              />
            )
          }
          search={
            hasLoadedProjects || isFiltering ? (
              <ProjectsFilter
                labels={labels.filter}
                startTransition={startSwitch}
                loading={isSwitching}
              />
            ) : null
          }
          tabs={
            isFirstUse ? null : (
              <ProjectsStateToggle
                labels={labels.state}
                pending={isSwitching}
                startTransition={startSwitch}
              />
            )
          }
        />
        <div className="flex min-w-0 flex-col gap-5">
          <div
            data-testid="projects-browse"
            aria-busy={isSwitching || undefined}
            className="relative"
          >
            {isSwitching ? (
              <ButtonLoadingBar label="" className="top-0 bottom-auto" />
            ) : (
              <SearchResultsLoadingBar loading={stale} />
            )}
            {hasLoadedProjects ? (
              <ListTable
                label={t("title")}
                title={t("list.columns.name")}
                columns={columns}
                actionsLabel={labels.actions.moreActions}
                className={staleClass}
                footer={
                  cursor ? (
                    <Button
                      variant="outline"
                      className="w-full"
                      onClick={handleLoadMore}
                      loading={isPending}
                    >
                      {labels.loadMore}
                    </Button>
                  ) : null
                }
              >
                {shown.map((project) => (
                  <ProjectListItem
                    key={project.id}
                    project={project}
                    columns={columns}
                    hidden={state === "hidden"}
                    labels={labels}
                  />
                ))}
              </ListTable>
            ) : emptyMessage ? (
              <div
                data-testid={
                  isFiltering ? "projects-no-matches" : "projects-empty"
                }
                className={staleClass}
              >
                <PageEmpty
                  kind={isFiltering ? "none" : "first"}
                  title={emptyMessage.title}
                  description={
                    emptyMessage.description ??
                    t("list.filter.noMatchesDescription")
                  }
                  action={
                    isFirstUse ? (
                      <AddProjectButton
                        label={labels.newProject}
                        variant="primary"
                      />
                    ) : (
                      emptyMessage.actions?.map((action) => (
                        <Button key={action.href} asChild variant="outline">
                          <Link href={action.href}>{action.label}</Link>
                        </Button>
                      ))
                    )
                  }
                />
              </div>
            ) : null}
          </div>
          {isFirstUse ? null : column}
        </div>
      </div>
      {isFirstUse ? null : <ProjectsMobileCreateFabSlot />}
      <CreateProjectModal />
    </CreateProjectModalProvider>
  );
}

/** A view of the list, with the filter kept. Open is the default view. */
function projectsHref(state: ProjectsListState, query: string) {
  const params = new URLSearchParams();
  if (state !== "open") params.set("state", state);
  if (query) params.set("q", query);
  const search = params.toString();
  return search ? `/projects?${search}` : "/projects";
}

function appendUniqueProjects(
  prev: ProjectsListProject[],
  next: ProjectsListProject[],
) {
  const existingIds = new Set(prev.map((project) => project.id));
  const uniqueProjects = next.filter((project) => !existingIds.has(project.id));
  return [...prev, ...uniqueProjects];
}
