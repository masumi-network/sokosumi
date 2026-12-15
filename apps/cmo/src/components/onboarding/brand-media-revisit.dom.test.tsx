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
