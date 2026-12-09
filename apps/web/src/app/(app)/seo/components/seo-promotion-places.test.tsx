import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import messages from "../../../../../messages/en.json";
import { SeoActions } from "./seo-actions";
import { SeoPromotionPlaces } from "./seo-promotion-places";
import { seoReviewDismissals } from "./seo-review-dismissals";
import { SeoSiteHealthTab } from "./seo-site-health-tab";
import {
  seoTestObservation,
  seoTestStrategy,
  seoTestWorkspace,
} from "./seo-test-fixture";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

afterEach(cleanup);

function makeStrategy(): NonNullable<ProjectSeoWorkspace["strategy"]> {
  return {
    ...seoTestStrategy(),
    observationId: "strategy-obs-1",
    actions: [
      {
        kind: "promote",
        title: "Post in r/macapps",
        why: "5 threads of r/macapps are in 4 of 10 SERP reads for keywords the site does not rank for.",
        expectedEffect: "Direct traffic and brand mentions.",
        effort: "low",
        limit: "Follow subreddit self-promotion rules.",
        draft: "Hi r/macapps, I built a battery health tracker for MacBook.",
        place: {
          name: "r/macapps",
          url: "https://www.reddit.com/r/macapps/",
          form: "post",
        },
        targets: [
          {
            url: "https://www.reddit.com/r/macapps/comments/123/",
            title: "Best battery apps for Mac?",
            type: "forum",
            serps: 3,
            state: "not mentioned",
          },
        ],
      },
      {
        kind: "get listed",
        title: "Submit to directories",
        why: "Found across 10 SERP reads for the start page.",
        expectedEffect: "Referral traffic and links.",
        effort: "medium",
        limit: null,
        targets: [
          {
            url: "https://macapps.directory/submit",
            title: "Mac Apps Directory",
            type: "directory",
            serps: 2,
            state: "not mentioned",
          },
          {
            url: "https://lists.example/best-mac-apps",
            title: "Best Mac Apps 2026",
            type: "listicle",
            serps: 3,
            state: "not mentioned",
          },
        ],
      },
      {
        kind: "new page",
        title: "Write a comparison guide",
        why: "Buyers compare tools.",
        expectedEffect: "High-intent traffic.",
        effort: "high",
        limit: null,
        targets: [],
      },
    ],
    placesNotes: [
      "forums.macrumors.com bans promotion in its terms, so it was skipped.",
    ],
  };
}

function makeModel(
  workspace: ProjectSeoWorkspace,
  overrides: Partial<SeoWorkspaceModel> = {},
): SeoWorkspaceModel {
  return {
    data: workspace,
    reviewDismissals: seoReviewDismissals(workspace),
    filters: {
      tab: "actions",
      pageId: null,
      scopeId: null,
      from: null,
      to: null,
      channel: null,
      searchType: null,
      focus: null,
      actions: null,
      rankings: null,
      keywords: null,
      competitors: null,
      keywordStatus: null,
    },
    setFilters: vi.fn(),
    setDialog: vi.fn(),
    openChat: vi.fn(),
    pending: false,
    shownStrategy: false,
    setShownStrategy: vi.fn(),
    shownAction: null,
    setShownAction: vi.fn(),
    highlightedAction: null,
    setHighlightedAction: vi.fn(),
    setReviewDismissed: vi.fn().mockResolvedValue(true),
    setActionDismissed: vi.fn().mockResolvedValue(true),
    brief: { data: null, save: vi.fn(), reload: vi.fn() },
    pickedPlanId: null,
    setPickedPlanId: vi.fn(),
    ...overrides,
  } as unknown as SeoWorkspaceModel;
}

function renderWithIntl(ui: React.ReactNode) {
  return render(
    <NextIntlClientProvider
      locale="en"
      formats={createFormats()}
      messages={messages}
      now={new Date("2026-11-10T12:00:00Z")}
      timeZone="UTC"
    >
      {ui}
    </NextIntlClientProvider>,
    // The Advanced tab keeps its sub tab in the URL; the adapter outlives each rerender.
    {
      wrapper: ({ children }) => (
        <NuqsTestingAdapter hasMemory>{children}</NuqsTestingAdapter>
      ),
    },
  );
}

