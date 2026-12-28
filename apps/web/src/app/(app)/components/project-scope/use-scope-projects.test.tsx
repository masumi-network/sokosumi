import type { SokosumiNetwork } from "@sokosumi/core-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreNetworkProvider } from "@/contexts/core-network-context";

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  loadPinned: vi.fn(),
  loadOne: vi.fn(),
  organizationId: { current: "org-a" },
  userId: { current: "user-1" },
  signedOut: { current: false },
}));

vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: mocks.signedOut.current
      ? null
      : {
          user: { id: mocks.userId.current },
          session: { activeOrganizationId: mocks.organizationId.current },
        },
    isPending: false,
    error: null,
  }),
}));
vi.mock("@/lib/project-scope-list.client", () => ({
  // The two Route Handler reads, as the old action calls the tests assert.
  fetchScopeList: (
    path: string,
    expectedScope: { userId: string; organizationId: string | null },
  ) => {
    if (path.startsWith("/api/project-scope/pinned")) {
      return mocks.loadPinned({ expectedScope });
    }
    const query = new URL(path, "http://test").searchParams.get("q");
    return mocks.load({
      cursor: null,
      query: query ?? undefined,
      expectedScope,
    });
  },
}));

import { recordProjectVisit } from "@/hooks/use-recent-projects";
import { useRememberWebsite } from "./use-remember-website";

import {
  SCOPE_SELECTED_QUERY_KEY,
  useHasAnyScopeProject,
  useIsUnknownScopeProject,
  useScopeProjects,
  useSelectedScopeProject,
  useSuggestedWebsite,
} from "./use-scope-projects";

function project(id: string, name: string) {
  return { id, name, logo: null, closedAt: null };
}

function wrapper(
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
      mutations: { gcTime: Number.POSITIVE_INFINITY },
    },
  }),
) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

/** The Route Handler failing, as in a Core outage. */
function failingRouteHandler() {
  return Promise.resolve(new Response(null, { status: 502 }));
}

/** The one selected-project read in the cache, as the stale guard sees it. */
function selectedRead(client: QueryClient) {
  const [query] = client
    .getQueryCache()
    .findAll({ queryKey: [SCOPE_SELECTED_QUERY_KEY] });
  if (!query) throw new Error("No selected-project read");
  return query.state;
}

const DEBOUNCE_WAIT = { timeout: 3000 };

