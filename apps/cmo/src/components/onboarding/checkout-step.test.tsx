// @vitest-environment happy-dom

import type { CmoOverview, CmoSubscriptionPlan } from "@sokosumi/core-client";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cmoPlans } from "../../test-fixtures/cmo";
import { strategy } from "../../test-fixtures/onboarding";
import { CheckoutStep } from "./checkout-step";
import { ONBOARDING_CUSO_SIZE } from "./cuso-scene";

type Strategy = NonNullable<CmoOverview["strategy"]>;

let container: HTMLDivElement;
let root: Root;
const assign = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  assign.mockReset();
  vi.spyOn(window.location, "assign").mockImplementation(assign);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const text = () => container.textContent ?? "";
const cards = () =>
  [...container.querySelectorAll<HTMLElement>(".ob-plan-option")].map(
    (card) => card.textContent ?? "",
  );

function button(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((element) =>
    element.textContent?.includes(label),
  );
  if (!found) throw new Error(`No button "${label}"`);
  return found;
}
const press = (label: string) => act(async () => button(label).click());

/** The fixture plan at a pace, with a picture post and a video added. */
const planAt = (level: "steady" | "active" | "all_in"): Strategy => ({
  ...strategy,
  pace: { level, why: "Fits", perWeek: 7 },
  calendar: [
    ...strategy.calendar,
    {
      id: "img",
      date: "2026-10-07",
      channel: "x",
      title: "The rocket up close",
      format: "image",
      status: "idea",
    },
    {
      id: "vid",
      date: "2026-10-08",
      channel: "linkedin",
      title: "Liftoff",
      format: "video",
      status: "idea",
    },
  ],
});

interface Rendered {
  plans?: CmoSubscriptionPlan[];
  phase?: "choosing" | "confirming";
  plan?: Strategy | null;
  vipFreeMonth?: boolean;
  onCheckout?: (
    interval: "month" | "year",
    tier: string,
  ) => Promise<{ url: string | null; error: string | null }>;
  onShowPlans?: () => void;
}

async function render({
  plans = cmoPlans,
  phase = "choosing",
  plan = null,
  vipFreeMonth = false,
  onCheckout = async () => ({ url: null, error: null }),
  onShowPlans = () => {},
}: Rendered = {}) {
  await act(async () =>
    root.render(
      <CheckoutStep
        plans={plans}
        phase={phase}
        strategy={plan}
        vipFreeMonth={vipFreeMonth}
        onCheckout={onCheckout}
        onShowPlans={onShowPlans}
      />,
    ),
  );
}

