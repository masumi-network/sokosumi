// @vitest-environment happy-dom

import type { CmoOverview } from "@sokosumi/core-client";
import { MotionGlobalConfig } from "motion/react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  cmoBilling,
  cmoPlans,
  cmoStrategyVersion,
} from "../../test-fixtures/cmo";
import { draft } from "../../test-fixtures/onboarding";
import { preloadCmoApp } from "../app/cmo-app-entry";
import { inertOnboardingActions, type OnboardingActions } from "./actions";
import { OnboardingFlow } from "./flow";

vi.mock("../app/cmo-app-entry", () => ({ preloadCmoApp: vi.fn() }));

// happy-dom cannot run Web Animations; motion's would reject on unmount.
MotionGlobalConfig.skipAnimations = true;

let container: HTMLDivElement;
let root: Root;
const assign = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.scrollTo = vi.fn();
  assign.mockReset();
  vi.spyOn(window.location, "assign").mockImplementation(assign);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const text = () => container.textContent ?? "";
const press = (label: string) =>
  act(async () => {
    const found = [...container.querySelectorAll("button")].find((element) =>
      element.textContent?.includes(label),
    );
    if (!found) throw new Error(`No button "${label}"`);
    found.click();
  });
const currentStep = () =>
  container.querySelector('.ob-foot [aria-current="step"]')?.textContent;

/** Approved, nobody paid, nothing connected: Core owes the checkout. */
const unpaid = (patch: Partial<CmoOverview> = {}) =>
  draft({
    ...cmoStrategyVersion(new Date("2026-11-13T09:00:00Z")),
    onboardingStep: "checkout",
    channels: [],
    ...patch,
  });

const linkedin = {
  id: "li",
  provider: "linkedin",
  handle: "acme",
  displayName: "Acme",
  status: "ACTIVE",
  personalProfile: false,
};

/** Paid for: Core waits on the accounts. */
const paid = (patch: Partial<CmoOverview> = {}) =>
  unpaid({
    onboardingStep: "accounts",
    billing: cmoBilling({
      tier: "growth",
      interval: "month",
      status: "active",
    }),
    ...patch,
  });

/** The strategy with a yes to ads: $500 a month. */
const withAds = (overview: CmoOverview): CmoOverview => ({
  ...overview,
  strategy: overview.strategy
    ? {
        ...overview.strategy,
        ads: {
          monthly: 500,
          currency: "USD",
          expect: "More demo requests",
          without: "Fewer demo requests",
        },
      }
    : null,
});

function actionsFor(
  overview: CmoOverview,
  patch: Partial<OnboardingActions> = {},
): OnboardingActions {
  return { ...inertOnboardingActions(overview), ...patch };
}

it("shows Subscribe as the fourth step, before Launch, and starts Polar's checkout", async () => {
  const overview = unpaid();
  const startPlanCheckout = vi.fn(async () => ({
    url: "https://polar.sh/checkout/c_1",
    error: null,
  }));
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={overview}
        messages={[]}
        plans={cmoPlans}
        actions={actionsFor(overview, { startPlanCheckout })}
      />,
    ),
  );
  expect(currentStep()).toContain("4");
  expect(currentStep()).toContain("Subscribe");
  expect(
    container.querySelector(".ob-checkout .ob-lead .ob-subscribe-cuso"),
  ).toBeTruthy();
  expect(text()).toContain("Start Growth for $500 a month");
  expect(text()).not.toContain("Launch Cuso");
  const startEl = container.querySelector(".ob-start");
  const trustEl = container.querySelector(".ob-checkout-trust");
  expect(
    startEl &&
      trustEl &&
      Boolean(
        startEl.compareDocumentPosition(trustEl) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ),
  ).toBe(true);
  expect(container.querySelector(".ob-quote")).toBeNull();
  await press("Scale");
  await press("Start Scale");
  expect(startPlanCheckout).toHaveBeenCalledWith("month", "scale");
  expect(assign).toHaveBeenCalledWith("https://polar.sh/checkout/c_1");
});

