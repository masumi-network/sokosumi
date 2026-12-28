import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import messages from "../../../../../messages/en.json";
import { SeoCompetitors } from "./seo-competitors";
import { SeoCompetitorsTab } from "./seo-competitors-tab";
import { SeoProductCompetitors } from "./seo-product-competitors";
import { SeoShareOfVoice } from "./seo-share-of-voice";
import { seoTestStrategy, seoTestWorkspace } from "./seo-test-fixture";
import { useSeoWorkspace } from "./use-seo-workspace";

// The Table export opens its Table from a toast.
vi.mock("next/navigation", async (actual) => ({
  ...(await actual<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: { session: { activeOrganizationId: "org" }, user: { id: "owner" } },
  }),
}));
vi.mock("@/lib/actions/competitors/action", () => ({
  addCompetitor: vi.fn(),
}));

const clients: QueryClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});

function CompetitorWorkspace({
  workspace,
}: {
  workspace: ProjectSeoWorkspace;
}) {
  return <SeoCompetitors model={useSeoWorkspace(workspace)} />;
}

function renderWorkspace(workspace: ProjectSeoWorkspace) {
  // The workspace reads the Audit on mount; never let it reach a real server.
  if (!vi.isMockFunction(globalThis.fetch))
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(workspace)),
    );
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
      mutations: { gcTime: Number.POSITIVE_INFINITY },
    },
  });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <NuqsTestingAdapter hasMemory>
          <CompetitorWorkspace workspace={workspace} />
        </NuqsTestingAdapter>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

