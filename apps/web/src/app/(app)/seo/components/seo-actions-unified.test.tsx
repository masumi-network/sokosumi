import type {
  ProjectSeoAction,
  ProjectSeoFinding,
  ProjectSeoSiteSpeed,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SeoResultMessagesProvider } from "@/i18n/use-seo-result-translations";
import messages from "../../../../../messages/en.json";
import type { SeoSiteHealthJumpTarget } from "./seo-actions-queue-model";
import {
  SeoActionsUnified,
  type SeoActionsUnifiedProps,
} from "./seo-actions-unified";
import { seoOverviewModel } from "./seo-overview-model";
import { seoTestObservation, seoTestWorkspace } from "./seo-test-fixture";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

afterEach(cleanup);

const HOME_URL = "https://example.com/";
const FEATURES_URL = "https://example.com/features";
const PRICING_URL = "https://example.com/pricing";
const WALKTHROUGH_URL = "https://example.com/walkthrough";

function makeSpeedRow(
  url: string,
  lcpMs: number,
): ProjectSeoSiteSpeed["rows"][number] {
  return {
    url,
    audited: true,
    tier: "full",
    devices: [
      {
        pageUrl: url,
        testedUrl: url,
        device: "mobile",
        field: { status: "unavailable" },
        lab: {
          status: "measured",
          runs: 1,
          ok: 1,
          lighthouse: null,
          median: { lcp: lcpMs, cls: 0.01, fcp: 900, tbt: 50, si: 1400 },
        },
      },
    ],
  };
}

function makeAction(
  overrides: Partial<ProjectSeoAction> & { id: string; title: string },
): ProjectSeoAction {
  return {
    observationId: "obs-latest",
    pageUrl: HOME_URL,
    findingIds: [],
    why: "Why",
    effort: "low",
    expectedEffect: "Effect",
    edit: null,
    taskId: null,
    status: "recommended",
    kind: "fix",
    evidence: [],
    ...overrides,
  };
}

function makeFinding(
  overrides: Partial<ProjectSeoFinding> & { id: string; title: string },
): ProjectSeoFinding {
  return {
    observationId: "obs-latest",
    observedAt: new Date("2026-12-06T10:00:00Z"),
    pageUrl: HOME_URL,
    device: null,
    rowId: "TECH-01",
    sourceRef: "check:1",
    severity: "major",
    evidence: ["Found a technical problem"],
    suggestedFix: "Fix the technical problem",
    ...overrides,
  };
}

