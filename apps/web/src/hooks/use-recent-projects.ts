"use client";

import { createVisitLog, type VisitLogScope } from "./visit-log";

/**
 * The reader's project visit log, newest first, stored per browser, user, and
 * workspace. The sidebar's Projects disclosure ranks by this so the list
 * stops reshuffling under the reader: Core sorts projects by latest activity,
 * which means a teammate's task can move your sidebar.
 *
 * Visits are derived and per-device on purpose — losing them on another
 * browser costs nothing, unlike a pin the reader placed by hand. They must
 * not leak across users or workspaces on a shared browser: the query is
 * already scoped; this log matches that key.
 *
 * The project detail route records a visit; everything else only reads.
 */
const recentProjects = createVisitLog<string>({
  prefix: "sokosumi.sidebar.recent-projects.v1",
  /** Deep enough to outlive the row cap as projects come and go. */
  cap: 20,
  parseItem: (item) => (typeof item === "string" ? item : null),
  keyOf: (id) => id,
});

export type RecentProjectsScope = VisitLogScope;

export const recentProjectsStorageKey = recentProjects.storageKey;

/** Newest visit first, each project once. Pure — no storage. */
export const appendProjectVisit = recentProjects.append;

/** Distinct project ids for this user and workspace, most recently opened first. */
export const useRecentProjectIds = recentProjects.useLog;

export function recordProjectVisit(
  projectId: string,
  scope: RecentProjectsScope,
): void {
  recentProjects.record(projectId, scope);
}
