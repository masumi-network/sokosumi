import type { useScopeProjects } from "./use-scope-projects";

/** The scoped-project Route Handler naming "Acme" (p-1) as a Closed project. */
export function closedScopeProjectResponse(): Promise<Response> {
  return Promise.resolve(
    Response.json({
      project: {
        id: "p-1",
        name: "Acme",
        logo: null,
        closedAt: "2026-09-01T00:00:00.000Z",
      },
    }),
  );
}

/** What `useScopeProjects` returns once it loaded; "Acme" (p-1) by default. */
export function scopeProjectsState(
  overrides: Partial<ReturnType<typeof useScopeProjects>> = {},
): ReturnType<typeof useScopeProjects> {
  return {
    rows: [{ id: "p-1", name: "Acme", logo: null }],
    pinnedIds: new Set(),
    selectedProject: null,
    isSearching: false,
    isSearchPending: false,
    isPending: false,
    isError: false,
    refetch: () => undefined,
    ...overrides,
  };
}
