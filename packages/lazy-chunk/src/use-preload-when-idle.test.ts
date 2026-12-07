import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePreloadWhenIdle } from "./use-preload-when-idle.js";

afterEach(() => {
  // Unmount while the idle stubs still stand: unmounting cancels through them.
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function stubIdle() {
  const idle: Array<() => void> = [];
  vi.stubGlobal(
    "requestIdleCallback",
    vi.fn((callback: () => void) => idle.push(callback)),
  );
  const cancelIdleCallback = vi.fn();
  vi.stubGlobal("cancelIdleCallback", cancelIdleCallback);
  return { idle, cancelIdleCallback };
}

describe("usePreloadWhenIdle", () => {
  it("loads once the browser is idle, and cancels on unmount", async () => {
    const { idle, cancelIdleCallback } = stubIdle();
    const load = vi.fn();

    const { unmount } = renderHook(() => usePreloadWhenIdle(load));
    expect(load).not.toHaveBeenCalled();
    idle[0]?.();
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));

    vi.stubGlobal("cancelIdleCallback", undefined);
    unmount();
    expect(cancelIdleCallback).toHaveBeenCalledWith(1);
  });

  it("swallows a load that fails or throws", async () => {
    const { idle } = stubIdle();
    const rejection = vi.fn();
    process.on("unhandledRejection", rejection);
    const rejects = vi.fn(() => Promise.reject(new Error("chunk failed")));
    const throws = vi.fn(() => {
      throw new Error("chunk failed");
    });

    renderHook(() => usePreloadWhenIdle(rejects));
    renderHook(() => usePreloadWhenIdle(throws));
    for (const callback of idle) callback();
    await vi.waitFor(() => {
      expect(rejects).toHaveBeenCalled();
      expect(throws).toHaveBeenCalled();
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    process.off("unhandledRejection", rejection);
    expect(rejection).not.toHaveBeenCalled();
  });

  it("loads after 2s where the browser has no idle callback", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestIdleCallback", undefined);
    const load = vi.fn();

    renderHook(() => usePreloadWhenIdle(load));
    await vi.advanceTimersByTimeAsync(1999);
    expect(load).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("skips scheduling when load is null and cancels pending idle preload when disabled", async () => {
    const { idle, cancelIdleCallback } = stubIdle();
    const load = vi.fn();

    const { rerender } = renderHook(
      ({ active }: { active: boolean }) =>
        usePreloadWhenIdle(active ? load : null),
      { initialProps: { active: false } },
    );
    expect(idle).toHaveLength(0);

    rerender({ active: true });
    expect(idle).toHaveLength(1);

    rerender({ active: false });
    expect(cancelIdleCallback).toHaveBeenCalledWith(1);
    expect(load).not.toHaveBeenCalled();
  });
});
