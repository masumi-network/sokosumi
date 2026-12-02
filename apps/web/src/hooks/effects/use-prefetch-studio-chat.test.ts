import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const studioChatModuleLoadSpy = vi.fn();

describe("usePrefetchStudioChat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    vi.doMock("@/app/projects/components/image-studio/studio-chat", () => {
      studioChatModuleLoadSpy();
      return { StudioChat: () => null };
    });
  });

  afterEach(() => {
    vi.doUnmock("@/app/projects/components/image-studio/studio-chat");
    vi.useRealTimers();
  });

  it("does not schedule prefetch when disabled", async () => {
    const { usePrefetchStudioChat } = await import(
      "./use-prefetch-studio-chat"
    );
    const requestIdleCallback = vi.fn(() => 1);
    vi.stubGlobal("requestIdleCallback", requestIdleCallback);
    vi.stubGlobal("cancelIdleCallback", vi.fn());

    renderHook(() => usePrefetchStudioChat(false));

    expect(requestIdleCallback).not.toHaveBeenCalled();
    expect(studioChatModuleLoadSpy).not.toHaveBeenCalled();
  });

  it("schedules idle prefetch and cancels it on unmount when requestIdleCallback exists", async () => {
    const { usePrefetchStudioChat } = await import(
      "./use-prefetch-studio-chat"
    );
    const idleCallbacks: Array<() => void> = [];
    const requestIdleCallback = vi.fn((cb: () => void) => {
      idleCallbacks.push(cb);
      return 42;
    });
    const cancelIdleCallback = vi.fn();
    vi.stubGlobal("requestIdleCallback", requestIdleCallback);
    vi.stubGlobal("cancelIdleCallback", cancelIdleCallback);

    const { unmount } = renderHook(() => usePrefetchStudioChat(true));

    expect(requestIdleCallback).toHaveBeenCalledWith(expect.any(Function), {
      timeout: 2000,
    });

    unmount();
    expect(cancelIdleCallback).toHaveBeenCalledWith(42);

    const second = renderHook(() => usePrefetchStudioChat(true));
    idleCallbacks.at(-1)?.();
    await waitFor(() =>
      expect(studioChatModuleLoadSpy).toHaveBeenCalledTimes(1),
    );
    second.unmount();
  });

  it("falls back to a 2s timeout when requestIdleCallback is unavailable", async () => {
    const { usePrefetchStudioChat } = await import(
      "./use-prefetch-studio-chat"
    );
    vi.useFakeTimers();
    vi.stubGlobal("requestIdleCallback", undefined);

    const first = renderHook(() => usePrefetchStudioChat(true));
    first.unmount();
    vi.advanceTimersByTime(2000);
    expect(studioChatModuleLoadSpy).not.toHaveBeenCalled();

    const second = renderHook(() => usePrefetchStudioChat(true));
    vi.advanceTimersByTime(1999);
    expect(studioChatModuleLoadSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    vi.useRealTimers();
    await waitFor(() =>
      expect(studioChatModuleLoadSpy).toHaveBeenCalledTimes(1),
    );
    second.unmount();
  });
});