describe("SEO competitor baselines", () => {
  it("hides a column no row measured and names it, but keeps a measured column", () => {
    const workspace = seoTestWorkspace();
    workspace.competitors = [
      {
        id: "saved-competitor",
        url: "https://competitor.example/",
        role: "competitor",
        confirmed: true,
        source: "saved",
        rank: null,
        backlinks: 12,
        referringDomains: null,
        observedAt: null,
        observationId: null,
        version: 1,
        canConfirm: true,
        exclusionReason: null,
      },
    ];
    renderWorkspace(workspace);
    const headers = screen
      .getAllByRole("columnheader")
      .map((header) => header.textContent);
    expect(headers).toContain("Backlinks");
    expect(headers).not.toContain("Best position");
    expect(headers).not.toContain("Linking sites");
    expect(screen.getByRole("cell", { name: "12" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "Not measured for these rows yet: Best position and Linking sites.",
      ),
    ).toBeInTheDocument();
  });

  it.each([false, true])(
    "labels the audited page truthfully and keeps its backlink baseline without competitor controls (confirmed=%s)",
    async (confirmed) => {
      const user = userEvent.setup();
      const workspace = seoTestWorkspace();
      const page = {
        id: "page-baseline",
        url: workspace.pages[0].url,
        role: "page" as const,
        confirmed,
        source: "backlinks",
        rank: null,
        backlinks: 10,
        referringDomains: 4,
        observedAt: new Date("2026-11-01T12:00:00Z"),
        observationId: null,
        version: confirmed ? 2 : 0,
        canConfirm: false,
        exclusionReason: null,
      };
      workspace.competitors = [
        page,
        {
          ...page,
          id: "search-competitor",
          url: "https://competitor.example/",
          role: "competitor",
          confirmed: false,
          source: "search",
          rank: 3,
          backlinks: 20,
          referringDomains: 8,
          version: 0,
          canConfirm: true,
        },
        // Added by the reader, then no longer tracked: no check found it.
        {
          ...page,
          id: "stopped",
          url: "https://stopped.example/",
          role: "competitor",
          confirmed: false,
          source: "saved",
          backlinks: null,
          referringDomains: null,
          version: 2,
          canConfirm: true,
        },
      ];
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json(workspace)),
      );
      renderWorkspace(workspace);
      // The audited page is no competitor: it sits above the table, with its numbers and no controls.
      const ownLink = screen.getByRole("link", { name: page.url });
      expect(ownLink.closest("tr")).toBeNull();
      const own = ownLink.closest("dl");
      expect(own).not.toBeNull();
      expect(within(own!).getByText("Your page")).toBeVisible();
      expect(within(own!).getByText("4 linking sites")).toBeVisible();
      expect(within(own!).queryByRole("button")).toBeNull();
      expect(screen.getAllByText("From the search results")).toHaveLength(1);
      // One menu per competitor row holds its actions.
      await user.click(
        screen.getByRole("button", {
          name: "Actions for https://competitor.example/",
        }),
      );
      expect(
        screen.getByRole("menuitem", { name: "Confirm competitor" }),
      ).toBeVisible();
    },
  );

  it("leads to the strategy actions only where the audit has some and the list has a site", () => {
    const workspace = seoTestWorkspace();
    workspace.competitors = [
      {
        id: "saved-competitor",
        url: "https://competitor.example/",
        role: "competitor",
        confirmed: true,
        source: "saved",
        rank: null,
        backlinks: 12,
        referringDomains: null,
        observedAt: null,
        observationId: null,
        version: 1,
        canConfirm: true,
        exclusionReason: null,
      },
    ];
    const step = () => screen.queryByRole("button", { name: /^Next step/ });
    renderWorkspace(workspace);
    expect(step()).toBeNull();
    cleanup();
    workspace.strategy = seoTestStrategy();
    renderWorkspace(workspace);
    expect(
      screen.getByRole("button", {
        name: "Next step: 2 places to show the product",
      }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", {
        name: "Next step: 1 action from the keyword strategy",
      }),
    ).toBeVisible();
    cleanup();
    // Without a site the list is its empty state: a step over it would lead away from nothing.
    workspace.competitors = [];
    renderWorkspace(workspace);
    expect(step()).toBeNull();
  });

  it("shows only the measured numbers of the reader's page, and no line for backlinks no check reads", () => {
    const workspace = seoTestWorkspace();
    const page = {
      id: "page-baseline",
      url: workspace.pages[0].url,
      role: "page" as const,
      confirmed: false,
      source: "backlinks",
      rank: null,
      backlinks: null,
      referringDomains: 4,
      observedAt: new Date("2026-11-01T12:00:00Z"),
      observationId: null,
      version: 0,
      canConfirm: false,
      exclusionReason: null,
    };
    workspace.competitors = [
      page,
      {
        ...page,
        id: "search-competitor",
        url: "https://competitor.example/",
        role: "competitor",
        source: "search",
        rank: 3,
        referringDomains: 8,
        canConfirm: true,
      },
    ];
    renderWorkspace(workspace);
    const own = screen
      .getByRole("link", { name: page.url })
      .closest("dd") as HTMLElement;
    expect(within(own).getByText("4 linking sites")).toBeVisible();
    expect(own).not.toHaveTextContent("Backlinks");
    // Position and linking sites are measured; a competitor row never has a backlink count.
    expect(screen.queryByText(/^Not measured for these rows yet/)).toBeNull();
  });

  it("says that paid data is off where only the backlink column is missing", () => {
    const workspace = seoTestWorkspace();
    workspace.availableActions = {
      ...workspace.availableActions,
      canUsePaidSearchData: false,
    };
    workspace.competitors = [
      {
        id: "search-competitor",
        url: "https://competitor.example/",
        role: "competitor",
        confirmed: false,
        source: "search",
        rank: 3,
        backlinks: null,
        referringDomains: 8,
        observedAt: new Date("2026-11-01T12:00:00Z"),
        observationId: null,
        version: 0,
        canConfirm: true,
        exclusionReason: null,
      },
    ];
    renderWorkspace(workspace);
    expect(
      screen.getByText(
        "Rankings and backlinks require search data that costs credits, which is off in this workspace.",
      ),
    ).toBeVisible();
  });

  it("shows the first ten pages of a long list and the rest on request", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    workspace.competitors = Array.from({ length: 20 }, (_, index) => ({
      id: `competitor-${index}`,
      url: `https://rival-${index}.example/`,
      role: "competitor" as const,
      // Core lists a competitor the reader just added last.
      confirmed: index === 19,
      source: "search",
      // Only a row past the first ten has backlinks: its column still shows.
      rank: index + 1,
      backlinks: index === 19 ? 40 : null,
      referringDomains: null,
      observedAt: null,
      observationId: null,
      version: 0,
      canConfirm: true,
      exclusionReason: null,
    }));
    renderWorkspace(workspace);
    // The chosen competitor leads, so it never hides behind "Show more".
    expect(screen.getByText("rival-19.example")).toBeVisible();
    expect(screen.getByText("rival-8.example")).toBeVisible();
    expect(screen.queryByText("rival-9.example")).toBeNull();
    expect(
      screen.getByRole("columnheader", { name: "Backlinks" }),
    ).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "Show 10 more competitors" }),
    );
    expect(screen.getByText("rival-10.example")).toBeVisible();
    expect(screen.getByRole("button", { name: "Show less" })).toHaveFocus();
    // A search with no match does not say that there are no competitors.
    await user.type(
      screen.getByRole("searchbox", { name: "Filter sites" }),
      "zzz",
    );
    // No site matches now: the box stays, with the text in it.
    expect(screen.getByRole("searchbox", { name: "Filter sites" })).toHaveValue(
      "zzz",
    );
    expect(screen.getByText("No competitor matches this search")).toBeVisible();
    expect(screen.queryByText("No competitors yet")).toBeNull();
  });

  it("keeps the date of the check over the list while a search matches no site", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    workspace.competitors = Array.from({ length: 20 }, (_, index) => ({
      id: `competitor-${index}`,
      url: `https://rival-${index}.example/`,
      role: "competitor" as const,
      confirmed: false,
      source: "search",
      rank: index + 1,
      backlinks: null,
      referringDomains: null,
      observedAt: new Date("2026-11-11T01:26:00Z"),
      observationId: "check",
      version: 0,
      canConfirm: true,
      exclusionReason: null,
    }));
    renderWorkspace(workspace);
    expect(screen.getByText(/^Last position check$/)).toBeVisible();
    // The line stands over the search field: if it left with the rows, the field would move under the reader's text.
    await user.type(
      screen.getByRole("searchbox", { name: "Filter sites" }),
      "zzz",
    );
    expect(screen.getByText("No competitor matches this search")).toBeVisible();
    expect(screen.getByText(/^Last position check$/)).toBeVisible();
  });

  it("leaves the actions cell empty when a row has no button", () => {
    const workspace = seoTestWorkspace();
    workspace.availableActions.canEdit = false;
    workspace.auditId = null;
    workspace.competitors = [
      {
        id: "read-only-competitor",
        url: "https://competitor.example/",
        role: "competitor",
        confirmed: true,
        source: "saved",
        rank: null,
        backlinks: null,
        referringDomains: null,
        observedAt: null,
        observationId: null,
        version: 1,
        canConfirm: true,
        exclusionReason: null,
      },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(workspace)),
    );
    renderWorkspace(workspace);
    const row = screen
      .getByRole("link", { name: "competitor.example" })
      .closest("tr");
    // An empty cell is hidden on a phone; a wrapper would add a blank row.
    expect(row?.lastElementChild).toBeEmptyDOMElement();
  });

  it("shows no badge on a confirmed competitor", () => {
    const workspace = seoTestWorkspace();
    workspace.competitors = [
      {
        id: "saved-competitor",
        url: "https://competitor.example/guides/keep-it.plugged",
        role: "competitor",
        confirmed: true,
        source: "saved",
        rank: null,
        backlinks: null,
        referringDomains: null,
        observedAt: null,
        observationId: null,
        version: 1,
        canConfirm: true,
        exclusionReason: null,
      },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(workspace)),
    );
    renderWorkspace(workspace);
    // Confirmed is the default row; a badge would repeat on every row.
    expect(screen.getByText("competitor.example")).toBeVisible();
    expect(screen.queryByText("Confirmed competitor")).toBeNull();
    expect(screen.queryByText("From the search results")).toBeNull();
    // The site is the row's first line, so the page under it shows as its path; the link's name stays the whole address.
    const link = screen.getByRole("link", {
      name: "https://competitor.example/guides/keep-it.plugged",
    });
    expect(link).toHaveTextContent(/^\/guides\/keep-it\.plugged$/);
    // The path may wrap after "." or "/".
    expect(link.innerHTML).toContain("guides/<wbr>");
    expect(link.innerHTML).toContain("keep-it.<wbr>plugged");
  });

  it("exports one row per rival site, without the video sites and forums", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    const found = (url: string, rank: number) => ({
      id: url,
      url,
      role: "competitor" as const,
      confirmed: false,
      source: "search",
      rank,
      backlinks: null,
      referringDomains: 12,
      observedAt: new Date("2026-11-11T01:26:00Z"),
      observationId: "check",
      version: 0,
      canConfirm: true,
      exclusionReason: null,
    });
    workspace.competitors = [
      found("https://rival.example/a", 2),
      found("https://www.youtube.com/watch?v=1", 1),
      found("https://rival.example/b", 5),
    ];
    const files: Blob[] = [];
    const createObjectURL = vi
      .spyOn(URL, "createObjectURL")
      .mockImplementation((file) => (files.push(file as Blob), "blob:x"));
    const revoke = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    try {
      renderWorkspace(workspace);
      await user.click(
        screen.getByRole("button", { name: "Export: Competitors" }),
      );
      await user.click(
        await screen.findByRole("menuitem", { name: "Download CSV" }),
      );
      const lines = (await files[0].text()).trim().split(/\r?\n/);
      expect(lines).toHaveLength(2);
      expect(lines[1]).toContain("rival.example");
      expect(lines[1]).toContain("https://rival.example/a");
    } finally {
      click.mockRestore();
      createObjectURL.mockRestore();
      revoke.mockRestore();
    }
  });

  it("shows one row per site, and video sites and forums apart", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    const found = (url: string, rank: number, referringDomains: number) => ({
      id: url,
      url,
      role: "competitor" as const,
      confirmed: false,
      source: "search",
      rank,
      backlinks: null,
      referringDomains,
      observedAt: new Date("2026-11-11T01:26:00Z"),
      observationId: "check",
      version: 0,
      canConfirm: true,
      exclusionReason: null,
    });
    workspace.competitors = [
      found("https://rival.example/a", 2, 48),
      found("https://www.youtube.com/watch?v=1", 1, 900),
      found("https://rival.example/b", 5, 37),
      found("https://other.example/", 3, 12),
    ];
    renderWorkspace(workspace);
    // Two sites, not four pages; both the site root and the exact ranking page are clickable.
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(
      within(rows[0]).getByRole("link", { name: "rival.example" }),
    ).toHaveAttribute("href", "https://rival.example");
    expect(within(rows[0]).getByRole("cell", { name: "2" })).toBeVisible();
    expect(
      within(rows[0]).getByRole("link", { name: "https://rival.example/a" }),
    ).toBeVisible();
    // The inline page-count button expands the site's remaining pages on demand.
    const pagesToggle = within(rows[0]).getByRole("button", {
      name: "2 pages",
    });
    expect(pagesToggle).toHaveAttribute("aria-expanded", "false");
    expect(
      within(rows[0]).queryByText("Position 5 · 37 linking sites"),
    ).toBeNull();
    await user.click(pagesToggle);
    expect(pagesToggle).toHaveAttribute("aria-expanded", "true");
    expect(
      within(rows[0]).getByText("Position 5 · 37 linking sites"),
    ).toBeVisible();
    // One check found every row: the line above says so once, and no row repeats it.
    expect(screen.getByText(/^Last position check$/)).toBeVisible();
    expect(screen.queryByRole("columnheader", { name: "Source" })).toBeNull();
    expect(
      screen.queryByRole("columnheader", { name: "Last checked" }),
    ).toBeNull();
    expect(screen.queryByText("From the search results")).toBeNull();
    // A video site holds a place in the results, but it is no rival: closed, under the list.
    const platform = screen.getByRole("link", {
      name: "https://www.youtube.com/watch?v=1",
    });
    expect(platform).not.toBeVisible();
    // A whole address may wrap after "." or "/", never inside "//".
    expect(platform.innerHTML).not.toContain("/<wbr>/");
    expect(platform.innerHTML).toContain("youtube.<wbr>com/");
    await user.click(screen.getByText("1 site that is not a competitor"));
    expect(platform).toBeVisible();
    expect(screen.getByText("Position 1 · 900 linking sites")).toBeVisible();
    // Every site is in view, so there is nothing to filter: 12 pages of 2 sites show no filter box.
    workspace.competitors = Array.from({ length: 12 }, (_, index) =>
      found(`https://rival-${index % 2}.example/${index}`, index + 1, 1),
    );
    cleanup();
    renderWorkspace(workspace);
    expect(screen.getAllByRole("row").slice(1)).toHaveLength(2);
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("labels the matching page without calling the whole site a weak competitor", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    const result = {
      id: "lead",
      url: "https://rival.example/a",
      role: "competitor" as const,
      confirmed: false,
      source: "search",
      rank: 2,
      backlinks: null,
      referringDomains: null,
      observedAt: null,
      observationId: "check",
      version: 0,
      canConfirm: true,
      exclusionReason: null,
    };
    workspace.competitors = [
      result,
      {
        ...result,
        id: "weak",
        url: "https://rival.example/b",
        rank: 5,
        relevance: "weak_match",
      },
      {
        ...result,
        id: "own",
        url: "https://example.test/other",
        rank: 4,
        relevance: "same_site",
      },
      {
        ...result,
        id: "chosen",
        url: "https://chosen.example/",
        confirmed: true,
        relevance: "weak_match",
      },
    ];
    renderWorkspace(workspace);
    expect(screen.getByText("Your own site")).toBeVisible();
    expect(screen.queryByText(/Weak topic match/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "2 pages" }));
    expect(screen.getByText("Position 5 · Weak topic match")).toBeVisible();
  });

  it("marks a found site only in a list that also holds a chosen one", () => {
    const workspace = seoTestWorkspace();
    const row = {
      id: "found",
      url: "https://found.example/",
      role: "competitor" as const,
      confirmed: false,
      source: "search",
      rank: 3,
      backlinks: null,
      referringDomains: null,
      observedAt: null,
      observationId: "check",
      version: 0,
      canConfirm: true,
      exclusionReason: null,
    };
    workspace.competitors = [
      row,
      { ...row, id: "chosen", url: "https://chosen.example/", confirmed: true },
    ];
    renderWorkspace(workspace);
    const rows = screen.getAllByRole("row").slice(1);
    // The chosen site leads and has no badge.
    expect(within(rows[0]).getByText("chosen.example")).toBeVisible();
    expect(within(rows[0]).queryByText("From the search results")).toBeNull();
    expect(within(rows[1]).getByText("From the search results")).toBeVisible();
    // The rows carry no date, so no line dates the check.
    expect(screen.queryByText(/^Last position check$/)).toBeNull();
  });

  it("dates the rows of several checks once, with the days of the oldest and the newest check", () => {
    const workspace = seoTestWorkspace();
    const row = {
      id: "older",
      url: "https://older.example/",
      role: "competitor" as const,
      confirmed: false,
      source: "search",
      rank: 3,
      backlinks: null,
      referringDomains: null,
      observedAt: new Date("2026-01-03T12:00:00Z"),
      observationId: "first-check",
      version: 0,
      canConfirm: true,
      exclusionReason: null,
    };
    workspace.competitors = [
      row,
      {
        ...row,
        id: "newer",
        url: "https://newer.example/",
        observedAt: new Date("2026-02-03T12:00:00Z"),
        observationId: "second-check",
      },
    ];
    const check = (
      id: string,
    ): ProjectSeoWorkspace["observations"][number] => ({
      id,
      kind: "audit_full",
      source: "seo_coworker",
      observedAt: row.observedAt,
      pageIds: [],
      scopeVersion: 2,
      sourceTaskId: `${id}-task`,
      countryCode: "US",
      languageCode: "en",
      devices: ["desktop"],
      rulebookVersion: "v1",
      artifactHash: "hash",
      issues: 0,
      coverage: { checked: 0, skipped: 0, failed: 0 },
    });
    workspace.observations = [check("first-check"), check("second-check")];
    renderWorkspace(workspace);
    // One date alone would give the older check's rows the newer date: the line names both days.
    // It opens the results of the newest check.
    expect(
      screen.getByRole("link", {
        name: /^Position checks Jan 3 to Feb 3, 2026 ?, View results$/,
      }),
    ).toHaveAttribute("href", "/tasks/second-check-task");
    expect(screen.queryByText(/^Last position check/)).toBeNull();
    // No date on each row: it stood on most rows of a list.
    expect(
      screen.queryByRole("columnheader", { name: "Last checked" }),
    ).toBeNull();
    expect(screen.queryByText(/Last checked/)).toBeNull();
    cleanup();
    // A further page of a site shows its position too, so its check is in the range.
    workspace.competitors.push({
      ...row,
      id: "further",
      url: "https://newer.example/guide",
      rank: 9,
      observedAt: new Date("2025-12-03T12:00:00Z"),
      observationId: "zero-check",
    });
    renderWorkspace(workspace);
    expect(
      // Days of two years keep both years.
      screen.getByText("Position checks Dec 3, 2025 to Feb 3, 2026"),
    ).toBeVisible();
    cleanup();
    // Two checks of one day are one day: the line stays the one date.
    workspace.competitors.pop();
    workspace.competitors[0].observedAt = new Date("2026-02-03T08:00:00Z");
    renderWorkspace(workspace);
    expect(screen.getByText(/^Last position check/)).toHaveTextContent(
      "Last position check Feb 3, 2026",
    );
    cleanup();
    // The runs row over the tabs names both days: the list has no date line. Keywords keeps the one link.
    workspace.competitors[0].observedAt = new Date("2026-01-03T12:00:00Z");
    const run = (observationId: string, observedAt: string) => ({
      observationId,
      kind: "audit_full" as const,
      observedAt: new Date(observedAt),
      issues: 0,
      seconds: 60,
    });
    workspace.runs = [
      run("second-check", "2026-02-03T12:00:00Z"),
      run("first-check", "2026-01-03T12:00:00Z"),
    ];
    renderWorkspace(workspace);
    // The list is there; only its date line is not.
    expect(screen.getAllByRole("row").length).toBeGreaterThan(1);
    expect(
      screen.queryByRole("link", { name: "View the position checks" }),
    ).toBeNull();
    expect(screen.queryByText(/^Position checks/)).toBeNull();
    cleanup();
    // Without results to open the words would be no link: the line keeps its dates.
    const tasked = workspace.observations;
    workspace.observations = tasked.map((item) => ({
      ...item,
      sourceTaskId: null,
    }));
    renderWorkspace(workspace);
    expect(
      screen.getByText("Position checks Jan 3 to Feb 3, 2026"),
    ).toBeVisible();
    cleanup();
    workspace.observations = tasked;
    // A newer check of the pages is in view: the positions are older than it, so the line keeps their days.
    workspace.runs = [
      run("page-check", "2026-02-10T12:00:00Z"),
      run("second-check", "2026-02-03T12:00:00Z"),
      run("first-check", "2026-01-03T12:00:00Z"),
    ];
    renderWorkspace(workspace);
    expect(
      screen.getByText("Position checks Jan 3 to Feb 3, 2026"),
    ).toBeVisible();
    cleanup();
    // A day the row does not show keeps the dates.
    workspace.runs = [
      run("second-check", "2026-02-03T12:00:00Z"),
      run("other-check", "2026-01-20T12:00:00Z"),
    ];
    renderWorkspace(workspace);
    expect(
      screen.getByText("Position checks Jan 3 to Feb 3, 2026"),
    ).toBeVisible();
  });

  it("keeps the results link of your page when another check found the competitors", () => {
    const workspace = seoTestWorkspace();
    const observedAt = new Date("2026-01-03T12:00:00Z");
    const observation = (
      id: string,
      sourceTaskId: string,
    ): ProjectSeoWorkspace["observations"][number] => ({
      id,
      kind: "audit_full",
      source: "seo_coworker",
      observedAt,
      pageIds: [],
      scopeVersion: 2,
      sourceTaskId,
      countryCode: "US",
      languageCode: "en",
      devices: ["desktop"],
      rulebookVersion: "v1",
      artifactHash: "hash",
      issues: 0,
      coverage: { checked: 0, skipped: 0, failed: 0 },
    });
    workspace.observations = [
      observation("check", "check-task"),
      observation("links-read", "links-task"),
    ];
    const row = {
      id: "found",
      url: "https://found.example/",
      role: "competitor" as const,
      confirmed: false,
      source: "search",
      rank: 3,
      backlinks: null,
      referringDomains: null,
      observedAt,
      observationId: "check",
      version: 0,
      canConfirm: true,
      exclusionReason: null,
    };
    workspace.competitors = [
      row,
      {
        ...row,
        id: "own",
        url: workspace.pages[0].url,
        role: "page",
        source: "backlinks",
        rank: null,
        backlinks: 10,
        referringDomains: 4,
        observationId: "links-read",
        canConfirm: false,
      },
      // A competitor the reader added comes from no check: the found rows still have one check.
      {
        ...row,
        id: "added",
        url: "https://added.example/",
        source: "saved",
        rank: null,
        observedAt: null,
        observationId: null,
      },
    ];
    renderWorkspace(workspace);
    // The line under the table names the competitors' check; the page's numbers come from another read.
    const own = screen
      .getByRole("link", { name: workspace.pages[0].url })
      .closest("dl");
    if (!own) throw new Error("Own page list missing");
    expect(
      within(own).getByRole("link", { name: "View results" }),
    ).toHaveAttribute("href", "/tasks/links-task");
    // The date of the competitors' check is the link to its results.
    expect(
      screen.getByRole("link", { name: /^Last position check / }),
    ).toHaveAttribute("href", "/tasks/check-task");
  });
});

