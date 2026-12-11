// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { cmoOverview } from "../test-fixtures/cmo";
import { AdsPanel, MetaAdControl } from "./ads";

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

it("lets an owner create a paused Meta campaign shell from a meta_ads calendar entry", async () => {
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
      actions={{ createMetaCampaign }}
      onChange={onChange}
    />,
  );

  expect(host.textContent).toContain("Create paused campaign in Meta");
  expect(host.textContent).toContain(
    "Finish targeting and creative in Meta Ads Manager",
  );

  const select = host.querySelector<HTMLSelectElement>("select");
  if (!select) throw new Error("Objective select not found");
  await act(async () => {
    select.value = "OUTCOME_LEADS";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });

  const form = host.querySelector("form");
  await act(async () => {
    form?.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
  });

  expect(createMetaCampaign).toHaveBeenCalledWith({
    entryId: "meta-entry-1",
    objective: "OUTCOME_LEADS",
    dailyBudget: 10,
  });
  expect(onChange).toHaveBeenCalledWith(overview);
});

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

it("offers paused Meta campaign creation inside AdsPanel when Meta Ads is connected", async () => {
  const overview = cmoOverview({
    viewerCanApprove: true,
    adProviders: ["meta_ads"],
  });
  const createMetaCampaign = vi.fn(async () => ({ overview, error: null }));
  const loadAdCampaigns = vi.fn(async () => []);

  const host = await mount(
    <AdsPanel
      overview={overview}
      actions={{
        loadAdCampaigns,
        setAdCampaignStatus: vi.fn(async () => ({ overview, error: null })),
        createMetaCampaign,
      }}
      onChange={vi.fn()}
      openView={vi.fn()}
    />,
  );

  const openBtn = [...host.querySelectorAll("button")].find(
    (btn) => btn.textContent?.trim() === "Create paused campaign in Meta",
  );
  expect(openBtn).toBeTruthy();

  await act(async () => {
    openBtn?.click();
  });

  const nameInput = host.querySelector<HTMLInputElement>("#ads-meta-name");
  if (!nameInput) throw new Error("Name input not found");
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  await act(async () => {
    setter?.call(nameInput, "Q4 Retargeting");
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
  });

  const form = nameInput.closest("form");
  await act(async () => {
    form?.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
  });

  expect(createMetaCampaign).toHaveBeenCalledWith({
    name: "Q4 Retargeting",
    objective: "OUTCOME_TRAFFIC",
    dailyBudget: 10,
  });
});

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
  expect(host.textContent).toContain("Connect Google Ads or Meta Ads");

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
