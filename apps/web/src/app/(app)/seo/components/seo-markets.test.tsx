import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import messages from "../../../../../messages/en.json";
import { SeoMarkets } from "./seo-markets";
import { seoMarketEvidence } from "./seo-markets-model";
import { seoTestCheckedAudit, seoTestStrategy } from "./seo-test-fixture";

afterEach(cleanup);

it("shows a regional version without claiming rival demand or recommending translation", () => {
  const data = seoTestCheckedAudit();
  data.observations[0].pageMarketEvidence = {
    regionalVersions: [
      { country: "DE", language: "de", url: "https://example.com/de/" },
    ],
  };
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <SeoMarkets data={data} />
    </NextIntlClientProvider>,
  );
  expect(screen.getByText("Germany · German")).toBeDefined();
  expect(
    screen.getByText(/did not compare your markets with competitors/i),
  ).toBeDefined();
  expect(screen.queryByText(/check local queries/i)).toBeNull();
});

it("explains a skipped comparison when the audit has no keyword rows", () => {
  const data = seoTestCheckedAudit();
  data.strategy = { ...seoTestStrategy(), marketNote: "local_business" };
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <SeoMarkets data={data} />
    </NextIntlClientProvider>,
  );
  expect(screen.getByText(/local business/i)).toBeDefined();
});

it("compares a qualifying market with the starting market and limits the CTA to candidates", async () => {
  const onAsk = vi.fn();
  const data = seoTestCheckedAudit();
  data.strategy = {
    ...seoTestStrategy(),
    markets: {
      rows: [
        {
          country: "DE",
          language: "de",
          start: false,
          rivals: 2,
          of: 3,
          etv: 125,
          share: 0.15,
          ownShare: 0.01,
          hasLanguage: false,
          regionVersion: null,
          candidate: true,
        },
        {
          country: "US",
          language: "en",
          start: true,
          rivals: 3,
          of: 3,
          etv: 300,
          share: 0.4,
          ownShare: 0.8,
          hasLanguage: true,
          regionVersion: "en-US",
          candidate: false,
        },
      ],
      hosts: [
        {
          host: "example.com",
          role: "site",
          etv: 200,
          fetchedAt: new Date("2026-01-02T10:00:00Z"),
          unavailable: false,
        },
        {
          host: "competitor.example",
          role: "product",
          etv: 400,
          fetchedAt: new Date("2026-01-02T10:00:00Z"),
          unavailable: false,
        },
      ],
      siteVisits: true,
      outside: 0.45,
    },
  };
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <SeoMarkets data={data} onAsk={onAsk} />
    </NextIntlClientProvider>,
  );
  const candidate = screen.getByRole("table", {
    name: "Markets and countries",
  });
  for (const value of ["Germany · German", "1%", "15%", "2 of 3", "125"]) {
    expect(within(candidate).getByRole("cell", { name: value })).toBeVisible();
  }
  expect(screen.getByText("1 expansion market")).toBeVisible();
  expect(screen.getByText(/Check local queries/).textContent).toContain(
    "Germany · German",
  );
  expect(within(candidate).getByText("United States · English")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Ask agent" }));
  expect(onAsk).toHaveBeenCalledWith(
    expect.stringContaining("Germany · German"),
  );
});

it("shows primary vs international split share and expandable country table", async () => {
  const data = seoTestCheckedAudit();
  data.observations[0] = {
    ...data.observations[0],
    kind: "audit_full",
    countryCode: "US",
    sourceTaskId: "audit-1",
  };
  const countryRow = (key: string, impressions: number, clicks: number) => ({
    key,
    impressions,
    clicks,
    averagePosition: 5,
    ctr: impressions ? clicks / impressions : 0,
  });
  data.auditSearchConsole = [
    {
      taskId: "audit-1",
      propertyId: "example.com",
      pageUrls: [data.pages[0].url],
      measuredPages: [],
      from: new Date("2026-01-01"),
      to: new Date("2026-01-28"),
      opportunities: [],
      previous: null,
      queries: null,
      coverage: "complete",
      impressions: 100,
      clicks: 10,
      ctr: 0.1,
      averagePosition: 5,
      countries: {
        rows: [
          countryRow("US", 60, 6),
          countryRow("DE", 20, 2),
          countryRow("GB", 8, 1),
          countryRow("CA", 5, 1),
          countryRow("FR", 3, 0),
          countryRow("JP", 2, 0),
          countryRow("AU", 2, 0),
          countryRow("ZZZ", 1200, 4),
        ],
        truncated: false,
        rowLimit: 50,
      },
    },
  ];
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <SeoMarkets data={data} />
    </NextIntlClientProvider>,
  );
  expect(screen.getByText("40% outside United States")).toBeVisible();
  expect(screen.getByTestId("seo-markets-split")).toHaveTextContent(
    "United States · 60%",
  );
  // ZZZ names no country: it stays out of the shares, and the card says so.
  expect(
    screen.getByText(
      "1,200 impressions have no country in Search Console and count in no share.",
    ),
  ).toBeVisible();
  expect(screen.getByText("Germany")).toBeVisible();
  expect(screen.queryByText("Australia")).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: "Show 1 more country" }),
  );
  expect(screen.getByText("Australia")).toBeVisible();
});

