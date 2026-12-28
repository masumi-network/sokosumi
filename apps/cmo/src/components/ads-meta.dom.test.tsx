// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { cmoOverview } from "../test-fixtures/cmo";
import { ConnectAdsButton, MetaAdControl, WeeklySearch } from "./ads";
import { AdsPanel } from "./app/ads-panel";

// Meta ads are off (META_ADS_OFFERED); these cover the flow for when it is on.
vi.mock("@sokosumi/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/utils")>()),
  META_ADS_OFFERED: true,
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  container?.remove();
  root = null;
  container = null;
});

async function mount(node: React.ReactNode) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(node);
  });
  return container;
}

it("lets the owner retry after going Back from Google Ads without a callback", async ({
  onTestFinished,
}) => {
  const redirect = vi
    .spyOn(window.location, "assign")
    .mockImplementation(() => {});
  onTestFinished(() => redirect.mockRestore());
  const connectAds = vi.fn(async () => ({
    url: "https://provider.example",
    error: null,
  }));
  const view = await mount(
    <ConnectAdsButton
      provider="google_ads"
      from="app"
      connectAds={connectAds}
    />,
  );
  const button = view.querySelector("button")!;
  await act(async () => button.click());
  expect(redirect).toHaveBeenCalledOnce();
  act(() => {
    window.dispatchEvent(new Event("pageshow"));
  });
  expect(button.disabled).toBe(true);

  const restore = Object.assign(new Event("pageshow"), { persisted: true });
  act(() => {
    window.dispatchEvent(restore);
  });
  expect(button.disabled).toBe(false);
  expect(connectAds).toHaveBeenCalledTimes(1);
  await act(async () => button.click());
  expect(connectAds).toHaveBeenCalledTimes(2);
});

const preview = {
  entryId: "meta-entry-1",
  headline: "Autumn",
  primary: "New collection",
  description: "Boots",
  button: "SHOP_NOW",
  url: "https://shop.de/?utm_content=1",
  name: "Autumn",
  revision: "abc",
  country: "DE",
  language: "de",
  pages: [{ id: "42", name: "Shop" }],
  media: { kind: "image" as const, url: "https://shop.de/1.png" },
  currency: "EUR",
  maxDaily: 20,
  account: "act_1",
  locales: [5],
};
it("lets an owner create a paused Meta ad from a meta_ads calendar entry", async () => {
  const base = cmoOverview({
    viewerCanApprove: true,
    adProviders: ["meta_ads"],
  });
  const overview = {
    ...base,
    strategy: base.strategy
      ? {
          ...base.strategy,
          ads: {
            monthly: 600,
            currency: "EUR",
            expect: "Qualified leads",
            without: "Organic posts only",
          },
        }
      : null,
  };
  const createMetaCampaign = vi.fn(async () => ({ overview, error: null }));
  const onChange = vi.fn();

  const host = await mount(
    <MetaAdControl
      entry={{
        id: "meta-entry-1",
        date: "2026-11-10",
        channel: "meta_ads",
        title: "Autumn launch ad",
        format: "ad",
        status: "draft",
      }}
      overview={overview}
      actions={{
        createMetaCampaign,
        setAdCampaignStatus: vi.fn(),
        loadMetaPreview: async () => ({
          data: { preview, campaign: null },
          error: null,
        }),
      }}
      onChange={onChange}
    />,
  );

  expect(host.textContent).toContain("Create paused Meta ad");
  expect(host.textContent).toContain("Germany");
  expect(host.textContent).toContain("New collection");
  expect(host.querySelector("img")?.src).toBe(preview.media.url);
  const form = host.querySelector("form");
  await act(async () => {
    form?.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
  });

  expect(createMetaCampaign).toHaveBeenCalledWith({
    entryId: "meta-entry-1",
    pageId: "42",
    revision: "abc",
    dailyBudget: 10,
  });
  expect(onChange).toHaveBeenCalledWith(overview);
});

it.each([
  ["TWD", 101, "1", "50"],
  ["BHD", 10.01, "0.01", "5"],
  ["EUR", 20, "0.01", "10"],
])(
  "offers a %s daily budget in the step Meta takes",
  async (currency, maxDaily, step, value) => {
    const host = await mount(
      <MetaAdControl
        entry={{
          id: "meta-entry-1",
          date: "2026-11-10",
          channel: "meta_ads",
          title: "Autumn launch ad",
          format: "ad",
          status: "draft",
        }}
        overview={cmoOverview({
          viewerCanApprove: true,
          adProviders: ["meta_ads"],
        })}
        actions={{
          createMetaCampaign: vi.fn(),
          setAdCampaignStatus: vi.fn(),
          loadMetaPreview: async () => ({
            data: {
              preview: { ...preview, currency, maxDaily },
              campaign: null,
            },
            error: null,
          }),
        }}
        onChange={vi.fn()}
      />,
    );
    const input = host.querySelector<HTMLInputElement>('input[type="number"]');
    expect(input?.step).toBe(step);
    expect(input?.min).toBe(step);
    expect(input?.value).toBe(value);
  },
);

