import type {
  ProjectSeoAction,
  ProjectSeoFinding,
  ProjectSeoSiteSpeed,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SeoResultMessagesProvider } from "@/i18n/use-seo-result-translations";
import messages from "../../../../../messages/en.json";
import { type SeoFixesQueue, useSeoFixesQueue } from "./seo-action-counts";
import {
  type SeoSiteHealthJumpTarget,
  type SeoUnifiedQueueCategory,
  seoResearchActionItems,
} from "./seo-actions-queue-model";
import { SeoActionsUnified } from "./seo-actions-unified";
import type { SeoPlanLeverKey } from "./seo-plan-message-model";
import { seoTestObservation, seoTestWorkspace } from "./seo-test-fixture";
import { type SeoWorkspaceModel, seoActionKey } from "./use-seo-workspace";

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

/** The Actions tab owns the category and page of the queue; this harness holds them the way the URL does. */
function UnifiedHarness({
  model,
  initialCategory,
  patchQueue,
  onOpenSiteHealth,
  activeFocus,
  onOpenPromotion,
}: {
  model: SeoWorkspaceModel;
  initialCategory: SeoUnifiedQueueCategory | null;
  patchQueue: (queue: SeoFixesQueue) => SeoFixesQueue;
  onOpenSiteHealth: (target: SeoSiteHealthJumpTarget) => void;
  activeFocus: SeoPlanLeverKey | null;
  onOpenPromotion: () => void;
}) {
  const [category, setCategory] = useState(initialCategory);
  const [pageId, setPageId] = useState<string | null>(null);
  const queue = patchQueue(useSeoFixesQueue(model, undefined, activeFocus));
  return (
    <SeoActionsUnified
      model={model}
      queue={queue}
      activeFocus={activeFocus}
      focusCounts={{
        foundations: 0,
        content: 0,
        internal_links: 0,
        authority: 0,
        measurement: 0,
      }}
      focusTotal={queue.count}
      dismissedActions={queue.overview.dismissedActions}
      dismissedEvidence={[]}
      tracked={false}
      searchLoaded
      csv={null}
      category={category}
      pageId={pageId}
      onCategoryChange={setCategory}
      onPageChange={setPageId}
      onOpenSiteHealth={onOpenSiteHealth}
      promotionCount={2}
      onOpenPromotion={onOpenPromotion}
    />
  );
}

function renderUnified(
  workspace: ProjectSeoWorkspace,
  {
    initialCategory = null,
    patchQueue = (queue) => queue,
    activeFocus = null,
    modelOverrides = {},
  }: {
    initialCategory?: SeoUnifiedQueueCategory | null;
    patchQueue?: (queue: SeoFixesQueue) => SeoFixesQueue;
    activeFocus?: SeoPlanLeverKey | null;
    modelOverrides?: Partial<SeoWorkspaceModel>;
  } = {},
) {
  const onOpenSiteHealth = vi.fn<(target: SeoSiteHealthJumpTarget) => void>();
  const onOpenPromotion = vi.fn();
  const model = {
    data: workspace,
    pending: false,
    filters: { tab: "actions", focus: null },
    openChat: vi.fn(),
    setFilters: vi.fn(),
    setDialog: vi.fn(),
    setActionDismissed: vi.fn(),
    setReviewDismissed: vi.fn(),
    setShownAction: vi.fn(),
    setHighlightedAction: vi.fn(),
    setShownStrategy: vi.fn(),
    ...modelOverrides,
  } as unknown as SeoWorkspaceModel;

  const utils = render(
    <NextIntlClientProvider
      locale="en"
      messages={messages}
      now={new Date("2026-11-15T12:00:00Z")}
      timeZone="UTC"
    >
      <SeoResultMessagesProvider messages={messages.App.Seo}>
        <UnifiedHarness
          model={model}
          initialCategory={initialCategory}
          patchQueue={patchQueue}
          onOpenSiteHealth={onOpenSiteHealth}
          activeFocus={activeFocus}
          onOpenPromotion={onOpenPromotion}
        />
      </SeoResultMessagesProvider>
    </NextIntlClientProvider>,
  );

  return { ...utils, onOpenSiteHealth, onOpenPromotion, model };
}

