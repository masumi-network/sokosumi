import { act, renderHook } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SokoBotChatState } from "@/lib/soko-bot/chat-state";
import { useSokoBotState } from "../use-soko-bot-state";

const TURN_ID = "00000000-0000-4000-8000-000000000001";
const IDLE = { status: "IDLE", activeTurnId: null, lastTurnAt: "t0" };
const RUNNING = { status: "RUNNING", activeTurnId: TURN_ID, lastTurnAt: "t1" };
const SETTLED = { status: "IDLE", activeTurnId: null, lastTurnAt: "t1" };

function chatState(turnStatus: string): SokoBotChatState {
  return {
    bot: { status: "IDLE" } as SokoBotChatState["bot"],
    turns: [
      { id: TURN_ID, status: turnStatus } as SokoBotChatState["turns"][number],
    ],
  };
}

function emptyState(): SokoBotChatState {
  return { bot: { status: "IDLE" } as SokoBotChatState["bot"], turns: [] };
}

/**
 * Activity answers are read in sequence, so a test can walk a turn through
 * idle → running → settled the way a real poll would see it.
 */
function mockEndpoints(options: {
  activity: unknown[];
  state?: (probeIndex: number) => unknown;
  stateDelayMs?: number;
}) {
  let index = 0;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes("/activity")) {
      const activity =
        options.activity[Math.min(index, options.activity.length - 1)];
      index += 1;
      return { ok: true, json: async () => ({ activity }) };
    }
    if (options.stateDelayMs) {
      // Honours the abort signal the way a real fetch does. Without that a
      // test cannot exercise the deadline at all: the read would simply hang.
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, options.stateDelayMs);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    }
    const probeIndex = index;
    return {
      ok: true,
      json: async () => ({
        state: options.state?.(probeIndex) ?? emptyState(),
      }),
    };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function countOf(fetchMock: ReturnType<typeof mockEndpoints>, part: string) {
  return fetchMock.mock.calls.filter(([url]) => String(url).includes(part))
    .length;
}