it("hides Start for paused Meta campaigns in AdsPanel while keeping Pause for active ones", async () => {
  const overview = cmoOverview({
    viewerCanApprove: true,
    adProviders: ["meta_ads"],
  });
  const loadAdCampaigns = vi.fn(async () => [
    {
      account: {
        id: "acc-meta",
        name: "Acme Meta",
        provider: "meta_ads",
        currency: "EUR",
      },
      failed: false,
      campaigns: [
        {
          id: "c-paused",
          name: "Paused Shell",
          status: "PAUSED" as const,
          objective: "OUTCOME_TRAFFIC",
          dailyBudget: 10,
          spend: 0,
          impressions: 0,
          clicks: 0,
          ctr: null,
          cpc: null,
          conversions: null,
          days: [],
        },
        {
          id: "c-live",
          name: "Running Meta",
          status: "ACTIVE" as const,
          objective: "OUTCOME_TRAFFIC",
          dailyBudget: 10,
          spend: 25,
          impressions: 1000,
          clicks: 40,
          ctr: 0.04,
          cpc: 0.625,
          conversions: 2,
          days: [],
        },
      ],
    },
  ]);

  const host = await mount(
    <AdsPanel
      overview={overview}
      actions={{
        loadAdCampaigns,
        setAdCampaignStatus: vi.fn(async () => ({ overview, error: null })),
        createMetaCampaign: vi.fn(async () => ({ overview, error: null })),
      }}
      onChange={vi.fn()}
      openView={vi.fn()}
    />,
  );

  const labels = [...host.querySelectorAll("button")].map((b) =>
    b.textContent?.trim(),
  );
  expect(labels).toContain("Pause");
  expect(labels).not.toContain("Start");
});

it("launches only on a separate owner click", async () => {
  const overview = cmoOverview({
    viewerCanApprove: true,
    adProviders: ["meta_ads"],
  });
  const status = vi.fn(async () => ({ overview, error: null }));
  const host = await mount(
    <MetaAdControl
      entry={{
        id: "m1",
        date: "2026-11-10",
        channel: "meta_ads",
        title: "Ad",
        format: "ad",
        status: "draft",
      }}
      overview={overview}
      actions={{
        setAdCampaignStatus: status,
        loadMetaPreview: async () => ({
          data: {
            preview,
            campaign: {
              accountId: "a",
              campaignId: "99",
              status: "PAUSED",
              dailyBudget: 5,
              pageId: "42",
            },
          },
          error: null,
        }),
      }}
      onChange={vi.fn()}
    />,
  );
  expect(status).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Launch / Resume");
  await act(async () => host.querySelector("button")?.click());
  expect(status).toHaveBeenCalledWith({
    accountId: "a",
    campaignId: "99",
    status: "ACTIVE",
  });
});
it.each(["Apply", "Dismiss"])(
  "shows a waiting Search change on Today and sends %s by index",
  async (label) => {
    const overview = cmoOverview({
      viewerCanApprove: true,
      adProviders: ["google_ads"],
    });
    const decide = vi.fn(async () => ({ reviews: [], error: null }));
    const metrics = {
      spend: 9,
      clicks: 8,
      conversions: 0,
      impressions: 20,
      costPerConversion: null,
    };
    const host = await mount(
      <WeeklySearch
        overview={overview}
        pendingOnly
        actions={{
          decideAdChange: decide,
          loadAdReviews: async () => [
            {
              ...metrics,
              id: "review",
              campaignId: "42",
              accountId: "a",
              name: "Shoes",
              currency: "EUR",
              dailyBudget: 10,
              reviewedAt: "2026-11-20",
              qualifiedLeads: 0,
              costPerQualifiedLead: null,
              terms: [],
              keywords: [],
              decisions: [],
              proposals: [
                {
                  ...metrics,
                  text: "jobs",
                  criterion: null,
                  action: "exclude",
                  fromMicros: null,
                  toMicros: null,
                },
              ],
            },
          ],
        }}
      />,
    );
    expect(host.textContent).toContain("jobs");
    const [apply, dismiss] = host.querySelectorAll("button");
    expect(apply.classList.contains("button-ghost")).toBe(false);
    expect(dismiss.classList.contains("button-ghost")).toBe(true);
    await act(async () =>
      [...host.querySelectorAll("button")]
        .find((b) => b.textContent === label)
        ?.click(),
    );
    expect(decide).toHaveBeenCalledWith({
      reviewId: "review",
      index: 0,
      decision: label.toLowerCase(),
    });
    expect(host.textContent).toBe("");
  },
);
it("skips loading ad campaigns when disconnected and recovers to empty when loading rejects", async () => {
  const disconnected = cmoOverview({ adProviders: [] });
  const connected = cmoOverview({ adProviders: ["google_ads"] });
  const loadAdCampaigns = vi.fn(async () => {
    throw new Error("boom");
  });

  const host = await mount(
    <AdsPanel
      overview={disconnected}
      actions={{
        loadAdCampaigns,
        setAdCampaignStatus: vi.fn(async () => ({
          overview: connected,
          error: null,
        })),
      }}
      onChange={vi.fn()}
      openView={vi.fn()}
    />,
  );
  expect(loadAdCampaigns).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Set up Google ads or connect Meta Ads");

  await act(async () => {
    root?.render(
      <AdsPanel
        overview={connected}
        actions={{
          loadAdCampaigns,
          setAdCampaignStatus: vi.fn(async () => ({
            overview: connected,
            error: null,
          })),
        }}
        onChange={vi.fn()}
        openView={vi.fn()}
      />,
    );
  });
  expect(loadAdCampaigns).toHaveBeenCalledWith("LAST_7_DAYS");
  expect(host.textContent).not.toContain("Reading your ad accounts");
});
