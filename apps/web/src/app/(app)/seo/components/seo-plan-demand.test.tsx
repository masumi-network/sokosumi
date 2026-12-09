import { fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import messages from "../../../../../messages/en.json";
import { SeoPlanDemandSignal } from "./seo-plan-demand";
import { seoTestWorkspace } from "./seo-test-fixture";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const market = { countryCode: "US", languageCode: "en" };

describe("SEO plan demand signal", () => {
  it("says where the site shows: the checked page's rank, else Search Console, else how deep the check looked", () => {
    const workspace = seoTestWorkspace();
    workspace.searchQueries = {
      observationId: "c6b8a2c4-5b8e-4f0e-9a51-1f2f8a3f7c11",
      propertyId: "sc-domain:example.com",
      from: "2026-11-01",
      to: "2026-11-28",
      timeZone: "UTC",
      observedAt: new Date("2026-11-29T00:00:00Z"),
      rowLimit: 250,
      truncated: false,
      rows: [
        {
          id: "q1",
          // Another page of the site shows for the keyword the checked page misses.
          query: "MacBook battery health",
          pageUrl: "https://example.com/guide",
          clicks: 3,
          impressions: 120,
          ctr: 0.025,
          averagePosition: 23.44,
        },
      ],
    };
    const ask = vi.fn();
    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoPlanDemandSignal
          model={
            {
              data: workspace,
              setKeywordSearch: vi.fn(),
              setFilters: vi.fn(),
            } as unknown as SeoWorkspaceModel
          }
          demand={{
            rows: [
              {
                keyword: "macbook battery health",
                ...market,
                volume: 1600,
                best: null,
                checkedDepth: 20,
              },
              {
                keyword: "battery widget",
                ...market,
                volume: 720,
                best: null,
                checkedDepth: 20,
              },
              {
                keyword: "battery app",
                ...market,
                volume: 90,
                best: 4,
                checkedDepth: null,
              },
            ],
            max: 1600,
            manyMarkets: false,
          }}
          onAskQuestion={ask}
        />
      </NextIntlClientProvider>,
    );
    const rows = within(screen.getByTestId("seo-plan-demand")).getAllByRole(
      "listitem",
    );
    expect(rows.map((row) => row.textContent)).toEqual([
      "macbook battery health1,600/moAvg. position 23.4 in Search Console",
      "battery widget720/moAudited page not in the top 20 results",
      "battery app90/moRank #4",
    ]);
    // The question names the most searched keyword off the first page.
    fireEvent.click(
      screen.getByRole("button", {
        name: "How do we rank for “macbook battery health”?",
      }),
    );
    expect(ask).toHaveBeenCalledWith(
      "How do we rank for “macbook battery health”?",
    );
  });
});
