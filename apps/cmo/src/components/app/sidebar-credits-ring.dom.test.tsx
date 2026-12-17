// @vitest-environment happy-dom

import type { CmoCreditUsage } from "@sokosumi/core-client";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cmoBilling, cmoOverview } from "../../test-fixtures/cmo";
import { creditSummary } from "./credits-card";
import { Sidebar } from "./sidebar";
import {
  creditsArcOffset,
  RING_CIRCUMFERENCE,
  SidebarCreditsRing,
} from "./sidebar-credits-ring";

function sampleUsage(patch: Partial<CmoCreditUsage> = {}): CmoCreditUsage {
  return {
    since: new Date("2026-12-01T00:00:00.000Z"),
    period: "billing_period",
    allowanceCredits: 10_000,
    usedCredits: 482,
    writingCredits: 120,
    picturesCredits: 240,
    picturesCount: 30,
    shortVideosCredits: 122,
    shortVideosCount: 9,
    talkingVideosCredits: 0,
    talkingVideosCount: 0,
    seoCredits: 0,
    seoCount: 0,
    otherCredits: 0,
    ...patch,
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("creditSummary and creditsArcOffset", () => {
  it("computes remaining share, percentage, and SVG dashoffset from billing allowance", () => {
    const summary = creditSummary(
      cmoBilling({
        status: "active",
        periodEnd: new Date("2027-01-13T10:00:00.000Z"),
        availableCredits: 9_518.4,
        usage: sampleUsage(),
      }),
    );

    expect(summary.available).toBe(9_518);
    expect(summary.allowance).toBe(10_000);
    expect(summary.used).toBe(482);
    expect(summary.remainingRatio).toBeCloseTo(0.95184, 5);
    expect(summary.remainingPercent).toBe(95);
    expect(summary.level).toBe("normal");
    expect(summary.renews).toBe("13 Jan");
    expect(summary.rows.map((row) => row.key)).toEqual([
      "writing",
      "pictures",
      "short_videos",
    ]);

    const offset = creditsArcOffset(summary.remainingRatio);
    expect(offset).toBeCloseTo(RING_CIRCUMFERENCE * (1 - 0.95184), 4);
  });

  it("clamps topped-up balances to a full ring and flags low and empty thresholds", () => {
    const toppedUp = creditSummary(
      cmoBilling({
        availableCredits: 14_000,
        usage: sampleUsage({ allowanceCredits: 10_000 }),
      }),
    );
    expect(toppedUp.remainingRatio).toBe(1);
    expect(toppedUp.remainingPercent).toBe(100);
    expect(toppedUp.level).toBe("normal");
    expect(creditsArcOffset(toppedUp.remainingRatio)).toBe(0);

    const atLowBoundary = creditSummary(
      cmoBilling({
        availableCredits: 1_500,
        usage: sampleUsage({ allowanceCredits: 10_000, usedCredits: 8_500 }),
      }),
    );
    expect(atLowBoundary.remainingPercent).toBe(15);
    expect(atLowBoundary.level).toBe("low");

    const tinyPositive = creditSummary(
      cmoBilling({
        availableCredits: 10,
        usage: sampleUsage({ allowanceCredits: 10_000, usedCredits: 9_990 }),
      }),
    );
    expect(tinyPositive.level).toBe("low");
    // Tiny non-zero balance keeps a minimum visible arc stub.
    expect(creditsArcOffset(tinyPositive.remainingRatio)).toBeCloseTo(
      RING_CIRCUMFERENCE * (1 - 0.04),
      4,
    );

    const empty = creditSummary(
      cmoBilling({
        availableCredits: 0,
        usage: sampleUsage({ allowanceCredits: 10_000, usedCredits: 10_000 }),
      }),
    );
    expect(empty.remainingRatio).toBe(0);
    expect(empty.remainingPercent).toBe(0);
    expect(empty.level).toBe("empty");
    expect(creditsArcOffset(empty.remainingRatio)).toBeNull();
  });

  it("falls back to available / (available + used) when no monthly allowance exists", () => {
    const testerLow = creditSummary(
      cmoBilling({
        availableCredits: 500,
        hasTesterCredits: true,
        usage: sampleUsage({
          period: "last_30_days",
          allowanceCredits: null,
          usedCredits: 4_500,
        }),
      }),
    );
    expect(testerLow.remainingRatio).toBeCloseTo(0.1, 5);
    expect(testerLow.remainingPercent).toBe(10);
    expect(testerLow.level).toBe("low");

    const freshNoUsage = creditSummary(
      cmoBilling({ availableCredits: 40, usage: undefined }),
    );
    expect(freshNoUsage.remainingRatio).toBe(1);
    expect(freshNoUsage.level).toBe("normal");
  });
});

describe("SidebarCreditsRing", () => {
  it("renders a rounded-cap SVG ring with centered diamond and opens the breakdown popover", async () => {
    const openedSettings: string[] = [];
    const topUp = vi.fn(async () => ({
      url: null,
      error: "Checkout paused in test.",
    }));

    await act(async () =>
      root.render(
        <SidebarCreditsRing
          billing={cmoBilling({
            tier: "starter",
            interval: "month",
            status: "active",
            periodEnd: new Date("2027-01-13T10:00:00.000Z"),
            availableCredits: 9_518,
            usage: sampleUsage(),
          })}
          topUp={topUp}
          onOpenSettings={(view) => openedSettings.push(view)}
        />,
      ),
    );

    const trigger = container.querySelector<HTMLButtonElement>(
      ".credits-ring-trigger",
    );
    expect(trigger).not.toBeNull();
    expect(trigger?.getAttribute("data-level")).toBe("normal");
    expect(trigger?.getAttribute("aria-label")).toBe(
      "Credits: 9,518 of 10,000 left (95%)",
    );
    expect(trigger?.getAttribute("title")).toBe(
      "Credits: 9,518 of 10,000 left (95%)",
    );
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    expect(trigger?.hasAttribute("aria-haspopup")).toBe(false);

    const popover = container.querySelector<HTMLDivElement>(".credits-pop");
    expect(popover?.getAttribute("popover")).toBe("auto");
    expect(trigger?.getAttribute("popovertarget")).toBe(popover?.id);
    expect(trigger?.getAttribute("aria-controls")).toBe(popover?.id);
    // Closed popover leaves its body unmounted so it never collides with page controls.
    expect(popover?.textContent).toBe("");

    const svg = trigger?.querySelector("svg.credits-ring-svg");
    expect(svg?.getAttribute("aria-hidden")).toBe("true");
    const arc = svg?.querySelector(".credits-ring-arc");
    expect(arc?.getAttribute("stroke-linecap")).toBe("round");
    expect(Number(arc?.getAttribute("stroke-dashoffset"))).toBeCloseTo(
      RING_CIRCUMFERENCE * (1 - 0.9518),
      3,
    );
    const diamond = svg?.querySelector("rect.credits-ring-diamond");
    expect(diamond?.getAttribute("transform")).toBe("rotate(45 16 16)");

    // Clicking the ring opens the popover with headline, bar, breakdown, and actions.
    await act(async () => trigger?.click());
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
    expect(popover?.hasAttribute("data-open")).toBe(true);
    expect(popover?.textContent).toContain("9,518 credits left");
    expect(popover?.textContent).toContain("95%");
    expect(popover?.textContent).toContain("482 of 10,000 used this month");
    expect(popover?.textContent).toContain("Renews 13 Jan");

    const bar = popover?.querySelector('[role="progressbar"]');
    expect(bar?.getAttribute("aria-valuenow")).toBe("95");
    expect(bar?.getAttribute("aria-label")).toBe("Credits remaining");

    expect(popover?.textContent).toContain("Strategy, writing and chat");
    expect(popover?.textContent).toContain("Pictures · 30 made");
    expect(popover?.textContent).toContain("Short videos · 9 made");
    expect(popover?.textContent).not.toContain("Talking videos");

    // Add credits triggers the topUp action.
    const addCredits = [...(popover?.querySelectorAll("button") ?? [])].find(
      (btn) => btn.textContent === "Add credits",
    );
    expect(addCredits).toBeDefined();
    await act(async () => addCredits?.click());
    expect(topUp).toHaveBeenCalledTimes(1);
    expect(popover?.querySelector('[role="alert"]')?.textContent).toBe(
      "Checkout paused in test.",
    );

    // Billing & Settings closes the popover and opens Settings.
    const settingsLink = popover?.querySelector<HTMLAnchorElement>(
      "a.credits-pop-settings",
    );
    expect(settingsLink?.textContent).toBe("Billing & Settings");
    await act(async () => settingsLink?.click());
    expect(openedSettings).toEqual(["settings"]);
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    expect(popover?.textContent).toBe("");
  });

  it("closes on Escape with focus return and on outside pointerdown", async () => {
    await act(async () =>
      root.render(
        <SidebarCreditsRing
          billing={cmoBilling({
            availableCredits: 5_000,
            usage: sampleUsage({ usedCredits: 5_000 }),
          })}
          onOpenSettings={() => {}}
        />,
      ),
    );

    const trigger = container.querySelector<HTMLButtonElement>(
      ".credits-ring-trigger",
    );
    await act(async () => trigger?.click());
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");

    // Escape closes and returns focus to the trigger button.
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);

    // Re-open and click outside to dismiss.
    await act(async () => trigger?.click());
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      document.body.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true }),
      );
    });
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
  });

  it("renders low and empty states accurately without stray arc dots or topUp when unavailable", async () => {
    await act(async () =>
      root.render(
        <SidebarCreditsRing
          billing={cmoBilling({
            availableCredits: 0,
            usage: sampleUsage({
              allowanceCredits: 10_000,
              usedCredits: 10_000,
              writingCredits: 0,
              picturesCredits: 0,
              picturesCount: 0,
              shortVideosCredits: 0,
              shortVideosCount: 0,
            }),
          })}
          topUp={null}
          onOpenSettings={() => {}}
        />,
      ),
    );

    const trigger = container.querySelector<HTMLButtonElement>(
      ".credits-ring-trigger",
    );
    expect(trigger?.getAttribute("data-level")).toBe("empty");
    // At 0 credits no active arc renders (avoids a stray round-cap dot).
    expect(trigger?.querySelector(".credits-ring-arc")).toBeNull();
    expect(trigger?.querySelector(".credits-ring-track")).not.toBeNull();
    expect(trigger?.querySelector(".credits-ring-diamond")).not.toBeNull();

    await act(async () => trigger?.click());
    const popover = container.querySelector(".credits-pop");
    expect(popover?.textContent).toContain("0 credits left");
    expect(popover?.querySelector(".credits-pop-breakdown")).toBeNull();
    expect(popover?.textContent).not.toContain("Add credits");
    expect(popover?.textContent).toContain("Billing & Settings");

    // Low state (10% remaining) shows warning level + active arc.
    await act(async () =>
      root.render(
        <SidebarCreditsRing
          billing={cmoBilling({
            availableCredits: 1_000,
            usage: sampleUsage({
              allowanceCredits: 10_000,
              usedCredits: 9_000,
            }),
          })}
          topUp={null}
          onOpenSettings={() => {}}
        />,
      ),
    );
    expect(trigger?.getAttribute("data-level")).toBe("low");
    expect(trigger?.querySelector(".credits-ring-arc")).not.toBeNull();
  });

  it("sits cleanly in the CMO sidebar footer row beside Share and works without Share", async () => {
    const overview = cmoOverview({
      billing: cmoBilling({
        status: "active",
        availableCredits: 8_400,
        usage: sampleUsage({ allowanceCredits: 10_000, usedCredits: 1_600 }),
      }),
    });

    await act(async () =>
      root.render(
        <Sidebar
          onSearch={() => {}}
          overview={overview}
          view="today"
          onSelect={() => {}}
          name="Patrick"
          email="patrick@acme.io"
          onShare={() => {}}
          onConnectAgent={() => {}}
        />,
      ),
    );

    const row = container.querySelector(".side-foot-row");
    expect(row?.querySelector(".side-share")).not.toBeNull();
    expect(row?.querySelector(".credits-ring-trigger")).not.toBeNull();

    await act(async () =>
      root.render(
        <Sidebar
          onSearch={() => {}}
          overview={overview}
          view="today"
          onSelect={() => {}}
          name="Patrick"
          email="patrick@acme.io"
        />,
      ),
    );

    expect(container.querySelector(".side-share")).toBeNull();
    expect(
      container.querySelector(".side-foot-row .credits-ring-trigger"),
    ).not.toBeNull();
  });

  it("formats bonus balances above plan allowance without 'X of Y (100%)' clutter", async () => {
    await act(async () =>
      root.render(
        <SidebarCreditsRing
          billing={cmoBilling({
            tier: "growth",
            interval: "month",
            status: "active",
            periodEnd: new Date("2027-01-13T10:00:00.000Z"),
            availableCredits: 796_030,
            usage: sampleUsage({
              period: "billing_period",
              allowanceCredits: 25_000,
              usedCredits: 81_919,
            }),
          })}
          onOpenSettings={() => {}}
        />,
      ),
    );

    const trigger = container.querySelector<HTMLButtonElement>(
      ".credits-ring-trigger",
    );
    expect(trigger?.getAttribute("aria-label")).toBe(
      "Credits: 796,030 left (25,000/mo plan)",
    );
    const popover = container.querySelector<HTMLDivElement>(".credits-pop");
    await act(async () => trigger?.click());
    expect(popover?.querySelector(".credits-pop-pct")).toBeNull();
    expect(popover?.textContent).toContain("796,030 credits left");
    expect(popover?.textContent).toContain(
      "81,919 used this month (25,000/mo plan)",
    );
    expect(popover?.textContent).not.toContain("796,030 of 25,000");
  });
});