it("lets the owner hold LinkedIn posts before connecting a profile", async () => {
  const overview = paid({ viewerCanApprove: true });
  const setChannelMode = vi.fn(async () => ({
    overview: { ...overview, channelReviews: { linkedin: "always" as const } },
    error: null,
  }));
  const connectChannel = vi.fn(async () => ({ url: null, error: null }));
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={overview}
        messages={[]}
        plans={cmoPlans}
        actions={actionsFor(overview, { setChannelMode, connectChannel })}
      />,
    ),
  );
  const auto = container.querySelector<HTMLInputElement>(
    '[role="switch"][aria-label="Auto-publish on LinkedIn"]',
  )!;
  // Auto-publish is on until the owner turns it off.
  expect(auto.checked).toBe(true);
  await act(async () => auto.click());
  expect(setChannelMode).toHaveBeenCalledWith("linkedin", "review");
  expect(auto.checked).toBe(false);
  expect(connectChannel).not.toHaveBeenCalled();
});

it("flips Auto-publish at once and keeps the page usable while it saves, flipping back if the save fails", async () => {
  const overview = paid({ viewerCanApprove: true });
  let finish: (value: { overview: null; error: string }) => void = () => {};
  const setChannelMode = vi.fn(
    () =>
      new Promise<{ overview: null; error: string }>((resolve) => {
        finish = resolve;
      }),
  );
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={overview}
        messages={[]}
        plans={cmoPlans}
        actions={actionsFor(overview, { setChannelMode })}
      />,
    ),
  );
  const auto = container.querySelector<HTMLInputElement>(
    '[role="switch"][aria-label="Auto-publish on LinkedIn"]',
  )!;
  await act(async () => auto.click());
  // Saving: the switch shows the choice, and nothing else is locked.
  expect(auto.checked).toBe(false);
  const connects = [...container.querySelectorAll("button")].filter(
    (button) => button.textContent?.trim() === "Connect",
  );
  expect(connects.length).toBeGreaterThan(0);
  expect(connects.every((button) => !button.disabled)).toBe(true);
  expect(
    container.querySelector<HTMLInputElement>(
      '[role="switch"][aria-label="Auto-publish on X"]',
    )?.disabled,
  ).toBe(false);
  await act(async () => finish({ overview: null, error: "Nope" }));
  expect(auto.checked).toBe(true);
  expect(text()).toContain("Nope");
});

it("says why TikTok has no Auto-publish switch and drops the credits aside", async () => {
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={paid({ viewerCanApprove: true })}
        messages={[]}
        plans={cmoPlans}
        actions={actionsFor(paid({ viewerCanApprove: true }))}
      />,
    ),
  );
  expect(text()).not.toContain("no credits spent");
  expect(
    container.querySelector(
      '[role="switch"][aria-label="Auto-publish on TikTok"]',
    ),
  ).toBeNull();
});

it("goes on to Launch once the payment is confirmed", async () => {
  const overview = unpaid();
  let polled: CmoOverview = overview;
  const loadState = vi.fn(async () => ({ overview: polled, messages: [] }));
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={overview}
        messages={[]}
        plans={cmoPlans}
        returnedFromCheckout
        actions={actionsFor(overview, { loadState })}
      />,
    ),
  );
  expect(text()).toContain("Confirming your payment");

  // Polar's confirmation has not arrived yet: it keeps waiting.
  await act(async () => vi.advanceTimersByTimeAsync(2_500));
  expect(loadState).toHaveBeenCalled();
  expect(text()).toContain("Confirming your payment");

  polled = paid();
  await act(async () => vi.advanceTimersByTimeAsync(2_500));
  expect(assign).not.toHaveBeenCalled();
  expect(currentStep()).toContain("Launch");
  expect(text()).toContain("Connect a network and I start posting.");
});

