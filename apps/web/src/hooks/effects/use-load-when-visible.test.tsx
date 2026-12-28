import { render } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { useLoadWhenVisible } from "./use-load-when-visible";

describe("useLoadWhenVisible", () => {
  it("fires once per boundary, re-arms when boundaryKey changes while armed, and ignores onVisible identity changes", () => {
    const instances: Array<{
      observe: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
      trigger: (isIntersecting: boolean) => void;
    }> = [];

    class FakeIntersectionObserver {
      observe = vi.fn();
      disconnect = vi.fn();
      unobserve = vi.fn();
      takeRecords = vi.fn(() => []);
      root = null;
      rootMargin = "";
      scrollMargin = "";
      thresholds = [];

      constructor(private readonly cb: IntersectionObserverCallback) {
        instances.push({
          observe: this.observe,
          disconnect: this.disconnect,
          trigger: (isIntersecting: boolean) => {
            this.cb([{ isIntersecting } as IntersectionObserverEntry], this);
          },
        });
      }
    }

    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);

    function Probe({
      armed,
      boundaryKey,
      onVisible,
    }: {
      armed: boolean;
      boundaryKey: string;
      onVisible: () => void;
    }) {
      const ref = useRef<HTMLDivElement>(null);
      useLoadWhenVisible(ref, { armed, boundaryKey, onVisible });
      return <div ref={ref} />;
    }

    const firstOnVisible = vi.fn();
    const secondOnVisible = vi.fn();

    const { rerender, unmount } = render(
      <Probe armed={true} boundaryKey="row-1" onVisible={firstOnVisible} />,
    );
    expect(instances).toHaveLength(1);
    expect(instances[0]?.observe).toHaveBeenCalledTimes(1);

    // Changing onVisible on an unrelated rerender must not recreate the observer,
    // and the next intersection invokes the latest callback.
    rerender(
      <Probe armed={true} boundaryKey="row-1" onVisible={secondOnVisible} />,
    );
    expect(instances).toHaveLength(1);
    expect(instances[0]?.disconnect).not.toHaveBeenCalled();

    instances[0]?.trigger(false);
    expect(secondOnVisible).not.toHaveBeenCalled();

    instances[0]?.trigger(true);
    expect(firstOnVisible).not.toHaveBeenCalled();
    expect(secondOnVisible).toHaveBeenCalledTimes(1);
    expect(instances[0]?.disconnect).toHaveBeenCalledTimes(1);

    // Moving the boundary while armed stays true re-arms observation.
    rerender(
      <Probe armed={true} boundaryKey="row-2" onVisible={secondOnVisible} />,
    );
    expect(instances).toHaveLength(2);
    expect(instances[1]?.observe).toHaveBeenCalledTimes(1);

    instances[1]?.trigger(true);
    expect(secondOnVisible).toHaveBeenCalledTimes(2);

    unmount();
    expect(instances[1]?.disconnect).toHaveBeenCalled();
  });
});
