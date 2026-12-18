// @vitest-environment happy-dom

import { nextDynamicLoaded } from "@sokosumi/lazy-chunk/next-dynamic-test";
import { MotionGlobalConfig } from "motion/react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { adsOverview } from "../../app/design-system/app/ads-fixture";
import { fixtureActions } from "../../app/design-system/app/fixture-app";
import { cmoStrategyVersion } from "../../test-fixtures/cmo";
import { AdsPage } from "./ads-page";
import { BudgetPage } from "./budget-page";
import { CmoApp } from "./cmo-app";
import { preloadViewsInTurn } from "./view-chunks";

vi.mock("next/dynamic", () => import("@sokosumi/lazy-chunk/next-dynamic-test"));
beforeAll(async () => {
  await nextDynamicLoaded();
  await preloadViewsInTurn();
});

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  MotionGlobalConfig.skipAnimations = true;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Element.prototype.scrollIntoView = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  MotionGlobalConfig.skipAnimations = false;
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("opens a Search draft for review without launching and lists a linked campaign just once", async () => {
  const launchAd = vi.fn(fixtureActions.launchAd);
  await act(async () =>
    root.render(
      <CmoApp
        initialView="ads"
        overview={adsOverview}
        name="Ada"
        email="ada@example.com"
        messages={[]}
        actions={{
          ...fixtureActions,
          launchAd,
          loadApp: async () => ({
            overview: adsOverview,
            messages: [],
            work: [],
          }),
        }}
      />,
    ),
  );
  const page = host.querySelector(".page-ads");
  expect(page?.textContent).toContain("Meet the launch team");
  expect(page?.textContent?.match(/Acme trial, search/g)).toHaveLength(1);
  expect(page?.textContent).toContain("€48.20 spent");
  expect(page?.textContent).toContain("2.70% CTR");
  const button = page?.querySelector<HTMLButtonElement>(
    '[aria-label="Review ad: Book a launch window"]',
  );
  await act(async () => button?.click());
  expect(document.body.textContent).toContain("satellite launch");
  expect(document.body.textContent).toContain("Launch ad");
  expect(launchAd).not.toHaveBeenCalled();
});

it("keeps an unrelated campaign with the same provider ID separate and only resumes eligible campaigns", async () => {
  const [account] = await fixtureActions.loadAdCampaigns("LAST_7_DAYS");
  const campaign = account.campaigns[0];
  const setStatus = vi.fn(fixtureActions.setAdCampaignStatus);
  const loadAdCampaigns = async () => [
    {
      ...account,
      account: { ...account.account, id: "another", provider: "meta_ads" },
      campaigns: [
        { ...campaign, name: "Meta shell", status: "PAUSED" as const },
      ],
    },
    {
      ...account,
      campaigns: [
        { ...campaign, status: "PAUSED" as const },
        { ...campaign, id: "ended", status: "ENDED" as const },
      ],
    },
  ];
  await act(async () =>
    root.render(
      <AdsPage
        overview={adsOverview}
        actions={{
          ...fixtureActions,
          loadAdCampaigns,
          setAdCampaignStatus: setStatus,
        }}
        onChange={vi.fn()}
        openEntry={vi.fn()}
        openView={vi.fn()}
      />,
    ),
  );
  const rows = [...host.querySelectorAll("li")];
  const shell = rows.find((row) => row.textContent?.includes("Meta shell"));
  expect(shell).toBeDefined();
  expect(shell?.querySelector("button")).toBeNull();
  expect(host.textContent).toContain("Ended");
  const resume = [...host.querySelectorAll("button")].filter(
    (button) => button.textContent === "Resume",
  );
  expect(resume).toHaveLength(1);
  await act(async () => resume[0].click());
  expect(setStatus).toHaveBeenCalledWith({
    accountId: "acc-1",
    campaignId: "camp-1",
    status: "ACTIVE",
  });
});

it("keeps a proposed budget separate from the approved one and restricts changes to approvers", async () => {
  const plan = adsOverview.strategy;
  if (!plan?.ads) throw new Error("Missing ad budget");
  const overview = {
    ...adsOverview,
    ...cmoStrategyVersion(null),
    strategy: { ...plan, ads: { ...plan.ads, monthly: 425 } },
  };
  const render = (viewerCanApprove: boolean) =>
    act(async () =>
      root.render(
        <BudgetPage
          overview={{ ...overview, viewerCanApprove }}
          setAdBudget={fixtureActions.setAdBudget}
          onChange={vi.fn()}
          openView={vi.fn()}
        />,
      ),
    );
  await render(false);
  expect(host.querySelector("form")).toBeNull();
  expect(host.querySelector(".page-lead")?.textContent).toContain("€200.00");
  expect(host.textContent).toContain("Awaiting approval · €425.00");
  await render(true);
  expect(host.querySelector<HTMLInputElement>('[name="monthly"]')?.value).toBe(
    "425",
  );
});

it("submits zero in the strategy currency and keeps the approved budget on a refusal", async () => {
  const setAdBudget = vi.fn(async () => ({
    overview: adsOverview,
    error: "Could not change the budget.",
  }));
  await act(async () =>
    root.render(
      <BudgetPage
        overview={adsOverview}
        setAdBudget={setAdBudget}
        onChange={vi.fn()}
        openView={vi.fn()}
      />,
    ),
  );
  const input = host.querySelector<HTMLInputElement>('[name="monthly"]');
  if (!input) throw new Error("Missing monthly amount");
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, "0");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    host
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(setAdBudget).toHaveBeenCalledWith(0, "EUR");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not change",
  );
  expect(host.querySelector(".page-lead")?.textContent).toContain("€200.00");
  expect(input.value).toBe("0");
});
