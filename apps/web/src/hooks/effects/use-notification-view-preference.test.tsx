import { act, render, renderHook } from "@testing-library/react";
import { useEffect } from "react";
import { flushSync } from "react-dom";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { setNotificationViewPreference } from "@/contexts/notification-view-storage";
import { useNotificationViewPreference } from "./use-notification-view-preference";

describe("useNotificationViewPreference", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it("restores the persisted view in a layout effect before passive effects run and persists switches", () => {
    setNotificationViewPreference("unread");
    const observedInPassiveEffect: string[] = [];

    function Probe() {
      const { view, viewRef } = useNotificationViewPreference();
      useEffect(() => {
        observedInPassiveEffect.push(viewRef.current);
      }, [viewRef]);
      return <span data-view={view} />;
    }

    const { container } = render(<Probe />);
    expect(observedInPassiveEffect).toEqual(["unread"]);
    expect(container.querySelector("span")?.getAttribute("data-view")).toBe(
      "unread",
    );
  });

  it("updates state, ref, and localStorage via commitView and starts at all during SSR", () => {
    const { result } = renderHook(() => useNotificationViewPreference());
    expect(result.current.view).toBe("all");
    expect(result.current.viewRef.current).toBe("all");

    act(() => {
      result.current.commitView("mentions");
    });

    expect(result.current.view).toBe("mentions");
    expect(result.current.viewRef.current).toBe("mentions");

    function SsrProbe() {
      const { view } = useNotificationViewPreference();
      return <span>{view}</span>;
    }

    expect(renderToString(<SsrProbe />)).toBe("<span>all</span>");
  });

  it("hydrates server-rendered HTML and restores the persisted view before a preceding sibling's passive effect", () => {
    setNotificationViewPreference("unread");
    const observedInPassiveEffect: string[] = [];

    function PrecedingPassiveProbe() {
      useEffect(() => {
        observedInPassiveEffect.push("preceding-passive");
      }, []);
      return null;
    }

    function HydrationProbe() {
      const { view, viewRef } = useNotificationViewPreference();
      useEffect(() => {
        observedInPassiveEffect.push(`feed-fetch:${viewRef.current}`);
      }, [viewRef]);
      return <span data-testid="notification-view">{view}</span>;
    }

    function Tree() {
      return (
        <>
          <PrecedingPassiveProbe />
          <HydrationProbe />
        </>
      );
    }

    const html = renderToString(<Tree />);
    expect(html).toContain(">all<");

    const host = document.createElement("div");
    host.innerHTML = html;
    document.body.append(host);
    let root: Root | null = null;

    try {
      act(() => {
        flushSync(() => {
          root = hydrateRoot(host, <Tree />);
        });
        expect(
          host.querySelector('[data-testid="notification-view"]')?.textContent,
        ).toBe("unread");
      });
      expect(observedInPassiveEffect).toEqual([
        "preceding-passive",
        "feed-fetch:unread",
      ]);
    } finally {
      if (root) {
        const mountedRoot: Root = root;
        act(() => {
          mountedRoot.unmount();
        });
      }
      host.remove();
    }
  });
});
