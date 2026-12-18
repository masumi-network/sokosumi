// @vitest-environment happy-dom

import type { CmoOverview } from "@sokosumi/core-client";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { draft } from "../../test-fixtures/onboarding";
import { StrategyDeck } from "./strategy-deck";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("StrategyDeck", () => {
  it("steps through slides by click and keyboard and keeps alternatives and full breakdown wired", async () => {
    const base = draft();
    const overview: CmoOverview = {
      ...base,
      brandBrain: {
        ...base.brandBrain!,
        gtmModel: "b2b_sales",
      },
      strategy: {
        ...base.strategy!,
        why: "Lead with technical proof before asking for a call.",
        barrier: {
          kind: "trust",
          text: "Buyers compare three vendors before booking a demo.",
        },
        idea: {
          who: "Engineering leads",
          position: "Fastest 5-axis turnaround with upfront checks",
          attract: "Real shop-floor breakdowns",
          offer: "Free 72-hour CAD review",
          sentence: "Win aerospace buyers with proof-first content.",
        },
        channels: [
          {
            channel: "linkedin",
            cadence: "5 a week",
            role: "primary",
            why: "Where engineering buyers compare vendors.",
          },
          {
            channel: "youtube",
            cadence: "3 a week",
            role: "supporting",
            why: "Shop-floor clips build familiarity.",
          },
          {
            channel: "tiktok",
            cadence: "3 a week",
            role: "syndicated",
            why: "Repurposed short videos reach new engineers.",
          },
        ],
        alternatives: [
          {
            sentence: "Run promo discounts on LinkedIn.",
            why: "Faster clicks, weaker pricing power.",
          },
        ],
      },
    };
    const onOpenFull = vi.fn();
    const onOpenEntry = vi.fn();

    await act(async () => {
      root.render(
        <StrategyDeck
          overview={overview}
          strategy={overview.strategy!}
          goal="Get engineering leads to request a CAD review"
          onOpenEntry={onOpenEntry}
          onOpenFull={onOpenFull}
        />,
      );
    });

    expect(container.textContent).toContain("B2B sales-led");
    expect(container.textContent).toContain(
      "Buyers compare three vendors before booking a demo.",
    );

    const compareButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Compare them",
    );
    expect(compareButton).toBeTruthy();
    await act(async () => {
      compareButton?.click();
    });
    expect(container.textContent).toContain("Run promo discounts on LinkedIn.");

    const customerSlide = container.querySelector<HTMLButtonElement>(
      "#ob-deck-slide-customer",
    );
    expect(customerSlide).toBeTruthy();
    await act(async () => {
      customerSlide?.click();
    });
    expect(container.textContent).toContain("Who we win first");
    expect(container.textContent).toContain("Engineering leads");

    const offerSlide = container.querySelector<HTMLButtonElement>(
      "#ob-deck-slide-offer",
    );
    expect(offerSlide).toBeTruthy();
    await act(async () => {
      offerSlide?.click();
    });
    expect(container.textContent).toContain("The offer");
    expect(container.textContent).toContain("Free 72-hour CAD review");

    const channelsSlide = container.querySelector<HTMLButtonElement>(
      "#ob-deck-slide-channels",
    );
    expect(channelsSlide).toBeTruthy();
    await act(async () => {
      channelsSlide?.click();
    });
    expect(container.textContent).toContain("Primary focus");
    expect(container.textContent).toContain("Supporting");
    expect(container.textContent).toContain("Cross-posted");

    await act(async () => {
      channelsSlide?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "End", bubbles: true }),
      );
    });
    expect(container.textContent).toContain(
      "Examples and how we track results",
    );

    const fullButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Open full breakdown"),
    );
    expect(fullButton).toBeTruthy();
    await act(async () => {
      fullButton?.click();
    });
    expect(onOpenFull).toHaveBeenCalledTimes(1);
  });

  it("explains what to connect to measure instead of showing missing-analytics disclaimers during onboarding", async () => {
    const base = draft();
    const overview: CmoOverview = {
      ...base,
      strategyVersion: {
        ...base.strategyVersion!,
        approvedAt: null,
      },
      strategy: {
        ...base.strategy!,
        objective: {
          metric: "New Studio accounts",
          outcome: "More token founders opening NMKR Studio accounts",
          baseline: "No site analytics supplied.",
          target: "40 accounts a month",
        },
        measurement: {
          ...base.strategy!.measurement!,
          sourceOfTruth:
            "Google Analytics key events for completed Studio account signups",
        },
        funnel: [
          {
            stage: "awareness",
            goal: "Founders discover NMKR.",
            owner: "cuso",
            channels: ["x", "youtube"],
            metric: "People who saw posts",
            measure: {
              basis: "unknown",
              source: "X follower estimate does not measure post views.",
            },
          },
          {
            stage: "interest",
            goal: "Founders inspect Studio pages.",
            owner: "cuso",
            channels: ["x", "seo"],
            metric: "Visits to Studio pages",
            measure: {
              basis: "unknown",
              source: "No site analytics supplied.",
            },
          },
          {
            stage: "desire",
            goal: "Founders check Studio pricing.",
            owner: "cuso",
            channels: ["x"],
            metric: "Clicks to Studio pricing",
            measure: {
              basis: "unknown",
              source: "No pricing click totals supplied.",
            },
          },
          {
            stage: "action",
            goal: "Founders open a Studio account.",
            owner: "shared",
            channels: ["x"],
            metric: "New Studio accounts",
            measure: {
              basis: "unknown",
              source: "No connected account-start data.",
            },
          },
        ],
      },
    };

    await act(async () => {
      root.render(
        <StrategyDeck
          overview={overview}
          strategy={overview.strategy!}
          goal="More token founders opening NMKR Studio accounts"
        />,
      );
    });

    expect(container.textContent).not.toContain("No site analytics supplied.");

    const proofSlide = container.querySelector<HTMLButtonElement>(
      "#ob-deck-slide-proof",
    );
    expect(proofSlide).toBeTruthy();
    await act(async () => {
      proofSlide?.click();
    });

    expect(container.textContent).toContain("What we measure");
    expect(container.textContent).toContain(
      "You connect these on Launch after you approve your strategy.",
    );
    expect(container.textContent).toContain("Connect X and YouTube on Launch");
    expect(container.textContent).toContain(
      "Connect Google Analytics on Launch",
    );
    expect(container.textContent).not.toContain(
      "X follower estimate does not measure post views.",
    );
    expect(container.textContent).not.toContain("No site analytics supplied.");
    expect(container.textContent).not.toContain(
      "No pricing click totals supplied.",
    );
    expect(container.textContent).not.toContain(
      "No connected account-start data.",
    );
  });

  it("strips leaked raw research citation IDs from rendered pillar copy and example posts", async () => {
    const base = draft();
    const overview: CmoOverview = {
      ...base,
      strategy: {
        ...base.strategy!,
        pillars: [
          {
            name: "Mint Confirmation Checks",
            share: 35,
            why: "Separate project setup from confirmed delivery (i3, i7, i11).",
          },
          {
            name: "Fee Floor Math",
            share: 30,
            why: "Budget what a launch costs and keeps (i5, i8 and i9).",
          },
          {
            name: "Buyer Wallet Readiness",
            share: 20,
            why: "Plan for wallet setup, purchase approval and recovery (sources: i2, i6, i10).",
          },
          {
            name: "Website Sale Tradeoffs",
            share: 15,
            why: "Weigh checkout rules and cash access before selling [i1, i5].",
          },
        ],
        calendar: [
          {
            ...base.strategy!.calendar[0]!,
            id: "ex-1",
            title: "Launch checkout teardown (i4, i9)",
            hook: "See what stops buyers before payment (i3 & i7).",
          },
        ],
      },
    };

    await act(async () => {
      root.render(
        <StrategyDeck
          overview={overview}
          strategy={overview.strategy!}
          goal="Grow Studio launches"
        />,
      );
    });

    const customerSlide = container.querySelector<HTMLButtonElement>(
      "#ob-deck-slide-customer",
    );
    expect(customerSlide).toBeTruthy();
    await act(async () => {
      customerSlide?.click();
    });

    expect(container.textContent).toContain(
      "Separate project setup from confirmed delivery.",
    );
    expect(container.textContent).toContain(
      "Budget what a launch costs and keeps.",
    );
    expect(container.textContent).toContain(
      "Plan for wallet setup, purchase approval and recovery.",
    );
    expect(container.textContent).toContain(
      "Weigh checkout rules and cash access before selling.",
    );
    expect(container.textContent).not.toMatch(/\bi\d+\b/);

    const proofSlide = container.querySelector<HTMLButtonElement>(
      "#ob-deck-slide-proof",
    );
    expect(proofSlide).toBeTruthy();
    await act(async () => {
      proofSlide?.click();
    });
    expect(container.textContent).toContain("Launch checkout teardown");
    expect(container.textContent).toContain(
      "See what stops buyers before payment.",
    );
    expect(container.textContent).not.toMatch(/\bi\d+\b/);
  });

  it("renders the Content mix summary cleanly below the pillar cards rather than above the pillar bar", async () => {
    const base = draft();
    const overview: CmoOverview = {
      ...base,
      strategy: {
        ...base.strategy!,
        mix: [
          { approach: "educational", share: 35, why: "Useful playbooks" },
          { approach: "product-led", share: 35, why: "Product in action" },
          { approach: "social-proof", share: 30, why: "Customer outcomes" },
        ],
      },
    };
    await act(async () => {
      root.render(
        <StrategyDeck
          overview={overview}
          strategy={overview.strategy!}
          goal="Grow bookings"
        />,
      );
    });

    const customerSlide = container.querySelector<HTMLButtonElement>(
      "#ob-deck-slide-customer",
    );
    await act(async () => {
      customerSlide?.click();
    });

    // Every slide stays laid out so the card keeps one height; only the
    // picked one is shown and reachable.
    const laidOut = [...container.querySelectorAll(".ob-deck-content")];
    const shown = laidOut.filter(
      (slide) => slide.getAttribute("aria-hidden") !== "true",
    );
    expect(laidOut.length).toBeGreaterThan(1);
    expect(shown).toHaveLength(1);
    expect(shown[0]?.textContent).toContain("Who we win first");
    for (const slide of laidOut) {
      if (slide !== shown[0]) expect(slide.hasAttribute("inert")).toBe(true);
    }

    const pillarsList = container.querySelector(".ob-deck-pillars");
    expect(pillarsList).toBeTruthy();
    const block = pillarsList?.parentElement;
    const head = block?.querySelector(".ob-deck-box-head");
    expect(head?.textContent).not.toContain("35% educational");
    expect(pillarsList?.nextElementSibling?.textContent).toContain(
      "Content mix: 35% educational · 35% product-led · 30% social-proof",
    );
  });
});