it("counts impressions without a country when there is no split to show, and names Kosovo", () => {
  const data = seoTestCheckedAudit();
  data.observations[0] = {
    ...data.observations[0],
    kind: "audit_full",
    countryCode: "US",
    sourceTaskId: "audit-1",
  };
  const countryRow = (key: string, impressions: number) => ({
    key,
    impressions,
    clicks: 0,
    averagePosition: 5,
    ctr: 0,
  });
  data.auditSearchConsole = [
    {
      taskId: "audit-1",
      propertyId: "example.com",
      pageUrls: [data.pages[0].url],
      measuredPages: [],
      from: new Date("2026-01-01"),
      to: new Date("2026-01-28"),
      opportunities: [],
      previous: null,
      queries: null,
      coverage: "complete",
      impressions: 145,
      clicks: 0,
      ctr: 0,
      averagePosition: 5,
      countries: {
        rows: [
          countryRow("ZZZ", 120),
          countryRow("DE", 20),
          countryRow("XKX", 5),
        ],
        truncated: false,
        rowLimit: 50,
      },
    },
  ];
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <SeoMarkets data={data} />
    </NextIntlClientProvider>,
  );
  // No United States row: no split, yet the count stays.
  expect(screen.queryByTestId("seo-markets-split")).toBeNull();
  expect(
    screen.getByText(
      "120 impressions have no country in Search Console and count in no share.",
    ),
  ).toBeVisible();
  expect(screen.getByText("Germany")).toBeVisible();
  expect(screen.getByText("Kosovo")).toBeVisible();
});

it("shows delivered ranking evidence separately from an uncharged market", async () => {
  const data = seoTestCheckedAudit();
  data.observations[0] = {
    ...data.observations[0],
    kind: "audit_full",
    countryCode: "DE",
    sourceTaskId: "austria",
  };
  data.auditSearchConsole = [
    {
      taskId: "austria",
      propertyId: "example.com",
      pageUrls: [data.pages[0].url],
      measuredPages: [],
      from: new Date("2026-01-01"),
      to: new Date("2026-01-28"),
      opportunities: [],
      previous: null,
      queries: null,
      coverage: "complete",
      impressions: 100,
      clicks: 10,
      ctr: 0.1,
      averagePosition: 5,
      countries: {
        rows: [
          {
            key: "AT",
            impressions: 50,
            clicks: 4,
            averagePosition: 4,
            ctr: 0.08,
          },
        ],
        truncated: false,
        rowLimit: 50,
      },
    },
  ];
  data.strategy = {
    ...seoTestStrategy(),
    observationId: data.observations[0].id,
    rankingMarkets: [
      {
        countryCode: "AT",
        languageCode: "de",
        visibility: { top10: 8, next10: 13, visits: 55 },
        targeting: "regional",
        rows: [
          {
            intent: "navigational",
            difficulty: 0,
            formats: ["video", "local_pack"],
            demand: { through: "2026-06", previous: 0, recent: 120 },
            primary: { countryCode: "DE", position: 12, volume: 35 },
            keyword: "beispiel",
            position: 8,
            volume: 0,
            url: "https://example.com/de/",
          },
          {
            keyword: "another",
            position: 9,
            url: "https://example.com/",
            volume: null,
            otherLanguage: true,
          },
        ],
      },
      { countryCode: "FR", languageCode: "fr", rows: [] },
    ],
  };
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <SeoMarkets data={data} />
    </NextIntlClientProvider>,
  );
  const user = userEvent.setup();
  await user.click(
    screen.getByText(/Organic rankings in Austria/, { selector: "summary" }),
  );
  expect(screen.getByRole("cell", { name: /beispiel/ })).toBeDefined();
  expect(screen.getByText(/4 clicks from 50 impressions/)).toBeVisible();
  expect(screen.getByText(/8 keywords in the top 10/)).toBeVisible();
  expect(screen.getByText(/regional version for de-AT/)).toBeVisible();
  expect(screen.getByText(/Difficulty 0/)).toBeVisible();
  expect(screen.getByText(/video, local listings/)).toBeVisible();
  expect(screen.getByText(/120 searches.*compared with 0/)).toBeVisible();
  expect(screen.getByText(/Germany at position 12/)).toBeVisible();
  expect(screen.getByText(/Skip other brands/)).toBeVisible();
  expect(screen.getByText(/may be in another language/)).toBeVisible();
  data.auditSearchConsole[0].taskId = "another-task";
  expect(seoMarketEvidence(data).rankingSearch).toBeUndefined();
  expect(screen.getByRole("cell", { name: "0" })).toBeDefined();
  await user.click(
    screen.getByText(/Organic rankings in France/, { selector: "summary" }),
  );
  expect(screen.getByText(/No extra charge for this market/)).toBeDefined();
});
