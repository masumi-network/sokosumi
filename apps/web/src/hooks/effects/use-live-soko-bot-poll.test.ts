import { SokoBotStatus } from "@sokosumi/core-client";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useLiveSokoBotPoll } from "./use-live-soko-bot-poll";

describe("useLiveSokoBotPoll", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("polls immediately, on interval, and on visibilitychange, and stops on unmount", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          activity: {
            status: SokoBotStatus.RUNNING,
            lastActivityAt: "2026-11-21T10:00:00.000Z",
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          activity: {
            status: SokoBotStatus.IDLE,
            lastActivityAt: "2026-11-21T10:01:00.000Z",
          },
        }),
      });
    vi.stubGlobal("fetch", fetchMock);

    const botA = { id: "bot-1" };
    const { result, rerender, unmount } = renderHook(
      ({ bot }) => useLiveSokoBotPoll(bot),
      { initialProps: { bot: botA } },
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current?.status).toBe(SokoBotStatus.RUNNING);

    await act(async () => {
      vi.advanceTimersByTime(5_000);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current?.status).toBe(SokoBotStatus.IDLE);

    // Discards overlay when server-rendered bot identity changes.
    rerender({ bot: { id: "bot-1" } });
    expect(result.current).toBeNull();

    unmount();
    await act(async () => {
      vi.advanceTimersByTime(15_000);
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["window focus", () => window.dispatchEvent(new Event("focus"))],
    ["tab return", () => document.dispatchEvent(new Event("visibilitychange"))],
  ])("stops asking after a 401 and resumes on %s", async (_name, comeBack) => {
    let status = 401;
    const fetchMock = vi.fn(async () =>
      Response.json(
        {
          activity: { status: "IDLE", activeTurnId: null, lastTurnAt: null },
        },
        { status },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const bot = { id: "bot-1" };
    const { unmount } = renderHook(() => useLiveSokoBotPoll(bot));

    await act(() => vi.advanceTimersByTimeAsync(50000));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Still signed out: one ask, then quiet again.
    comeBack();
    await act(() => vi.advanceTimersByTimeAsync(50000));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    status = 200;
    comeBack();
    await act(() => vi.advanceTimersByTimeAsync(10000));
    expect(fetchMock).toHaveBeenCalledTimes(5);

    // Any other failure keeps the interval.
    status = 502;
    await act(() => vi.advanceTimersByTimeAsync(10000));
    expect(fetchMock).toHaveBeenCalledTimes(7);
    unmount();
  });
});
