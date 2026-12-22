import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useCalendarRefresh } from "./use-calendar-refresh";

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

describe("useCalendarRefresh", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("navigates to the shallow-written address before refreshing", () => {
    const { result } = renderHook(() => useCalendarRefresh());
    window.history.replaceState(null, "", "/calendar?view=week&timezone=UTC");

    result.current();

    expect(router.replace).toHaveBeenCalledWith(
      "/calendar?view=week&timezone=UTC",
      { scroll: false },
    );
    expect(router.replace.mock.invocationCallOrder[0]).toBeLessThan(
      router.refresh.mock.invocationCallOrder[0]!,
    );
  });
});