/** The Route Handler, answering with whatever `loadOne` gives for the id. */
function routeHandler(url: string) {
  const projectId = decodeURIComponent(url.split("/").pop() ?? "");
  return Promise.resolve(Response.json({ project: mocks.loadOne(projectId) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn(routeHandler));
  localStorage.clear();
  mocks.organizationId.current = "org-a";
  mocks.userId.current = "user-1";
  mocks.signedOut.current = false;
  mocks.loadPinned.mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("website suggestions", () => {
  it("keeps just the origin of a new audit, scoped to the same reader and network", async () => {
    mocks.load.mockResolvedValue({ projects: [], nextCursor: null });
    let network: SokosumiNetwork = "mainnet";
    const Wrapper = wrapper();
    const view = renderHook(
      () => ({
        save: useRememberWebsite(),
        website: useSuggestedWebsite(null),
      }),
      {
        wrapper: ({ children }) => (
          <CoreNetworkProvider network={network}>
            <Wrapper>{children}</Wrapper>
          </CoreNetworkProvider>
        ),
      },
    );
    act(() =>
      view.result.current.save("https://example.org/a?token=abc#section"),
    );
    expect(view.result.current.website).toBe("https://example.org");
    network = "preprod";
    view.rerender();
    expect(view.result.current.website).toBeUndefined();
    network = "mainnet";
    mocks.organizationId.current = "org-b";
    view.rerender();
    expect(view.result.current.website).toBeUndefined();
    mocks.organizationId.current = "org-a";
    mocks.userId.current = "user-2";
    view.rerender();
    expect(view.result.current.website).toBeUndefined();
  });

  it("does not guess between projects, and never shows another project’s site on a scoped page", async () => {
    mocks.load.mockResolvedValue({
      projects: [
        { ...project("p-one", "One"), websiteUrl: "https://one.example" },
        { ...project("p-two", "Two"), websiteUrl: "https://two.example" },
      ],
      nextCursor: null,
    });
    const view = renderHook((id: string | null) => useSuggestedWebsite(id), {
      wrapper: wrapper(),
      initialProps: "p-two" as string | null,
    });
    await waitFor(() =>
      expect(view.result.current).toBe("https://two.example"),
    );
    view.rerender("p-gone");
    expect(view.result.current).toBeUndefined();
    view.rerender(null);
    expect(view.result.current).toBeUndefined();
  });
});

describe("useHasAnyScopeProject", () => {
  it("stays pending without a workspace and asks Core nothing", () => {
    mocks.signedOut.current = true;
    const { result } = renderHook(() => useHasAnyScopeProject(), {
      wrapper: wrapper(),
    });

    expect(result.current).toEqual({ isPending: true, hasProjects: false });
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.loadPinned).not.toHaveBeenCalled();
  });

  it("stays pending until the first page answers, even with an open Pin", async () => {
    let resolvePage: (value: unknown) => void = () => {};
    mocks.load.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePage = resolve;
        }),
    );
    mocks.loadPinned.mockResolvedValue([project("p-1", "Pinned")]);
    const { result } = renderHook(() => useHasAnyScopeProject(), {
      wrapper: wrapper(),
    });

    await waitFor(() => expect(mocks.loadPinned).toHaveBeenCalledTimes(1));
    expect(result.current).toEqual({ isPending: true, hasProjects: false });

    resolvePage({ projects: [], nextCursor: null });
    await waitFor(() =>
      expect(result.current).toEqual({ isPending: false, hasProjects: true }),
    );
  });

  it("waits for Pins before declaring an empty first page empty", async () => {
    let resolvePinned: (value: unknown) => void = () => {};
    mocks.load.mockResolvedValue({ projects: [], nextCursor: null });
    mocks.loadPinned.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePinned = resolve;
        }),
    );
    const { result } = renderHook(() => useHasAnyScopeProject(), {
      wrapper: wrapper(),
    });

    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(1));
    expect(result.current).toEqual({ isPending: true, hasProjects: false });

    resolvePinned([project("p-1", "Pinned")]);
    await waitFor(() =>
      expect(result.current).toEqual({ isPending: false, hasProjects: true }),
    );
  });

  it.each([
    { label: "an empty workspace", projects: [], pinned: [], expected: false },
    {
      label: "only Closed projects",
      projects: [{ ...project("c-1", "Closed"), closedAt: "2026-09-01" }],
      pinned: [{ ...project("p-1", "Closed Pin"), closedAt: "2026-09-01" }],
      expected: false,
    },
    {
      label: "an open first-page project",
      projects: [project("a-1", "Alpha")],
      pinned: [],
      expected: true,
    },
    {
      label: "an open Pin outside the first page",
      projects: [],
      pinned: [project("p-1", "Pinned")],
      expected: true,
    },
  ])("reports $label", async ({ projects, pinned, expected }) => {
    mocks.load.mockResolvedValue({ projects, nextCursor: null });
    mocks.loadPinned.mockResolvedValue(pinned);
    const { result } = renderHook(() => useHasAnyScopeProject(), {
      wrapper: wrapper(),
    });

    await waitFor(() =>
      expect(result.current).toEqual({
        isPending: false,
        hasProjects: expected,
      }),
    );
  });

  it("reuses the menu's first-page and Pinned reads", async () => {
    mocks.load.mockResolvedValue({
      projects: [project("a-1", "Alpha")],
      nextCursor: null,
    });
    const { result } = renderHook(
      () => ({
        available: useHasAnyScopeProject(),
        menu: useScopeProjects({ search: "", selectedProjectId: null }),
      }),
      { wrapper: wrapper() },
    );

    await waitFor(() =>
      expect(result.current.available.hasProjects).toBe(true),
    );
    expect(result.current.menu.rows).toEqual([
      { id: "a-1", name: "Alpha", logo: null },
    ]);
    expect(mocks.load).toHaveBeenCalledTimes(1);
    expect(mocks.loadPinned).toHaveBeenCalledTimes(1);
  });
});

