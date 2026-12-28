import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  JOBS_PANES_ATTRIBUTE,
  JOBS_TWO_PANE_MIN_WIDTH,
  useJobsTwoPaneFit,
} from "./use-jobs-two-pane-fit";

describe("useJobsTwoPaneFit", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("observes the marked jobs panes row, updates fit state from contentRect.width, and disconnects on unmount", () => {
    const row = document.createElement("div");
    row.setAttribute(JOBS_PANES_ATTRIBUTE, "");
    document.body.appendChild(row);

    const observers: Array<{
      observe: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
      fire: (width: number) => void;
    }> = [];

    class FakeResizeObserver {
      observe = vi.fn();
      disconnect = vi.fn();
      unobserve = vi.fn();
      constructor(private readonly cb: ResizeObserverCallback) {
        observers.push({
          observe: this.observe,
          disconnect: this.disconnect,
          fire: (width: number) => {
            this.cb(
              [
                {
                  contentRect: new DOMRectReadOnly(0, 0, width, 600),
                } as ResizeObserverEntry,
              ],
              this,
            );
          },
        });
      }
    }

    vi.stubGlobal("ResizeObserver", FakeResizeObserver);

    const captured: { fits: boolean | null } = { fits: null };
    function Probe() {
      captured.fits = useJobsTwoPaneFit();
      return null;
    }

    const { unmount } = render(<Probe />);
    expect(captured.fits).toBeNull();
    expect(observers).toHaveLength(1);
    expect(observers[0]?.observe).toHaveBeenCalledWith(row);

    act(() => {
      observers[0]?.fire(JOBS_TWO_PANE_MIN_WIDTH - 1);
    });
    expect(captured.fits).toBe(false);

    act(() => {
      observers[0]?.fire(JOBS_TWO_PANE_MIN_WIDTH);
    });
    expect(captured.fits).toBe(true);

    unmount();
    expect(observers[0]?.disconnect).toHaveBeenCalledTimes(1);
  });
});