function buildWorkspace(): ProjectSeoWorkspace {
  const base = seoTestWorkspace();
  const obsLatest = {
    ...seoTestObservation(base),
    id: "obs-latest",
    kind: "audit_full" as const,
    observedAt: new Date("2026-12-06T10:00:00Z"),
    pageIds: ["p-home", "p-features", "p-pricing"],
    siteCrawl: {
      state: "crawled",
      snapshotId: "snap-1",
      read: 12,
      stop: "complete",
      gaps: [],
      pageChecks: {
        pages: 12,
        checked: 12,
        noindexInSitemap: {
          total: 1,
          urls: [WALKTHROUGH_URL],
          sitemapUrls: 12,
          checked: 12,
        },
        badCanonicals: { total: 0, pages: [], notDetermined: 0 },
        missingTitle: { total: 0, urls: [] },
        missingH1: { total: 0, urls: [] },
        duplicateTitles: { total: 0, groups: [], notDetermined: 0 },
      },
    } as unknown as ProjectSeoWorkspace["observations"][number]["siteCrawl"],
  };
  const obsEarlier = {
    ...seoTestObservation(base),
    id: "obs-earlier",
    kind: "page_check" as const,
    observedAt: new Date("2026-11-28T10:00:00Z"),
    pageIds: ["p-home", "p-features"],
  };

  return {
    ...base,
    scope: {
      ...base.scope,
      pageIds: ["p-home", "p-features", "p-pricing"],
    },
    pages: [
      {
        ...base.pages[0],
        id: "p-home",
        url: HOME_URL,
        label: "",
        relationship: "primary",
      },
      {
        ...base.pages[0],
        id: "p-features",
        url: FEATURES_URL,
        label: "",
        relationship: "related",
      },
      {
        ...base.pages[0],
        id: "p-pricing",
        url: PRICING_URL,
        label: "",
        relationship: "related",
      },
    ],
    observations: [obsLatest, obsEarlier],
    findings: [
      makeFinding({
        id: "f-high",
        title: "Missing canonical tag",
        observationId: "obs-latest",
        pageUrl: FEATURES_URL,
        severity: "major",
      }),
      makeFinding({
        id: "f-earlier",
        title: "Slow hero image preload",
        observationId: "obs-earlier",
        observedAt: new Date("2026-11-28T10:00:00Z"),
        pageUrl: HOME_URL,
        severity: "minor",
      }),
    ],
    actions: [
      makeAction({
        id: "act-features",
        title: "Add canonical tag on features",
        pageUrl: FEATURES_URL,
        findingIds: ["f-high"],
      }),
      makeAction({
        id: "act-home-low",
        title: "Compress footer icons",
        pageUrl: HOME_URL,
        kind: "opportunity",
      }),
    ],
    keywords: [
      {
        id: "kw-content-1",
        observationId: "obs-latest",
        keyword: "workflow automation guide",
        countryCode: "US",
        languageCode: "en",
        source: "opportunity",
        positionStatus: "unavailable",
        position: null,
        saved: false,
        version: 0,
        pageUrl: PRICING_URL,
        volume: 1200,
        difficulty: 28,
        conversion: "high",
        feature: "comparison_table",
        intent: "commercial",
        editorial: {
          angle: {
            nextStep: "Publish a workflow automation comparison guide",
          },
        },
      } as unknown as ProjectSeoWorkspace["keywords"][number],
    ],
    seasonalIdeas: [
      {
        keyword: "q4 budget planning",
        audience: "operations teams",
        country: "US",
        language: "en",
        url: PRICING_URL,
        asOf: new Date("2026-11-01T00:00:00Z"),
        pageQuote: "Plan your Q4 software spend.",
        action: "investigate_angle",
        event: null,
        limitations: ["timing_uncertain"],
        comparison: null,
        windows: [
          {
            targetPeriod: "2026-12",
            historicalPeriod: "2025-12",
            historicalVolume: 180,
            baselineMedian: 30,
          },
        ],
      },
    ],
    siteSpeed: {
      observationId: "obs-latest",
      observedAt: new Date("2026-12-06T10:00:00Z"),
      dropped: 0,
      rows: [makeSpeedRow(HOME_URL, 1650), makeSpeedRow(FEATURES_URL, 1900)],
    },
  };
}

function renderUnified(
  workspace: ProjectSeoWorkspace,
  overrides: Partial<SeoActionsUnifiedProps> = {},
) {
  const overview = seoOverviewModel(workspace);
  const onOpenSiteHealth = vi.fn<(target: SeoSiteHealthJumpTarget) => void>();
  const model = {
    data: workspace,
    pending: false,
    filters: { tab: "actions", focus: null },
    openChat: vi.fn(),
    setFilters: vi.fn(),
    setDialog: vi.fn(),
    setActionDismissed: vi.fn(),
    setReviewDismissed: vi.fn(),
  } as unknown as SeoWorkspaceModel;

  const props: SeoActionsUnifiedProps = {
    model,
    overview,
    planMessage: null,
    activeFocus: null,
    remainingActions: overview.actions,
    dismissedActions: overview.dismissedActions,
    evidence: [],
    dismissedEvidence: [],
    hasFirstWave: false,
    tracked: false,
    searchLoaded: true,
    csv: null,
    onOpenSiteHealth,
    ...overrides,
  };

  const utils = render(
    <NextIntlClientProvider
      locale="en"
      messages={messages}
      now={new Date("2026-11-15T12:00:00Z")}
      timeZone="UTC"
    >
      <SeoResultMessagesProvider messages={messages.App.Seo}>
        <SeoActionsUnified {...props} />
      </SeoResultMessagesProvider>
    </NextIntlClientProvider>,
  );

  return { ...utils, onOpenSiteHealth, model };
}

