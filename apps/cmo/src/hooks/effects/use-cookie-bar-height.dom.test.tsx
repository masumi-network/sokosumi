// @vitest-environment happy-dom

import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useCookieBarHeight } from "./use-cookie-bar-height";

let host: HTMLDivElement;
let root: Root;
const originalResizeObserver = globalThis.ResizeObserver;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  document.body.style.removeProperty("--cookie-bar-h");
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.style.removeProperty("--cookie-bar-h");
  globalThis.ResizeObserver = originalResizeObserver;
});

function Probe({ active }: { active: boolean }) {
  const ref = useRef<HTMLElement>(null);
  useCookieBarHeight(ref, active);
  return active ? (
    <section ref={ref} className="cookie-panel">
      Cookie bar
    </section>
  ) : null;
}

it("measures the rendered banner height, updates on resize, and clears on hide", async () => {
  let height = 88.4;
  let notify: ResizeObserverCallback | null = null;
  const disconnect = vi.fn();

  class FakeResizeObserver {
    constructor(callback: ResizeObserverCallback) {
      notify = callback;
    }
    observe(target: Element) {
      vi.spyOn(target, "getBoundingClientRect").mockImplementation(() => ({
        width: 800,
        height,
        top: 0,
        left: 0,
        right: 800,
        bottom: height,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }));
    }
    unobserve() {}
    disconnect() {
      disconnect();
    }
  }
  globalThis.ResizeObserver = FakeResizeObserver as typeof ResizeObserver;

  await act(async () => root.render(<Probe active={true} />));
  // Trigger the observer callback to reflect the spied height on mount/resize.
  act(() => notify?.([], {} as ResizeObserver));
  expect(document.body.style.getPropertyValue("--cookie-bar-h")).toBe("89px");

  // Large root text / wrap grows the banner to 327px.
  height = 327;
  act(() => notify?.([], {} as ResizeObserver));
  expect(document.body.style.getPropertyValue("--cookie-bar-h")).toBe("327px");

  // Dismissing the banner disconnects the observer and removes the override.
  await act(async () => root.render(<Probe active={false} />));
  expect(disconnect).toHaveBeenCalledTimes(1);
  expect(document.body.style.getPropertyValue("--cookie-bar-h")).toBe("");
});
