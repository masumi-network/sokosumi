import { act, render, renderHook, waitFor } from "@testing-library/react";
import {
  NuqsTestingAdapter,
  withNuqsTestingAdapter,
} from "nuqs/adapters/testing";
import { Activity, createElement, type ReactNode, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { StudioState } from "./types";
import { type StudioStateHook, useStudioState } from "./use-studio-state";

/**
 * The rule these tests exist for: a generation finishing must not take the
 * screen away from someone who has since chosen to look at something else.
 */

// A moment ago, so a click during the test lands *after* the job started —
// which is exactly the ordering the auto-selection rule turns on.
const JOB_STARTED_AT = new Date(Date.now() - 60_000).toISOString();

function asset(id: string, version: number) {
  return {
    id,
    rootId: "root-1",
    parentId: null,
    version,
    prompt: "p",
    model: "m",
    width: 1024,
    height: 1024,
    bytes: 100,
    contentType: "image/png",
    createdAt: JOB_STARTED_AT,
    jobId: `job-${id}`,
    contentPath: `/v1/projects/project-1/image-studio/assets/${id}/content`,
  } as unknown as StudioState["assets"][number];
}

function job(assetId: string | null, status: string) {
  return {
    id: `job-${assetId ?? "pending"}`,
    status,
    kind: "GENERATE",
    prompt: "p",
    settings: { aspectRatio: "1:1", resolution: "1K" },
    referenceAssetIds: [],
    error: null,
    parentAssetId: null,
    assetId,
    createdAt: JOB_STARTED_AT,
    submittedAt: JOB_STARTED_AT,
    settledAt: null,
    cancelRequestedAt: null,
    retryMayDuplicateCharge: false,
  } as unknown as StudioState["jobs"][number];
}

const INITIAL: StudioState = {
  assets: [asset("a1", 1)],
  jobs: [job(null, "QUEUED")],
  nextCursor: null,
};

const WITH_RESULT: StudioState = {
  assets: [asset("a2", 2), asset("a1", 1)],
  jobs: [job("a2", "SUCCEEDED")],
  nextCursor: null,
};

/** Another project's state, with no asset id in common with project-1's. */
const OTHER_PROJECT: StudioState = {
  assets: [asset("b1", 1)],
  jobs: [],
  nextCursor: null,
};

interface ScopeProps {
  projectId: string;
  initialState: StudioState;
}

function nuqsWrapper(searchParams = "") {
  return withNuqsTestingAdapter({ searchParams, hasMemory: true });
}

/** The hook as the studio uses it: scoped to whichever project is in the URL. */
function renderScoped(initialProps: ScopeProps) {
  return renderHook(
    (props: ScopeProps) =>
      useStudioState({ ...props, initialSelectedAssetId: null }),
    { initialProps, wrapper: nuqsWrapper() },
  );
}

function mockFetch(state: StudioState) {
  return vi.fn(
    async () => new Response(JSON.stringify(state), { status: 200 }),
  );
}

describe("useStudioState", () => {
  it("polls active jobs after 3s, polls idle state after 15s, and cancels on unmount", async () => {
    vi.useFakeTimers();
    const fetchMock = mockFetch(WITH_RESULT);
    vi.stubGlobal("fetch", fetchMock);
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    const view = renderScoped({
      projectId: "project-1",
      initialState: INITIAL,
    });
    try {
      await advance(2_999);
      expect(fetchMock).not.toHaveBeenCalled();
      await advance(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(view.result.current.activeJobs).toHaveLength(0);
      await advance(14_999);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await advance(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      view.unmount();
      await advance(15_000);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not poll or refresh workspace images on the landing page", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(
      () =>
        useStudioState({
          projectId: null,
          initialState: { assets: [], jobs: [], nextCursor: null },
          initialSelectedAssetId: null,
        }),
      { wrapper: nuqsWrapper() },
    );
    await act(async () => {
      await result.current.refresh();
      await result.current.loadOlder();
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("loads only the picked project's results after leaving the landing page", async () => {
    const fetchMock = mockFetch(OTHER_PROJECT);
    vi.stubGlobal("fetch", fetchMock);
    const initialState: StudioState = {
      assets: [],
      jobs: [],
      nextCursor: null,
    };
    const { result, rerender } = renderHook(
      ({ projectId }: { projectId: string | null }) =>
        useStudioState({
          projectId,
          initialState,
          initialSelectedAssetId: null,
        }),
      {
        initialProps: { projectId: null as string | null },
        wrapper: nuqsWrapper(),
      },
    );
    rerender({ projectId: "project-picked" });
    await act(async () => result.current.refresh());
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/projects/project-picked/image-studio/state",
      expect.objectContaining({
        credentials: "same-origin",
        cache: "no-store",
      }),
    );
    expect(result.current.state.assets).toEqual(OTHER_PROJECT.assets);
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("shows a finished generation when the person is still waiting for it", async () => {
    vi.stubGlobal("fetch", mockFetch(WITH_RESULT));
    const { result } = renderHook(
      () =>
        useStudioState({
          projectId: "project-1",
          initialState: INITIAL,
          initialSelectedAssetId: null,
        }),
      { wrapper: nuqsWrapper() },
    );

    await act(async () => {
      await result.current.refresh();
    });

    await waitFor(() => {
      expect(result.current.selectedAsset?.id).toBe("a2");
    });
  });

  it("keeps the version the person chose, even when a newer one arrives", async () => {
    vi.stubGlobal("fetch", mockFetch(WITH_RESULT));
    const { result } = renderHook(
      () =>
        useStudioState({
          projectId: "project-1",
          initialState: INITIAL,
          initialSelectedAssetId: null,
        }),
      { wrapper: nuqsWrapper() },
    );

    // The person clicks back to v1 after the job was started.
    act(() => {
      result.current.selectAsset("a1");
    });
    expect(result.current.selectedAsset?.id).toBe("a1");

    await act(async () => {
      await result.current.refresh();
    });

    // Their choice stands. Stealing the preview here is the bug.
    expect(result.current.selectedAsset?.id).toBe("a1");
  });

  it("reports the choice upward so the URL can hold it across a reload", async () => {
    vi.stubGlobal("fetch", mockFetch(INITIAL));
    const onSelectionChange = vi.fn();
    const { result } = renderHook(
      () =>
        useStudioState({
          projectId: "project-1",
          initialState: INITIAL,
          initialSelectedAssetId: null,
          onSelectionChange,
        }),
      { wrapper: nuqsWrapper() },
    );

    act(() => {
      result.current.selectAsset("a1");
    });

    expect(onSelectionChange).toHaveBeenCalledWith("a1");
  });

  it("restores the selection named in the URL rather than the newest version", () => {
    vi.stubGlobal("fetch", mockFetch(WITH_RESULT));
    const { result } = renderHook(
      () =>
        useStudioState({
          projectId: "project-1",
          initialState: WITH_RESULT,
          initialSelectedAssetId: "a1",
        }),
      { wrapper: nuqsWrapper() },
    );

    expect(result.current.selectedAsset?.id).toBe("a1");
  });

  it("reports an expired session as a code the page can localize", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 401 })),
    );
    const { result } = renderHook(
      () =>
        useStudioState({
          projectId: "project-1",
          initialState: INITIAL,
          initialSelectedAssetId: null,
        }),
      { wrapper: nuqsWrapper() },
    );

    await act(async () => {
      await result.current.refresh();
    });

    // A code, not a sentence: the wording lives in the message catalogues.
    expect(result.current.error).toBe("session_expired");
  });
});

describe("paging through older history", () => {
  const CURSOR = {
    createdAt: new Date(Date.now() - 500_000).toISOString(),
    id: "a1",
  };

  function stateWithCursor(): StudioState {
    return {
      ...INITIAL,
      nextCursor: CURSOR as unknown as StudioState["nextCursor"],
    };
  }

  it("asks for the next page with both halves of the cursor", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(url);
        return new Response(
          JSON.stringify({ ...INITIAL, assets: [], nextCursor: null }),
          { status: 200 },
        );
      }),
    );

    const { result } = renderHook(
      () =>
        useStudioState({
          projectId: "project-1",
          initialState: stateWithCursor(),
          initialSelectedAssetId: null,
        }),
      { wrapper: nuqsWrapper() },
    );

    await act(async () => {
      await result.current.loadOlder();
    });

    // A timestamp alone steps over versions that settled in the same
    // millisecond, which a webhook racing a poll produces routinely.
    expect(calls[0]).toContain("before=");
    expect(calls[0]).toContain("beforeId=a1");
  });

  it("does not undo paging when a background refresh returns the newest page", async () => {
    const older = {
      ...INITIAL,
      assets: [asset("a0", 0)],
      nextCursor: null,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (url: string) =>
          new Response(
            JSON.stringify(url.includes("before=") ? older : stateWithCursor()),
            { status: 200 },
          ),
      ),
    );

    const { result } = renderHook(
      () =>
        useStudioState({
          projectId: "project-1",
          initialState: stateWithCursor(),
          initialSelectedAssetId: null,
        }),
      { wrapper: nuqsWrapper() },
    );

    await act(async () => {
      await result.current.loadOlder();
    });
    expect(result.current.state.assets.map((a) => a.id)).toContain("a0");

    await act(async () => {
      await result.current.refresh();
    });

    // The older page is still there, and the refresh has not reset how far
    // the reader had got.
    expect(result.current.state.assets.map((a) => a.id)).toContain("a0");
    expect(result.current.hasOlder).toBe(false);
  });
});