describe("useScopeProjects", () => {
  it("never shows the old workspace's projects after a switch", async () => {
    let resolveB: (value: unknown) => void = () => {};
    mocks.load.mockImplementation(
      ({ expectedScope }: { expectedScope: { organizationId: string } }) =>
        expectedScope.organizationId === "org-a"
          ? Promise.resolve({
              projects: [project("a-1", "Alpha")],
              nextCursor: null,
            })
          : new Promise((resolve) => {
              resolveB = resolve;
            }),
    );
    const { result, rerender } = renderHook(
      () => useScopeProjects({ search: "", selectedProjectId: null }),
      { wrapper: wrapper() },
    );
    await waitFor(() => expect(result.current.rows).toHaveLength(1));

    mocks.organizationId.current = "org-b";
    rerender();

    // Workspace B is still loading: nothing from A may stay clickable.
    expect(result.current.rows).toEqual([]);
    expect(result.current.isPending).toBe(true);
    resolveB({ projects: [project("b-1", "Beta")], nextCursor: null });
    await waitFor(() =>
      expect(result.current.rows.map(({ id }) => id)).toEqual(["b-1"]),
    );
  });

  it("reports a search Core has not answered yet", async () => {
    let resolveSearch: (value: unknown) => void = () => {};
    mocks.load.mockImplementation(({ query }: { query?: string }) =>
      query
        ? new Promise((resolve) => {
            resolveSearch = resolve;
          })
        : Promise.resolve({
            projects: [project("a-1", "Alpha"), project("farm-1", "Farm")],
            nextCursor: "page-2",
          }),
    );
    const { result, rerender } = renderHook(
      ({ search }) => useScopeProjects({ search, selectedProjectId: null }),
      { wrapper: wrapper(), initialProps: { search: "" } },
    );
    await waitFor(() => expect(result.current.rows).toHaveLength(2));
    expect(result.current.isSearchPending).toBe(false);

    rerender({ search: "far" });
    // The pause in typing has not ended; the loaded rows answer meanwhile.
    expect(result.current.isSearchPending).toBe(true);
    expect(result.current.rows.map(({ id }) => id)).toEqual(["farm-1"]);

    await waitFor(
      () =>
        expect(mocks.load).toHaveBeenCalledWith(
          expect.objectContaining({ query: "far" }),
        ),
      DEBOUNCE_WAIT,
    );
    // Core is asked: the loaded matches stay until it answers.
    expect(result.current.isPending).toBe(false);
    expect(result.current.isSearchPending).toBe(true);
    expect(result.current.rows.map(({ id }) => id)).toEqual(["farm-1"]);

    resolveSearch({ projects: [project("far-1", "Far")], nextCursor: null });
    await waitFor(() => expect(result.current.isSearchPending).toBe(false));
    expect(result.current.rows.map(({ id }) => id)).toEqual(["far-1"]);
  });

  it("reports a failed Pinned read, and Retry asks both reads again", async () => {
    mocks.load.mockResolvedValue({
      projects: [project("a-1", "Alpha")],
      nextCursor: null,
    });
    mocks.loadPinned.mockRejectedValueOnce(new Error("Core down"));
    const { result } = renderHook(
      () => useScopeProjects({ search: "", selectedProjectId: null }),
      { wrapper: wrapper() },
    );

    // The page answered; the Pinned read alone failed.
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.rows.map(({ id }) => id)).toEqual(["a-1"]);
    expect(mocks.load).toHaveBeenCalledTimes(1);
    expect(mocks.loadPinned).toHaveBeenCalledTimes(1);

    result.current.refetch();

    await waitFor(() => expect(result.current.isError).toBe(false));
    expect(mocks.load).toHaveBeenCalledTimes(2);
    expect(mocks.loadPinned).toHaveBeenCalledTimes(2);
  });

  it("lists Pinned projects first, then recently visited, then Core's order", async () => {
    mocks.load.mockResolvedValue({
      projects: [
        project("a-1", "Alpha"),
        project("p-1", "Pinned One"),
        project("v-1", "Visited"),
        project("p-2", "Pinned Two"),
      ],
      nextCursor: null,
    });
    // Core lists Pins by starredAt ascending: p-2 was pinned first.
    mocks.loadPinned.mockResolvedValue([
      project("p-2", "Pinned Two"),
      project("p-1", "Pinned One"),
    ]);
    recordProjectVisit("v-1", { userId: "user-1", organizationId: "org-a" });
    const { result } = renderHook(
      () => useScopeProjects({ search: "", selectedProjectId: null }),
      { wrapper: wrapper() },
    );

    await waitFor(() =>
      expect(result.current.rows.map(({ id }) => id)).toEqual([
        "p-2",
        "p-1",
        "v-1",
        "a-1",
      ]),
    );
    expect([...result.current.pinnedIds]).toEqual(["p-2", "p-1"]);
  });

  it("leads with every recently visited project, with no cap", async () => {
    const visited = Array.from({ length: 12 }, (_, i) =>
      project(`v-${i}`, `Visited ${i}`),
    );
    mocks.load.mockResolvedValue({
      projects: [project("a-1", "Alpha"), ...visited],
      nextCursor: null,
    });
    for (const { id } of visited) {
      recordProjectVisit(id, { userId: "user-1", organizationId: "org-a" });
    }
    const { result } = renderHook(
      () => useScopeProjects({ search: "", selectedProjectId: null }),
      { wrapper: wrapper() },
    );

    await waitFor(() => expect(result.current.rows).toHaveLength(13));
    expect(result.current.rows.at(-1)?.id).toBe("a-1");
  });
});

