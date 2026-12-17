import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { commands, page } from "vitest/browser";
import { createFormats } from "@/i18n/time-format";
import english from "../../../../../messages/en.json";
import { seoTestMetric, seoTestWorkspace } from "./seo-test-fixture";
import { SeoTraffic } from "./seo-traffic";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push() {}, refresh() {} }),
}));
vi.mock("@/lib/actions/seo/action", () => ({ mutateSeo: vi.fn() }));
vi.mock("@/lib/actions/seo-connections/action", () => ({}));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: { user: { id: "owner" }, session: { activeOrganizationId: "org" } },
    isPending: false,
  }),
}));

function trafficWorkspace(): ProjectSeoWorkspace {
  const workspace = seoTestWorkspace();
  workspace.metrics = [seoTestMetric()];
  const queries = [
    ["https://example.com/", "example", 42],
    ["https://example.com/", "example shop opening hours and directions", 18],
    ["https://example.com/shop", "buy garden tools online", 15],
    ["https://example.com/shop", "garden tools", 9],
    ["https://example.com/blog/how-to-prune-an-apple-tree", "prune apple", 7],
    ["https://example.com/blog/how-to-prune-an-apple-tree", "pruning", 3],
    ["https://example.com/contact", "example contact", 2],
  ] as const;
  workspace.searchQueries = {
    observationId: "c6b8a2c4-5b8e-4f0e-9a51-1f2f8a3f7c11",
    propertyId: "sc-domain:example.com",
    from: "2026-11-01",
    to: "2026-11-28",
    timeZone: "UTC",
    observedAt: new Date("2026-11-29T00:00:00Z"),
    rowLimit: 250,
    truncated: false,
    rows: queries.map(([pageUrl, query, clicks]) => ({
      id: `${pageUrl}:${query}`,
      query,
      pageUrl,
      clicks,
      impressions: clicks * 20,
      ctr: 0.05,
      averagePosition: 4.2,
    })),
  };
  const split = (key: string, clicks: number) => ({
    key,
    clicks,
    impressions: clicks * 20,
    ctr: 0.05,
    averagePosition: 4.2,
  });
  workspace.searchBreakdown = {
    observationId: "c6b8a2c4-5b8e-4f0e-9a51-1f2f8a3f7c11",
    propertyId: "sc-domain:example.com",
    from: "2026-11-01",
    to: "2026-11-28",
    observedAt: new Date("2026-11-29T00:00:00Z"),
    countries: {
      rowLimit: 250,
      truncated: false,
      rows: [split("DE", 50), split("AT", 30), split("CH", 16)],
    },
    devices: {
      rowLimit: 250,
      truncated: false,
      rows: [split("mobile", 60), split("desktop", 30), split("tablet", 6)],
    },
  };
  return workspace;
}

function makeModel(data: ProjectSeoWorkspace): SeoWorkspaceModel {
  return {
    data,
    filters: { tab: "traffic", pageId: null, scopeId: null },
    setFilters: vi.fn(async () => {}),
    filteredQueries: data.searchQueries?.rows ?? [],
    keywordSearch: "",
    pending: false,
    execute: vi.fn(),
    canManage: true,
    canRun: true,
    statisticsSync: {
      state: "idle",
      retry: vi.fn(),
      sitesWithoutProperty: [],
      analytics: { state: "idle", retry: vi.fn() },
    },
    properties: { state: "idle", list: null },
  } as unknown as SeoWorkspaceModel;
}

afterEach(() => commands.setReducedMotion(false));

describe("SEO Traffic sub tabs layout", () => {
  it.each([
    { view: "overview", width: 1280 },
    { view: "overview", width: 390 },
    { view: "overview", width: 320 },
    { view: "queries", width: 1280 },
    { view: "queries", width: 390 },
    { view: "queries", width: 320 },
  ])(
    "shows $view at $width px without a sideways page scroll",
    async ({ view, width }) => {
      await commands.setReducedMotion(true);
      await page.viewport(width, 1100);
      render(
        <QueryClientProvider client={new QueryClient()}>
          <NextIntlClientProvider
            locale="en"
            timeZone="UTC"
            formats={createFormats()}
            messages={english}
          >
            <NuqsTestingAdapter
              searchParams={view === "overview" ? "" : `?trafficView=${view}`}
            >
              <div className="bg-background text-foreground min-h-dvh p-4">
                <div className="mx-auto max-w-5xl">
                  <SeoTraffic model={makeModel(trafficWorkspace())} />
                </div>
              </div>
            </NuqsTestingAdapter>
          </NextIntlClientProvider>
        </QueryClientProvider>,
      );
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
        window.innerWidth,
      );
      expect(
        document
          .querySelector("[role='tab'][aria-selected='true']")
          ?.textContent?.trim(),
      ).toBe(view === "overview" ? "Overview" : "Queries");
    },
  );
});