/** Opens the page Select and picks the option whose text matches. */
async function choosePage(
  user: ReturnType<typeof userEvent.setup>,
  name: RegExp,
) {
  await user.click(
    within(screen.getByTestId("seo-actions-page-filter")).getByRole(
      "combobox",
      { name: "Filter actions by page" },
    ),
  );
  await user.click(await screen.findByRole("option", { name }));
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

    // Content rows and Still open findings share the one worklist <ul>, sorted by severity, not by source.
    const worklist = screen.getByRole("list", { name: "Actions" });
    expect(
      within(worklist).getByText(
        "Publish a workflow automation comparison guide",
      ),
    ).toBeInTheDocument();
    expect(
      within(worklist).getByText("Still open", { selector: "summary span" }),
    ).toBeInTheDocument();

    // The page Select sits at the end of the Category row.
    expect(
      within(screen.getByTestId("seo-actions-category-filter")).queryByTestId(
        "seo-actions-page-filter",
      ),
    ).toBeNull();
    // The closed filter names the page only: a bare count there reads as a number of pages.
    expect(within(pageFilter).getByRole("combobox")).toHaveTextContent(
      /^All pages$/,
    );
    await user.click(within(pageFilter).getByRole("combobox"));
    // All pages + /pricing (2: content plan + seasonal) + Home page (2: action + earlier) + /features (1: action)
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual(["All pages6", "Home page2", "/pricing2", "/features1"]);
    await user.keyboard("{Escape}");

    // Filter to /features -> shows only the /features action, hides Home page earlier finding & /pricing content.
    await choosePage(user, /\/features/);
    expect(within(pageFilter).getByRole("combobox")).toHaveTextContent(
      /^\/features$/,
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
    await choosePage(user, /\/pricing/);
    expect(
      screen.getByText("Publish a workflow automation comparison guide"),
    ).toBeInTheDocument();
    expect(screen.getByText("q4 budget planning")).toBeInTheDocument();
    expect(screen.queryByText("Add canonical tag on features")).toBeNull();

    // Select a category that has 0 matches on /pricing (Still open is on Home page) -> shows empty page filter state.
    await choosePage(user, /All pages/);
    const categoryFilter = screen.getByTestId("seo-actions-category-filter");
    await user.click(
      within(categoryFilter).getByRole("button", { name: /Still open/ }),
    );
    await choosePage(user, /\/pricing/);
    expect(
      screen.getByText("No actions match this page and filter."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Clear filters" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show all pages" }));
    expect(screen.getByText(/Slow hero image preload/)).toBeInTheDocument();
    // Choosing /pricing again and clicking Clear filters resets both page and category.
    await choosePage(user, /\/pricing/);
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(
      screen.getByText("Add canonical tag on features"),
    ).toBeInTheDocument();
  });

  it("shows Site speed as one line, passing or failing, and leaves the speed table to Advanced", async () => {
    const user = userEvent.setup();
    const fastWorkspace = buildWorkspace();
    const { onOpenSiteHealth, unmount } = renderUnified(fastWorkspace);

    const passingBar = screen.getByTestId("seo-speed-passing-bar");
    expect(passingBar).toHaveTextContent(
      "Site speed: all 2 pages Google measured pass",
    );
    expect(screen.queryByRole("table")).toBeNull();

    await user.click(
      within(passingBar).getByRole("button", { name: /Open in Advanced/ }),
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
    const slow = renderUnified(slowWorkspace);

    // The table is on the Speed sub tab of Advanced: Actions names the count and opens it.
    expect(screen.queryByRole("table")).toBeNull();
    const failingBar = screen.getByTestId("seo-speed-passing-bar");
    expect(failingBar).toHaveTextContent(
      "Site speed: 1 page misses Google's limits",
    );
    await user.click(
      within(failingBar).getByRole("button", { name: /Open in Advanced/ }),
    );
    expect(slow.onOpenSiteHealth).toHaveBeenCalledWith("speed");
  });

  it("renders earlier-check findings inline inside the unified card with Still open badge and filters via Still open pill", async () => {
    const user = userEvent.setup();
    const workspace = buildWorkspace();
    renderUnified(workspace);

    expect(screen.getByText(/Slow hero image preload/)).toBeInTheDocument();
    expect(
      screen.getAllByText("Still open", { selector: "summary span" }).length,
    ).toBeGreaterThanOrEqual(1);
    // Should not render a separate "Still open from earlier checks" section heading.
    expect(screen.queryByText(/Still open from earlier checks/i)).toBeNull();

    const categoryFilter = screen.getByTestId("seo-actions-category-filter");
    await user.click(
      within(categoryFilter).getByRole("button", { name: /Still open/ }),
    );

    expect(screen.getByText(/Slow hero image preload/)).toBeInTheDocument();
    expect(screen.queryByText("Add canonical tag on features")).toBeNull();
    expect(
      screen.queryByText("Publish a workflow automation comparison guide"),
    ).toBeNull();
    expect(screen.queryByText("Noindex pages in the sitemap")).toBeNull();
  });

  it("renders content & seasonal moves with clickable page links and honors the content category", async () => {
    const user = userEvent.setup();
    const workspace = buildWorkspace();
    renderUnified(workspace, { initialCategory: "content" });

    const contentList = screen.getByRole("list", { name: "Actions" });
    // No row is open by default: the title and its meta line lead, the buttons wait inside.
    for (const fold of contentList.querySelectorAll("details")) {
      expect(fold).not.toHaveAttribute("open");
    }
    for (const summary of contentList.querySelectorAll("summary")) {
      await user.click(summary);
    }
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

    // Other categories are hidden while the content category is active.
    expect(screen.queryByText("Add canonical tag on features")).toBeNull();
    expect(screen.queryByText("Noindex pages in the sitemap")).toBeNull();

    // Switching back to All reveals other rows too.
    const categoryFilter = screen.getByTestId("seo-actions-category-filter");
    await user.click(
      within(categoryFilter).getByRole("button", { name: /^All/ }),
    );
    expect(
      screen.getByText("Add canonical tag on features"),
    ).toBeInTheDocument();
  });

  it("identifies the comparison months when a full preceding baseline is unavailable", async () => {
    const user = userEvent.setup();
    const workspace = buildWorkspace();
    const [idea] = workspace.seasonalIdeas!;
    workspace.seasonalIdeas = [
      {
        ...idea!,
        windows: [
          {
            ...idea!.windows[0]!,
            referenceMonths: [
              "2026-03",
              "2026-04",
              "2026-05",
              "2026-06",
              "2026-07",
              "2026-08",
            ],
          },
        ],
      },
    ];
    renderUnified(workspace, { initialCategory: "content" });
    for (const summary of screen
      .getByRole("list", { name: "Actions" })
      .querySelectorAll("summary")) {
      await user.click(summary);
    }
    expect(
      screen.getByText(
        /The median was 30 across the other observed months \(March 2026.*August 2026\)/,
      ),
    ).toBeVisible();
    expect(screen.queryByText(/earlier three-month median/)).toBeNull();
  });

  it("shows a measured zero and omits unmeasured months when history cannot support a seasonal comparison", async () => {
    const user = userEvent.setup();
    const workspace = buildWorkspace();
    const [idea] = workspace.seasonalIdeas!;
    workspace.seasonalIdeas = [
      {
        ...idea!,
        windows: [],
        event: {
          name: "Diwali",
          scope: "Uttarakhand government offices",
          date: new Date("2026-12-01T00:00:00Z"),
        },
        limitations: ["demand_unverified"],
        comparison: {
          leadMonth: { period: "2025-09", volume: null },
          eventMonth: { period: "2025-10", volume: 0 },
          baselineMedian: null,
          status: "insufficient",
        },
      },
    ];
    renderUnified(workspace, { initialCategory: "content" });
    for (const summary of screen
      .getByRole("list", { name: "Actions" })
      .querySelectorAll("summary")) {
      await user.click(summary);
    }
    expect(
      screen.getByText(/October 2025: 0.*too little data to compare demand/),
    ).toBeVisible();
    expect(screen.queryByText(/September 2025/)).toBeNull();
  });

  it("keeps a seasonal page due now in view above the closed fold under First wave", () => {
    const workspace = buildWorkspace();
    const [idea] = workspace.seasonalIdeas!;
    workspace.seasonalIdeas!.push({
      ...idea!,
      keyword: "black friday software deals",
      windows: [{ ...idea!.windows[0]!, targetPeriod: "2026-11" }],
    });
    renderUnified(workspace, {
      patchQueue: (queue) => ({
        ...queue,
        hasFirstWave: true,
        planMessage: {
          steps: [],
          dismissedSteps: [],
        } as unknown as SeoFixesQueue["planMessage"],
      }),
    });

    const fold = screen.getByText(/^\d+ more actions?$/).closest("details")!;
    expect(fold).not.toHaveAttribute("open");
    const due = screen.getByRole("list", { name: "Prepare now" });
    expect(fold.contains(due)).toBe(false);
    expect(within(due).getByText("black friday software deals")).toBeVisible();
    // A seasonal page that is not due yet stays in the fold.
    expect(within(fold).getByText("q4 budget planning")).toBeInTheDocument();
    expect(within(due).queryByText("q4 budget planning")).toBeNull();
  });

  it("opens the folded worklist under First wave when a deep-linked action is highlighted or shown", () => {
    const workspace = buildWorkspace();
    const targetAction = workspace.actions[0]!;
    const withFirstWave = (queue: SeoFixesQueue) => ({
      ...queue,
      hasFirstWave: true,
      planMessage: {
        steps: [],
        dismissedSteps: [],
      } as unknown as SeoFixesQueue["planMessage"],
    });

    const first = renderUnified(workspace, {
      patchQueue: withFirstWave,
      modelOverrides: { highlightedAction: seoActionKey(targetAction) },
    });
    const highlightedFold = screen
      .getByText(/^\d+ more actions?$/)
      .closest("details")!;
    expect(highlightedFold).toHaveAttribute("open");
    expect(
      within(highlightedFold).getByText("Add canonical tag on features"),
    ).toBeVisible();
    first.unmount();

    const second = renderUnified(workspace, {
      patchQueue: withFirstWave,
      modelOverrides: { shownAction: seoActionKey(targetAction) },
    });
    expect(
      screen.getByText(/^\d+ more actions?$/).closest("details"),
    ).toHaveAttribute("open");
    second.unmount();

    renderUnified(workspace, {
      patchQueue: withFirstWave,
      modelOverrides: { shownStrategy: "list" },
    });
    expect(
      screen.getByText(/^\d+ more actions?$/).closest("details"),
    ).toHaveAttribute("open");
  });

  it("links the Authority focus to Promotion, where its off-site work is, and no other focus", async () => {
    const user = userEvent.setup();
    const { onOpenPromotion, unmount } = renderUnified(buildWorkspace(), {
      activeFocus: "authority",
    });
    await user.click(
      screen.getByRole("button", { name: "Open Promotion (2)" }),
    );
    expect(onOpenPromotion).toHaveBeenCalledTimes(1);
    unmount();

    renderUnified(buildWorkspace(), { activeFocus: "content" });
    expect(
      screen.getByRole("combobox", { name: "Focus area" }),
    ).toHaveTextContent("Content");
    expect(screen.queryByRole("button", { name: /Open Promotion/ })).toBeNull();
  });

  it("renders site crawl issues and Search Console research actions with View in Advanced jump buttons", async () => {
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

    const { onOpenSiteHealth } = renderUnified(workspace, {
      patchQueue: (queue) => ({
        ...queue,
        researchItems: seoResearchActionItems(
          workspace,
          searchResult.discovery,
        ),
      }),
    });

    const categoryFilter = screen.getByTestId("seo-actions-category-filter");
    await user.click(
      within(categoryFilter).getByRole("button", { name: /Site & crawl/ }),
    );

    const siteList = screen.getByRole("list", { name: "Actions" });
    expect(
      within(siteList).getByText("Noindex pages in the sitemap"),
    ).toBeInTheDocument();
    // One short meta line in the order of every row: the sample pages, severity, the page count, the source last.
    expect(
      within(siteList).getByText(
        "/walkthrough · High impact · 1 page · Site crawl",
      ),
    ).toBeInTheDocument();

    expect(
      within(siteList).getByText("Submit updated sitemap"),
    ).toBeInTheDocument();

    const jumpButtons = within(siteList).getAllByRole("button", {
      name: /View in Advanced/,
    });
    expect(jumpButtons).toHaveLength(2);

    await user.click(jumpButtons[0]);
    expect(onOpenSiteHealth).toHaveBeenCalledWith("crawl");

    await user.click(jumpButtons[1]);
    // A Search Console action opens the Indexing sub tab, where its row is.
    expect(onOpenSiteHealth).toHaveBeenCalledWith("indexing");
  });
});