it("offers a safe recheck after a delay and accepts a late confirmation", async () => {
  const overview = unpaid();
  const loadState = vi.fn(async () => ({ overview, messages: [] }));
  const startPlanCheckout = vi.fn();
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={overview}
        messages={[]}
        plans={cmoPlans}
        returnedFromCheckout
        actions={actionsFor(overview, { loadState, startPlanCheckout })}
      />,
    ),
  );
  expect(text()).not.toContain("Check payment");
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(text()).toContain("don't pay again");
  loadState.mockRejectedValueOnce(new Error("Offline"));
  await press("Check payment");
  expect(text()).toContain("couldn't check your payment");
  await press("Check payment");
  expect(text()).toContain("still pending");
  loadState.mockResolvedValueOnce({ overview: paid(), messages: [] });
  await press("Check payment");
  expect(currentStep()).toContain("Launch");
  expect(startPlanCheckout).not.toHaveBeenCalled();
});

it("opens the chat when the payment lands for a Cuso with an account already connected", async () => {
  const overview = unpaid({ channels: [linkedin] });
  let polled: CmoOverview = overview;
  const loadState = vi.fn(async () => ({ overview: polled, messages: [] }));
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={overview}
        messages={[]}
        plans={cmoPlans}
        returnedFromCheckout
        actions={actionsFor(overview, { loadState })}
      />,
    ),
  );
  polled = paid({ onboardingStep: "done", channels: [linkedin] });
  await act(async () => vi.advanceTimersByTimeAsync(2_500));
  expect(assign).toHaveBeenCalledWith("/?project=project-1");
  // No flash of Launch while the app loads.
  expect(text()).toContain("Confirming your payment");
});

it("celebrates on Launch once paid and connected, and stays there", async () => {
  const overview = paid({ onboardingStep: "done", channels: [linkedin] });
  const loadState = vi.fn(async () => ({ overview, messages: [] }));
  const finishAccounts = vi.fn(() => new Promise<never>(() => {}));
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={paid({ channels: [linkedin] })}
        messages={[]}
        actions={actionsFor(overview, { loadState, finishAccounts })}
      />,
    ),
  );
  expect(currentStep()).toContain("Launch");
  expect(text()).toContain("Use another website");
  await press("Launch Cuso");
  expect(text()).toContain("is on it.");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  // The post-launch success screen hides the onboarding footer and destructive reset.
  expect(container.querySelector(".ob-foot")).toBeNull();
  expect(text()).not.toContain("Use another website");
  expect(text()).not.toContain("You can close this page");
  // Core is done at the connection; the poll does not jump to the app.
  await act(async () => vi.advanceTimersByTimeAsync(2_500));
  expect(assign).not.toHaveBeenCalled();
  expect(finishAccounts).not.toHaveBeenCalled();
  // Returning to settings restores the onboarding footer.
  await press("Change settings");
  expect(container.querySelector(".ob-foot")).not.toBeNull();
  await press("Launch Cuso");
  expect(container.querySelector(".ob-foot")).toBeNull();
  const goButton = [...container.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("Go to Today"),
  );
  await press("Go to Today");
  expect(finishAccounts).toHaveBeenCalledTimes(1);
  expect(goButton?.disabled).toBe(true);
  expect(goButton?.textContent).toContain("Opening Today…");
});

it("disables Launch while an optional connection is opening so OAuth and Go to Today cannot race", async () => {
  const overview = paid({ channels: [linkedin] });
  let finishConnection = (_: {
    url: string | null;
    error: string | null;
  }) => {};
  const connectChannel = vi.fn(
    () =>
      new Promise<{ url: string | null; error: string | null }>((resolve) => {
        finishConnection = resolve;
      }),
  );
  const finishAccounts = vi.fn(() => new Promise<never>(() => {}));
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={overview}
        messages={[]}
        actions={actionsFor(overview, { connectChannel, finishAccounts })}
      />,
    ),
  );
  const launch = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Launch Cuso"),
  );
  expect(launch?.disabled).toBe(false);

  const optional = [
    ...container.querySelectorAll<HTMLButtonElement>(".ob-later-chips button"),
  ].find((button) => button.textContent?.includes("Instagram"));
  await act(async () => optional?.click());
  expect(connectChannel).toHaveBeenCalledTimes(1);
  expect(launch?.disabled).toBe(true);

  await act(async () => launch?.click());
  expect(
    [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Go to Today"),
    ),
  ).toBeUndefined();

  await act(async () =>
    finishConnection({ url: null, error: "OAuth connection failed." }),
  );
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "OAuth connection failed.",
  );
  expect(launch?.disabled).toBe(false);

  await press("Launch Cuso");
  await press("Go to Today");
  expect(finishAccounts).toHaveBeenCalledTimes(1);
});