describe("useSelectedScopeProject", () => {
  it("names the project from the menu's cached page before Core answers", async () => {
    let resolveRead: (response: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveRead = resolve;
          }),
      ),
    );
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
        mutations: { gcTime: Number.POSITIVE_INFINITY },
      },
    });
    // The workspace page an open menu loaded earlier.
    client.setQueryData(["project-scope-page", "user-1", "org-a", ""], {
      projects: [project("p-1", "Cached Name")],
      nextCursor: null,
    });
    const { result } = renderHook(() => useSelectedScopeProject("p-1"), {
      wrapper: wrapper(client),
    });

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(result.current?.name).toBe("Cached Name");
    expect(mocks.load).not.toHaveBeenCalled();

    resolveRead(Response.json({ project: project("p-1", "Fresh Name") }));
    await waitFor(() => expect(result.current?.name).toBe("Fresh Name"));
  });

  it("asks Core nothing until a session names the workspace", async () => {
    mocks.signedOut.current = true;
    // Let an enabled mount read reach fetch before asserting no request.
    const { result } = await act(async () =>
      renderHook(() => useSelectedScopeProject("p-1"), { wrapper: wrapper() }),
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.loadOne).not.toHaveBeenCalled();
    expect(result.current).toBeNull();
  });

  it("asks Core for the named project and loads no list", async () => {
    mocks.loadOne.mockReturnValue(project("far-1", "Far Away"));
    const { result } = renderHook(() => useSelectedScopeProject("far-1"), {
      wrapper: wrapper(),
    });

    await waitFor(() => expect(result.current?.name).toBe("Far Away"));
    expect(mocks.loadOne).toHaveBeenCalledWith("far-1");
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.loadPinned).not.toHaveBeenCalled();
  });

  it("names a Closed project and flags it closed", async () => {
    mocks.loadOne.mockReturnValue({
      ...project("old-1", "Old"),
      closedAt: "2026-09-01T00:00:00.000Z",
    });
    const { result } = renderHook(() => useSelectedScopeProject("old-1"), {
      wrapper: wrapper(),
    });

    await waitFor(() =>
      expect(result.current).toEqual({
        id: "old-1",
        name: "Old",
        logo: null,
        closed: true,
      }),
    );
  });

  it("keeps the name when a refetch fails", async () => {
    mocks.loadOne.mockReturnValue(project("far-1", "Far Away"));
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
        mutations: { gcTime: Number.POSITIVE_INFINITY },
      },
    });
    const { result } = renderHook(
      () => ({
        project: useSelectedScopeProject("far-1"),
      }),
      { wrapper: wrapper(client) },
    );
    await waitFor(() => expect(result.current.project?.name).toBe("Far Away"));

    // The stale guard refetches on navigation; this time Core is down.
    vi.stubGlobal("fetch", vi.fn(failingRouteHandler));
    await client.invalidateQueries({ queryKey: [SCOPE_SELECTED_QUERY_KEY] });

    await waitFor(() => expect(selectedRead(client).status).toBe("error"));
    expect(result.current.project?.name).toBe("Far Away");
  });

  it("asks Core again for the same project in another workspace or user", async () => {
    mocks.loadOne.mockImplementation((id: string) =>
      project(id, `${mocks.userId.current} in ${mocks.organizationId.current}`),
    );
    const { result, rerender } = renderHook(
      () => useSelectedScopeProject("p-1"),
      { wrapper: wrapper() },
    );
    await waitFor(() => expect(result.current?.name).toBe("user-1 in org-a"));

    mocks.organizationId.current = "org-b";
    rerender();
    await waitFor(() => expect(result.current?.name).toBe("user-1 in org-b"));

    mocks.userId.current = "user-2";
    rerender();
    await waitFor(() => expect(result.current?.name).toBe("user-2 in org-b"));
    expect(mocks.loadOne).toHaveBeenCalledTimes(3);
  });

  it("names the workspace view without asking Core", () => {
    const { result } = renderHook(() => useSelectedScopeProject(null), {
      wrapper: wrapper(),
    });

    expect(result.current).toBeNull();
    expect(mocks.loadOne).not.toHaveBeenCalled();
  });
});

