import { fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import messages from "../../../../../messages/en.json";
import { SeoPlanDemandSignal } from "./seo-plan-demand";
import type { SeoPlanMessageStep } from "./seo-plan-message-model";
import { seoTestWorkspace } from "./seo-test-fixture";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const market = { countryCode: "US", languageCode: "en" };

/** A Search Console read where another page of the site shows for "MacBook battery health". */
function workspaceWithQueries(averagePosition = 23.44) {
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
        averagePosition,
      },
    ],
  };
  return workspace;
}

function renderDemand(
  demand: ComponentProps<typeof SeoPlanDemandSignal>["demand"],
  ask = vi.fn(),
  averagePosition?: number,
  stepProps: Pick<
    ComponentProps<typeof SeoPlanDemandSignal>,
    "steps" | "onOpenStep"
  > = {},
) {
  const workspace = workspaceWithQueries(averagePosition);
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
        demand={demand}
        onAskQuestion={ask}
        {...stepProps}
      />
    </NextIntlClientProvider>,
  );
  return within(screen.getByTestId("seo-plan-demand"))
    .getAllByRole("listitem")
    .map((row) => row.textContent);
}

describe("SEO plan demand signal", () => {
  it("says where the site shows: the checked page's rank, else Search Console, else how deep the check looked", () => {
    const ask = vi.fn();
    const rows = renderDemand(
      {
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
      },
      ask,
    );
    expect(rows).toEqual([
      "macbook battery health1,600/moAvg. position 23.4 in Search Console, all countries",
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

  it("asks about the keyword off the first page, not one Search Console already shows on it", () => {
    const ask = vi.fn();
    renderDemand(
      {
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
            best: 15,
            checkedDepth: null,
          },
        ],
        max: 1600,
        manyMarkets: false,
      },
      ask,
      2,
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "How do we rank for “battery widget”?",
      }),
    );
    expect(ask).toHaveBeenCalledWith("How do we rank for “battery widget”?");
  });

  it("asks about no keyword whose position is unknown: one checked short of the whole first page or not checked", () => {
    const ask = vi.fn();
    renderDemand(
      {
        rows: [
          {
            keyword: "macbook battery tester",
            ...market,
            volume: 1600,
            best: null,
            checkedDepth: 5,
          },
          {
            keyword: "battery app",
            ...market,
            volume: 900,
            best: null,
            checkedDepth: null,
          },
          {
            keyword: "battery widget",
            ...market,
            volume: 720,
            best: 15,
            checkedDepth: null,
          },
        ],
        max: 1600,
        manyMarkets: false,
      },
      ask,
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "How do we rank for “battery widget”?",
      }),
    );
    expect(ask).toHaveBeenCalledWith("How do we rank for “battery widget”?");
  });

  it("links a row to a step that targets its keyword before an earlier step that only cites it", () => {
    const onOpenStep = vi.fn();
    const steps = [
      { index: 0, action: "Fix the home title", keywords: ["battery widget"] },
      { index: 1, action: "Add a widget section", queries: ["battery widget"] },
    ] as unknown as SeoPlanMessageStep[];
    const rows = renderDemand(
      {
        rows: [
          {
            keyword: "battery widget",
            ...market,
            volume: 720,
            best: 6,
            checkedDepth: null,
          },
          {
            keyword: "battery app",
            ...market,
            volume: 300,
            best: 3,
            checkedDepth: null,
          },
        ],
        max: 720,
        manyMarkets: false,
      },
      vi.fn(),
      undefined,
      { steps, onOpenStep },
    );
    expect(rows).toEqual([
      "battery widget720/moRank #6 · Step 2",
      "battery app300/moRank #3",
    ]);
  });

  it("links a row to the first plan step that names its keyword, cited keywords too", () => {
    const onOpenStep = vi.fn();
    const steps = [
      { index: 0, action: "Fix the title", queries: ["battery app"] },
      {
        index: 4,
        action: "Write the guide",
        ideas: ["MacBook Battery Health"],
      },
      {
        index: 5,
        action: "Link the guide",
        queries: ["macbook battery health"],
      },
      {
        index: 6,
        action: "Add a widget section",
        keywords: ["Battery Widget"],
      },
    ] as unknown as SeoPlanMessageStep[];
    const rows = renderDemand(
      {
        rows: [
          {
            keyword: "macbook battery health",
            ...market,
            volume: 1600,
            best: 4,
            checkedDepth: null,
          },
          {
            keyword: "battery widget",
            ...market,
            volume: 720,
            best: 6,
            checkedDepth: null,
          },
        ],
        max: 1600,
        manyMarkets: false,
      },
      vi.fn(),
      undefined,
      { steps, onOpenStep },
    );
    expect(rows).toEqual([
      "macbook battery health1,600/moRank #4 · Step 2",
      "battery widget720/moRank #6 · Step 4",
    ]);
    const link = screen.getByRole("button", { name: "Step 2" });
    fireEvent.click(link);
    expect(onOpenStep).toHaveBeenCalledWith(steps[1], link);
  });

  it("names each row's market when the rows hold several, and says Search Console counts all countries", () => {
    const row = {
      keyword: "macbook battery health",
      volume: 1600,
      best: null,
      checkedDepth: 20,
    };
    expect(
      renderDemand({
        rows: [
          { ...row, ...market },
          { ...row, countryCode: "DE", languageCode: "de", volume: 900 },
        ],
        max: 1600,
        manyMarkets: true,
      }),
    ).toEqual([
      "macbook battery health1,600/moUnited States · English · Avg. position 23.4 in Search Console, all countries",
      "macbook battery health900/moGermany · German · Avg. position 23.4 in Search Console, all countries",
    ]);
  });
});