describe("CheckoutStep", () => {
  it("opens on Monthly with Growth pre-selected, and Yearly one tap away", async () => {
    await render();
    expect(button("Monthly").getAttribute("aria-pressed")).toBe("true");
    expect(button("Start Growth for $500 a month")).toBeTruthy();
    expect(text()).toContain("manual drafts on any network");
    expect(text()).toContain("Nothing posts until you connect an account.");
    await press("Yearly");
    expect(button("Yearly").getAttribute("aria-pressed")).toBe("true");
    expect(button("Start Growth for $5,000 a year")).toBeTruthy();
  });

  it("opens on Yearly when there is no monthly plan", async () => {
    await render({
      plans: cmoPlans.filter((plan) => plan.interval === "year"),
    });
    expect(button("Yearly").getAttribute("aria-pressed")).toBe("true");
  });

  it("shows the three monthly plans by name and price, cheapest first", async () => {
    await render();
    expect(cards()).toHaveLength(3);
    expect(cards()[0]).toContain("Starter");
    expect(cards()[0]).toContain("$200");
    expect(cards()[1]).toContain("$500");
    expect(cards()[2]).toContain("$1,000");
    expect(text()).not.toContain("(monthly)");
    expect(text()).not.toContain("billed yearly");
  });

  it("says what each plan posts as the landing page does, without unbuilt team review claims", async () => {
    await render();
    expect(cards()[0]).toContain("About 220 posts a month on six networks");
    expect(cards()[1]).toContain("About 320 posts a month on six networks");
    expect(cards()[2]).toContain("About 530 posts a month on six networks");
    expect(text()).not.toContain("Our team checks every post");
  });

  it("shows the month's networks as their marks, without counts or ads", async () => {
    const base = planAt("active");
    await render({
      plan: {
        ...base,
        calendar: [
          ...base.calendar,
          {
            id: "ad-1",
            date: "2026-10-09",
            channel: "google_ads",
            title: "Try it",
            format: "search_ad",
            status: "idea",
          },
        ],
      },
    });
    const row = container.querySelector(".ob-networks-row");
    expect(row?.getAttribute("aria-label")).toContain("X");
    expect(row?.getAttribute("aria-label")).toContain("LinkedIn");
    expect(row?.getAttribute("aria-label")).not.toContain("Google Ads");
    expect(text()).not.toMatch(/\d+ (pictures|videos)/);
  });

  it("shows every network CMO posts on without a strategy", async () => {
    await render();
    expect(container.querySelectorAll(".ob-networks-row li")).toHaveLength(6);
  });

  it("says how many posts each plan makes a month, and marks the smallest that makes all of it", async () => {
    // Six X posts a day for a week: Starter makes two a day, Growth three, Scale all 42.
    const week: Strategy = {
      ...strategy,
      channels: [{ channel: "x", cadence: "6 a day", role: "main" }],
      calendar: Array.from({ length: 7 }, (_, day) =>
        ["a", "b", "c", "d", "e", "f"].map((slot, place) => ({
          id: `x-${day}-${slot}`,
          date: `2026-10-${String(5 + day).padStart(2, "0")}`,
          channel: "x",
          title: `Post ${day} ${slot}`,
          format: place >= 4 ? "image" : "post",
          status: "idea" as const,
        })),
      ).flat(),
    };
    await render({ plan: week });
    expect(cards()[0]).toContain("About 14 posts a month");
    expect(cards()[1]).toContain("About 20 posts a month");
    expect(cards()[2]).toContain("All 42 posts a month");
    expect(cards()[2]).toContain("Makes all of it");
    expect(cards()[1]).not.toContain("Makes all of it");
    // Still defaults to Monthly + Growth rather than $10,000/yr Scale sticker shock.
    expect(button("Start Growth for $500 a month")).toBeTruthy();
  });

  // cmo-v22: the month is written after payment, so each plan says its floor.
  it("promises each plan at least its networks' rates for a strategy with examples", async () => {
    await render({
      plan: {
        ...strategy,
        channels: [
          { channel: "x", cadence: "4 a day", role: "main" },
          { channel: "linkedin", cadence: "4 a week", role: "main" },
        ],
        calendar: strategy.calendar.slice(0, 3),
        monthWriter: { state: "examples", attempts: 0 },
      },
    });
    expect(cards()[0]).toContain("At least 68 posts a month");
    expect(cards()[1]).toContain("At least 100 posts a month");
    expect(cards()[2]).toContain("At least 128 posts a month");
    expect(text()).not.toContain("About ");
    // The plan's networks, not the examples' networks.
    expect(
      document
        .querySelector('[aria-label^="Posts on"]')
        ?.getAttribute("aria-label"),
    ).toBe("Posts on X, LinkedIn");
    // No month is written yet, so no plan "makes all of it".
    expect(text()).not.toContain("Makes all of it");
  });

  it("marks the plan that already makes a smaller strategy whole", async () => {
    await render({
      plan: {
        ...strategy,
        channels: [{ channel: "x", cadence: "1 a day", role: "main" }],
        calendar: [
          {
            id: "x-1",
            date: "2026-10-05",
            channel: "x",
            title: "One post",
            format: "post",
            status: "idea",
          },
        ],
      },
    });
    expect(cards()[0]).toContain("Makes all of it");
    expect(button("Start Growth for $500 a month")).toBeTruthy();
  });

  it("checks out the plan the person picks, over the default", async () => {
    const onCheckout = vi.fn(async () => ({ url: null, error: null }));
    await render({ plan: planAt("all_in"), onCheckout });
    // A small month: Starter already makes all of it.
    expect(cards()[0]).toContain("Makes all of it");
    await act(async () =>
      container.querySelectorAll<HTMLElement>(".ob-plan-option")[2]?.click(),
    );
    expect(button("Start Scale for $1,000 a month")).toBeTruthy();
    await press("Start Scale");
    expect(onCheckout).toHaveBeenCalledWith("month", "scale");
  });

  it("shows the yearly saving and the yearly price per month", async () => {
    await render();
    expect(button("Yearly").textContent).toBe("Yearly");
    expect(container.querySelector(".ob-billing")?.textContent).toContain(
      "2 months free with yearly billing",
    );
    await press("Yearly");
    expect(button("Yearly").getAttribute("aria-pressed")).toBe("true");
    expect(cards()[0]).toContain("$200");
    expect(cards()[0]).toContain("$167 a month");
    expect(cards()[0]).toContain("$2,000 billed yearly");
    expect(button("Start Growth for $5,000 a year")).toBeTruthy();
  });

  it("fills the same lines on both intervals, so switching never moves the cards", async () => {
    await render();
    const lines = () =>
      [...container.querySelectorAll(".ob-plan-option")].map((card) => ({
        groups: card.children.length,
        priceLines: card.querySelector(".ob-plan-price")?.children.length ?? 0,
        billingLines:
          card.querySelector(".ob-plan-billing")?.children.length ?? 0,
      }));
    const monthly = lines();
    expect(cards()[0]).toContain("Billed monthly");
    await press("Yearly");
    expect(lines()).toEqual(monthly);
    expect(cards()[0]).toContain("$2,000 billed yearly");
  });

  it("says each plan's AI credits a month, on both intervals", async () => {
    await render();
    expect(cards()[0]).toContain("10,000 AI credits a month");
    expect(cards()[1]).toContain("25,000 AI credits a month");
    expect(cards()[2]).toContain("50,000 AI credits a month");
    await press("Yearly");
    expect(cards()[2]).toContain("50,000 AI credits a month");
  });

  it("frames Growth as the start and Scale as everything, keeping equal card styling", async () => {
    await render();
    await press("Starter");
    expect(cards()[0]).not.toMatch(/Strong start|Everything included/);
    expect(cards()[1]).toContain("Strong start");
    expect(cards()[2]).toContain("Everything included");
    const optionButtons = container.querySelectorAll(".ob-plan-option");
    expect(optionButtons).toHaveLength(3);
    for (const option of optionButtons) {
      expect(option.classList.contains("ob-plan-top")).toBe(false);
    }
    const top = optionButtons[2];
    expect(top?.querySelector(".ob-plan-frame-top")?.textContent).toBe(
      "Everything included",
    );
    expect(top?.getAttribute("aria-pressed")).toBe("false");
    expect(text()).not.toMatch(/most popular|most picked/i);
  });

  it("says each plan's yearly saving in dollars, from the real prices", async () => {
    await render();
    expect(cards()[2]).toContain("Yearly saves $2,000");
    await press("Yearly");
    expect(cards()[0]).toContain("You save $400 a year");
    expect(cards()[1]).toContain("You save $1,000 a year");
    expect(cards()[2]).toContain("You save $2,000 a year");
  });

  it("falls back to a percent when the yearly prices are not whole free months", async () => {
    await render({
      plans: cmoPlans.map((plan) =>
        plan.interval === "year"
          ? { ...plan, priceAmount: Math.round(plan.priceAmount * 1.05) }
          : plan,
      ),
    });
    expect(container.querySelector(".ob-save")?.textContent).toBe("Save 13%");
  });

  it("shows Cancel any time without the 14-day refund line or Florian Haller quote", async () => {
    await render();
    expect(container.querySelector(".ob-quote")).toBeNull();
    expect(text()).not.toContain("Florian Haller");
    expect(text()).not.toContain(
      "Not happy in the first 14 days? Full refund.",
    );
    const assure = container.querySelector(".ob-assure")?.textContent ?? "";
    expect(assure).toContain("Cancel any time.");
    expect(text().split("Cancel any time").length - 1).toBe(1);
  });

  it("includes the /pricing feature bullets inside each plan card", async () => {
    await render();
    expect(cards()[0]).toContain("1 commercial video / week");
    expect(cards()[0]).toContain("10 short videos / week");
    expect(cards()[1]).toContain("Everything in Starter");
    expect(cards()[1]).toContain("2 commercial videos / week");
    expect(cards()[2]).toContain("Everything in Growth");
    expect(cards()[2]).toContain(
      "Direct onboarding call with the founding team",
    );
  });

  it("shows Alexa-In-The-Loop on every plan, as the pricing page does", async () => {
    await render();
    for (const card of cards()) {
      expect(card).toContain("Alexa-In-The-Loop");
      expect(card).toContain(
        "Our CMO reviews every post before it goes live. Free for now.",
      );
    }
  });

  it("omits the per-piece credits breakdown footnote", async () => {
    await render();
    expect(container.querySelector(".ob-credits-buy")).toBeNull();
    expect(text()).not.toContain("Credits pay for everything Cuso makes");
  });

  it("shows a $0 first-month cut on Monthly and 2 + 1 months free on Yearly for VIP invites", async () => {
    await render({ vipFreeMonth: true });
    expect(container.querySelector(".ob-vip-banner")?.textContent).toContain(
      "1 month free",
    );
    expect(container.querySelector(".ob-vip-banner")?.textContent).toContain(
      "Auto-renews monthly, cancel any time.",
    );
    expect(cards()[0]).toContain("$200 a month");
    expect(cards()[0]).toContain("$0 first month");
    expect(cards()[0]).toContain("Then $200/mo, auto-renews");
    expect(cards()[0]).toContain("Cancel any time before renewal");
    expect(cards()[1]).toContain("$500 a month");
    expect(cards()[1]).toContain("$0 first month");
    expect(button("Start Growth for $0 today")).toBeTruthy();
    const assure = container.querySelector(".ob-assure")?.textContent ?? "";
    expect(assure).toContain("$0 today, then $500/mo (auto-renews).");
    expect(assure).toContain("Cancel any time before renewal.");
    expect(assure.split("Cancel any time").length - 1).toBe(1);

    // Yearly toggle shows 2 + 1 months free and keeps $0 first month today.
    await press("Yearly");
    expect(container.querySelector(".ob-vip-banner")?.textContent).toContain(
      "2 + 1 months free",
    );
    expect(cards()[0]).toContain("$0 first month");
    expect(cards()[0]).toContain("Then $2,000/yr ($167/mo)");
    expect(cards()[0]).toContain(
      "2 + 1 months free · Auto-renews, cancel any time",
    );
    expect(button("Start Growth for $0 today")).toBeTruthy();
  });

  it("sends the person to Polar with the interval and the plan they picked", async () => {
    const onCheckout = vi.fn(async () => ({
      url: "https://polar.sh/checkout/c_1",
      error: null,
    }));
    await render({ onCheckout });
    await press("Yearly");
    await press("Growth");
    await press("Start Growth");
    expect(onCheckout).toHaveBeenCalledWith("year", "growth");
    expect(assign).toHaveBeenCalledWith("https://polar.sh/checkout/c_1");
  });

  it("opens on Growth monthly by default, falling back to cheapest when Growth is absent", async () => {
    const onCheckout = vi.fn(async () => ({ url: null, error: null }));
    await render({ onCheckout });
    await press("Start Growth");
    expect(onCheckout).toHaveBeenCalledWith("month", "growth");

    onCheckout.mockClear();
    await render({
      plans: cmoPlans.filter((plan) => plan.tier !== "growth"),
      onCheckout,
    });
    await press("Start Starter");
    expect(onCheckout).toHaveBeenCalledWith("month", "starter");
  });

  it("keeps the fine print to one line", async () => {
    await render();
    const legal = container.querySelector(".legal-notice");
    expect(legal?.textContent).not.toContain("Cancel any time.");
    expect(
      [...(legal?.querySelectorAll("a") ?? [])].map((link) => link.textContent),
    ).toEqual(["Terms", "Privacy", "DPA", "Imprint"]);
    expect(text()).not.toContain("Discount codes");
    expect(text()).not.toContain("Polar");
    expect(text()).not.toContain("(testers)");
  });

  it("keeps the selected price fixed while opening checkout and unlocks after refusal", async () => {
    const pending = Promise.withResolvers<{ url: null; error: string }>();
    await render({ onCheckout: () => pending.promise, vipFreeMonth: true });
    await press("Yearly");
    await press("Scale");
    const selection = () =>
      container.querySelector(".ob-selection")?.textContent;
    expect(selection()).toContain("Scale");
    expect(selection()).toContain("$10,000 a year");
    act(() => button("Start Scale").click());
    expect(button("Monthly").disabled).toBe(true);
    expect(button("Starter").disabled).toBe(true);
    expect(button("Opening checkout").disabled).toBe(true);
    await act(async () => pending.resolve({ url: null, error: "Try again." }));
    expect(button("Monthly").disabled).toBe(false);
    expect(button("Starter").disabled).toBe(false);
    expect(selection()).toContain("Scale");
  });

  it("says why the checkout did not open and stays on the plans", async () => {
    await render({
      onCheckout: async () => ({
        url: null,
        error: "This Cuso already has a CMO subscription",
      }),
    });
    await press("Start Growth");
    // On the button that was pressed, so a phone's sticky bar keeps it on screen.
    expect(
      container.querySelector('.ob-start [role="alert"]')?.textContent,
    ).toBe("This Cuso already has a CMO subscription");
    expect(assign).not.toHaveBeenCalled();
    expect(cards()).toHaveLength(3);
  });

  it("says so when the plans could not be read, and offers no payment", async () => {
    await render({ plans: [] });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Plans aren't available right now",
    );
    expect(text()).not.toContain("Start ");
  });

  it("leads with Cuso at the size of every hiring screen, groups price and deliverables inside cards, and places the Start CTA ahead of legal notice", async () => {
    await render();
    const avatar = container.querySelector<HTMLElement>(
      ".ob-lead .ob-subscribe-cuso",
    );
    expect(avatar).toBeTruthy();
    expect(avatar?.style.width).toBe(`${ONBOARDING_CUSO_SIZE}px`);
    expect(avatar?.style.height).toBe(`${ONBOARDING_CUSO_SIZE}px`);
    expect(container.querySelector(".ob-lead .ob-scene")).toBeNull();

    // Each card groups billing and dollar saving in the price block, separate from deliverables.
    const first = container.querySelector(".ob-plan-option");
    const priceBlock =
      first?.querySelector(".ob-plan-price")?.textContent ?? "";
    const includesBlock =
      first?.querySelector(".ob-plan-includes")?.textContent ?? "";
    expect(priceBlock).toContain("Billed monthly");
    expect(priceBlock).toContain("Yearly saves $400");
    expect(priceBlock).not.toContain("AI credits");
    expect(includesBlock).toContain("10,000 AI credits a month");
    expect(includesBlock).not.toContain("Yearly saves");

    // Vertical order: plan cards -> Start CTA -> cancel terms & legal (no quote).
    const plansEl = container.querySelector(".ob-plan-options");
    const startEl = container.querySelector(".ob-start");
    const assureEl = container.querySelector(".ob-assure");
    const legalEl = container.querySelector(".legal-notice");
    const ordered = [plansEl, startEl, assureEl, legalEl];
    expect(ordered.every(Boolean)).toBe(true);
    for (let i = 0; i < ordered.length - 1; i += 1) {
      const relation = ordered[i]!.compareDocumentPosition(ordered[i + 1]!);
      expect(relation & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it("shows that the payment is being confirmed, with a way back to the plans", async () => {
    const onShowPlans = vi.fn();
    await render({ phase: "confirming", onShowPlans });
    expect(container.querySelector(".ob-lead .ob-scene")).toBeTruthy();
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "Confirming your payment",
    );
    expect(cards()).toHaveLength(0);
    await press("I haven't paid");
    expect(onShowPlans).toHaveBeenCalledTimes(1);
  });
});
