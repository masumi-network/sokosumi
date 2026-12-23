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
import { CmoApp } from "./cmo-app";
import { MetaBudget } from "./meta-budget";
import { StrategyBudget } from "./strategy-budget";
import { preloadViewsInTurn } from "./view-chunks";

vi.mock("next/dynamic", () => import("@sokosumi/lazy-chunk/next-dynamic-test"));
// Meta ads are off (META_ADS_OFFERED); tests turn it off where that matters.
const meta = vi.hoisted(() => ({ offered: true }));
vi.mock("@sokosumi/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/utils")>()),
  get META_ADS_OFFERED() {
    return meta.offered;
  },
}));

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
  const approved = adsOverview.approvedStrategy;
  if (!approved?.ads) throw new Error("Missing ad budget");
  // A Google campaign resumes on the managed budget, which is US dollars.
  const usdOverview = {
    ...adsOverview,
    approvedStrategy: {
      ...approved,
      ads: { ...approved.ads, currency: "USD" },
    },
  };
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
        overview={usdOverview}
        actions={{
          ...fixtureActions,
          loadAdCampaigns,
          setAdCampaignStatus: setStatus,
        }}
        setAdBudget={fixtureActions.setAdBudget}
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
    strategy: { ...plan, ads: { ...plan.ads, monthly: 425, currency: "USD" } },
  };
  const render = (viewerCanApprove: boolean) =>
    act(async () =>
      root.render(
        <StrategyBudget
          overview={{ ...overview, viewerCanApprove }}
          setAdBudget={fixtureActions.setAdBudget}
          onChange={vi.fn()}
          openView={vi.fn()}
        />,
      ),
    );
  await render(false);
  expect(host.querySelector("form")).toBeNull();
  expect(host.textContent).toContain("Awaiting approval · US$425.00");
  await render(true);
  expect(host.querySelector<HTMLInputElement>('[name="monthly"]')?.value).toBe(
    "425",
  );
});

it("submits zero with no currency and keeps the approved budget on a refusal", async () => {
  const setAdBudget = vi.fn(async () => ({
    overview: adsOverview,
    error: "Could not change the budget.",
  }));
  await act(async () =>
    root.render(
      <StrategyBudget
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
  expect(setAdBudget).toHaveBeenCalledWith(0);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not change",
  );
  expect(input.value).toBe("0");
});

it("sets the Meta budget on the owner's own account, in that account's currency", async () => {
  const setMetaAdBudget = vi.fn(async () => ({
    overview: adsOverview,
    error: null,
  }));
  const onSaved = vi.fn();
  const render = (viewerCanApprove: boolean) =>
    act(async () =>
      root.render(
        <MetaBudget
          overview={{
            ...adsOverview,
            adProviders: ["meta_ads"],
            viewerCanApprove,
          }}
          accounts={[
            {
              account: {
                id: "meta-1",
                name: "Acme GmbH",
                provider: "meta_ads",
                currency: "EUR",
                monthlyBudget: 300,
              },
              campaigns: [],
              failed: false,
            },
          ]}
          loading={false}
          setMetaAdBudget={setMetaAdBudget}
          onChange={vi.fn()}
          onSaved={onSaved}
          openView={vi.fn()}
        />,
      ),
    );
  await render(false);
  expect(host.querySelector("form")).toBeNull();
  expect(host.textContent).toContain("€300.00 a month");
  await render(true);
  expect(host.textContent).toContain("Acme GmbH · bills in EUR");
  expect(host.textContent).toContain("Monthly budget (EUR)");
  const input = host.querySelector<HTMLInputElement>('[name="monthly"]');
  if (!input) throw new Error("Missing monthly amount");
  expect(input.value).toBe("300");
  input.value = "450";
  await act(async () => {
    host
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(setMetaAdBudget).toHaveBeenCalledWith("meta-1", 450);
  expect(onSaved).toHaveBeenCalled();
});

it("offers to connect Meta instead of a budget when no Meta account is connected", async () => {
  const openView = vi.fn();
  await act(async () =>
    root.render(
      <MetaBudget
        overview={{ ...adsOverview, adProviders: ["google_ads"] }}
        accounts={[]}
        loading={false}
        setMetaAdBudget={vi.fn()}
        onChange={vi.fn()}
        onSaved={vi.fn()}
        openView={openView}
      />,
    ),
  );
  expect(host.querySelector("form")).toBeNull();
  expect(host.textContent).not.toContain("spending limit");
  const link = host.querySelector("a");
  expect(link?.textContent).toBe("Connect Meta");
  await act(async () => link?.click());
  expect(openView).toHaveBeenCalledWith("channels");
});

it("says nothing about Meta ads while they are off", async () => {
  meta.offered = false;
  const openView = vi.fn();
  await act(async () =>
    root.render(
      <MetaBudget
        overview={{ ...adsOverview, adProviders: ["google_ads"] }}
        accounts={[]}
        loading={false}
        setMetaAdBudget={vi.fn()}
        onChange={vi.fn()}
        onSaved={vi.fn()}
        openView={openView}
      />,
    ),
  );
  meta.offered = true;
  expect(host.textContent).toBe("");
});