/**
 * The bug these cover: switching project left the previous project's gallery
 * on screen until a hard reload, because the hook merged the new payload into
 * the old state instead of treating a different project as different state.
 */
describe("switching project", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("drops the previous project's versions the moment the id changes", () => {
    vi.stubGlobal("fetch", mockFetch(INITIAL));
    const { rerender, result } = renderScoped({
      projectId: "project-1",
      initialState: INITIAL,
    });
    expect(result.current.state.assets.map((a) => a.id)).toEqual(["a1"]);

    rerender({ projectId: "project-2", initialState: OTHER_PROJECT });

    // Not merged, and not merged-then-corrected by the next poll: gone in the
    // same pass that saw the new id.
    expect(result.current.state.assets.map((a) => a.id)).toEqual(["b1"]);
    expect(result.current.selectedAsset?.id).toBe("b1");
    expect(result.current.error).toBeNull();
  });

  it("ignores a refresh that was in flight for the project just left", async () => {
    let release: ((state: StudioState) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Promise<Response>((resolve) => {
            release = (state) =>
              resolve(new Response(JSON.stringify(state), { status: 200 }));
          }),
      ),
    );

    const { rerender, result } = renderScoped({
      projectId: "project-1",
      initialState: INITIAL,
    });

    let pending: Promise<void> | undefined;
    act(() => {
      pending = result.current.refresh();
    });

    rerender({ projectId: "project-2", initialState: OTHER_PROJECT });

    await act(async () => {
      release?.(WITH_RESULT);
      await pending;
    });

    // project-1's page arriving late must not put project-1's versions into
    // project-2's gallery, and must not take the preview either.
    expect(result.current.state.assets.map((a) => a.id)).toEqual(["b1"]);
    expect(result.current.selectedAsset?.id).toBe("b1");
  });

  it("does not report the left project's failure against the new one", async () => {
    let release: (() => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Promise<Response>((resolve) => {
            release = () => resolve(new Response("{}", { status: 401 }));
          }),
      ),
    );

    const { rerender, result } = renderScoped({
      projectId: "project-1",
      initialState: INITIAL,
    });

    let pending: Promise<void> | undefined;
    act(() => {
      pending = result.current.refresh();
    });

    rerender({ projectId: "project-2", initialState: OTHER_PROJECT });

    await act(async () => {
      release?.();
      await pending;
    });

    // "Your session expired" about a project nobody is looking at is a notice
    // the reader cannot act on.
    expect(result.current.error).toBeNull();
  });
});