it("warms the app once idle on Launch, and not before", async () => {
  vi.stubGlobal("requestIdleCallback", undefined);
  vi.mocked(preloadCmoApp).mockClear();
  const overview = unpaid();
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={overview}
        messages={[]}
        plans={cmoPlans}
        actions={actionsFor(overview)}
      />,
    ),
  );
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(preloadCmoApp).not.toHaveBeenCalled();

  const launch = paid();
  await act(async () =>
    root.render(
      <OnboardingFlow
        // A fresh flow: it keeps the overview it was first given.
        key="launch"
        overview={launch}
        messages={[]}
        plans={cmoPlans}
        actions={actionsFor(launch)}
      />,
    ),
  );
  expect(currentStep()).toContain("Launch");
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(preloadCmoApp).toHaveBeenCalledTimes(1);
});

it("skips Subscribe for a Cuso with Tester credits", async () => {
  const overview = unpaid({
    onboardingStep: "accounts",
    billing: cmoBilling({ hasTesterCredits: true }),
  });
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={overview}
        messages={[]}
        actions={actionsFor(overview)}
      />,
    ),
  );
  expect(currentStep()).toContain("Launch");
});

it("goes back to the plans for a person who has not paid", async () => {
  const overview = unpaid();
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={overview}
        messages={[]}
        plans={cmoPlans}
        returnedFromCheckout
        actions={actionsFor(overview)}
      />,
    ),
  );
  await press("I haven't paid");
  expect(text()).toContain("Start Growth");
});

it("lets a founder skip connecting accounts on Launch and open Today directly", async () => {
  const overview = paid();
  const finishAccounts = vi.fn(() => new Promise<never>(() => {}));
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={overview}
        messages={[]}
        actions={actionsFor(overview, { finishAccounts })}
      />,
    ),
  );
  expect(currentStep()).toContain("Launch");
  await press("Skip for now, I'll connect inside");
  expect(finishAccounts).toHaveBeenCalledTimes(1);
});

it("clears prior connection errors on Launch skip, surfaces skip failures, and mutually disables Connect and Skip", async () => {
  const overview = paid();
  let resolveConnect: (v: {
    url: string | null;
    error: string | null;
  }) => void = () => {};
  const connectChannel = vi
    .fn<() => Promise<{ url: string | null; error: string | null }>>()
    .mockResolvedValueOnce({ url: null, error: "OAuth connection failed." })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveConnect = resolve;
        }),
    );
  let rejectSkip: (err: Error) => void = () => {};
  const finishAccounts = vi.fn(
    () =>
      new Promise<never>((_, reject) => {
        rejectSkip = reject;
      }),
  );

  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={overview}
        messages={[]}
        actions={actionsFor(overview, { connectChannel, finishAccounts })}
      />,
    ),
  );

  // Trigger a connection failure first so shownError is populated.
  const connectButtons = () =>
    [...container.querySelectorAll<HTMLButtonElement>("button")].filter(
      (b) => b.textContent?.trim() === "Connect",
    );
  const skipButton = () =>
    [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Skip for now"),
    );

  await act(async () => connectButtons()[0]?.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "OAuth connection failed.",
  );

  // Clicking Skip clears the stale connection error and disables Connect buttons while pending.
  await act(async () => skipButton()?.click());
  expect(finishAccounts).toHaveBeenCalledTimes(1);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(connectButtons().every((b) => b.disabled)).toBe(true);

  // If finishAccounts rejects, openTodayError is shown instead of the old connection error.
  await act(async () => rejectSkip(new Error("Network error")));
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Could not open Today. Try again.",
  );
  expect(connectButtons().every((b) => !b.disabled)).toBe(true);

  // While a Connect attempt is in flight, Skip is disabled.
  await act(async () => connectButtons()[0]?.click());
  expect(skipButton()?.disabled).toBe(true);
  await act(async () => resolveConnect({ url: null, error: null }));
  expect(skipButton()?.disabled).toBe(false);
});

