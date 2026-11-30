// @vitest-environment happy-dom

import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useTabFallbackFocus } from "./use-tab-fallback-focus";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function Harness({
  showMonth,
  enabled = true,
}: {
  showMonth: boolean;
  enabled?: boolean;
}) {
  const [tab, setTab] = useState<"plan" | "month">("month");
  const [fallbackCount, setFallbackCount] = useState(0);
  if (tab === "month" && !showMonth) {
    setTab("plan");
    setFallbackCount((n) => n + 1);
  }
  const tabListRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const fallbackTabRef = useRef<HTMLButtonElement>(null);
  useTabFallbackFocus({
    fallbackCount,
    enabled,
    tabListRef,
    panelRef,
    fallbackTabRef,
  });
  return (
    <div>
      <button type="button" id="outside">
        Outside
      </button>
      <div ref={tabListRef} role="tablist">
        <button ref={fallbackTabRef} type="button" role="tab" id="tab-plan">
          Plan
        </button>
        {showMonth ? (
          <button type="button" role="tab" id="tab-month">
            Month
          </button>
        ) : null}
      </div>
      <div ref={panelRef} role="tabpanel">
        {tab === "month" ? (
          <button type="button" id="month-entry">
            Entry
          </button>
        ) : (
          <button type="button" id="plan-entry">
            Plan item
          </button>
        )}
      </div>
    </div>
  );
}

it("moves focus to the fallback tab when the removed tab or its panel held focus", () => {
  act(() => root.render(<Harness showMonth />));
  host.querySelector<HTMLButtonElement>("#tab-month")?.focus();
  expect(document.activeElement?.id).toBe("tab-month");

  act(() => root.render(<Harness showMonth={false} />));
  expect(document.activeElement?.id).toBe("tab-plan");

  // Remount fresh to test focus inside the removed panel.
  act(() => root.unmount());
  root = createRoot(host);
  act(() => root.render(<Harness showMonth />));
  host.querySelector<HTMLButtonElement>("#month-entry")?.focus();
  expect(document.activeElement?.id).toBe("month-entry");

  act(() => root.render(<Harness showMonth={false} />));
  expect(document.activeElement?.id).toBe("tab-plan");
});

it("moves focus to the fallback tab even when Blink fires focusout before detaching the removed tab", () => {
  act(() => root.render(<Harness showMonth />));
  const monthTab = host.querySelector<HTMLButtonElement>("#tab-month");
  monthTab?.focus();
  expect(document.activeElement?.id).toBe("tab-month");

  // Simulate Blink firing focusout(relatedTarget: null) while the button is
  // still connected right as React removes it in the same commit.
  act(() => {
    monthTab?.dispatchEvent(
      new FocusEvent("focusout", { bubbles: true, relatedTarget: null }),
    );
    root.render(<Harness showMonth={false} />);
  });
  expect(document.activeElement?.id).toBe("tab-plan");
});

it("does not steal focus from outside controls or blurred state", async () => {
  act(() => root.render(<Harness showMonth />));
  host.querySelector<HTMLButtonElement>("#outside")?.focus();
  expect(document.activeElement?.id).toBe("outside");

  act(() => root.render(<Harness showMonth={false} />));
  expect(document.activeElement?.id).toBe("outside");

  // Blurred back to document body stays on body once the microtask settles.
  act(() => root.unmount());
  root = createRoot(host);
  act(() => root.render(<Harness showMonth />));
  const monthTab = host.querySelector<HTMLButtonElement>("#tab-month");
  monthTab?.focus();
  monthTab?.blur();
  await Promise.resolve();

  act(() => root.render(<Harness showMonth={false} />));
  expect(document.activeElement?.id).not.toBe("tab-plan");
});