describe("useIsUnknownScopeProject", () => {
  it("is true only once Core says the project is not here", async () => {
    mocks.loadOne.mockReturnValue(null);
    const { result } = renderHook(() => useIsUnknownScopeProject("gone-1"), {
      wrapper: wrapper(),
    });

    expect(result.current).toBe(false);
    await waitFor(() => expect(result.current).toBe(true));
  });

  it("stays true when a refetch fails", async () => {
    mocks.loadOne.mockReturnValue(null);
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
        mutations: { gcTime: Number.POSITIVE_INFINITY },
      },
    });
    const { result } = renderHook(() => useIsUnknownScopeProject("gone-1"), {
      wrapper: wrapper(client),
    });
    await waitFor(() => expect(result.current).toBe(true));

    vi.stubGlobal("fetch", vi.fn(failingRouteHandler));
    await client.invalidateQueries({ queryKey: [SCOPE_SELECTED_QUERY_KEY] });

    await waitFor(() => expect(selectedRead(client).status).toBe("error"));
    expect(result.current).toBe(true);
  });

  it("stays false for a project Core knows", async () => {
    mocks.loadOne.mockReturnValue(project("far-1", "Far Away"));
    const { result } = renderHook(
      () => ({
        unknown: useIsUnknownScopeProject("far-1"),
        project: useSelectedScopeProject("far-1"),
      }),
      { wrapper: wrapper() },
    );

    // The same query answered: the name is in, and it is not unknown.
    await waitFor(() => expect(result.current.project?.name).toBe("Far Away"));
    expect(result.current.unknown).toBe(false);
  });
});

it("keeps Project counts in separate Network entries and reuses shared Pins", async () => {
  let network: SokosumiNetwork = "mainnet";
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
  });
  mocks.load.mockResolvedValue({
    projects: [{ ...project("same", "Shared name"), jobCount: 1 }],
    nextCursor: null,
  });
  const hook = renderHook(
    () => useScopeProjects({ search: "", selectedProjectId: null }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>
          <CoreNetworkProvider network={network}>
            {children}
          </CoreNetworkProvider>
        </QueryClientProvider>
      ),
    },
  );
  await waitFor(() => expect(hook.result.current.isPending).toBe(false));
  mocks.load.mockResolvedValue({
    projects: [{ ...project("same", "Shared name"), jobCount: 9 }],
    nextCursor: null,
  });
  network = "preprod";
  hook.rerender();
  await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(hook.result.current.isPending).toBe(false));
  const key = ["project-scope-page", "user-1", "org-a", ""];
  expect(
    client.getQueryData<{ projects: { jobCount: number }[] }>(key)?.projects[0]
      .jobCount,
  ).toBe(1);
  expect(
    client.getQueryData<{ projects: { jobCount: number }[] }>([
      "network",
      "preprod",
      ...key,
    ])?.projects[0].jobCount,
  ).toBe(9);
  expect(mocks.loadPinned).toHaveBeenCalledTimes(1);
  hook.unmount();
  client.clear();
});