it("skips checkout and opens Today straight away when approving strategy on an already-subscribed, already-connected restarted project", async () => {
  const restarting = draft({
    onboardingStep: "strategy",
    billing: cmoBilling({
      tier: "growth",
      interval: "month",
      status: "active",
    }),
    channels: [linkedin],
  });
  const approvedDone = draft({
    ...cmoStrategyVersion(new Date("2026-11-13T09:00:00Z")),
    onboardingStep: "done",
    billing: restarting.billing,
    channels: [linkedin],
  });
  const approveStrategy = vi.fn(async () => approvedDone);
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={restarting}
        messages={[]}
        plans={cmoPlans}
        actions={actionsFor(restarting, { approveStrategy })}
      />,
    ),
  );
  expect(currentStep()).toContain("Strategy");

  await press("Approve strategy");

  expect(approveStrategy).toHaveBeenCalledOnce();
  expect(assign).toHaveBeenCalledWith("/?project=project-1");
  expect(text()).not.toContain("Start Growth");
});

it("skips checkout and opens Launch when approving strategy on an already-subscribed restarted project with no connected channel", async () => {
  const restarting = draft({
    onboardingStep: "strategy",
    billing: cmoBilling({
      tier: "growth",
      interval: "month",
      status: "active",
    }),
    channels: [],
  });
  const approvedAccounts = draft({
    ...cmoStrategyVersion(new Date("2026-11-13T09:00:00Z")),
    onboardingStep: "accounts",
    billing: restarting.billing,
    channels: [],
  });
  const approveStrategy = vi.fn(async () => approvedAccounts);
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={restarting}
        messages={[]}
        plans={cmoPlans}
        actions={actionsFor(restarting, { approveStrategy })}
      />,
    ),
  );
  expect(currentStep()).toContain("Strategy");

  await press("Approve strategy");

  expect(approveStrategy).toHaveBeenCalledOnce();
  expect(assign).not.toHaveBeenCalled();
  expect(currentStep()).toContain("Launch");
  expect(text()).not.toContain("Start Growth");
});

it("goes from an approved strategy straight to Subscribe, with no Ad spending step", async () => {
  const overview = withAds(draft({ onboardingStep: "strategy" }));
  const managedGoogleAds = vi.fn(async () => ({
    state: { status: "new" as const, tracking: false, monthlyCapCents: null },
    error: null,
  }));
  const startPlanCheckout = vi.fn(async () => ({ url: null, error: null }));
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={overview}
        messages={[]}
        plans={cmoPlans}
        actions={actionsFor(overview, {
          approveStrategy: async () => withAds(unpaid()),
          managedGoogleAds,
          startPlanCheckout,
        })}
      />,
    ),
  );
  expect(container.querySelector(".ob-foot")?.textContent).not.toContain(
    "Ad spending",
  );
  await press("Approve strategy");
  expect(currentStep()).toContain("Subscribe");
  expect(managedGoogleAds).not.toHaveBeenCalled();
  expect(startPlanCheckout).not.toHaveBeenCalled();
});

/** The strategy with a no to ads. */
const noAds = (overview: CmoOverview): CmoOverview => ({
  ...overview,
  strategy: overview.strategy
    ? {
        ...overview.strategy,
        ads: { monthly: 0, currency: "USD", expect: "", without: "" },
      }
    : null,
});

