"use client";

import type { ProjectListItem, SokosumiNetwork } from "@sokosumi/core-client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useDebounce } from "use-debounce";
import { orderSidebarProjects } from "@/app/components/sidebar/components/order-sidebar-projects";
import { getEnvPublicConfig } from "@/config/env.public";
import { useCoreNetwork } from "@/contexts/core-network-context";
import {
  pinnedProjectsQueryOptions,
  usePinnedProjects,
} from "@/hooks/use-pinned-projects";
import {
  type RecentProjectsScope,
  useRecentProjectIds,
} from "@/hooks/use-recent-projects";
import { useSession } from "@/lib/auth/auth.client";
import { networkQueryKey } from "@/lib/network/network-query-key";
import { fetchScopeList } from "@/lib/project-scope-list.client";
import { useRememberedWebsite } from "./use-remember-website";

/** One switcher row. Closed and Hidden projects never become one. */
export interface ScopeProject {
  id: string;
  name: string;
  logo: string | null;
  /** A CMO Project; a pick that creates inside a Project leaves it out. */
  cmo?: boolean;
}

interface MaybeClosed extends ScopeProject {
  closedAt?: Date | string | null;
}

/** The project a trigger names, which may be a Closed project. */
export interface SelectedScopeProject extends ScopeProject {
  closed: boolean;
}

function isOpen(project: MaybeClosed): boolean {
  return project.closedAt == null;
}

function toRow({ id, name, logo, cmo }: ScopeProject): ScopeProject {
  return { id, name, logo, cmo };
}

function toSelected(project: MaybeClosed): SelectedScopeProject {
  return { ...toRow(project), closed: !isOpen(project) };
}

export function useWorkspaceScope(): RecentProjectsScope | null {
  const { data: session, isPending, error } = useSession();
  if (!session || isPending || error) return null;
  return {
    userId: session.user.id,
    organizationId: session.session.activeOrganizationId ?? null,
  };
}

/** Root of the switcher list's cache key, for a refresh after a Hide. */
export const SCOPE_PAGE_QUERY_KEY = "project-scope-page";

function pageQueryKey(
  scope: RecentProjectsScope | null,
  query: string,
  network: SokosumiNetwork,
) {
  return networkQueryKey(network, [
    SCOPE_PAGE_QUERY_KEY,
    scope?.userId ?? null,
    scope?.organizationId ?? null,
    query,
  ] as const);
}

interface ScopePage {
  projects: ProjectListItem[];
  /** Null once this page holds every project the search can match. */
  nextCursor: string | null;
}

function pageQueryOptions(
  scope: RecentProjectsScope | null,
  query: string,
  network: SokosumiNetwork,
) {
  return {
    queryKey: pageQueryKey(scope, query, network),
    queryFn: ({ signal }: { signal: AbortSignal }) => {
      if (!scope) throw new Error("No workspace scope");
      const search = query ? `?q=${encodeURIComponent(query)}` : "";
      return fetchScopeList<ScopePage>(
        `/api/project-scope${search}`,
        scope,
        signal,
        network,
      );
    },
    enabled: scope != null,
    retry: false,
    refetchOnWindowFocus: false,
  };
}

/** Never guess between projects, and never pick a hidden, closed or CMO project for creation. */
function useProjectSuggestion(projectId: string | null, enabled: boolean) {
  const scope = useWorkspaceScope();
  const network = useCoreNetwork();
  const page = useQuery({
    ...pageQueryOptions(scope, "", network),
    enabled: enabled && scope !== null,
  });
  if (!enabled || !scope || !page.data || page.isError) return {};
  const open = page.data.projects.filter(
    (row) => isOpen(row) && !row.cmo && !row.closingAt,
  );
  const complete = page.data.nextCursor === null;
  const project = projectId
    ? open.find((row) => row.id === projectId)
    : complete && open.length === 1
      ? open[0]
      : undefined;
  return {
    project,
    empty: complete && page.data.projects.length === 0,
    refreshing: page.isFetching,
  };
}

export function useSuggestedProject(
  projectId: string | null,
  enabled: boolean,
) {
  const { project, refreshing } = useProjectSuggestion(projectId, enabled);
  return refreshing ? undefined : project;
}

