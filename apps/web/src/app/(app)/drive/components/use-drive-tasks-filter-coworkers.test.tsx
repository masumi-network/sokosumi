import type { Coworker } from "@sokosumi/core-client";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { Activity } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestQueryProvider } from "@/test/query-provider";

const { getCoworkersMock } = vi.hoisted(() => ({
  getCoworkersMock: vi.fn(),
}));

vi.mock("@sokosumi/core-client", () => ({
  getCoworkers: (...args: unknown[]) => getCoworkersMock(...args),
}));

vi.mock("@/lib/clients/core.browser.client", () => ({
  getBrowserCoreClient: () => ({}),
}));

import { useDriveTasksFilterCoworkers } from "./use-drive-tasks-filter-coworkers";

const COWORKER = {
  id: "cw-1",
  name: "Alex",
  slug: "alex",
} as Coworker;

describe("useDriveTasksFilterCoworkers", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("loads coworkers and reloads when activeOrganizationId changes, falling back to empty on error", async () => {
    getCoworkersMock
      .mockResolvedValueOnce({ data: { data: [COWORKER] } })
      .mockRejectedValueOnce(new Error("offline"));

    const { result, rerender } = renderHook(
      ({ orgId }) => useDriveTasksFilterCoworkers(orgId),
      {
        initialProps: { orgId: null as string | null },
        wrapper: TestQueryProvider,
      },
    );

    await waitFor(() => expect(result.current).toEqual([COWORKER]));

    rerender({ orgId: "org-1" });
    await waitFor(() => expect(result.current).toEqual([]));
    expect(getCoworkersMock).toHaveBeenCalledTimes(2);
  });

  it("ignores a late response after unmount", async () => {
    const pending = Promise.withResolvers<{ data: { data: Coworker[] } }>();
    getCoworkersMock.mockReturnValueOnce(pending.promise);

    const { result, unmount } = renderHook(
      () => useDriveTasksFilterCoworkers(null),
      { wrapper: TestQueryProvider },
    );
    unmount();

    await act(async () => {
      pending.resolve({ data: { data: [COWORKER] } });
      await pending.promise;
    });
    expect(result.current).toEqual([]);
  });

  it("drops workspace A coworkers immediately on switch and ignores a late workspace A response under workspace B", async () => {
    const coworkerA = { id: "cw-a", name: "Alice", slug: "alice" } as Coworker;
    const coworkerB = { id: "cw-b", name: "Bob", slug: "bob" } as Coworker;
    const orgAPending = Promise.withResolvers<{ data: { data: Coworker[] } }>();
    const orgBPending = Promise.withResolvers<{ data: { data: Coworker[] } }>();
    let orgASignal: AbortSignal | undefined;

    getCoworkersMock
      .mockResolvedValueOnce({ data: { data: [coworkerA] } })
      .mockImplementationOnce(({ signal }: { signal?: AbortSignal }) => {
        orgASignal = signal;
        return orgAPending.promise;
      })
      .mockImplementationOnce(() => orgBPending.promise);

    // Start in org-a with loaded coworkers, then verify switching clears immediately.
    const { result, rerender } = renderHook(
      ({ orgId }) => useDriveTasksFilterCoworkers(orgId),
      {
        initialProps: { orgId: "org-a" as string | null },
        wrapper: TestQueryProvider,
      },
    );

    await waitFor(() => expect(result.current).toEqual([coworkerA]));

    // Switch to personal workspace (in-flight) -> org-a coworkers disappear immediately.
    rerender({ orgId: null });
    expect(result.current).toEqual([]);

    // Switch to org-b while the previous workspace request is still pending.
    rerender({ orgId: "org-b" });
    expect(orgASignal?.aborted).toBe(true);
    expect(result.current).toEqual([]);

    // Late response from the previous workspace must never appear under org-b.
    await act(async () => {
      orgAPending.resolve({ data: { data: [coworkerA] } });
      await orgAPending.promise;
    });
    expect(result.current).toEqual([]);

    await act(async () => {
      orgBPending.resolve({ data: { data: [coworkerB] } });
      await orgBPending.promise;
    });
    await waitFor(() => expect(result.current).toEqual([coworkerB]));
  });

  it("reads once per mount: no refetch on rerender or focus, and a remount reads again", async () => {
    getCoworkersMock.mockResolvedValue({ data: { data: [COWORKER] } });

    const { result, rerender, unmount } = renderHook(
      () => useDriveTasksFilterCoworkers("org-1"),
      { wrapper: TestQueryProvider },
    );
    await waitFor(() => expect(result.current).toEqual([COWORKER]));

    rerender();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(getCoworkersMock).toHaveBeenCalledTimes(1);
    unmount();

    const remount = renderHook(() => useDriveTasksFilterCoworkers("org-1"), {
      wrapper: TestQueryProvider,
    });
    expect(remount.result.current).toEqual([]);
    await waitFor(() => expect(remount.result.current).toEqual([COWORKER]));
    expect(getCoworkersMock).toHaveBeenCalledTimes(2);
  });

  it("rereads on Activity reveal like the effect did, keeping the last rows meanwhile", async () => {
    const reveal = Promise.withResolvers<{ data: { data: Coworker[] } }>();
    getCoworkersMock
      .mockResolvedValueOnce({ data: { data: [COWORKER] } })
      .mockReturnValueOnce(reveal.promise);
    const seen: { current: Coworker[] } = { current: [] };
    function Probe() {
      seen.current = useDriveTasksFilterCoworkers("org-1");
      return null;
    }
    const tree = (mode: "visible" | "hidden") => (
      <TestQueryProvider>
        <Activity mode={mode}>
          <Probe />
        </Activity>
      </TestQueryProvider>
    );

    const { rerender } = render(tree("visible"));
    await waitFor(() => expect(seen.current).toEqual([COWORKER]));

    rerender(tree("hidden"));
    rerender(tree("visible"));
    expect(getCoworkersMock).toHaveBeenCalledTimes(2);
    expect(seen.current).toEqual([COWORKER]);
  });

  it("reads workspace A again when switching A -> B -> A", async () => {
    getCoworkersMock.mockResolvedValue({ data: { data: [COWORKER] } });
    const { result, rerender } = renderHook(
      ({ orgId }) => useDriveTasksFilterCoworkers(orgId),
      {
        initialProps: { orgId: "org-a" as string | null },
        wrapper: TestQueryProvider,
      },
    );
    await waitFor(() => expect(result.current).toEqual([COWORKER]));

    rerender({ orgId: "org-b" });
    await waitFor(() => expect(getCoworkersMock).toHaveBeenCalledTimes(2));
    rerender({ orgId: "org-a" });
    await waitFor(() => expect(getCoworkersMock).toHaveBeenCalledTimes(3));
  });
});