it("offers no Google Ads on Launch when the founder said no to ads", async () => {
  const managedGoogleAds = vi.fn();
  const launch = noAds(paid());
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={launch}
        messages={[]}
        actions={actionsFor(launch, { managedGoogleAds })}
      />,
    ),
  );
  expect(currentStep()).toContain("Launch");
  expect(
    [...container.querySelectorAll("button")].some(
      (button) => button.textContent?.trim() === "Google Ads",
    ),
  ).toBe(false);
  expect(text()).not.toContain("Facebook & Instagram ads");
  expect(managedGoogleAds).not.toHaveBeenCalled();
});

it("offers no marketing budget at Subscribe when the founder said no to ads", async () => {
  const managedGoogleAds = vi.fn();
  const checkout = noAds(unpaid({ viewerCanApprove: true }));
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={checkout}
        messages={[]}
        plans={cmoPlans.map((p) =>
          p.interval === "month" ? { ...p, maxAdBudgetCents: 250000 } : p,
        )}
        actions={actionsFor(checkout, { managedGoogleAds })}
      />,
    ),
  );
  expect(currentStep()).toContain("Subscribe");
  expect(container.querySelector('[name="marketingBudget"]')).toBeNull();
  expect(managedGoogleAds).not.toHaveBeenCalled();
});

it("sets up Google Ads on Launch itself without opening OAuth, while Meta still connects", async () => {
  const overview = withAds(paid());
  const connectAds = vi.fn(async () => ({ url: null, error: null }));
  const managedGoogleAds = vi.fn(async () => ({
    state: {
      status: "email" as const,
      tracking: false,
      monthlyCapCents: 20000,
      email: "owner@example.org",
    },
    error: null,
  }));
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={overview}
        messages={[]}
        actions={actionsFor(overview, { connectAds, managedGoogleAds })}
      />,
    ),
  );
  await press("Google Ads");
  expect(currentStep()).toContain("Launch");
  expect(container.querySelector(".ob-launch .managed-google")).toBeTruthy();
  expect(text()).toContain("owner@example.org");
  expect(text()).not.toContain("Zernio");
  expect(connectAds).not.toHaveBeenCalled();
  await press("Done");
  expect(container.querySelector(".managed-google")).toBeNull();
  await press("Facebook & Instagram ads");
  expect(connectAds).toHaveBeenCalledWith("meta_ads", "onboarding");
});

/** Subscribe for an owner who said yes to ads and may add a marketing budget of up to $2,500. */
async function subscribeWithBudget(
  patch: Partial<CmoOverview> = {},
  startPlanCheckout: OnboardingActions["startPlanCheckout"] = async () => ({
    url: null,
    error: null,
  }),
) {
  const overview = withAds(unpaid({ viewerCanApprove: true, ...patch }));
  const plans = cmoPlans.map((p) =>
    p.interval === "month" ? { ...p, maxAdBudgetCents: 250000 } : p,
  );
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={overview}
        messages={[]}
        plans={plans}
        actions={actionsFor(overview, {
          startPlanCheckout,
          managedGoogleAds: vi.fn(),
        })}
      />,
    ),
  );
}
const addOn = () => {
  const box = container.querySelector<HTMLInputElement>(
    '[name="marketingBudget"]',
  );
  if (!box) throw new Error("Missing marketing budget add-on");
  return box;
};
const tick = () => act(async () => addOn().click());
const amount = () =>
  container.querySelector<HTMLInputElement>('[name="monthlyAdBudget"]');
