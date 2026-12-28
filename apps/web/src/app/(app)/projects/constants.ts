import type {
  GetProjectsData,
  ProjectCloseStatus,
  ProjectListItem,
} from "@sokosumi/core-client";

export const PROJECTS_PAGE_LIMIT = 20;

/**
 * The Projects list shows one state at a time, in `?state=`. Open is the
 * default and covers closing and close-failed projects; only a finished close
 * (`closedAt`) moves a project to Closed. Hidden is the reader's own Hidden
 * projects (ADR 0036); one both Closed and Hidden lists under Closed.
 */
export const PROJECTS_LIST_STATES = [
  "open",
  "hidden",
  "closed",
] as const satisfies ReadonlyArray<
  NonNullable<NonNullable<GetProjectsData["query"]>["state"]>
>;
export type ProjectsListState = (typeof PROJECTS_LIST_STATES)[number];

/**
 * A listed project. A closing project (`closingAt`, no `closedAt`) also
 * carries what its close still owes; null when that read failed.
 */
export type ProjectsListProject = ProjectListItem & {
  closeStatus?: Pick<
    ProjectCloseStatus,
    "state" | "owedOccurrenceCount"
  > | null;
};

/**
 * Pinned projects lead the Open view. A Closed card has no Pin to sort by,
 * and a Hidden project has none: hiding unpins it.
 */
export function projectsListStateQuery(state: ProjectsListState) {
  return { state, pinnedFirst: state === "open" };
}

/**
 * Projects index + Instant shell. Keep app-main `p-4` with no extra page
 * horizontal pad (do not `-mx-4` here).
 */
export const PROJECTS_PAGE_SHELL_CLASS = "w-full";

/**
 * Full-width shell for the studio, Social and project detail pages.
 *
 * Full available width, deliberately. The application shell's own `p-4`
 * remains the only horizontal padding; each page caps its own reading column
 * where its content is prose, rather than the shell capping all of them.
 */
export const PROJECTS_WORKSPACE_SHELL_CLASS = "w-full min-w-0";

/** Rows each Workspace column panel loads, and shows from `xl`. */
export const WORKSPACE_COLUMN_ROWS = 5;

/** Rows each panel shows on a narrower page (under `xl`). */
export const WORKSPACE_COLUMN_STACKED_ROWS = 3;

/** The date without the time, as the phone's Properties line shows it. */
export const PROJECT_LINE_DATE = { month: "short", day: "numeric" } as const;