describe("SeoPromotionPlaces", () => {
  it("merges a community post form on a site with that site's listing pages, and keeps two subreddits apart", () => {
    const workspace = seoTestWorkspace();
    const strategy = makeStrategy();
    const [community, listing] = strategy.actions;
    workspace.strategy = {
      ...strategy,
      actions: [
        community,
        {
          ...community,
          title: "Post in r/apple",
          place: {
            name: "r/apple",
            url: "https://www.reddit.com/r/apple/",
            form: "post",
          },
        },
        {
          ...community,
          title: "Post in SaaSHub",
          place: {
            name: "SaaSHub",
            // A post form deep in the site, not its root: the host still makes it the same site.
            url: "https://www.saashub.com/services/submit",
            form: "post",
          },
        },
        {
          ...listing,
          targets: [
            {
              url: "https://saashub.com/best-battery-apps",
              title: "Best battery apps",
              type: "directory",
              serps: 2,
              state: "not mentioned",
            },
          ],
        },
      ],
    };

    renderWithIntl(<SeoPromotionPlaces model={makeModel(workspace)} />);

    const list = screen.getByRole("list", { name: "Where to promote" });
    // SaaSHub and saashub.com are one site: one fold with its two places.
    const saashub = within(list).getByText("SaaSHub").closest("details");
    expect(saashub).not.toBeNull();
    expect(within(saashub as HTMLElement).getByText("2 pages")).toBeVisible();
    // Two subreddits share reddit.com but are two places: two rows, no fold.
    expect(
      within(list)
        .getByRole("button", { name: "Post in r/macapps" })
        .closest("details"),
    ).toBeNull();
    expect(
      within(list)
        .getByRole("button", { name: "Post in r/apple" })
        .closest("details"),
    ).toBeNull();
  });

  it("filters between communities and directories, opens draft dialog, and supports dismissing", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    workspace.strategy = makeStrategy();
    const model = makeModel(workspace);

    renderWithIntl(<SeoPromotionPlaces model={model} />);

    // Both categories exist -> filter bar renders with accurate counts.
    const filter = screen.getByRole("group", {
      name: "Filter promotion places",
    });
    expect(
      within(filter).getByRole("button", { name: "All 3" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      within(filter).getByRole("button", { name: "Communities & forums 1" }),
    ).toBeVisible();
    expect(
      within(filter).getByRole("button", { name: "Directories & lists 2" }),
    ).toBeVisible();

    // Draft ready badge and SERP visibility show on the community row.
    expect(screen.getByText("Draft ready")).toBeVisible();
    expect(screen.getByText("Seen in 4 of 10 searches")).toBeVisible();
    expect(screen.getByText("Mac Apps Directory")).toBeVisible();

    // Filter to Communities & forums.
    await user.click(
      within(filter).getByRole("button", { name: "Communities & forums 1" }),
    );
    expect(screen.getByText("Post in r/macapps")).toBeVisible();
    expect(screen.queryByText("Mac Apps Directory")).toBeNull();

    // Filter to Directories & lists.
    await user.click(
      within(filter).getByRole("button", { name: "Directories & lists 2" }),
    );
    expect(screen.queryByText("Post in r/macapps")).toBeNull();
    expect(screen.getByText("Mac Apps Directory")).toBeVisible();
    expect(screen.getByText("Best Mac Apps 2026")).toBeVisible();

    // Back to All, click row to open detail dialog with full draft and Dismiss button.
    await user.click(within(filter).getByRole("button", { name: "All 3" }));
    await user.click(screen.getByRole("button", { name: "Post in r/macapps" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByTestId("seo-strategy-draft")).toHaveTextContent(
      "Hi r/macapps, I built a battery health tracker for MacBook.",
    );
    await user.click(within(dialog).getByRole("button", { name: "Dismiss" }));
    expect(model.setReviewDismissed).toHaveBeenCalledWith(
      {
        kind: "strategy_action",
        observationId: "strategy-obs-1",
        targetId: "0",
      },
      true,
    );
    await user.keyboard("{Escape}");

    // Skipped places fold renders collapsed and expands to reveal data-testid="seo-strategy-place-notes".
    const skippedSummary = screen.getByText("Skipped places (1)", {
      selector: "summary",
    });
    expect(skippedSummary.closest("details")).not.toHaveAttribute("open");
    await user.click(skippedSummary);
    const notesList = screen.getByTestId("seo-strategy-place-notes");
    expect(within(notesList).getAllByRole("listitem")[0]).toHaveTextContent(
      "forums.macrumors.com bans promotion in its terms, so it was skipped.",
    );
  });

  it("hides category filter when only one category exists and restores dismissed places", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    const strategy = makeStrategy();
    strategy.actions = [strategy.actions[0]];
    workspace.strategy = strategy;
    workspace.reviewDismissals = [
      {
        kind: "strategy_action",
        observationId: "strategy-obs-1",
        targetId: "0",
      },
    ];
    const model = makeModel(workspace);

    renderWithIntl(<SeoPromotionPlaces model={model} />);

    expect(
      screen.queryByRole("group", { name: "Filter promotion places" }),
    ).toBeNull();
    await user.click(
      screen.getByText("Dismissed (1)", { selector: "summary" }),
    );
    expect(screen.getByText("Post in r/macapps")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Restore" }));
    expect(model.setReviewDismissed).toHaveBeenCalledWith(
      {
        kind: "strategy_action",
        observationId: "strategy-obs-1",
        targetId: "0",
      },
      false,
    );
  });

  it("shows empty state when there are no active promotion places and no skipped notes", () => {
    const workspace = seoTestWorkspace();
    workspace.strategy = null;
    const model = makeModel(workspace);

    renderWithIntl(<SeoPromotionPlaces model={model} />);

    expect(screen.getByText("No promotion places yet")).toBeVisible();
    expect(
      screen.getByText(
        "Run a full audit to find communities, forums and directories relevant to your site.",
      ),
    ).toBeVisible();
  });
});

describe("SeoActions 2-subtab navigation and top-level Advanced", () => {
  it("separates Fixes & actions and Promotion while Advanced lives in its own top-level tab without duplicating places or place notes", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    workspace.observations = [seoTestObservation(workspace)];
    workspace.strategy = makeStrategy();
    const setFilters = vi.fn();
    const model = makeModel(workspace, { setFilters });

    const { rerender } = renderWithIntl(
      <SeoActions model={model} openPage={vi.fn()} />,
    );

    const nav = screen.getByRole("group", { name: "Actions sections" });
    expect(
      within(nav).getByRole("button", { name: /Fixes & actions/ }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      within(nav).getByRole("button", { name: /Promotion/ }),
    ).toHaveTextContent("3");

    // Fixes & actions keeps non-place strategy actions ("Write a comparison guide") and omits Reddit/directories.
    expect(screen.getByText("Write a comparison guide")).toBeVisible();
    expect(screen.queryByText("Post in r/macapps")).toBeNull();

    // Clicking Promotion calls setFilters({ tab: "actions", actions: "promotion" }).
    await user.click(within(nav).getByRole("button", { name: /Promotion/ }));
    expect(setFilters).toHaveBeenCalledWith({
      tab: "actions",
      actions: "promotion",
    });

    // When shownStrategy="strategy" and promotion places exist, Actions routes directly to Promotion.
    rerender(
      <NextIntlClientProvider
        locale="en"
        formats={createFormats()}
        messages={messages}
        now={new Date("2026-11-10T12:00:00Z")}
        timeZone="UTC"
      >
        <SeoActions
          model={makeModel(workspace, { shownStrategy: "strategy" })}
          openPage={vi.fn()}
        />
      </NextIntlClientProvider>,
    );
    expect(
      screen.getByRole("heading", { name: "Where to promote" }),
    ).toBeVisible();
    expect(screen.getByText("Post in r/macapps")).toBeVisible();

    // Explicit URL sub-tab overrides stale shownStrategy and lands cleanly on Fixes & actions.
    rerender(
      <NextIntlClientProvider
        locale="en"
        formats={createFormats()}
        messages={messages}
        now={new Date("2026-11-10T12:00:00Z")}
        timeZone="UTC"
      >
        <SeoActions
          model={makeModel(workspace, {
            shownStrategy: "strategy",
            filters: {
              ...model.filters,
              actions: "fixes",
              category: "content",
            },
          })}
          openPage={vi.fn()}
        />
      </NextIntlClientProvider>,
    );
    expect(
      screen.queryByRole("heading", { name: "Where to promote" }),
    ).toBeNull();
    expect(
      within(screen.getByRole("group", { name: "Actions sections" })).getByRole(
        "button",
        { name: /Fixes & actions/ },
      ),
    ).toHaveAttribute("aria-pressed", "true");

    // On the top-level Advanced tab, the diagnostics show while placesNotes and contextless strategy stay out.
    rerender(
      <NextIntlClientProvider
        locale="en"
        formats={createFormats()}
        messages={messages}
        now={new Date("2026-11-10T12:00:00Z")}
        timeZone="UTC"
      >
        <SeoSiteHealthTab
          model={makeModel(workspace, {
            filters: { ...model.filters, tab: "health" },
          })}
          openPage={vi.fn()}
        />
      </NextIntlClientProvider>,
    );
    expect(screen.getByTestId("seo-advanced")).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: "Strategic planning" }),
    ).toBeNull();
    expect(screen.queryByTestId("seo-strategy-place-notes")).toBeNull();
  });

  it("hides the empty state when all promotion places are dismissed and only the dismissed fold remains", () => {
    const baseStrategy = makeStrategy();
    const communityAction = baseStrategy.actions[0];
    const workspace: ProjectSeoWorkspace = {
      ...seoTestWorkspace(),
      strategy: {
        ...baseStrategy,
        actions: [communityAction],
        placesNotes: [],
      },
      reviewDismissals: [
        {
          kind: "strategy_action",
          observationId: "strategy-obs-1",
          targetId: "0",
        },
      ],
    };

    renderWithIntl(<SeoPromotionPlaces model={makeModel(workspace)} />);

    expect(screen.queryByText("No promotion places yet")).toBeNull();
    expect(screen.getByText("Dismissed (1)")).toBeVisible();
  });

  it("switches to top-level Advanced and scrolls to it after mount from View in Advanced", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    const observation = {
      ...seoTestObservation(workspace),
      kind: "audit_full" as const,
    };
    observation.siteCrawl = {
      state: "crawled",
      fetched: 12,
      read: 10,
      stop: "complete",
      links: {
        broken: [],
        brokenTotal: 0,
        chains: [],
        chainsTotal: 0,
        notJudged: 0,
      },
      javascript: { unseen: 0, groups: [] },
      orphans: { state: "found", urls: [], total: 0, candidates: false },
      pageChecks: {
        pages: 10,
        checked: 10,
        missingTitle: { urls: [], total: 0 },
        missingH1: { urls: [], total: 0 },
        duplicateTitles: { groups: [], total: 0, notDetermined: 0 },
        noindexInSitemap: {
          urls: ["https://example.com/walkthrough"],
          total: 1,
          sitemapUrls: 10,
          checked: 10,
        },
        badCanonicals: { pages: [], total: 0, notDetermined: 0 },
      },
      gaps: [],
    };
    workspace.observations = [observation];
    const onOpenSiteHealth = vi.fn();
    const onJumpHandled = vi.fn();
    const model = makeModel(workspace);
    const scrollIntoView = vi.fn();
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    const rafSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => {
        callback(0);
        return 1;
      });
    try {
      const { rerender } = renderWithIntl(
        <SeoActions model={model} onOpenSiteHealth={onOpenSiteHealth} />,
      );

      await user.click(
        screen.getByRole("button", { name: /View in Advanced/ }),
      );
      expect(onOpenSiteHealth).toHaveBeenCalledWith("crawl");
      expect(scrollIntoView).not.toHaveBeenCalled();

      // Once SeoWorkspace switches to the top-level Advanced tab with jumpTarget="crawl", the anchor ref scrolls into view.
      rerender(
        <NextIntlClientProvider
          locale="en"
          formats={createFormats()}
          messages={messages}
          now={new Date("2026-11-10T12:00:00Z")}
          timeZone="UTC"
        >
          <SeoSiteHealthTab
            model={makeModel(workspace, {
              filters: { ...model.filters, tab: "health" },
            })}
            openPage={vi.fn()}
            jumpTarget="crawl"
            onJumpHandled={onJumpHandled}
          />
        </NextIntlClientProvider>,
      );

      expect(onJumpHandled).toHaveBeenCalledTimes(1);
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView).toHaveBeenCalledWith({
        behavior: "smooth",
        block: "start",
      });
    } finally {
      rafSpy.mockRestore();
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    }
  });
});