export function useProjectDefaults(projectId: string | null, enabled: boolean) {
  const { project, empty } = useProjectSuggestion(projectId, enabled);
  const recent = useRememberedWebsite();
  const website = enabled
    ? (project?.websiteUrl ?? (projectId ? undefined : recent))
    : undefined;
  // Only an empty workspace gets a title. A deliberate second project needs its own name.
  const name =
    empty && website
      ? URL.parse(website)?.hostname.replace(/^www\./, "")
      : undefined;
  return { website, name };
}

export function useSuggestedWebsite(projectId: string | null, enabled = true) {
  return useProjectDefaults(projectId, enabled).website;
}

export function useHasAnyScopeProject() {
  const scope = useWorkspaceScope();
  const network = useCoreNetwork();
  const firstPage = useQuery(pageQueryOptions(scope, "", network));
  const pinned = usePinnedProjects(scope);
  const hasProjects =
    (firstPage.data?.projects ?? []).some(isOpen) ||
    (pinned.data ?? []).some(isOpen);
  const isPending =
    scope == null || firstPage.isPending || (!hasProjects && pinned.isPending);

  return { isPending, hasProjects: !isPending && hasProjects };
}

/**
 * Starts the menu's reads before it opens, from a hover or focus on the
 * trigger, so the list is there when it does.
 */
export function usePrefetchScopeProjects(): () => void {
  const queryClient = useQueryClient();
  const scope = useWorkspaceScope();
  const network = useCoreNetwork();
  return () => {
    if (!scope) return;
    void queryClient.prefetchQuery(pageQueryOptions(scope, "", network));
    void queryClient.prefetchQuery(pinnedProjectsQueryOptions(scope));
  };
}

function matches(project: ScopeProject, needle: string): boolean {
  return project.name.toLowerCase().includes(needle);
}

/** Same user and workspace; the search part of the key may differ. */
function isSameScope(
  previous: readonly unknown[],
  next: ReturnType<typeof pageQueryKey>,
): boolean {
  return (
    previous.length === next.length &&
    next.slice(0, -1).every((part, index) => previous[index] === part)
  );
}

/** Root of the scoped project's cache key, for a refresh after navigation. */
export const SCOPE_SELECTED_QUERY_KEY = "project-scope-selected";

/**
 * Reads one project through a Route Handler, not a server action: triggers
 * read it on mount, and Next serializes server actions per session.
 */
async function fetchScopeProject(
  projectId: string,
): Promise<MaybeClosed | null> {
  const response = await fetch(
    `/api/project-scope/${encodeURIComponent(projectId)}`,
    { credentials: "same-origin", cache: "no-store" },
  );
  if (!response.ok) {
    throw new Error(`Project scope read failed: ${response.status}`);
  }
  const body = (await response.json()) as { project: MaybeClosed | null };
  return body.project;
}

function useSelectedProjectQuery(
  selectedProjectId: string | null,
  loaded: ScopeProject[],
) {
  const scope = useWorkspaceScope();
  const network = useCoreNetwork();
  // Rows an open menu already loaded; never a fetch of its own.
  const cachedPage = useQueryClient().getQueryData<ScopePage>(
    pageQueryKey(scope, "", network),
  );
  const listed =
    selectedProjectId == null
      ? undefined
      : [...loaded, ...(cachedPage?.projects ?? [])].find(
          (project) => project.id === selectedProjectId,
        );

  const selected = useQuery({
    queryKey: [
      SCOPE_SELECTED_QUERY_KEY,
      network,
      scope?.userId ?? null,
      scope?.organizationId ?? null,
      selectedProjectId,
    ],
    queryFn: () => {
      if (!selectedProjectId) throw new Error("No project selected");
      return fetchScopeProject(selectedProjectId);
    },
    // Always asked, even when a list has the row: a rename shows up here
    // once the guard marks this stale on navigation.
    enabled: selectedProjectId != null && scope != null,
    retry: false,
    refetchOnWindowFocus: false,
  });

  return { listed, selected };
}

/**
 * True once Core says the scoped project is not in this workspace, as after
 * a workspace switch that kept the URL, or a stale shared link.
 */
export function useIsUnknownScopeProject(
  selectedProjectId: string | null,
): boolean {
  const { selected } = useSelectedProjectQuery(selectedProjectId, []);
  // Core's last answer: a failed refetch keeps it.
  return selected.data === null;
}

