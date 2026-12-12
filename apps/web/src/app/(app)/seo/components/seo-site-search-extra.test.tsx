import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import { SeoResultMessagesProvider } from "@/i18n/use-seo-result-translations";
import messages from "../../../../../messages/en.json";
import { seoAdvanced } from "./seo-advanced-model";
import { SeoCannibalization, SeoRefreshQueue } from "./seo-site-search-extra";
import { seoTestWorkspace } from "./seo-test-fixture";

type SiteSearchConsole = NonNullable<ProjectSeoWorkspace["siteSearchConsole"]>;

const refreshQueue: NonNullable<SiteSearchConsole["refreshQueue"]> = {
  before: { first: new Date("2026-08-01"), last: new Date("2026-08-28") },
  after: { first: new Date("2026-09-01"), last: new Date("2026-09-28") },
  yearBefore: { first: new Date("2025-08-01"), last: new Date("2025-08-28") },
  yearAfter: { first: new Date("2025-09-01"), last: new Date("2025-09-28") },
  rows: [
    {
      url: "https://example.test/guide",
      clicks: { before: 120, after: 40, yearBefore: 100, yearAfter: 110 },
      impressions: { before: 4000, after: 1500 },
      position: { before: 4.2, after: 4.4 },
      cause: "fewer impressions",
      explanations: ["Demand for the topic fell."],
      step: "Check the page's queries in Search Console, then refresh its facts.",
    },
  ],
  coverage: ["Search Console kept 2 days without data."],
};
const cannibalization: NonNullable<SiteSearchConsole["cannibalization"]> = {
  period: { first: new Date("2026-09-01"), last: new Date("2026-09-28") },
  queries: [
    {
      query: "camera repair",
      impressions: 900,
      pages: [
        {
          url: "https://example.test/repair",
          clicks: 30,
          impressions: 600,
          share: 0.6667,
        },
        {
          url: "https://example.test/blog/repair",
          clicks: 1,
          impressions: 300,
          share: 0.3333,
        },
      ],
    },
  ],
  coverage: [],
};

function renderExtra(workspace: ProjectSeoWorkspace) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <SeoResultMessagesProvider messages={messages.App.Seo}>
        <SeoRefreshQueue workspace={workspace} />
        <SeoCannibalization workspace={workspace} />
      </SeoResultMessagesProvider>
    </NextIntlClientProvider>,
  );
}

describe("seo-bot's Search Console sections of the site audit", () => {
  it("renders seo-bot's refresh queue and shared queries as sent", async () => {
    const workspace = seoTestWorkspace();
    workspace.siteSearchConsole = {
      observationId: "audit",
      observedAt: new Date("2026-09-29T08:00:00Z"),
      refreshQueue,
      cannibalization,
    };
    renderExtra(workspace);
    expect(
      screen.getByRole("heading", { name: "Content refresh queue" }),
    ).toBeVisible();
    expect(screen.getByText("Fewer impressions")).toBeVisible();
    expect(
      screen.getByText("Clicks: 120 before, 40 after, 110 a year before"),
    ).toBeVisible();
    expect(screen.getByText(refreshQueue.rows[0].step)).toBeVisible();
    expect(screen.getByText(refreshQueue.coverage[0])).toBeVisible();
    await userEvent.setup().click(screen.getByText("Other explanations"));
    expect(screen.getByText("Demand for the topic fell.")).toBeVisible();

    expect(
      screen.getByRole("heading", { name: "Queries that several pages share" }),
    ).toBeVisible();
    expect(screen.getByText("camera repair")).toBeVisible();
    expect(screen.getByText("900 impressions")).toBeVisible();
    expect(screen.getByText("66.7% of impressions")).toBeVisible();
    expect(screen.getByText("1 click")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "https://example.test/blog/repair" }),
    ).toBeVisible();
    expect(seoAdvanced(workspace).views).toContain("content");
  });

  it("renders nothing when seo-bot sent neither section", () => {
    const workspace = seoTestWorkspace();
    workspace.siteSearchConsole = {
      observationId: "audit",
      observedAt: new Date("2026-09-29T08:00:00Z"),
    };
    const { container } = renderExtra(workspace);
    expect(container).toBeEmptyDOMElement();
    expect(seoAdvanced(workspace).views).not.toContain("content");
    workspace.siteSearchConsole = null;
    expect(renderExtra(workspace).container).toBeEmptyDOMElement();
  });

  it("keeps a section without rows when seo-bot's coverage lines say why, and hides one with neither", () => {
    const workspace = seoTestWorkspace();
    workspace.siteSearchConsole = {
      observationId: "audit",
      observedAt: new Date("2026-09-29T08:00:00Z"),
      refreshQueue: { ...refreshQueue, rows: [] },
      cannibalization: { ...cannibalization, queries: [] },
    };
    renderExtra(workspace);
    expect(
      screen.getByText("Search Console kept 2 days without data."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("list")).toBeNull();
    expect(seoAdvanced(workspace).views).toContain("content");
    workspace.siteSearchConsole.refreshQueue = {
      ...refreshQueue,
      rows: [],
      coverage: [],
    };
    expect(seoAdvanced(workspace).views).not.toContain("content");
  });

  it("shows the Indexing tab when seo-bot's site index Action is the only index data", () => {
    const workspace = seoTestWorkspace();
    workspace.siteSearchConsole = {
      observationId: "audit",
      observedAt: new Date("2026-09-29T08:00:00Z"),
    };
    expect(seoAdvanced(workspace).views).not.toContain("indexing");
    workspace.siteSearchConsole.indexCoverage = {
      property: "sc-domain:example.test",
      batch: 1,
      batches: 1,
      total: 1,
      counts: {},
      rows: [],
      coverage: [],
      action: {
        id: "site-index",
        scope: "site",
        code: "sitemap_not_indexed",
        title: "Get sitemap pages indexed",
        action: "Request indexing",
        severity: "major",
        effort: "low",
        expectedEffect: "More pages in Google",
        why: "Google has not indexed 1 sitemap URL.",
        steps: [],
        urls: [],
        taskId: null,
        status: "recommended",
      },
    };
    expect(seoAdvanced(workspace).views).toContain("indexing");
  });
});