function ProductCompetitorsHarness({
  workspace,
}: {
  workspace: ProjectSeoWorkspace;
}) {
  return <SeoProductCompetitors model={useSeoWorkspace(workspace)} />;
}

describe("SEO product competitors", () => {
  it("renders audit-detected and project-tracked product competitors with pricing, traffic, ranks, and actions", () => {
    const workspace = seoTestWorkspace();
    workspace.auditId = "audit-123";
    workspace.projectId = "project-123";
    workspace.productCompetitors = [
      {
        id: "prod-1",
        name: "AlDente",
        host: "apphousekitchen.com",
        websiteUrl: "https://apphousekitchen.com/",
        pricingUrl: "https://apphousekitchen.com/pricing",
        source: "both",
        priceModel: "freemium",
        priceQuote: "Free & Pro",
        estimatedMonthlyVisits: 10710,
        keywordCount: 68,
        trackedCompetitorId: "prod-1",
        auditStatus: "product",
      },
      {
        id: "audit:coconut-flavour.com",
        name: "CoconutBattery",
        host: "coconut-flavour.com",
        websiteUrl: "https://coconut-flavour.com/",
        pricingUrl: null,
        source: "audit",
        priceModel: "one-time",
        priceQuote: null,
        estimatedMonthlyVisits: 4072,
        keywordCount: 179,
        trackedCompetitorId: null,
        auditStatus: "product",
      },
    ];
    workspace.competitors = [
      {
        id: "seo-1",
        url: "https://apphousekitchen.com/aldente/",
        role: "competitor",
        confirmed: true,
        source: "saved",
        rank: 4,
        backlinks: null,
        referringDomains: 12,
        observedAt: null,
        observationId: null,
        version: 1,
        canConfirm: true,
        exclusionReason: null,
      },
    ];
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    clients.push(client);
    render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider
          locale="en"
          timeZone="UTC"
          formats={createFormats()}
          messages={messages}
        >
          <NuqsTestingAdapter hasMemory>
            <ProductCompetitorsHarness workspace={workspace} />
          </NuqsTestingAdapter>
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    expect(
      screen.getByRole("link", { name: /Add competitors/ }),
    ).toHaveAttribute("href", "/competitors?projectId=project-123");
    const list = screen.getByTestId("seo-product-competitors-list");
    expect(within(list).getByText("AlDente")).toBeVisible();
    expect(within(list).getByText("Freemium")).toBeVisible();
    expect(within(list).getByText("In competitors")).toBeVisible();
    expect(within(list).getByText("Best position 4")).toBeVisible();
    expect(within(list).getByText("Tracked in SEO")).toBeVisible();
    expect(within(list).getByRole("link", { name: "Pricing" })).toHaveAttribute(
      "href",
      "https://apphousekitchen.com/pricing",
    );
    expect(within(list).getByText("CoconutBattery")).toBeVisible();
    expect(within(list).getByText("One-time")).toBeVisible();
    expect(
      within(list).getByRole("button", { name: "Save to competitors" }),
    ).toBeEnabled();
    expect(
      within(list).getByRole("button", { name: "Track in SEO" }),
    ).toBeEnabled();
    // Each rival row carries its share of the compared organic visits; there is no separate chart.
    expect(screen.queryByTestId("seo-product-market-comparison")).toBeNull();
    expect(within(list).getByText("72.5% of visits")).toBeVisible();
    expect(within(list).getByText("27.5% of visits")).toBeVisible();
    expect(
      screen.getByRole("button", { name: /Compare with agent/ }),
    ).toBeEnabled();
  });

  it("hides Compare with agent without an auditId and shows pricing-only note without empty market-share chart", () => {
    const workspace = seoTestWorkspace();
    workspace.auditId = null;
    workspace.projectId = "project-123";
    workspace.productCompetitors = [
      {
        id: "prod-1",
        name: "AlDente",
        host: "apphousekitchen.com",
        websiteUrl: "https://apphousekitchen.com/",
        pricingUrl: null,
        source: "project",
        priceModel: "freemium",
        priceQuote: null,
        estimatedMonthlyVisits: null,
        keywordCount: null,
        trackedCompetitorId: "prod-1",
        auditStatus: "unchecked",
      },
    ];
    workspace.strategy = {
      ...seoTestStrategy(),
      business: {
        site: { model: "one-time", quote: "$14" },
        competitors: [],
        conflict: null,
      },
    };
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    clients.push(client);
    render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider
          locale="en"
          timeZone="UTC"
          formats={createFormats()}
          messages={messages}
        >
          <NuqsTestingAdapter hasMemory>
            <ProductCompetitorsHarness workspace={workspace} />
          </NuqsTestingAdapter>
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    expect(
      screen.queryByRole("button", { name: /Compare with agent/ }),
    ).toBeNull();
    expect(screen.queryByTestId("seo-product-market-comparison")).toBeNull();
    expect(screen.getByTestId("seo-product-site-pricing")).toHaveTextContent(
      "Your pricing: One-time",
    );
  });

  it("badges verified product competitors in SeoShareOfVoice", () => {
    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoShareOfVoice
          shareOfVoice={{
            ctrSource: "awr-2026-07",
            weeks: [
              {
                weekStart: "2026-12-01",
                reads: 5,
                site: 0.2,
                competitors: [
                  { domain: "www.getjuicy.app", share: 0.35 },
                  { domain: "generic-blog.example", share: 0.15 },
                ],
                others: 0.3,
                unattributed: 0,
              },
            ],
          }}
          productHosts={new Set(["getjuicy.app"])}
        />
      </NextIntlClientProvider>,
    );
    const items = screen.getAllByRole("listitem");
    const juicyItem = items.find((el) =>
      el.textContent?.includes("www.getjuicy.app"),
    );
    const blogItem = items.find((el) =>
      el.textContent?.includes("generic-blog.example"),
    );
    expect(juicyItem).toBeDefined();
    expect(blogItem).toBeDefined();
    expect(within(juicyItem!).getByText("Product")).toBeVisible();
    expect(within(blogItem!).queryByText("Product")).toBeNull();
  });

  it("shows a compact empty nudge linking to Competitors when no product competitors are tracked", () => {
    const workspace = seoTestWorkspace();
    workspace.projectId = "project-123";
    workspace.productCompetitors = [];
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    clients.push(client);
    render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider
          locale="en"
          timeZone="UTC"
          formats={createFormats()}
          messages={messages}
        >
          <NuqsTestingAdapter hasMemory>
            <ProductCompetitorsHarness workspace={workspace} />
          </NuqsTestingAdapter>
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    const empty = screen.getByTestId("seo-product-competitors-empty");
    expect(
      within(empty).getByRole("link", { name: /Open competitors/ }),
    ).toHaveAttribute("href", "/competitors?projectId=project-123");
  });

  it("renders ranked keyword chips on Search competitors and lets clicking a keyword filter and update rank", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    workspace.competitors = [
      {
        id: "comp-alpha",
        url: "https://alpha.example/guide",
        role: "competitor",
        confirmed: false,
        source: "search",
        rank: 1,
        backlinks: null,
        referringDomains: 0,
        observedAt: new Date("2026-12-06T12:00:00Z"),
        observationId: "check",
        version: 0,
        canConfirm: true,
        exclusionReason: null,
        keywords: [
          { keyword: "macbook battery health", position: 1 },
          { keyword: "battery charge limit", position: 8 },
        ],
        scopePageUrls: ["https://site.example/"],
      },
      {
        id: "comp-beta",
        url: "https://beta.example/charge-limit",
        role: "competitor",
        confirmed: false,
        source: "search",
        rank: 2,
        backlinks: null,
        referringDomains: 5,
        observedAt: new Date("2026-12-06T12:00:00Z"),
        observationId: "check",
        version: 0,
        canConfirm: true,
        exclusionReason: null,
        keywords: [{ keyword: "battery charge limit", position: 2 }],
        scopePageUrls: ["https://site.example/features/charge-limit"],
      },
    ];
    renderWorkspace(workspace);
    expect(screen.getByTestId("seo-search-competitors-filters")).toBeVisible();
    // Click the keyword chip on alpha.example -> filters to "battery charge limit" and reorders beta (#2) above alpha (#8).
    const chip = screen.getByRole("button", {
      name: /battery charge limit #8/i,
    });
    await user.click(chip);
    const filteredRows = screen.getAllByRole("row").slice(1);
    expect(filteredRows).toHaveLength(2);
    expect(
      within(filteredRows[0]).getByRole("link", { name: "beta.example" }),
    ).toBeVisible();
    expect(
      within(filteredRows[0]).getByRole("cell", { name: "2" }),
    ).toBeVisible();
    expect(
      within(filteredRows[1]).getByRole("link", { name: "alpha.example" }),
    ).toBeVisible();
    expect(
      within(filteredRows[1]).getByRole("cell", { name: "8" }),
    ).toBeVisible();
    expect(screen.getByText("Showing 2 of 2")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.queryByText("Showing 2 of 2")).toBeNull();
  });

  it("moves Tracking status into the Filters popover, sorts via desktop column headers, and shows tooltips on SERP rows", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    workspace.competitors = [
      {
        id: "comp-confirmed",
        url: "https://confirmed.example/guide",
        role: "competitor",
        confirmed: true,
        source: "saved",
        rank: 5,
        backlinks: null,
        referringDomains: 2,
        observedAt: new Date("2026-12-06T12:00:00Z"),
        observationId: "check",
        version: 1,
        canConfirm: true,
        exclusionReason: null,
        keywords: [{ keyword: "battery monitor", position: 5 }],
        scopePageUrls: ["https://site.example/"],
      },
      {
        id: "comp-found",
        url: "https://found.example/a",
        role: "competitor",
        confirmed: false,
        source: "search",
        rank: 2,
        backlinks: null,
        referringDomains: 40,
        observedAt: new Date("2026-12-06T12:00:00Z"),
        observationId: "check",
        version: 0,
        canConfirm: true,
        exclusionReason: null,
        keywords: [{ keyword: "battery monitor", position: 2 }],
        scopePageUrls: ["https://site.example/"],
      },
      {
        id: "comp-found-2",
        url: "https://found.example/b",
        role: "competitor",
        confirmed: false,
        source: "search",
        rank: 9,
        backlinks: null,
        referringDomains: 10,
        observedAt: new Date("2026-12-06T12:00:00Z"),
        observationId: "check",
        version: 0,
        canConfirm: true,
        exclusionReason: null,
        keywords: [{ keyword: "battery monitor", position: 9 }],
        scopePageUrls: ["https://site.example/"],
      },
    ];
    renderWorkspace(workspace);
    // No nested segmented fieldset for All sites / Confirmed inside Search competitors.
    expect(
      screen.queryByRole("group", { name: "Filter competitor sites" }),
    ).toBeNull();
    // Desktop table headers sort by Best position (default) and Linking sites.
    const domainsHeader = screen.getByRole("columnheader", {
      name: "Linking sites",
    });
    const rankHeader = screen.getByRole("columnheader", {
      name: "Best position",
    });
    expect(rankHeader).toHaveAttribute("aria-sort", "ascending");
    await user.click(
      within(domainsHeader).getByRole("button", { name: "Linking sites" }),
    );
    expect(domainsHeader).toHaveAttribute("aria-sort", "descending");
    const sortedRows = screen.getAllByRole("row").slice(1);
    expect(
      within(sortedRows[0]).getByRole("link", { name: "found.example" }),
    ).toBeVisible();
    // Hover tooltip on inline keyword button explains the rank and click behavior.
    const kwButton = within(sortedRows[0]).getByRole("button", {
      name: /battery monitor #2/i,
    });
    await user.hover(kwButton);
    expect(
      await screen.findByRole("tooltip", {
        name: /Ranks #2 for "battery monitor"/,
      }),
    ).toBeInTheDocument();
    // Filters popover contains Tracking status and updates active badge count.
    const filtersButton = screen.getByRole("button", { name: /^Filters/ });
    await user.click(filtersButton);
    const scopeTrigger = await screen.findByRole("combobox", {
      name: "Tracking status",
    });
    await user.click(scopeTrigger);
    await user.click(
      await screen.findByRole("option", { name: /^Confirmed \(1\)$/ }),
    );
    expect(screen.getAllByRole("row").slice(1)).toHaveLength(1);
    expect(screen.getByText("Showing 1 of 2")).toBeVisible();
    expect(screen.getByRole("button", { name: /Filters\s*1/ })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getAllByRole("row").slice(1)).toHaveLength(2);
  });

  it("shows hover tooltips on product competitor badges, rank pill, and share of voice", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    workspace.productCompetitors = [
      {
        id: "prod-1",
        name: "AlDente",
        host: "apphousekitchen.com",
        websiteUrl: "https://apphousekitchen.com/",
        pricingUrl: null,
        source: "both",
        priceModel: "freemium",
        priceQuote: "Free & Pro",
        estimatedMonthlyVisits: 10710,
        keywordCount: 68,
        trackedCompetitorId: "prod-1",
        auditStatus: "product",
      },
    ];
    workspace.competitors = [
      {
        id: "seo-1",
        url: "https://apphousekitchen.com/aldente/",
        role: "competitor",
        confirmed: true,
        source: "saved",
        rank: 3,
        backlinks: null,
        referringDomains: 12,
        observedAt: null,
        observationId: null,
        version: 1,
        canConfirm: true,
        exclusionReason: null,
      },
    ];
    workspace.shareOfVoice = {
      ctrSource: "awr-2026-07",
      weeks: [
        {
          weekStart: "2026-11-24",
          reads: 5,
          site: 0.2,
          competitors: [{ domain: "apphousekitchen.com", share: 0.3 }],
          others: 0.5,
          unattributed: 0,
        },
        {
          weekStart: "2026-12-01",
          reads: 5,
          site: 0.2,
          competitors: [{ domain: "apphousekitchen.com", share: 0.35 }],
          others: 0.45,
          unattributed: 0,
        },
      ],
    };
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    clients.push(client);
    function CompetitorsHarness() {
      return <SeoCompetitorsTab model={useSeoWorkspace(workspace)} />;
    }
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(workspace)),
    );
    render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider
          locale="en"
          timeZone="UTC"
          formats={createFormats()}
          messages={messages}
        >
          <NuqsTestingAdapter hasMemory>
            <CompetitorsHarness />
          </NuqsTestingAdapter>
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    // Competitors tab opens on Product (Product competitors + Share of voice), while Ranking sites holds Search competitors.
    const list = screen.getByTestId("seo-product-competitors-list");
    expect(
      screen
        .getByRole("heading", { name: "Search competitors" })
        .closest("section")?.parentElement,
    ).toHaveClass("hidden");
    await user.hover(within(list).getByText("Best position 3"));
    expect(
      await screen.findByRole("tooltip", {
        name: "Best Google organic rank #3 across your tracked keywords.",
      }),
    ).toBeInTheDocument();
    await user.hover(within(list).getByText("Freemium"));
    expect(
      await screen.findByRole("tooltip", {
        name: "Detected pricing model: Freemium (Free & Pro).",
      }),
    ).toBeInTheDocument();
    const sovItem = screen
      .getAllByRole("listitem")
      .find(
        (el) =>
          !list.contains(el) && within(el).queryByText("Product") !== null,
      );
    if (!sovItem) throw new Error("Share of voice item missing");
    await user.hover(within(sovItem).getByText("Product"));
    expect(
      await screen.findByRole("tooltip", {
        name: "Verified direct product competitor.",
      }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Ranking sites/ }));
    expect(
      screen
        .getByRole("heading", { name: "Search competitors" })
        .closest("section")?.parentElement,
    ).not.toHaveClass("hidden");
    expect(screen.queryByTestId("seo-product-competitors-list")).toBeNull();
  });
});
