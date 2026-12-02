import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePreloadWhenIdle } from "./use-preload-when-idle";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("usePreloadWhenIdle", () => {
  it("loads once the browser is idle, and not after unmount", () => {
    const idle: Array<() => void> = [];
    vi.stubGlobal(
      "requestIdleCallback",
      vi.fn((callback: () => void) => idle.push(callback)),
    );
    const cancelIdleCallback = vi.fn();
    vi.stubGlobal("cancelIdleCallback", cancelIdleCallback);
    const load = vi.fn();

    const { unmount } = renderHook(() => usePreloadWhenIdle(load));
    expect(load).not.toHaveBeenCalled();
    idle[0]?.();
    expect(load).toHaveBeenCalledTimes(1);

    unmount();
    expect(cancelIdleCallback).toHaveBeenCalledWith(1);
  });

  it("loads after 2s where the browser has no idle callback", () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestIdleCallback", undefined);
    const load = vi.fn();

    renderHook(() => usePreloadWhenIdle(load));
    vi.advanceTimersByTime(1999);
    expect(load).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