describe("rating gallery page races", () => {
  it("ignores an older newest page after Best first is selected", async () => {
    let resolveOlder!: (response: Response) => void;
    const fetchMock = vi
      .fn()
      .mockReturnValueOnce(
        new Promise<Response>((resolve) => {
          resolveOlder = resolve;
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            assets: [asset("best", 2)],
            jobs: [],
            nextCursor: { createdAt: JOB_STARTED_AT, id: "best" },
          }),
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(
      () =>
        useStudioState({
          projectId: "project-1",
          initialState: {
            ...INITIAL,
            nextCursor: { createdAt: new Date(JOB_STARTED_AT), id: "a1" },
          },
          initialSelectedAssetId: null,
        }),
      { wrapper: nuqsWrapper() },
    );
    let page!: Promise<void>;
    act(() => {
      page = result.current.loadOlder();
    });
    act(() => result.current.setSort("best"));
    await waitFor(() =>
      expect(result.current.state.assets.map(({ id }) => id)).toEqual(["best"]),
    );
    await act(async () => {
      resolveOlder(
        new Response(
          JSON.stringify({
            assets: [asset("old-newest-page", 1)],
            jobs: [],
            nextCursor: null,
          }),
        ),
      );
      await page;
    });
    expect(result.current.state.assets.map(({ id }) => id)).toEqual(["best"]);
    expect(result.current.state.nextCursor?.id).toBe("best");
  });

  it("keeps a hidden asset out when a poll started before the hide returns", async () => {
    let resolveRefresh!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockReturnValue(
        new Promise<Response>((resolve) => {
          resolveRefresh = resolve;
        }),
      ),
    );
    const { result } = renderHook(
      () =>
        useStudioState({
          projectId: "project-1",
          initialState: INITIAL,
          initialSelectedAssetId: null,
        }),
      { wrapper: nuqsWrapper() },
    );
    let refresh!: Promise<void>;
    act(() => {
      refresh = result.current.refresh();
    });
    act(() => result.current.removeAsset("a1"));
    await act(async () => {
      resolveRefresh(new Response(JSON.stringify(INITIAL)));
      await refresh;
    });
    expect(result.current.state.assets).toEqual([]);
  });
});