describe("useSokoBotState polling", () => {
  const initialState = emptyState();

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
  });

  it("surfaces a turn while it is still running", async () => {
    // The console watches turns started elsewhere. Seeing one only after it
    // settles is the reported bug: the answer appears, the orb never does.
    const fetchMock = mockEndpoints({
      activity: [IDLE, RUNNING, RUNNING, SETTLED],
      // The state follows the probe, so a test cannot pass by luck: while the
      // activity says idle, the state says idle too.
      state: (probe) => (probe <= 1 ? emptyState() : chatState("RUNNING")),
    });
    const { result } = renderHook(() => useSokoBotState(initialState));

    await act(async () => vi.advanceTimersByTimeAsync(5_100));

    expect(countOf(fetchMock, "/activity")).toBeGreaterThanOrEqual(2);
    expect(result.current.state.turns[0]?.status).toBe("RUNNING");
  });

  it("fetches once more when a turn settles, even though nothing is active", async () => {
    // lastTurnAt still moved, so the changed signature has to pull the answer
    // in. Drop it from the signature and this test fails.
    const fetchMock = mockEndpoints({
      activity: [IDLE, SETTLED, SETTLED],
      state: (probe) => (probe <= 1 ? emptyState() : chatState("COMPLETED")),
    });
    renderHook(() => useSokoBotState(initialState));

    await act(async () => vi.advanceTimersByTimeAsync(5_100));

    // Once on mount to establish the signature, once when lastTurnAt changed.
    expect(countOf(fetchMock, "/state")).toBe(2);
  });

  it("polls a shared bot's endpoints when given its id", async () => {
    const botId = "8a7f2c1e-4b3d-4e5f-9a8b-1c2d3e4f5a6b";
    const fetchMock = mockEndpoints({ activity: [IDLE] });
    renderHook(() => useSokoBotState(initialState, botId));

    await act(async () => vi.advanceTimersByTimeAsync(100));

    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(urls.length).toBeGreaterThanOrEqual(2);
    for (const url of urls) expect(url).toContain(`?botId=${botId}`);
  });

  it("polls the caller's own bot without an id", async () => {
    const fetchMock = mockEndpoints({ activity: [IDLE] });
    renderHook(() => useSokoBotState(initialState));

    await act(async () => vi.advanceTimersByTimeAsync(100));

    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(urls.length).toBeGreaterThanOrEqual(2);
    for (const url of urls) expect(url).not.toContain("botId");
  });

  it("leaves the heavy state alone while nothing moves", async () => {
    const fetchMock = mockEndpoints({ activity: [IDLE] });
    renderHook(() => useSokoBotState(initialState));

    await act(async () => vi.advanceTimersByTimeAsync(12_600));

    expect(countOf(fetchMock, "/activity")).toBeGreaterThanOrEqual(5);
    expect(countOf(fetchMock, "/state")).toBe(1);
  });

  it("does not let a slow state read starve itself", async () => {
    // Cancelling the previous read meant that when /state ran longer than one
    // probe interval, every response during the turn was aborted and only the
    // one after it settled ever arrived — the original symptom, restored.
    const fetchMock = mockEndpoints({
      // Stays running throughout: this one is only about the slow read
      // landing at all. The settle race has its own test below.
      activity: [RUNNING],
      state: () => chatState("RUNNING"),
      stateDelayMs: 6_000,
    });
    const { result } = renderHook(() => useSokoBotState(initialState));

    // Stepped, so the delayed read's own timer is reached and its resolution
    // is flushed before the assertion. Kept under the abort deadline.
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    await act(async () => vi.advanceTimersByTimeAsync(3_100));
    await act(async () => vi.advanceTimersByTimeAsync(3_000));

    // Overlapping ticks are skipped, not cancelled, so reads complete.
    expect(result.current.state.turns[0]?.status).toBe("RUNNING");
    expect(countOf(fetchMock, "/state")).toBeLessThan(
      countOf(fetchMock, "/activity"),
    );
  });

  it("keeps reading state while a turn runs, even though the signature is unchanged", async () => {
    // Drop the "or a turn is active" arm of the condition and this fails:
    // the signature never changes during a turn, so tool calls and step chips
    // would freeze at whatever the first read happened to catch.
    const fetchMock = mockEndpoints({
      activity: [RUNNING],
      state: () => chatState("RUNNING"),
    });
    renderHook(() => useSokoBotState(initialState));

    await act(async () => vi.advanceTimersByTimeAsync(7_600));

    expect(countOf(fetchMock, "/state")).toBeGreaterThanOrEqual(3);
  });

  it("gives up on a state read that never answers", async () => {
    // Without the deadline the in-flight flag would be held for good and no
    // later read would ever run.
    const fetchMock = mockEndpoints({
      activity: [RUNNING],
      state: () => chatState("RUNNING"),
      stateDelayMs: 600_000,
    });
    renderHook(() => useSokoBotState(initialState));

    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    const beforeRecovery = countOf(fetchMock, "/state");
    await act(async () => vi.advanceTimersByTimeAsync(20_000));

    expect(countOf(fetchMock, "/state")).toBeGreaterThan(beforeRecovery);
  });

  it("commits a new initial snapshot without an intermediate stale frame and preserves refresh state across unrelated rerenders", async () => {
    const refreshed = chatState("COMPLETED");
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (String(url).includes("/activity")) {
          return new Promise(() => {});
        }
        return Promise.resolve({
          ok: true,
          json: async () => ({ state: refreshed }),
        });
      }),
    );
    const first = emptyState();
    const second = chatState("RUNNING");
    const committedSnapshots: SokoBotChatState[] = [];

    const { result, rerender } = renderHook(
      ({
        initial,
        tick: _tick,
      }: {
        initial: SokoBotChatState;
        tick: number;
      }) => {
        const model = useSokoBotState(initial);
        useLayoutEffect(() => {
          committedSnapshots.push(model.state);
        });
        return model;
      },
      { initialProps: { initial: first, tick: 0 } },
    );

    expect(committedSnapshots).toEqual([first]);

    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.state).toBe(refreshed);

    // Unrelated rerender with the same initial reference keeps refreshed state.
    rerender({ initial: first, tick: 1 });
    expect(result.current.state).toBe(refreshed);

    // New initial snapshot replaces state during render before commit (no stale frame).
    committedSnapshots.length = 0;
    rerender({ initial: second, tick: 2 });
    expect(committedSnapshots).toEqual([second]);
    expect(result.current.state).toBe(second);
  });

  it("coalesces overlapping manual refresh calls into one follow-up read", async () => {
    let resolveFirst!: (value: unknown) => void;
    const updated1 = chatState("RUNNING");
    const updated2 = chatState("COMPLETED");

    let stateCalls = 0;
    const fetchMock = vi.fn((url: string) => {
      if (String(url).includes("/activity")) {
        return new Promise(() => {});
      }
      stateCalls += 1;
      if (stateCalls === 1) {
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({ state: updated2 }),
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useSokoBotState(initialState, "bot-1"));

    let firstRefresh!: Promise<void>;
    act(() => {
      firstRefresh = result.current.refresh();
      void result.current.refresh();
      void result.current.refresh();
    });

    expect(stateCalls).toBe(1);

    await act(async () => {
      resolveFirst({ ok: true, json: async () => ({ state: updated1 }) });
      await firstRefresh;
    });

    expect(stateCalls).toBe(2);
    expect(result.current.state).toEqual(updated2);
  });
});
