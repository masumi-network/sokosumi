import { SokoBotStatus } from "@sokosumi/core-client";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TestQueryProvider } from "@/test/query-provider";

import { useLiveSokoBotPoll } from "./use-live-soko-bot-poll";

let visibility: DocumentVisibilityState = "visible";

function setVisibility(next: DocumentVisibilityState) {
  visibility = next;
  document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
}

function answer(status: SokoBotStatus, lastActivityAt: string) {
  return {
    ok: true,
    json: async () => ({ activity: { status, lastActivityAt } }),
  };
}

// Only the poll interval is faked: React Query notifies observers on a real
// zero-delay timeout, so a short real wait lets an answer reach the hook.
async function flush(ms = 0) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

describe("useLiveSokoBotPoll", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    visibility = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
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
      .mockResolvedValueOnce(
        answer(SokoBotStatus.RUNNING, "2026-11-21T10:00:00.000Z"),
      )
      .mockResolvedValueOnce(
        answer(SokoBotStatus.IDLE, "2026-11-21T10:01:00.000Z"),
      )
      .mockResolvedValue(
        answer(SokoBotStatus.IDLE, "2026-11-21T10:02:00.000Z"),
      );
    vi.stubGlobal("fetch", fetchMock);

    const botA = { id: "bot-1" };
    const { result, rerender, unmount } = renderHook(
      ({ bot }) => useLiveSokoBotPoll(bot),
      { initialProps: { bot: botA }, wrapper: TestQueryProvider },
    );

    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current?.status).toBe(SokoBotStatus.RUNNING);

    await flush(5_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current?.status).toBe(SokoBotStatus.IDLE);

    // Discards overlay when server-rendered bot identity changes, without
    // asking again.
    rerender({ bot: { id: "bot-1" } });
    expect(result.current).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Hidden: the interval skips. Visible again: one ask at once.
    await act(async () => setVisibility("hidden"));
    await flush(15_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => setVisibility("visible"));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.current?.lastActivityAt).toEqual(
      new Date("2026-11-21T10:02:00.000Z"),
    );

    unmount();
    await flush(15_000);
    await act(async () => setVisibility("visible"));
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("keeps the last answer when an ask fails and does not ask while mounted hidden", async () => {
    visibility = "hidden";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        answer(SokoBotStatus.RUNNING, "2026-11-21T10:00:00.000Z"),
      )
      .mockResolvedValueOnce({ ok: false, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);

    const bot = { id: "bot-1" };
    const { result } = renderHook(() => useLiveSokoBotPoll(bot), {
      wrapper: TestQueryProvider,
    });
    await flush(10_000);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current).toBeNull();

    await act(async () => setVisibility("visible"));
    await flush();
    expect(result.current?.status).toBe(SokoBotStatus.RUNNING);

    await flush(5_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current?.status).toBe(SokoBotStatus.RUNNING);
  });
});