/**
 * The one project a trigger names. It reads that project alone, so a closed
 * menu loads no list; rows already loaded name it in the meantime.
 */
export function useSelectedScopeProject(
  selectedProjectId: string | null,
  loaded: ScopeProject[] = [],
): SelectedScopeProject | null {
  const { listed, selected } = useSelectedProjectQuery(
    selectedProjectId,
    loaded,
  );
  // Core's answer wins, and a failed refetch keeps the last one. A listed row
  // names the project while it loads.
  if (selected.data !== undefined) {
    return selected.data ? toSelected(selected.data) : null;
  }
  return listed ? toSelected(listed) : null;
}

/**
 * Everything a project switcher lists, as one list: Pinned projects, then
 * recently visited, then the workspace's projects in Core's activity order.
 * A search asks Core, so it reaches past the first page.
 */
export function useScopeProjects({
  search,
  selectedProjectId,
}: {
  search: string;
  selectedProjectId: string | null;
}) {
  const scope = useWorkspaceScope();
  const network = useCoreNetwork();
  const pinned = usePinnedProjects(scope);
  const visitedIds = useRecentProjectIds(scope);
  // One Core search per pause in typing, not one per keystroke.
  const typed = search.trim();
  const [query] = useDebounce(
    typed,
    getEnvPublicConfig().NEXT_PUBLIC_KEYBOARD_INPUT_DEBOUNCE_TIME,
  );

  const firstPage = useQuery(pageQueryOptions(scope, "", network));
  // A workspace whose projects all fit on the first page never asks Core to
  // search: the rows already here are every possible match.
  const complete = firstPage.data?.nextCursor === null;
  const coreQuery = complete ? "" : query;
  const searchPage = useQuery({
    ...pageQueryOptions(scope, coreQuery, network),
    enabled: scope != null && coreQuery.length > 0,
    // Keep rows while a search refines, never across a workspace switch: an
    // old workspace's project would still be clickable.
    placeholderData: (previous, previousQuery) =>
      previousQuery &&
      isSameScope(
        previousQuery.queryKey,
        pageQueryKey(scope, coreQuery, network),
      )
        ? previous
        : undefined,
  });

  const pinnedProjects = (pinned.data ?? []).filter(isOpen).map(toRow);
  const firstPageProjects = (firstPage.data?.projects ?? [])
    .filter(isOpen)
    .map(toRow);

  const pinnedIds = pinnedProjects.map((project) => project.id);

  // Every keystroke filters the rows already loaded at once; Core's answer,
  // when one is needed, replaces them once it matches what was typed.
  const needle = typed.toLowerCase();
  const coreAnswered =
    coreQuery.length > 0 &&
    coreQuery === typed &&
    searchPage.data !== undefined &&
    !searchPage.isPlaceholderData;
  const known = [
    ...new Map(
      [...firstPageProjects, ...pinnedProjects].map((project) => [
        project.id,
        project,
      ]),
    ).values(),
  ];
  const matched = !typed
    ? known
    : coreAnswered
      ? (searchPage.data?.projects ?? []).filter(isOpen).map(toRow)
      : known.filter((project) => matches(project, needle));

  const selectedProject = useSelectedScopeProject(selectedProjectId, known);

  return {
    /**
     * The one list, or the matches for the search, in the same order. No
     * cap: the list scrolls, so every Pinned and recently visited project
     * leads and the rest follow in Core's order.
     */
    rows: orderSidebarProjects({
      projects: matched,
      pinnedIds,
      visitedIds,
      cap: Number.POSITIVE_INFINITY,
    }).rows,
    /** Rows that carry the pin mark. */
    pinnedIds: new Set(pinnedIds),
    selectedProject,
    isSearching: typed.length > 0,
    /** Core has not answered the typed search yet; local matches show meanwhile. */
    isSearchPending: typed.length > 0 && !complete && !coreAnswered,
    isPending: scope == null || firstPage.isPending || pinned.isPending,
    isError: firstPage.isError || searchPage.isError || pinned.isError,
    refetch() {
      void firstPage.refetch();
      if (coreQuery) void searchPage.refetch();
      void pinned.refetch();
    },
  };
}