it("keeps saved feedback when a poll started before the rating returns", async () => {
  let resolveRefresh!: (response: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn().mockReturnValue(
      new Promise<Response>((resolve) => {
        resolveRefresh = resolve;
      }),
    ),
  );
  const { result } = renderHook(
    () =>
      useStudioState({
        projectId: "project-1",
        initialState: INITIAL,
        initialSelectedAssetId: null,
      }),
    { wrapper: nuqsWrapper() },
  );
  let refresh!: Promise<void>;
  act(() => {
    refresh = result.current.refresh();
  });
  act(() =>
    result.current.updateRating("a1", {
      myThumb: 1,
      myReasons: ["great"],
      myComment: null,
      thumbsUp: 1,
      thumbsDown: 0,
      score: 0.6,
    }),
  );
  await act(async () => {
    resolveRefresh(new Response(JSON.stringify(INITIAL)));
    await refresh;
  });
  expect(result.current.state.assets[0]).toMatchObject({
    myThumb: 1,
    myReasons: ["great"],
    thumbsUp: 1,
  });
});

describe("URL-owned studio sort", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("loads ?sort=best once on mount under StrictMode without a second fetch", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            assets: [asset("best-1", 2)],
            jobs: [],
            nextCursor: null,
          }),
          { status: 200 },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(
      () =>
        useStudioState({
          projectId: "project-1",
          initialState: INITIAL,
          initialSelectedAssetId: null,
        }),
      {
        wrapper: ({ children }: { children: ReactNode }) =>
          createElement(
            StrictMode,
            null,
            createElement(NuqsTestingAdapter, {
              searchParams: "?sort=best",
              hasMemory: true,
              children,
            }),
          ),
      },
    );

    expect(result.current.sort).toBe("best");
    await waitFor(() =>
      expect(result.current.state.assets.map(({ id }) => id)).toEqual([
        "best-1",
      ]),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/projects/project-1/image-studio/state?sort=best&assetId=a1",
      expect.objectContaining({
        credentials: "same-origin",
        cache: "no-store",
      }),
    );
  });

  it("reloads once per Back/Forward URL sort transition", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const isBest = url.includes("sort=best");
      return new Response(
        JSON.stringify({
          assets: [asset(isBest ? "best-1" : "newest-1", isBest ? 2 : 1)],
          jobs: [],
          nextCursor: null,
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    let searchParams = "";
    const Wrapper = ({ children }: { children: ReactNode }) =>
      createElement(NuqsTestingAdapter, {
        searchParams,
        hasMemory: true,
        children,
      });

    const { result, rerender } = renderHook(
      () =>
        useStudioState({
          projectId: "project-1",
          initialState: INITIAL,
          initialSelectedAssetId: null,
        }),
      { wrapper: Wrapper },
    );

    expect(result.current.sort).toBe("newest");
    expect(fetchMock).not.toHaveBeenCalled();

    // Navigate to ?sort=best
    searchParams = "?sort=best";
    rerender();
    await waitFor(() =>
      expect(result.current.state.assets.map(({ id }) => id)).toEqual([
        "best-1",
      ]),
    );
    expect(result.current.sort).toBe("best");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Browser Back to default newest
    searchParams = "";
    rerender();
    await waitFor(() =>
      expect(result.current.state.assets.map(({ id }) => id)).toEqual([
        "newest-1",
      ]),
    );
    expect(result.current.sort).toBe("newest");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).not.toContain("sort=best");

    // Browser Forward back to ?sort=best
    searchParams = "?sort=best";
    rerender();
    await waitFor(() =>
      expect(result.current.state.assets.map(({ id }) => id)).toEqual([
        "best-1",
      ]),
    );
    expect(result.current.sort).toBe("best");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[2]?.[0]).toContain("sort=best");
  });

  it("refreshes newest on newest -> best -> newest while best is still pending", async () => {
    let resolveBest!: (response: Response) => void;
    const fetchMock = vi
      .fn()
      .mockReturnValueOnce(
        new Promise<Response>((resolve) => {
          resolveBest = resolve;
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            assets: [asset("newest-2", 2), asset("a1", 1)],
            jobs: [],
            nextCursor: null,
          }),
          { status: 200 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    let searchParams = "";
    const Wrapper = ({ children }: { children: ReactNode }) =>
      createElement(NuqsTestingAdapter, {
        searchParams,
        hasMemory: true,
        children,
      });

    const { result, rerender } = renderHook(
      () =>
        useStudioState({
          projectId: "project-1",
          initialState: INITIAL,
          initialSelectedAssetId: null,
        }),
      { wrapper: Wrapper },
    );

    searchParams = "?sort=best";
    rerender();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0]?.[0]).toContain("sort=best");

    // Switch back to newest before the Best request settles.
    searchParams = "";
    rerender();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls[1]?.[0]).not.toContain("sort=best");
    await waitFor(() =>
      expect(result.current.state.assets.map(({ id }) => id)).toEqual([
        "newest-2",
        "a1",
      ]),
    );

    // Late Best response is ignored.
    await act(async () => {
      resolveBest(
        new Response(
          JSON.stringify({
            assets: [asset("late-best", 3)],
            jobs: [],
            nextCursor: null,
          }),
          { status: 200 },
        ),
      );
    });
    expect(result.current.state.assets.map(({ id }) => id)).toEqual([
      "newest-2",
      "a1",
    ]);
  });

  it("clears a failed best error when switching newest -> best (500) -> newest", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 500 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            assets: [asset("newest-fresh", 2), asset("a1", 1)],
            jobs: [],
            nextCursor: null,
          }),
          { status: 200 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    let searchParams = "";
    const Wrapper = ({ children }: { children: ReactNode }) =>
      createElement(NuqsTestingAdapter, {
        searchParams,
        hasMemory: true,
        children,
      });

    const { result, rerender } = renderHook(
      () =>
        useStudioState({
          projectId: "project-1",
          initialState: INITIAL,
          initialSelectedAssetId: null,
        }),
      { wrapper: Wrapper },
    );

    searchParams = "?sort=best";
    rerender();
    await waitFor(() => expect(result.current.error).toBe("refresh_failed"));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    searchParams = "";
    rerender();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.error).toBeNull());
    expect(result.current.state.assets.map(({ id }) => id)).toEqual([
      "newest-fresh",
      "a1",
    ]);
  });

  it("still applies a valid refresh result after a concurrent poll returns 503", async () => {
    let resolveFirst!: (response: Response) => void;
    const fetchMock = vi
      .fn()
      .mockReturnValueOnce(
        new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        }),
      )
      .mockResolvedValueOnce(new Response("{}", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    const onSelectionChange = vi.fn();

    const { result } = renderHook(
      () =>
        useStudioState({
          projectId: "project-1",
          initialState: INITIAL,
          initialSelectedAssetId: null,
          onSelectionChange,
        }),
      { wrapper: nuqsWrapper() },
    );

    let firstRefresh!: Promise<void>;
    act(() => {
      firstRefresh = result.current.refresh();
    });

    // A concurrent poll starts later and fails with 503 before the first settles.
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.error).toBe("refresh_failed");

    await act(async () => {
      resolveFirst(new Response(JSON.stringify(WITH_RESULT), { status: 200 }));
      await firstRefresh;
    });

    expect(result.current.error).toBeNull();
    expect(result.current.selectedAsset?.id).toBe("a2");
    expect(result.current.state.assets.map(({ id }) => id)).toEqual([
      "a2",
      "a1",
    ]);
    expect(onSelectionChange).toHaveBeenCalledWith("a2");
  });

  it("keeps Best sort rows and clears isRefreshing when Best settles while hidden under Activity", async () => {
    let resolveBest!: (response: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveBest = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    let latestStudio!: StudioStateHook;
    function StudioHarness() {
      latestStudio = useStudioState({
        projectId: "project-1",
        initialState: INITIAL,
        initialSelectedAssetId: null,
      });
      return null;
    }

    const { rerender } = render(
      createElement(NuqsTestingAdapter, {
        searchParams: "?sort=best",
        hasMemory: true,
        children: createElement(Activity, {
          mode: "visible",
          children: createElement(StudioHarness),
        }),
      }),
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(latestStudio.isRefreshing).toBe(true);

    act(() => {
      rerender(
        createElement(NuqsTestingAdapter, {
          searchParams: "?sort=best",
          hasMemory: true,
          children: createElement(Activity, {
            mode: "hidden",
            children: createElement(StudioHarness),
          }),
        }),
      );
    });

    await act(async () => {
      resolveBest(
        new Response(
          JSON.stringify({
            assets: [asset("best-1", 2), asset("a1", 1)],
            jobs: [],
            nextCursor: null,
          }),
          { status: 200 },
        ),
      );
    });

    act(() => {
      rerender(
        createElement(NuqsTestingAdapter, {
          searchParams: "?sort=best",
          hasMemory: true,
          children: createElement(Activity, {
            mode: "visible",
            children: createElement(StudioHarness),
          }),
        }),
      );
    });

    expect(latestStudio.state.assets.map(({ id }) => id)).toEqual([
      "best-1",
      "a1",
    ]);
    expect(latestStudio.isRefreshing).toBe(false);
  });
});
