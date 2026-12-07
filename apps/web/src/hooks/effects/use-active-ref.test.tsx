import { render } from "@testing-library/react";
import {
  Activity,
  type RefObject,
  StrictMode,
  useEffect,
  useLayoutEffect,
} from "react";
import { describe, expect, it } from "vitest";

import { useActiveRef } from "./use-active-ref";

describe("useActiveRef", () => {
  it("keeps activeRef.current true during render and before passive effects by default, and flips false on unmount", () => {
    const observed: boolean[] = [];
    const captured: { ref: RefObject<boolean> | null } = { ref: null };

    function Probe() {
      const alive = useActiveRef();
      captured.ref = alive;
      observed.push(alive.current);
      useEffect(() => {
        observed.push(alive.current);
        return () => {
          // Layout cleanup runs before passive cleanup.
          observed.push(alive.current);
        };
      }, [alive]);
      return null;
    }

    const { unmount } = render(<Probe />);
    expect(observed).toEqual([true, true]);
    expect(captured.ref?.current).toBe(true);

    unmount();
    expect(captured.ref?.current).toBe(false);
    expect(observed).toEqual([true, true, false]);
  });

  it("supports initial=false during render and flips true in layout effect", () => {
    const observed: boolean[] = [];

    function Probe() {
      const alive = useActiveRef(false);
      observed.push(alive.current);
      useLayoutEffect(() => {
        observed.push(alive.current);
      }, [alive]);
      return null;
    }

    render(<Probe />);
    expect(observed).toEqual([false, true]);
  });

  it("restores before sibling layout setup on Activity reveal and clears before sibling layout cleanup on hide", () => {
    const siblingLayoutSetup: boolean[] = [];
    const siblingLayoutCleanup: boolean[] = [];
    const captured: { ref: RefObject<boolean> | null } = { ref: null };

    function Probe() {
      const alive = useActiveRef();
      captured.ref = alive;
      useLayoutEffect(() => {
        siblingLayoutSetup.push(alive.current);
        return () => {
          siblingLayoutCleanup.push(alive.current);
        };
      }, [alive]);
      return null;
    }

    const { rerender, unmount } = render(
      <Activity mode="visible">
        <Probe />
      </Activity>,
    );
    expect(captured.ref?.current).toBe(true);
    expect(siblingLayoutSetup).toEqual([true]);

    rerender(
      <Activity mode="hidden">
        <Probe />
      </Activity>,
    );
    expect(captured.ref?.current).toBe(false);
    expect(siblingLayoutCleanup).toEqual([false]);

    rerender(
      <Activity mode="visible">
        <Probe />
      </Activity>,
    );
    expect(captured.ref?.current).toBe(true);
    expect(siblingLayoutSetup).toEqual([true, true]);

    unmount();
    expect(captured.ref?.current).toBe(false);
    expect(siblingLayoutCleanup).toEqual([false, false]);
  });

  it("survives StrictMode replay across mount, Activity hide/reveal, and unmount", () => {
    const siblingLayoutSetup: boolean[] = [];
    const captured: { ref: RefObject<boolean> | null } = { ref: null };

    function Probe() {
      const alive = useActiveRef();
      captured.ref = alive;
      useLayoutEffect(() => {
        siblingLayoutSetup.push(alive.current);
      }, [alive]);
      return null;
    }

    const { rerender, unmount } = render(
      <StrictMode>
        <Activity mode="visible">
          <Probe />
        </Activity>
      </StrictMode>,
    );
    expect(captured.ref?.current).toBe(true);
    expect(siblingLayoutSetup).toEqual([true, true]);

    rerender(
      <StrictMode>
        <Activity mode="hidden">
          <Probe />
        </Activity>
      </StrictMode>,
    );
    expect(captured.ref?.current).toBe(false);

    rerender(
      <StrictMode>
        <Activity mode="visible">
          <Probe />
        </Activity>
      </StrictMode>,
    );
    expect(captured.ref?.current).toBe(true);
    expect(siblingLayoutSetup).toEqual([true, true, true, true]);

    unmount();
    expect(captured.ref?.current).toBe(false);
  });
});