const fill = (value: string) =>
  act(async () => {
    // Asked for each time: switching the billing period remounts the field.
    const input = amount();
    if (!input) throw new Error("Missing marketing budget amount");
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const start = () =>
  container.querySelector<HTMLButtonElement>(".ob-start button");

it("charges only the explicitly selected monthly ad budget with the plan", async () => {
  const startPlanCheckout = vi.fn(async () => ({
    url: "https://polar.sh/checkout/combined",
    error: null,
  }));
  await subscribeWithBudget({}, startPlanCheckout);
  await press("Growth");
  // The plan alone until the add-on is ticked: no amount to fill or clear.
  expect(addOn().checked).toBe(false);
  expect(amount()).toBeNull();
  expect(container.querySelector(".ob-ad-budget")?.textContent).toContain(
    "Optional",
  );
  expect(start()?.textContent).toContain("Start Growth for $500 a month");
  await tick();
  expect(amount()?.value).toBe("");
  // Ticked with no amount is still the plan alone.
  expect(start()?.disabled).toBe(false);
  expect(start()?.textContent).toContain("Start Growth for $500 a month");
  await fill("2501");
  expect(start()?.disabled).toBe(true);
  // The blocked button and the field both say what to fix.
  expect(start()?.textContent).toBe("Check the marketing budget above");
  expect(amount()?.getAttribute("aria-invalid")).toBe("true");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Enter a whole dollar amount from $1 to $2,500",
  );
  // Removing the add-on drops the refused amount with its error.
  await tick();
  expect(amount()).toBeNull();
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(start()?.disabled).toBe(false);
  expect(start()?.textContent).toContain("Start Growth for $500 a month");
  await tick();
  expect(amount()?.value).toBe("");
  await fill("42.5");
  expect(start()?.disabled).toBe(true);
  await fill("2500");
  expect(amount()?.getAttribute("aria-invalid")).toBe("false");
  expect(text()).toContain("$3,000 before tax");
  expect(container.querySelector(".ad-total")?.textContent).toContain(
    "Marketing budget$2,500",
  );
  expect(text()).not.toContain("Google Ads credits");
  await tick();
  expect(container.querySelector(".ad-total")).toBeNull();
  expect(start()?.textContent).toContain("Start Growth for $500 a month");
  await tick();
  await fill("375");
  // Yearly sells no marketing budget: it says so and drops the amount.
  await press("Yearly");
  expect(container.querySelector('[name="marketingBudget"]')).toBeNull();
  expect(amount()).toBeNull();
  expect(text()).toContain("available with monthly billing only");
  await press("Monthly");
  expect(addOn().checked).toBe(false);
  expect(start()?.textContent).toContain("Start Growth for $500 a month");
  await tick();
  expect(amount()?.value).toBe("");
  await fill("375");
  expect(text()).toContain("$875 before tax");
  expect(container.querySelector(".ob-selection")?.textContent).toContain(
    "$875 today",
  );
  expect(container.querySelector(".ob-ad-budget .ad-total")).toBeNull();
  expect(
    container.querySelector(".ob-ad-budget + .ob-order-summary .ad-total"),
  ).toBeTruthy();
  expect(text()).toContain("Unused money rolls over");
  expect(text()).toContain("refill your budget to $375");
  expect(start()?.textContent).toContain("Start Growth for $875 today");
  await press("Start Growth");
  expect(startPlanCheckout).toHaveBeenCalledWith("month", "growth", 37500);
});

it("starts the plan alone when the marketing budget is never added", async () => {
  const startPlanCheckout = vi.fn(async () => ({
    url: "https://polar.sh/checkout/plan",
    error: null,
  }));
  await subscribeWithBudget({}, startPlanCheckout);
  await press("Start Growth");
  expect(startPlanCheckout).toHaveBeenCalledWith("month", "growth");
});

it("gives the free first month back when the marketing budget is removed", async () => {
  await subscribeWithBudget({ billing: cmoBilling({ vipFreeMonth: true }) });
  const about = () =>
    container.querySelector(".ob-ad-budget-about")?.textContent;
  expect(about()).toContain("replaces your free first month");
  expect(start()?.textContent).toContain("Start Growth for $0 today");
  await tick();
  await fill("375");
  expect(container.querySelector(".ob-vip-banner")).toBeNull();
  expect(text()).toContain("Your free first month no longer applies");
  expect(start()?.textContent).toContain("Start Growth for $875 today");
  await tick();
  expect(container.querySelector(".ob-vip-banner")).not.toBeNull();
  expect(text()).not.toContain("no longer applies");
  expect(start()?.textContent).toContain("Start Growth for $0 today");
});
