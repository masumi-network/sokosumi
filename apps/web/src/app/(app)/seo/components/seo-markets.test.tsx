import { cleanup, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it } from "vitest";
import messages from "../../../../../messages/en.json";
import { SeoMarkets } from "./seo-markets";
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
  expect(screen.getByText(/no competitor comparison/i)).toBeDefined();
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

it("shows competitor estimates, the qualifying set and next check for a candidate", () => {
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
      <SeoMarkets data={data} />
    </NextIntlClientProvider>,
  );
  const candidate = screen.getByRole("table", {
    name: "Markets to investigate",
  });
  for (const value of ["Germany · German", "1%", "15%", "2 of 3", "125"]) {
    expect(within(candidate).getByRole("cell", { name: value })).toBeVisible();
  }
  expect(screen.getByText(/Check local queries/).textContent).toContain(
    "Germany · German",
  );
  expect(
    screen.getByText("United States · English").closest("details")?.open,
  ).toBe(false);
  expect(
    screen.getByText(/DataForSEO estimates/i).closest("details")?.open,
  ).toBe(false);
});

it("leads with foreign country exposure before caveats and tucks methodology and empty notes into sources", () => {
  const data = seoTestCheckedAudit();
  data.observations[0] = {
    ...data.observations[0],
    kind: "audit_full",
    sourceTaskId: "audit-1",
    pageMarketEvidence: { regionalVersions: [] },
  };
  data.strategy = {
    ...seoTestStrategy(),
    markets: {
      rows: [],
      hosts: [
        {
          host: "example.com",
          role: "site",
          etv: null,
          fetchedAt: new Date("2026-01-02T10:00:00Z"),
          unavailable: true,
        },
      ],
      siteVisits: false,
      outside: 0.4,
    },
  };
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
      coverage: "partial",
      impressions: 50,
      clicks: 3,
      ctr: 0.06,
      averagePosition: 5,
      countries: {
        rows: [
          {
            key: "US",
            impressions: 20,
            clicks: 1,
            averagePosition: 4,
            ctr: 0.05,
          },
          {
            key: "DE",
            impressions: 30,
            clicks: 2,
            averagePosition: 6,
            ctr: 0.067,
          },
        ],
        truncated: false,
        rowLimit: 10,
      },
    },
  ];
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <SeoMarkets data={data} />
    </NextIntlClientProvider>,
  );

  const countryCell = screen.getByText("Germany");
  const partialNote = screen.getByText(/partial coverage/i);
  const measuredPages = screen.getByText("Audited pages in these totals");
  expect(
    countryCell.compareDocumentPosition(partialNote) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    countryCell.compareDocumentPosition(measuredPages) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();

  for (const text of [
    /DataForSEO estimates/i,
    /no usable traffic estimate/i,
    /No regional versions in this audit/i,
  ]) {
    const fold = screen.getByText(text).closest("details");
    expect(fold?.open).toBe(false);
    expect(fold?.querySelector("summary")?.textContent).toContain(
      "Source domains, estimated monthly visits and read dates",
    );
  }
});

it("shows empty comparison explanation inline when no actionable market data exists", () => {
  const data = seoTestCheckedAudit();
  data.strategy = {
    ...seoTestStrategy(),
    markets: {
      rows: [],
      hosts: [
        {
          host: "example.com",
          role: "site",
          etv: null,
          fetchedAt: new Date("2026-01-02T10:00:00Z"),
          unavailable: true,
        },
      ],
      siteVisits: false,
      outside: 0.4,
    },
  };
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <SeoMarkets data={data} />
    </NextIntlClientProvider>,
  );

  const noSiteNote = screen.getByText(/no usable traffic estimate/i);
  const enclosingSummary =
    noSiteNote.closest("details")?.querySelector("summary")?.textContent ?? "";
  expect(enclosingSummary).toContain("Markets to investigate");
  expect(enclosingSummary).not.toContain("Source domains");
  expect(
    screen.getByText(/DataForSEO estimates/i).closest("details")?.open,
  ).toBe(false);
});