describe("SeoActionsUnified", () => {
  it("lists pages by count in the page filter bar and filters actions, earlier findings, and content rows", async () => {
    const user = userEvent.setup();
    const workspace = buildWorkspace();
    renderUnified(workspace);

    const pageFilter = screen.getByTestId("seo-actions-page-filter");
    const queueSection = screen
      .getByRole("heading", { name: "What to fix & improve" })
      .closest("section")!;
    // Page filter and category filter both live inside the What to fix & improve section.
    expect(queueSection).toContainElement(pageFilter);
    expect(queueSection).toContainElement(
      screen.getByTestId("seo-actions-category-filter"),
    );

    // Content rows appear above the unified worklist, and Still open findings share the worklist <ul>.
    const contentList = screen.getByTestId("seo-content-action-rows");
    const worklist = screen.getByRole("list", { name: "Actions" });
    expect(
      contentList.compareDocumentPosition(worklist) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      within(worklist).getByText("Still open", {
        selector: "summary [data-slot='badge']",
      }),
    ).toBeInTheDocument();

    const pageButtons = within(pageFilter).getAllByRole("button");
    // All pages + /pricing (2: content plan + seasonal) + Home page (2: action + earlier) + /features (1: action)
    expect(pageButtons.map((btn) => btn.textContent)).toEqual([
      "All pages6",
      "Home page2",
      "/pricing2",
      "/features1",
    ]);

    // Filter to /features -> shows only the /features action, hides Home page earlier finding & /pricing content.
    await user.click(
      within(pageFilter).getByRole("button", { name: /\/features/ }),
    );
    expect(
      screen.getByText("Add canonical tag on features"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Compress footer icons")).toBeNull();
    expect(screen.queryByText(/Slow hero image preload/)).toBeNull();
    expect(
      screen.queryByText("Publish a workflow automation comparison guide"),
    ).toBeNull();

    // Filter to /pricing -> shows content & seasonal moves for /pricing, hides /features action.
    await user.click(
      within(pageFilter).getByRole("button", { name: /\/pricing/ }),
    );
    expect(
      screen.getByText("Publish a workflow automation comparison guide"),
    ).toBeInTheDocument();
    expect(screen.getByText("q4 budget planning")).toBeInTheDocument();
    expect(screen.queryByText("Add canonical tag on features")).toBeNull();

    // Select a category that has 0 matches on /pricing (Still open is on Home page) -> shows empty page filter state.
    await user.click(
      within(pageFilter).getByRole("button", { name: /All pages/ }),
    );
    const categoryFilter = screen.getByTestId("seo-actions-category-filter");
    await user.click(
      within(categoryFilter).getByRole("button", { name: /Still open/ }),
    );
    await user.click(
      within(pageFilter).getByRole("button", { name: /\/pricing/ }),
    );
    expect(
      screen.getByText("No actions match this page and filter."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show all pages" }));
    expect(screen.getByText(/Slow hero image preload/)).toBeInTheDocument();
  });

  it("shows compact passing Site speed bar when all pages are fast and full Site speed table only when a page is slow", async () => {
    const user = userEvent.setup();
    const fastWorkspace = buildWorkspace();
    const { onOpenSiteHealth, unmount } = renderUnified(fastWorkspace);

    const passingBar = screen.getByTestId("seo-speed-passing-bar");
    expect(passingBar).toHaveTextContent(
      "Site speed: all 2 measured pages passing",
    );
    expect(screen.queryByRole("table")).toBeNull();

    await user.click(
      within(passingBar).getByRole("button", { name: /Open Site health/ }),
    );
    expect(onOpenSiteHealth).toHaveBeenCalledWith("speed");

    unmount();

    const slowWorkspace = buildWorkspace();
    slowWorkspace.siteSpeed = {
      observationId: "obs-latest",
      observedAt: new Date("2026-12-06T10:00:00Z"),
      dropped: 0,
      rows: [makeSpeedRow(HOME_URL, 1650), makeSpeedRow(FEATURES_URL, 4300)],
    };
    renderUnified(slowWorkspace);

    expect(screen.queryByTestId("seo-speed-passing-bar")).toBeNull();
    expect(screen.getByRole("table")).toBeInTheDocument();
  });

  it("renders earlier-check findings inline inside the unified card with Still open badge and filters via Still open pill", async () => {
    const user = userEvent.setup();
    const workspace = buildWorkspace();
    renderUnified(workspace);

    expect(screen.getByText(/Slow hero image preload/)).toBeInTheDocument();
    expect(
      screen.getAllByText("Still open", { selector: "[data-slot='badge']" })
        .length,
    ).toBeGreaterThanOrEqual(1);
    // Should not render a separate "Still open from earlier checks" section heading.
    expect(screen.queryByText(/Still open from earlier checks/i)).toBeNull();

    const categoryFilter = screen.getByTestId("seo-actions-category-filter");
    await user.click(
      within(categoryFilter).getByRole("button", { name: /Still open/ }),
    );

    expect(screen.getByText(/Slow hero image preload/)).toBeInTheDocument();
    expect(screen.queryByText("Add canonical tag on features")).toBeNull();
    expect(screen.queryByTestId("seo-content-action-rows")).toBeNull();
    expect(screen.queryByTestId("seo-site-action-rows")).toBeNull();
  });

  it("renders content & seasonal moves with clickable page links and honors initialCategory='content'", async () => {
    const user = userEvent.setup();
    const workspace = buildWorkspace();
    renderUnified(workspace, { initialCategory: "content" });

    const contentList = screen.getByTestId("seo-content-action-rows");
    expect(
      within(contentList).getByText(
        "Publish a workflow automation comparison guide",
      ),
    ).toBeInTheDocument();
    expect(
      within(contentList).getByText("q4 budget planning"),
    ).toBeInTheDocument();

    // Every content & seasonal row links directly to the page via an actual <a href>.
    const links = within(contentList).getAllByRole("link");
    expect(links.length).toBeGreaterThanOrEqual(2);
    for (const link of links) {
      expect(link).toHaveAttribute("href", PRICING_URL);
    }

    // Other categories are hidden while initialCategory="content" is active.
    expect(screen.queryByText("Add canonical tag on features")).toBeNull();
    expect(screen.queryByTestId("seo-site-action-rows")).toBeNull();

    // Switching back to All reveals other rows too.
    const categoryFilter = screen.getByTestId("seo-actions-category-filter");
    await user.click(
      within(categoryFilter).getByRole("button", { name: /^All/ }),
    );
    expect(
      screen.getByText("Add canonical tag on features"),
    ).toBeInTheDocument();
  });

  it("renders site crawl issues and Search Console research actions with View in Site health jump buttons", async () => {
    const user = userEvent.setup();
    const workspace = buildWorkspace();
    const searchResult = {
      discovery: {
        checkedAt: new Date("2026-12-06T10:00:00Z"),
        actions: [
          {
            url: FEATURES_URL,
            action: "Submit updated sitemap",
            evidence: "1 URL is missing from sitemap",
          },
        ],
        changes: [],
      },
    } as unknown as NonNullable<
      ProjectSeoWorkspace["auditSearchConsole"]
    >[number];

    const { onOpenSiteHealth } = renderUnified(workspace, { searchResult });

    const categoryFilter = screen.getByTestId("seo-actions-category-filter");
    await user.click(
      within(categoryFilter).getByRole("button", { name: /Site & crawl/ }),
    );

    const siteList = screen.getByTestId("seo-site-action-rows");
    expect(
      within(siteList).getByText("Noindex pages in the sitemap"),
    ).toBeInTheDocument();
    const walkthroughLink = within(siteList).getByRole("link", {
      name: "/walkthrough",
    });
    expect(walkthroughLink).toHaveAttribute("href", WALKTHROUGH_URL);

    expect(
      within(siteList).getByText("Submit updated sitemap"),
    ).toBeInTheDocument();

    const jumpButtons = within(siteList).getAllByRole("button", {
      name: /View in Site health/,
    });
    expect(jumpButtons).toHaveLength(2);

    await user.click(jumpButtons[0]);
    expect(onOpenSiteHealth).toHaveBeenCalledWith("crawl");

    await user.click(jumpButtons[1]);
    expect(onOpenSiteHealth).toHaveBeenCalledWith("advanced");
  });
});
