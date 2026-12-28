// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { overview as baseOverview } from "../../app/design-system/app/fixtures";
import { richMedia } from "../../test-fixtures/onboarding";
import { inertOnboardingActions } from "./actions";
import { OnboardingFlow } from "./flow";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Element.prototype.scrollIntoView = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("loads brandMedia on demand when revisiting Brand after confirmation so the gallery is not lost", async () => {
  const confirmedOnPlan = {
    ...baseOverview,
    onboardingStep: "strategy" as const,
    brandBrainConfirmedAt: new Date("2026-11-01T09:05:00.000Z"),
    brandMedia: null,
    approvedStrategy: null,
  };
  const loadBrandMedia = vi.fn(async () => richMedia);

  act(() => {
    root.render(
      <OnboardingFlow
        overview={confirmedOnPlan}
        messages={[]}
        actions={{
          ...inertOnboardingActions(confirmedOnPlan),
          loadBrandMedia,
        }}
      />,
    );
  });

  // Click the Brand step marker to revisit Brand after confirmation.
  const brandButton = Array.from(host.querySelectorAll("button")).find((el) =>
    el.textContent?.includes("Brand"),
  );
  expect(brandButton).toBeTruthy();

  await act(async () => {
    brandButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(loadBrandMedia).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain("What I found on your site");
});

it("keeps the gallery visible through a failed read and retry", async () => {
  const overview = {
    ...baseOverview,
    onboardingStep: "strategy" as const,
    brandBrainConfirmedAt: new Date("2026-11-01T09:05:00.000Z"),
    brandMedia: null,
    approvedStrategy: null,
  };
  const pending = Promise.withResolvers<typeof richMedia>();
  const loadBrandMedia = vi
    .fn(async () => richMedia)
    .mockReturnValueOnce(pending.promise);
  act(() =>
    root.render(
      <OnboardingFlow
        overview={overview}
        messages={[]}
        actions={{ ...inertOnboardingActions(overview), loadBrandMedia }}
      />,
    ),
  );
  const click = (label: string) => {
    const button = [...host.querySelectorAll("button")].find((item) =>
      item.textContent?.includes(label),
    );
    if (!button) throw new Error("Missing " + label);
    button.click();
  };
  act(() => click("Brand"));
  expect(host.textContent).toContain("Loading pictures");
  await act(async () => pending.reject(new Error("Offline")));
  expect(host.textContent).toContain("couldn't load the pictures");
  await act(async () => click("Try again"));
  expect(host.textContent).toContain("What I found on your site");
  expect(host.textContent).not.toContain("couldn't load the pictures");
});
