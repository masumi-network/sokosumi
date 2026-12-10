import { render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const refresh = vi.hoisted(() => ({
  guarded: false,
  perform: vi.fn(),
}));

vi.mock("@/lib/utils/deployment-refresh", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/utils/deployment-refresh")>()),
  hasDeploymentRefreshGuard: () => refresh.guarded,
  performDeploymentRefresh: refresh.perform,
}));

import { useStaleDeploymentRefresh } from "./use-stale-deployment-refresh";

const STALE = "Loading chunk failed";

describe("useStaleDeploymentRefresh", () => {
  afterEach(() => {
    refresh.guarded = false;
    refresh.perform.mockReset();
  });

  it("refreshes once on a stale-deployment window error and cancels its default", () => {
    renderHook(() => useStaleDeploymentRefresh());
    const event = new ErrorEvent("error", { message: STALE, cancelable: true });

    window.dispatchEvent(event);

    expect(refresh.perform).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it("ignores other errors and a page already refreshed", () => {
    renderHook(() => useStaleDeploymentRefresh());

    window.dispatchEvent(new ErrorEvent("error", { message: "boom" }));
    refresh.guarded = true;
    window.dispatchEvent(new ErrorEvent("error", { message: STALE }));

    expect(refresh.perform).not.toHaveBeenCalled();
  });

  it("refreshes on a stale-deployment unhandled rejection", () => {
    renderHook(() => useStaleDeploymentRefresh());
    const event = new Event("unhandledrejection", { cancelable: true });
    Object.assign(event, { reason: new Error(STALE) });

    window.dispatchEvent(event);

    expect(refresh.perform).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it("handles a window error dispatched synchronously during a render", () => {
    // Sentry SOKOSUMI-VD: Firefox can fire `error` on window while React renders;
    // an Effect Event listener throws "can't be called during rendering" there.
    function Listener() {
      useStaleDeploymentRefresh();
      return null;
    }
    function Thrower({ fire }: { fire: boolean }) {
      if (fire)
        window.dispatchEvent(new ErrorEvent("error", { message: STALE }));
      return null;
    }

    const { rerender } = render(
      <>
        <Listener />
        <Thrower fire={false} />
      </>,
    );
    rerender(
      <>
        <Listener />
        <Thrower fire />
      </>,
    );

    expect(refresh.perform).toHaveBeenCalledTimes(1);
  });

  it("removes both listeners on unmount", () => {
    const { unmount } = renderHook(() => useStaleDeploymentRefresh());
    unmount();

    window.dispatchEvent(new ErrorEvent("error", { message: STALE }));

    expect(refresh.perform).not.toHaveBeenCalled();
  });
});
