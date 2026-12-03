import { act, render } from "@testing-library/react";
import { Activity, type RefObject, StrictMode, useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAuthSessionProbeLifecycle } from "./use-auth-session-probe-lifecycle";

function createTrackedRef<T>(initial: T): {
  ref: RefObject<T>;
  writes: T[];
} {
  let value = initial;
  const writes: T[] = [];
  const ref: RefObject<T> = {
    get current() {
      return value;
    },
    set current(next: T) {
      value = next;
      writes.push(next);
    },
  };
  return { ref, writes };
}

// The browser's idle queue, run by hand.
const idle = new Map<number, () => void>();
let nextIdleHandle = 0;
function runIdle() {
  act(() => {
    const callbacks = [...idle.values()];
    idle.clear();
    for (const callback of callbacks) callback();
  });
}

describe("useAuthSessionProbeLifecycle", () => {
  beforeEach(() => {
    idle.clear();
    vi.stubGlobal("requestIdleCallback", (callback: () => void) => {
      nextIdleHandle += 1;
      idle.set(nextIdleHandle, callback);
      return nextIdleHandle;
    });
    vi.stubGlobal("cancelIdleCallback", (handle: number) => {
      idle.delete(handle);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("probes once the browser is idle, off the page's first load", () => {
    const mountedRef: RefObject<boolean> = { current: false };
    const probeGenerationRef: RefObject<number> = { current: 0 };
    const siblingLayoutSetup: boolean[] = [];
    const probe = vi.fn(() => {
      expect(mountedRef.current).toBe(true);
    });

    function Probe() {
      useAuthSessionProbeLifecycle(mountedRef, probeGenerationRef, probe);
      useLayoutEffect(() => {
        siblingLayoutSetup.push(mountedRef.current);
      }, []);
      return null;
    }

    render(<Probe />);
    // Passive effect runs after layout effects.
    expect(siblingLayoutSetup).toEqual([false]);
    expect(mountedRef.current).toBe(true);
    expect(probe).not.toHaveBeenCalled();

    runIdle();
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("drops a probe still waiting for idle when the guard unmounts", () => {
    const mountedRef: RefObject<boolean> = { current: false };
    const probeGenerationRef: RefObject<number> = { current: 0 };
    const probe = vi.fn();

    function Probe() {
      useAuthSessionProbeLifecycle(mountedRef, probeGenerationRef, probe);
      return null;
    }

    const { unmount } = render(<Probe />);
    unmount();
    runIdle();

    expect(probe).not.toHaveBeenCalled();
  });

  it("invalidates an in-flight probe on unmount", async () => {
    const mountedRef: RefObject<boolean> = { current: false };
    const probeGenerationRef: RefObject<number> = { current: 0 };
    const siblingLayoutCleanup: boolean[] = [];
    const onAfterResolve = vi.fn();

    let resolveRequest!: () => void;
    let pendingRequest: Promise<void> | undefined;
    const probe = vi.fn(() => {
      const generation = ++probeGenerationRef.current;
      pendingRequest = new Promise<void>((resolve) => {
        resolveRequest = resolve;
      }).then(() => {
        if (mountedRef.current && generation === probeGenerationRef.current) {
          onAfterResolve();
        }
      });
      return pendingRequest;
    });

    function Probe() {
      useAuthSessionProbeLifecycle(mountedRef, probeGenerationRef, probe);
      useLayoutEffect(
        () => () => {
          siblingLayoutCleanup.push(mountedRef.current);
        },
        [],
      );
      return null;
    }

    const { unmount } = render(<Probe />);
    runIdle();
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probeGenerationRef.current).toBe(1);

    unmount();

    // Layout cleanup ran before passive cleanup flipped mountedRef.
    expect(siblingLayoutCleanup).toEqual([true]);
    expect(mountedRef.current).toBe(false);
    expect(probeGenerationRef.current).toBe(2);

    resolveRequest();
    await pendingRequest;
    expect(onAfterResolve).not.toHaveBeenCalled();
  });

  it("probes once per mount and reveal under StrictMode, as in production", () => {
    const mounted = createTrackedRef(false);
    const probeGeneration = createTrackedRef(0);
    const siblingLayoutOnReveal: boolean[] = [];
    const probe = vi.fn();

    function Probe({
      tick: _tick,
      onProbe,
    }: {
      tick?: number;
      onProbe: () => void;
    }) {
      useAuthSessionProbeLifecycle(mounted.ref, probeGeneration.ref, onProbe);
      useLayoutEffect(() => {
        siblingLayoutOnReveal.push(mounted.ref.current);
      }, []);
      return null;
    }

    const { rerender, unmount } = render(
      <StrictMode>
        <Activity mode="visible">
          <Probe tick={1} onProbe={probe} />
        </Activity>
      </StrictMode>,
    );
    expect(mounted.writes).toEqual([true, false, true]);
    expect(probeGeneration.writes).toEqual([1]);
    expect(siblingLayoutOnReveal).toEqual([false, false]);
    // StrictMode's replay cancels the first run's idle probe.
    runIdle();
    expect(probe).toHaveBeenCalledTimes(1);

    // Rerendering while visible with the same probe does not re-run the effect.
    rerender(
      <StrictMode>
        <Activity mode="visible">
          <Probe tick={2} onProbe={probe} />
        </Activity>
      </StrictMode>,
    );
    runIdle();
    expect(mounted.writes).toEqual([true, false, true]);
    expect(probe).toHaveBeenCalledTimes(1);

    rerender(
      <StrictMode>
        <Activity mode="hidden">
          <Probe tick={2} onProbe={probe} />
        </Activity>
      </StrictMode>,
    );
    expect(mounted.ref.current).toBe(false);
    expect(probeGeneration.writes).toEqual([1, 2]);
    runIdle();
    expect(probe).toHaveBeenCalledTimes(1);

    rerender(
      <StrictMode>
        <Activity mode="visible">
          <Probe tick={2} onProbe={probe} />
        </Activity>
      </StrictMode>,
    );
    expect(mounted.ref.current).toBe(true);
    // Passive restore happens after sibling layout effects on Activity reveal.
    expect(siblingLayoutOnReveal).toEqual([false, false, false, false]);
    expect(mounted.writes).toEqual([
      true,
      false,
      true,
      false,
      true,
      false,
      true,
    ]);
    expect(probeGeneration.writes).toEqual([1, 2, 3]);
    runIdle();
    expect(probe).toHaveBeenCalledTimes(2);

    unmount();
    expect(mounted.writes.at(-1)).toBe(false);
    expect(probeGeneration.writes).toEqual([1, 2, 3, 4]);
  });

  it("invalidates the previous probe and runs the new one when probe changes", () => {
    const mountedRef: RefObject<boolean> = { current: false };
    const probeGenerationRef: RefObject<number> = { current: 0 };
    const probeA = vi.fn();
    const probeB = vi.fn();

    function Probe({ probe }: { probe: () => void }) {
      useAuthSessionProbeLifecycle(mountedRef, probeGenerationRef, probe);
      return null;
    }

    const { rerender, unmount } = render(<Probe probe={probeA} />);
    runIdle();
    expect(probeA).toHaveBeenCalledTimes(1);
    expect(probeGenerationRef.current).toBe(0);

    rerender(<Probe probe={probeB} />);
    runIdle();
    expect(mountedRef.current).toBe(true);
    expect(probeGenerationRef.current).toBe(1);
    expect(probeB).toHaveBeenCalledTimes(1);

    unmount();
    expect(mountedRef.current).toBe(false);
    expect(probeGenerationRef.current).toBe(2);
  });
});
