import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { refresh, search } = vi.hoisted(() => ({
  refresh: vi.fn(),
  search: { current: "" },
}));

vi.mock("next/navigation", () => {
  const router = { refresh };
  return {
    useRouter: () => router,
    useSearchParams: () => new URLSearchParams(search.current),
  };
});

import { useRefreshOnArrival } from "./use-refresh-on-arrival";

describe("useRefreshOnArrival", () => {
  beforeEach(() => {
    refresh.mockClear();
    search.current = "date=2026-12-01";
  });

  it("refreshes once, when the next search shows", () => {
    const { result, rerender } = renderHook(() => useRefreshOnArrival());
    result.current();
    rerender();
    expect(refresh).not.toHaveBeenCalled();

    search.current = "date=2026-12-03";
    rerender();
    expect(refresh).toHaveBeenCalledTimes(1);

    search.current = "date=2026-12-04";
    rerender();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("refreshes when the reader leaves before the next search shows", () => {
    const { result, unmount } = renderHook(() => useRefreshOnArrival());
    result.current();
    unmount();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("never refreshes unasked", () => {
    const { rerender, unmount } = renderHook(() => useRefreshOnArrival());
    search.current = "date=2026-12-03";
    rerender();
    unmount();
    expect(refresh).not.toHaveBeenCalled();
  });
});
