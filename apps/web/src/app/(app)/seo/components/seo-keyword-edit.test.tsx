import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import enMessages from "../../../../../messages/en.json";
import { SeoActions } from "./seo-actions";
import { SeoCompetitorsTab } from "./seo-competitors-tab";
import { SeoEditDialog } from "./seo-edit-dialog";
import { SeoRankings } from "./seo-rankings";
import { SeoSearchQueries } from "./seo-search-queries";
import {
  seoTestKeyword,
  seoTestObservation,
  seoTestStrategy,
  seoTestWorkspace,
} from "./seo-test-fixture";
import { useSeoWorkspace } from "./use-seo-workspace";

type Messages = { [key: string]: string | Messages };
/** Keys this change adds; the catalog wins once it carries them. */
function withKeys(base: Messages, extra: Messages): Messages {
  const merged: Messages = { ...extra, ...base };
  for (const [key, value] of Object.entries(extra)) {
    const current = base[key];
    if (typeof value === "object" && typeof current === "object")
      merged[key] = withKeys(current, value);
  }
  return merged;
}
const messages = withKeys(enMessages as Messages, {
  App: {
    Seo: {
      keywords: {
        searchConsoleAverage:
          "{position} avg. · {count, plural, one {# impression} other {# impressions}}",
        searchConsoleNote: "Search Console average",
      },
    },
  },
});

const { mutate, viewer, tables } = vi.hoisted(() => ({
  tables: {
    create: vi.fn(async () => ({ id: "table-1" })),
    batch: vi.fn(async () => ({})),
  },
  mutate: vi.fn(),
  viewer: { userId: "owner" as string | null },
}));
vi.mock("@/lib/actions/seo/action", () => ({ mutateSeo: mutate }));
vi.mock("@/lib/services/data-table.client", () => ({
  dataTableService: tables,
}));
// The Table export opens its Table from a toast.
vi.mock("next/navigation", async (actual) => ({
  ...(await actual<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    // A null viewer is a session the client has not read yet.
    data: viewer.userId
      ? {
          session: { activeOrganizationId: "org" },
          user: { id: viewer.userId },
        }
      : null,
  }),
}));
const clients: QueryClient[] = [];
afterEach(() => {
  // Unmount before the client and the fetch stub go: a mounted query refetches on clear, through the real fetch.
  cleanup();
  viewer.userId = "owner";
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
function KeywordWorkspace({ workspace }: { workspace: ProjectSeoWorkspace }) {
  const model = useSeoWorkspace(workspace);
  return (
    <>
      <SeoSearchQueries model={model} />
      <SeoRankings model={model} />
      {model.dialog === "edit_keyword" || model.dialog === "keyword" ? (
        <SeoEditDialog model={model} />
      ) : null}
    </>
  );
}
function renderWorkspace(workspace: ProjectSeoWorkspace, searchParams = "") {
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
  const view = render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <NuqsTestingAdapter hasMemory searchParams={searchParams}>
          <KeywordWorkspace workspace={workspace} />
        </NuqsTestingAdapter>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

function savedKeywordWorkspace() {
  const workspace = seoTestWorkspace();
  const pricingPage = {
    ...workspace.pages[0],
    id: "a658c5bb-3084-4b26-81ee-b3208ee5ab61",
    label: "Pricing",
    url: "https://example.com/pricing",
  };
  workspace.pages.push(pricingPage);
  workspace.keywords.push({
    id: "saved-keyword",
    keyword: "Stablecoins",
    countryCode: "DE",
    languageCode: "de",
    pageUrl: pricingPage.url,
    targetPageId: workspace.pages[0].id,
    saved: true,
    priority: "medium",
    version: 3,
    source: "saved",
    volume: null,
    intent: null,
    difficulty: null,
    clicks: null,
    conversion: null,
    feature: null,
    device: null,
    position: null,
    positionStatus: "unavailable",
    checkedResults: null,
    observedAt: null,
    observationId: null,
  });
  return { workspace, pricingPage };
}

it("opens Keywords on Ideas with a handoff strip when seasonal research is the only result, and shows the brief in Actions", () => {
  const workspace = seoTestWorkspace();
  workspace.seasonalIdeas = [
    {
      keyword: "winter sail cover",
      audience: "boat owners",
      country: "DE",
      language: "de",
      url: workspace.pages[0].url,
      asOf: new Date("2026-11-01T00:00:00Z"),
      pageQuote: "Learn how to cover a sail for the winter.",
      action: "investigate_angle",
      limitations: ["demand_unverified"],
      event: null,
      comparison: null,
      windows: [
        {
          targetPeriod: "2027-12",
          historicalPeriod: "2026-12",
          historicalVolume: 80,
          baselineMedian: 15,
        },
      ],
    },
  ];
  const view = renderWorkspace(workspace);
  expect(screen.getByRole("button", { name: "Ideas" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(screen.getByTestId("seo-ideas-moves-strip")).toHaveTextContent(
    "1 content or seasonal move ready to brief",
  );
  expect(
    screen.queryByRole("heading", { name: "winter sail cover" }),
  ).toBeNull();
  view.unmount();
  // Full seasonal brief now lives inside Actions' Content & seasonal moves section.
  function ActionsHarness() {
    const model = useSeoWorkspace(workspace);
    return <SeoActions model={model} openPage={vi.fn()} />;
  }
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        now={new Date("2026-11-19T12:00:00Z")}
        formats={createFormats()}
        messages={messages}
      >
        <NuqsTestingAdapter
          hasMemory
          searchParams="?tab=actions&actions=content"
        >
          <ActionsHarness />
        </NuqsTestingAdapter>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  const movesSection = document.getElementById("seo-content-moves");
  expect(movesSection).not.toBeNull();
  expect(
    within(movesSection!).getByRole("heading", {
      name: "Content & seasonal moves",
    }),
  ).toBeVisible();
  expect(
    within(movesSection!).getByRole("heading", { name: "winter sail cover" }),
  ).toBeVisible();
});

it("opens a shared link to sorted ideas on Ideas, though checked keywords exist", () => {
  const { workspace } = savedKeywordWorkspace();
  workspace.keywords.push(
    seoTestKeyword({
      id: "idea",
      keyword: "stablecoin payments",
      saved: false,
      source: "opportunity",
      position: null,
      positionStatus: "unavailable",
    }),
  );
  renderWorkspace(
    workspace,
    "?tab=rankings&rankings=ideas&ideaSort=volume:desc",
  );
  expect(screen.getByRole("button", { name: "Ideas" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

it("stays on Ideas when tracking the first idea of an ideas-only audit", async () => {
  const user = userEvent.setup();
  const workspace = seoTestWorkspace();
  const idea = (keyword: string) =>
    seoTestKeyword({
      id: keyword,
      keyword,
      saved: false,
      source: "opportunity",
      position: null,
      positionStatus: "unavailable",
    });
  workspace.keywords = [idea("stablecoin payments"), idea("usdc wallet")];
  let current = workspace;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(current)),
  );
  mutate.mockImplementation(async () => {
    current = {
      ...workspace,
      keywords: workspace.keywords.map((row, index) =>
        index === 0 ? { ...row, saved: true, version: 1 } : row,
      ),
    };
    return { ok: true, value: null };
  });
  renderWorkspace(workspace);
  const ideas = screen.getByRole("button", { name: "Ideas" });
  expect(ideas).toHaveAttribute("aria-pressed", "true");
  await user.click(screen.getAllByRole("button", { name: "Track" })[0]);
  await waitFor(() => expect(mutate).toHaveBeenCalled());
  await waitFor(() =>
    expect(screen.getAllByRole("button", { name: "Track" })).toHaveLength(1),
  );
  expect(ideas).toHaveAttribute("aria-pressed", "true");
});

it("leads from a difficult keyword topic to the audit's article ideas, open under the Keywords list", async () => {
  const user = userEvent.setup();
  const workspace = seoTestWorkspace();
  const idea = (keyword: string, conversion: "low" | "medium") =>
    seoTestKeyword({
      id: keyword,
      keyword,
      saved: false,
      source: "opportunity",
      conversion,
      device: null,
      position: null,
      positionStatus: "unavailable",
      checkedResults: null,
      observedAt: null,
      observationId: null,
    });
  workspace.keywords = [idea("battery a", "low"), idea("battery b", "medium")];
  workspace.strategy = {
    ...seoTestStrategy(),
    articleIdeas: [
      {
        topic: "how long should a macbook battery last",
        feature: "Cycle count",
        keyword: null,
        demand: null,
        reach: "open",
        position: null,
        note: null,
        suggestions: null,
      },
    ],
  };
  // A browser does not focus a title in a hidden list (happy-dom does): note where the focus call found it.
  const hiddenAtFocus: boolean[] = [];
  const focus = HTMLElement.prototype.focus;
  const spy = vi
    .spyOn(HTMLElement.prototype, "focus")
    .mockImplementation(function (this: HTMLElement, options?: FocusOptions) {
      if (this.tagName === "SUMMARY")
        hiddenAtFocus.push(Boolean(this.closest(".hidden")));
      focus.call(this, options);
    });
  renderWorkspace(workspace);
  const lists = screen.getByRole("group", { name: "Keywords" });
  expect(within(lists).getByRole("button", { name: "Ideas" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await user.click(
    screen.getByRole("button", { name: "Show the article ideas" }),
  );
  expect(
    within(lists).getByRole("button", { name: "Tracked" }),
  ).toHaveAttribute("aria-pressed", "true");
  // The fold and the strategy fold around it open; the focus is on its title.
  const fold = screen.getByTestId("seo-article-ideas") as HTMLDetailsElement;
  expect(fold.open).toBe(true);
  expect(fold.parentElement?.closest("details")?.open).toBe(true);
  expect(fold.querySelector("summary")).toHaveFocus();
  expect(hiddenAtFocus).toEqual([false]);
  spy.mockRestore();
  expect(
    within(fold).getByText("how long should a macbook battery last"),
  ).toBeVisible();
});

describe("Saved keyword edits", () => {
  it("removes a saved keyword without replacing its target with the observed ranking page", async () => {
    const user = userEvent.setup();
    const { workspace } = savedKeywordWorkspace();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(workspace)),
    );
    mutate.mockResolvedValue({ ok: true, value: null });
    renderWorkspace(workspace);
    await user.click(
      screen.getByRole("button", { name: "Actions for Stablecoins" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Stop tracking" }));
    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        command: {
          kind: "save_keyword",
          body: expect.objectContaining({
            pageId: workspace.pages[0].id,
            saved: false,
            expectedVersion: 3,
          }),
        },
      }),
    );
  });

  it("gives a keyword tracked from its check one quiet menu, and a stopped keyword the way back", async () => {
    const user = userEvent.setup();
    const { workspace, pricingPage } = savedKeywordWorkspace();
    const [stored] = workspace.keywords.filter(
      (row) => row.id === "saved-keyword",
    );
    workspace.keywords.push(
      // Tracked from its check: no choice of the reader is stored (version 0).
      {
        ...stored,
        id: "from-check",
        keyword: "usdc",
        source: "focus",
        targetPageId: null,
        saved: true,
        version: 0,
      },
      // The reader stopped tracking it.
      {
        ...stored,
        id: "stopped",
        keyword: "dai",
        source: "focus",
        saved: false,
        version: 2,
      },
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(workspace)),
    );
    mutate.mockResolvedValue({ ok: true, value: null });
    renderWorkspace(workspace);
    // No button and no state label on a tracked row: the list asks for nothing.
    expect(screen.queryByRole("button", { name: "Stop tracking" })).toBeNull();
    // The stopped keyword has the way back as its one action, and no menu.
    expect(screen.getAllByRole("button", { name: "Track" })).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Actions for dai" }),
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: "Actions for usdc" }));
    // Edit stores the first choice of the reader: the priority, the target page.
    expect(screen.getByRole("menuitem", { name: "Edit" })).toBeVisible();
    await user.click(screen.getByRole("menuitem", { name: "Stop tracking" }));
    const { body } = mutate.mock.calls[0][0].command;
    // The first choice of the reader: the page the check read, and no version to expect.
    expect(body).toMatchObject({
      keyword: "usdc",
      pageId: pricingPage.id,
      saved: false,
    });
    expect(body).not.toHaveProperty("expectedVersion");
  });

  it("stores the first choice of a keyword tracked from its check with the page the check read", async () => {
    const user = userEvent.setup();
    const { workspace, pricingPage } = savedKeywordWorkspace();
    const [stored] = workspace.keywords.filter(
      (row) => row.id === "saved-keyword",
    );
    // No choice of the reader is stored (version 0, no target page). The check read the pricing page.
    workspace.keywords = [
      {
        ...stored,
        id: "from-check",
        keyword: "usdc",
        source: "focus",
        targetPageId: null,
        version: 0,
      },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(workspace)),
    );
    mutate.mockResolvedValue({ ok: true, value: null });
    renderWorkspace(workspace);
    await user.click(screen.getByRole("button", { name: "Actions for usdc" }));
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit keyword" });
    // The same page "Stop tracking" would store: not "No target page".
    expect(
      within(dialog).getByRole("combobox", { name: "Target page" }),
    ).toHaveTextContent("Pricing");
    await user.click(
      within(dialog).getByRole("combobox", { name: "Priority" }),
    );
    await user.click(screen.getByRole("option", { name: "High" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    const { body } = mutate.mock.calls[0][0].command;
    expect(body).toMatchObject({
      keyword: "usdc",
      pageId: pricingPage.id,
      saved: true,
      priority: "high",
    });
    // Nothing is stored yet, so there is no version to expect: Core refuses a version 0.
    expect(body).not.toHaveProperty("expectedVersion");
  });

  it("saves while the session loads without a read the server would refuse", async () => {
    const user = userEvent.setup();
    const { workspace } = savedKeywordWorkspace();
    const viewers: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: string, init?: RequestInit) => {
        viewers.push(
          new Headers(init?.headers).get("x-seo-viewer") ?? "missing",
        );
        return Response.json(workspace);
      }),
    );
    mutate.mockResolvedValue({ ok: true, value: null });
    viewer.userId = null;
    renderWorkspace(workspace);
    await user.click(
      screen.getByRole("button", { name: "Actions for Stablecoins" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Stop tracking" }));
    await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
    await act(async () => {});
    // A read without the viewer is refused (409); it waits for the session.
    expect(viewers).toEqual([]);
  });

  it.each([
    ["medium", false],
    ["high", true],
  ] as const)(
    "shows the Priority column only when the rows differ (second row %s)",
    (priority, shown) => {
      const { workspace } = savedKeywordWorkspace();
      workspace.keywords.push({
        ...workspace.keywords[0],
        id: "second-keyword",
        keyword: "Payments",
        priority,
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json(workspace)),
      );
      renderWorkspace(workspace);
      expect(
        screen.queryByRole("columnheader", { name: "Priority" }) !== null,
      ).toBe(shown);
    },
  );

  it("names a keyword's page as the Pages card does: its own name, else the address after the site", () => {
    const { workspace, pricingPage } = savedKeywordWorkspace();
    workspace.scope.pageIds = workspace.pages.map((page) => page.id);
    // An Audit saves no site: its primary page stands for it.
    workspace.websiteUrl = null;
    const saved = workspace.keywords[workspace.keywords.length - 1];
    workspace.keywords.push(
      {
        ...saved,
        id: "home",
        keyword: "Wallets",
        pageUrl: workspace.pages[0].url,
      },
      {
        ...saved,
        id: "other",
        keyword: "Bridges",
        pageUrl: "https://other.example/x",
      },
    );
    renderWorkspace(workspace);
    // The page is text under the keyword, by the name the Pages card gives it: one page, one name on a tab.
    expect(screen.getByText("Pricing")).toBeVisible();
    expect(screen.getByText("Home")).toBeVisible();
    expect(screen.queryByText("/pricing")).toBeNull();
    // A page of another site keeps its site.
    expect(screen.getByText("https://other.example/x")).toBeVisible();
    // No link per keyword: the Actions tab holds the page links.
    expect(screen.queryByRole("link", { name: pricingPage.url })).toBeNull();
  });

  it("names no page under a keyword of the one primary page", () => {
    const { workspace, pricingPage } = savedKeywordWorkspace();
    workspace.scope.pageIds = workspace.pages.map((page) => page.id);
    workspace.websiteUrl = null;
    pricingPage.relationship = "related";
    const saved = workspace.keywords[workspace.keywords.length - 1];
    workspace.keywords.push({
      ...saved,
      id: "home",
      keyword: "Wallets",
      pageUrl: workspace.pages[0].url,
    });
    renderWorkspace(workspace);
    // Most keywords belong to the primary page: only a keyword of another page names its page.
    expect(screen.getByText("Wallets")).toBeVisible();
    expect(screen.queryByText("Home")).toBeNull();
    expect(screen.getByText("Pricing")).toBeVisible();
  });

  it("shows the filter box only over a list long enough to need it", async () => {
    const user = userEvent.setup();
    const { workspace } = savedKeywordWorkspace();
    const [saved] = workspace.keywords;
    // Three checked keywords and twenty ideas.
    workspace.keywords = Array.from({ length: 23 }, (_, index) => ({
      ...saved,
      id: `row-${index}`,
      keyword: `row ${index}`,
      saved: false,
      version: 0,
      source: index < 3 ? "focus" : "gap",
      device: "mobile",
      position: index < 3 ? index + 1 : null,
      positionStatus: index < 3 ? "ranked" : "unavailable",
      checkedResults: index < 3 ? 20 : null,
      observedAt: new Date("2026-11-11T00:26:00Z"),
    }));
    renderWorkspace(workspace);
    // The list in view decides: the long Ideas list does not bring a box to three keywords.
    expect(document.getElementById("seo-keyword-search")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Ideas" }));
    expect(document.getElementById("seo-keyword-search")).not.toBeNull();
  });

  it("names a tracked keyword's market in words", () => {
    const { workspace } = savedKeywordWorkspace();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(workspace)),
    );
    renderWorkspace(workspace);
    expect(screen.getByText("Germany · German")).toBeVisible();
    expect(screen.queryByText(/DE \/ de/)).toBeNull();
  });

  it("keeps the Priority column while a search leaves one row", async () => {
    const user = userEvent.setup();
    const { workspace } = savedKeywordWorkspace();
    // Enough keywords for the search field; one of them has another priority.
    for (const index of Array.from({ length: 20 }, (_, i) => i))
      workspace.keywords.push({
        ...workspace.keywords[0],
        id: `keyword-${index}`,
        keyword: `Topic ${index}`,
        priority: index === 0 ? "high" : "medium",
      });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(workspace)),
    );
    renderWorkspace(workspace);
    await user.type(
      screen.getByPlaceholderText("Filter keywords"),
      "Stablecoins",
    );
    await waitFor(() =>
      expect(screen.queryByText("Topic 1")).not.toBeInTheDocument(),
    );
    expect(
      screen.getByRole("columnheader", { name: "Priority" }),
    ).toBeInTheDocument();
  });

  it("tracks a keyword in a market picked by name and saves its codes", async () => {
    const user = userEvent.setup();
    const { workspace } = savedKeywordWorkspace();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(workspace)),
    );
    mutate.mockResolvedValue({ ok: true, value: null });
    renderWorkspace(workspace);
    await user.click(screen.getByRole("button", { name: "Add a keyword" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Track a keyword",
    });
    await user.type(within(dialog).getByLabelText("Keyword"), "Wallets");
    await user.click(
      within(dialog).getByRole("combobox", { name: "Search country" }),
    );
    await user.click(screen.getByRole("option", { name: "Germany" }));
    await user.click(
      within(dialog).getByRole("combobox", { name: "Search language" }),
    );
    await user.click(screen.getByRole("option", { name: "German" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(mutate.mock.calls[0][0].command.body).toMatchObject({
      keyword: "Wallets",
      countryCode: "DE",
      languageCode: "de",
    });
  });

  it("tracks a keyword in a market off the list by its codes", async () => {
    const user = userEvent.setup();
    const { workspace } = savedKeywordWorkspace();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(workspace)),
    );
    mutate.mockResolvedValue({ ok: true, value: null });
    renderWorkspace(workspace);
    await user.click(screen.getByRole("button", { name: "Add a keyword" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Track a keyword",
    });
    await user.type(within(dialog).getByLabelText("Keyword"), "Wallets");
    // Canada and Canadian French are on no list; the code fields still take them.
    await user.click(
      within(dialog).getByRole("combobox", { name: "Search country" }),
    );
    await user.click(screen.getByRole("option", { name: "Other code" }));
    const country = within(dialog).getByRole("textbox", {
      name: "Country code",
    });
    expect(country).toHaveAccessibleDescription(
      enMessages.App.Seo.keywords.countryHelp,
    );
    await user.type(country, "ca");
    await user.click(
      within(dialog).getByRole("combobox", { name: "Search language" }),
    );
    await user.click(screen.getByRole("option", { name: "Other code" }));
    await user.type(
      within(dialog).getByRole("textbox", { name: "Language code" }),
      "fr-CA",
    );
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(mutate.mock.calls[0][0].command.body).toMatchObject({
      keyword: "Wallets",
      countryCode: "CA",
      languageCode: "fr-CA",
    });
  });

  it("keeps a saved market off the list by name when its keyword is edited", async () => {
    const user = userEvent.setup();
    const { workspace } = savedKeywordWorkspace();
    const saved = workspace.keywords[workspace.keywords.length - 1];
    saved.countryCode = "CA";
    saved.languageCode = "fr-CA";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(workspace)),
    );
    mutate.mockResolvedValue({ ok: true, value: null });
    renderWorkspace(workspace);
    await user.click(
      screen.getByRole("button", { name: "Actions for Stablecoins" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit keyword" });
    expect(
      within(dialog).getByRole("combobox", { name: "Search country" }),
    ).toHaveTextContent("Canada");
    expect(
      within(dialog).getByRole("combobox", { name: "Search language" }),
    ).toHaveTextContent("Canadian French");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(mutate.mock.calls[0][0].command.body).toMatchObject({
      keyword: "Stablecoins",
      countryCode: "CA",
      languageCode: "fr-CA",
    });
  });

  it("names the target page once when the line above leaves the primary page out", () => {
    const { workspace, pricingPage } = savedKeywordWorkspace();
    workspace.scope.pageIds = workspace.pages.map((page) => page.id);
    pricingPage.relationship = "related";
    const saved = workspace.keywords[workspace.keywords.length - 1];
    // Before a check, the row's page is the saved target: the one primary page.
    saved.pageUrl = workspace.pages[0].url;
    renderWorkspace(workspace);
    const row = screen.getByText("Stablecoins").closest("tr");
    if (!row) throw new Error("The keyword row is missing");
    expect(within(row).getByText("Target page: Home")).toBeVisible();
    expect(within(row).queryByText(/No target page/)).toBeNull();
  });

  it("says no target page once under a keyword without one", () => {
    const { workspace } = savedKeywordWorkspace();
    workspace.scope.pageIds = workspace.pages.map((page) => page.id);
    const saved = workspace.keywords[workspace.keywords.length - 1];
    saved.pageUrl = null;
    saved.targetPageId = null;
    renderWorkspace(workspace);
    const row = screen.getByText("Stablecoins").closest("tr");
    if (!row) throw new Error("The keyword row is missing");
    expect(within(row).getAllByText(/No target page/)).toHaveLength(1);
  });

  it("edits a saved keyword target and priority with the version shown when editing began", async () => {
    const user = userEvent.setup();
    const { workspace, pricingPage } = savedKeywordWorkspace();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(workspace)),
    );
    mutate.mockResolvedValue({ ok: true, value: null });
    const view = renderWorkspace(workspace);
    await user.click(
      screen.getByRole("button", { name: "Actions for Stablecoins" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit keyword" });
    expect(within(dialog).getByLabelText("Keyword")).toHaveAttribute(
      "readonly",
    );
    expect(
      within(dialog).getByRole("combobox", { name: "Search country" }),
    ).toHaveTextContent("Germany");
    expect(
      within(dialog).getByRole("combobox", { name: "Search language" }),
    ).toHaveTextContent("German");
    expect(
      within(dialog).getByRole("combobox", { name: "Target page" }),
    ).toHaveTextContent("Home");
    await act(async () => {
      view.client.setQueryData(
        ["seo-workspace", "org", "owner", "project", workspace.projectId, ""],
        {
          ...workspace,
          keywords: workspace.keywords.map((row) => ({ ...row, version: 4 })),
        },
      );
    });
    await user.click(
      within(dialog).getByRole("combobox", { name: "Target page" }),
    );
    await user.click(screen.getByRole("option", { name: "Pricing" }));
    await user.click(
      within(dialog).getByRole("combobox", { name: "Priority" }),
    );
    await user.click(screen.getByRole("option", { name: "High" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(mutate).toHaveBeenCalledWith({
      owner: { kind: "project", id: workspace.projectId },
      command: {
        kind: "save_keyword",
        body: {
          keyword: "Stablecoins",
          countryCode: "DE",
          languageCode: "de",
          pageId: pricingPage.id,
          saved: true,
          priority: "high",
          expectedVersion: 3,
        },
      },
    });
  });
});

function searchQueryWorkspace() {
  const { workspace } = savedKeywordWorkspace();
  const observedAt = new Date("2026-11-01T12:00:00.000Z");
  const queryRow = (
    query: string,
    clicks: number,
    impressions: number,
    averagePosition: number,
  ) => ({
    id: query,
    query,
    pageUrl: "https://example.com/",
    clicks,
    impressions,
    ctr: clicks / impressions,
    averagePosition,
  });
  workspace.searchQueries = {
    observationId: "c6b8a2c4-5b8e-4f0e-9a51-1f2f8a3f7c11",
    propertyId: "sc-domain:example.com",
    from: "2026-10-01",
    to: "2026-10-28",
    timeZone: "UTC",
    observedAt,
    rowLimit: 250,
    truncated: false,
    rows: [
      queryRow("usdc", 1, 20, 8),
      queryRow("stablecoins", 2, 12, 3),
      queryRow("usdt", 0, 8, 1.5),
    ],
  };
  workspace.metrics = [
    {
      id: "c6b8a2c4-5b8e-4f0e-9a51-1f2f8a3f7c11:impressions",
      key: "impressions",
      label: "Impressions",
      unit: "count",
      source: "search_console",
      propertyId: "sc-domain:example.com",
      value: 100,
      from: "2026-10-01",
      to: "2026-10-28",
      timeZone: "UTC",
      channel: "all",
      observedAt,
      coverage: "complete",
      points: [],
      notes: [],
    },
  ];
  return workspace;
}

function queryOrder() {
  const table = screen
    .getByRole("columnheader", { name: "Query" })
    .closest("table");
  return within(table!)
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.querySelector("bdi")?.textContent);
}

describe("Keywords after a check", () => {
  it.each([
    {
      purpose: "sales" as const,
      source: "owner" as const,
      keyword: "compare pricing",
      reach: "ranks" as const,
      heading: "Review the buyer search “compare pricing”",
      why: /appeared in a featured snippet/,
      provenance: /owner selected/,
      measure: /how often visitors complete/,
      url: "https://example.com/pricing",
    },
    {
      purpose: "traffic" as const,
      source: "inferred" as const,
      keyword: "how it works",
      reach: "in reach" as const,
      heading: "Review the informational search “how it works”",
      why: /referring-domain comparison/,
      provenance: /audit inferred/,
      measure: /clicks from the informational searches/,
      url: "https://example.com/",
    },
  ])(
    "binds the public $purpose recommendation to its page, demand and follow-up in Rankings without a saved brief",
    (example) => {
      const { workspace } = savedKeywordWorkspace();
      const strategy = seoTestStrategy();
      workspace.strategy = {
        ...strategy,
        purpose: example.purpose,
        purposeSource: example.source,
        purposeOpportunity: {
          pageUrl: example.url,
          keyword: example.keyword,
          demand: 90,
          reach: example.reach,
        },
        demandByIntent: { buyer: 90, informational: 0, other: 0 },
        missingDemandByIntent: { buyer: 1, informational: 2, other: 0 },
        groups: [
          {
            ...strategy.groups[0],
            lead: example.keyword,
            reach: example.reach,
            forums: true,
          },
        ],
      };
      renderWorkspace(workspace);
      const fold = screen
        .getByTestId("seo-strategy-verdict")
        .closest("details")!;
      fold.open = true;
      const intent = within(
        screen.getByRole("region", { name: "Search intent" }),
      );
      expect(
        intent.getByRole("heading", { name: example.heading }),
      ).toBeVisible();
      expect(intent.getByRole("link", { name: example.url })).toHaveAttribute(
        "href",
        example.url,
      );
      expect(intent.getByText(example.provenance)).toBeVisible();
      expect(intent.getByText(example.why)).toHaveTextContent(
        "90 monthly searches",
      );
      expect(intent.getByText(example.measure)).toBeVisible();
      expect(
        intent.getByText("Buyer searches").parentElement,
      ).toHaveTextContent("At least 90 · 1 group without an estimate");
      expect(
        intent.getByText("Informational searches").parentElement,
      ).toHaveTextContent("Unmeasured · 2 groups without estimates");
      expect(
        intent.getByText("Other searches").parentElement,
      ).toHaveTextContent("0");
      expect(within(fold).getByText(/Inspect the discussion/)).toBeVisible();
    },
  );

  it("shows only questions from selected keyword groups and links a captured public source when available", () => {
    const { workspace, pricingPage } = savedKeywordWorkspace();
    const strategy = seoTestStrategy();
    const group = {
      ...strategy.groups[0],
      pageUrl: workspace.pages[0].url,
      forums: true,
      reach: "out of reach",
      forumQuestions: [
        {
          title: "How can I compare plans?",
          url: "https://community.example.com/thread/plan",
        },
        { title: "What happens when the trial ends?" },
        { title: "Can I move an existing plan?", url: "javascript:void(0)" },
      ],
    };
    workspace.strategy = {
      ...strategy,
      groups: [
        group,
        {
          ...group,
          pageUrl: pricingPage.url,
          forumQuestions: [{ title: "Outside the selected page?" }],
        },
      ],
    };
    renderWorkspace(workspace);
    const fold = screen.getByTestId("seo-strategy-verdict").closest("details")!;
    fold.open = true;
    const cues = within(
      screen.getByRole("region", { name: "Questions seen in forum results" }),
    );
    expect(
      cues.getByRole("link", { name: "How can I compare plans?" }),
    ).toHaveAttribute("href", "https://community.example.com/thread/plan");
    expect(cues.getByText("What happens when the trial ends?")).toBeVisible();
    expect(cues.getByText("Can I move an existing plan?")).toBeVisible();
    expect(cues.getAllByRole("link")).toHaveLength(1);
    expect(cues.queryByText("Outside the selected page?")).toBeNull();
    expect(within(fold).getByText(/(?:is|are) out of reach/)).toBeVisible();
  });

  it("keeps the legacy search verdict without inventing a purpose, page or demand breakdown", () => {
    const { workspace } = savedKeywordWorkspace();
    workspace.strategy = seoTestStrategy();
    renderWorkspace(workspace);
    const verdict = screen.getByTestId("seo-strategy-verdict");
    verdict.closest("details")!.open = true;
    expect(verdict).toHaveTextContent("Keep these keywords");
    expect(screen.queryByRole("region", { name: "Search intent" })).toBeNull();
  });

  it("says the site audit's keyword result in one closed line under the list, and each keyword's reach and falling searches", () => {
    const { workspace } = savedKeywordWorkspace();
    const row = (keyword: string) => ({
      ...workspace.keywords[0],
      id: keyword,
      keyword,
      saved: false,
      version: 0,
      countryCode: "US",
      languageCode: "en",
    });
    workspace.keywords = [
      row("battery app"),
      // Another keyword of the same group: the group's searches are not its searches.
      row("Battery apps"),
      row("charge timer"),
      row("battery widget"),
      row("no group"),
      // The audit read the US Market; the same keyword in Germany has other numbers.
      {
        ...row("battery health checker"),
        countryCode: "DE",
        languageCode: "de",
      },
    ];
    workspace.strategy = seoTestStrategy();
    const { unmount } = renderWorkspace(workspace);
    const verdict = screen.getByTestId("seo-strategy-verdict");
    // The closed line is the verdict alone: its reason stands in the open part.
    expect(verdict.textContent).toBe("Keep these keywords");
    // The line is closed and stands after the keyword rows: the result of the list leads the card.
    const fold = verdict.closest("details");
    if (!fold) throw new Error("no strategy fold");
    expect(fold.open).toBe(false);
    expect(
      screen.getByRole("table").compareDocumentPosition(fold) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fold.open = true;
    expect(
      screen.getByText(
        "160 of 160 monthly searches of the keyword groups with a known reach lie in groups the site ranks for or can reach.",
      ),
    ).toBeVisible();
    // The first count says what a group is; the next ones say "group".
    expect(
      screen.getByText("1 group of similar keywords is in reach"),
    ).toBeVisible();
    expect(
      screen.getByText("1 group has a forum in the results"),
    ).toBeVisible();
    // Each keyword's numbers are one line of the folded details.
    expect(
      screen.getByText(
        '"charge timer" rises to 60 searches a month in the last 3 months, against a 12-month mean of 20.',
      ).tagName,
    ).toBe("LI");
    expect(
      screen.getByText(/^1 of 4 keyword groups are left out/).tagName,
    ).toBe("LI");
    // The lines about the keywords whose searches move stand under the count of those groups.
    const moving = screen
      .getByText("Searches change for 2 groups")
      .closest("li");
    expect(moving).toHaveTextContent(/"battery app" falls to 47/);
    expect(moving).toHaveTextContent(/"charge timer" rises to 60/);
    expect(moving).not.toHaveTextContent(/left out/);
    // The help says what a count in view means, in the line of that count.
    expect(
      screen.getByText("1 group has a forum in the results").closest("li"),
    ).toHaveTextContent(
      /Inspect the discussion to see which questions people ask/,
    );
    expect(
      screen.getByText("1 group of similar keywords is in reach").closest("li"),
    ).not.toHaveTextContent(/forum/);
    const cell = (keyword: string) => {
      const found = screen.getByText(keyword).closest("td");
      if (!found) throw new Error(`no cell for ${keyword}`);
      return found;
    };
    // One number per row: the direction alone, beside the row's own searches.
    expect(cell("battery app")).toHaveTextContent(
      "In reach · Searches are falling",
    );
    expect(cell("battery app")).not.toHaveTextContent("47");
    expect(cell("Battery apps")).toHaveTextContent("In reach");
    expect(cell("Battery apps")).not.toHaveTextContent("Searches");
    // A rank shows as a position, and flat searches say nothing.
    expect(cell("charge timer")).not.toHaveTextContent(
      /Ranks now|Searches|trend/,
    );
    // A forum in the results is no row fact: it stood on most rows. The strategy line counts it.
    expect(cell("battery widget")).not.toHaveTextContent(/forum|Open:/i);
    expect(cell("battery health checker")).not.toHaveTextContent(
      /reach|Searches/i,
    );
    expect(cell("battery widget")).not.toHaveTextContent("Searches");
    expect(cell("no group")).not.toHaveTextContent(/reach|Searches/i);
    unmount();
    // A help sentence stands only for a reach that a count in view names.
    workspace.strategy = seoTestStrategy();
    workspace.strategy.groups = workspace.strategy.groups.filter(
      (group) => group.reach === "in reach",
    );
    const inReach = renderWorkspace(workspace);
    expect(screen.getByText(/A group is in reach when/)).toBeInTheDocument();
    expect(screen.queryByText(/A forum in the search results/)).toBeNull();
    expect(screen.queryByText(/A group ranks when/)).toBeNull();
    inReach.unmount();
    // A verdict word from a newer SEO bot shows as it came.
    workspace.strategy = {
      ...seoTestStrategy(),
      verdict: "expand",
      groups: [],
    };
    renderWorkspace(workspace);
    expect(screen.getByTestId("seo-strategy-verdict")).toHaveTextContent(
      "expand",
    );
    expect(screen.queryByText(/loses searches/)).toBeNull();
  });

  it("names the page on each row of a keyword that two pages hold", () => {
    const workspace = seoTestWorkspace();
    const home = workspace.pages[0].url;
    workspace.pages.push({
      ...workspace.pages[0],
      id: crypto.randomUUID(),
      url: "https://example.com/guides",
      label: "Guides",
      relationship: "related",
      relatedToPageId: workspace.pages[0].id,
    });
    workspace.scope.pageIds = workspace.pages.map((page) => page.id);
    const row = (id: string, keyword: string, pageUrl: string) => ({
      ...workspace.keywords[0],
      id,
      keyword,
      pageUrl,
      saved: false,
      version: 0,
      countryCode: "US",
      languageCode: "en",
    });
    workspace.keywords = [
      row("home", "battery app", home),
      row("guides", "battery app", "https://example.com/guides"),
      row("alone", "charge timer", home),
      // The same keyword in another Market is on the same page: the Market tells the two rows apart.
      {
        ...row("german", "charge timer", home),
        countryCode: "DE",
        languageCode: "de",
      },
    ];
    renderWorkspace(workspace);
    const cells = screen
      .getAllByText("battery app")
      .map((name) => name.closest("td")?.textContent);
    // Two rows with one name: the page tells them apart, the primary page too.
    expect(cells).toHaveLength(2);
    // Each page by the name the Pages card gives it ("Home", "Guides"), not by its path.
    expect(cells.filter((text) => text?.includes("Home"))).toHaveLength(1);
    expect(cells.filter((text) => text?.includes("Guides"))).toHaveLength(1);
    expect(cells.filter((text) => text?.includes("/guides"))).toHaveLength(0);
    // A keyword of the primary page alone names no page: most rows belong to that page.
    const alone = screen.getAllByText("charge timer");
    expect(alone).toHaveLength(2);
    for (const name of alone)
      expect(name.closest("td")).not.toHaveTextContent("Home page");
  });

  it("shows a keyword once, the result first, and the unread keywords as ideas", async () => {
    const user = userEvent.setup();
    const { workspace } = savedKeywordWorkspace();
    const read = (
      patch: Partial<ProjectSeoWorkspace["keywords"][number]>,
    ): ProjectSeoWorkspace["keywords"][number] => ({
      ...workspace.keywords[0],
      saved: false,
      version: 0,
      source: "focus",
      countryCode: "US",
      languageCode: "en",
      positionStatus: "not_in_range",
      checkedResults: 17,
      observedAt: new Date("2026-11-11T00:26:00Z"),
      ...patch,
    });
    const idea = { device: null, checkedResults: null } as const;
    workspace.keywords = [
      read({ id: "m", keyword: "battery app", device: "mobile", volume: 140 }),
      read({
        id: "d",
        keyword: "battery app",
        device: "desktop",
        checkedResults: 16,
      }),
      // The check lists the read keyword again as a competitor gap.
      read({
        id: "g",
        keyword: "battery app",
        source: "gap",
        positionStatus: "unavailable",
        ...idea,
      }),
      ...Array.from({ length: 12 }, (_, index) =>
        read({
          id: `idea-${index}`,
          keyword: `idea ${index}`,
          source: index % 2 ? "gap" : "opportunity",
          positionStatus: "unavailable",
          volume: 100 - index,
          ...idea,
        }),
      ),
    ];
    renderWorkspace(workspace);
    expect(screen.getByText("0 of 1 keyword ranking")).toBeVisible();
    expect(screen.getAllByText("battery app")).toHaveLength(1);
    // No keyword shows a page: the result line says so once.
    // A Position column of "Not found" in every row would add nothing.
    expect(screen.queryByText("Not found")).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Position" })).toBeNull();
    // How deep the check read stays on the Agent tile: under the list it was one more fact to read.
    expect(screen.queryByText(/Results read per keyword/)).toBeNull();
    // A keyword of a check is tracked from the start: its list asks for nothing and explains no button.
    // What a click on "Track" gives stands on the Ideas list alone, where the rows carry the button.
    expect(screen.getAllByText(/Track one to see/)).toHaveLength(1);
    // The market shows once, in the result line, not once per row.
    expect(screen.getAllByText(/^United States · English/)).toHaveLength(1);
    expect(
      screen.getByRole("heading", {
        name: "12 keyword ideas",
      }),
    ).toBeVisible();
    expect(screen.getByText("idea 9")).toBeVisible();
    expect(screen.queryByText("idea 10")).toBeNull();
    // The reason of each idea waits behind its info button: ten rows in view, ten buttons, no reason line.
    expect(screen.getAllByRole("button", { name: /^idea \d+$/ })).toHaveLength(
      10,
    );
    expect(screen.queryByText("From competitors")).toBeNull();
    const more = screen.getByRole("button", { name: "Show 2 more ideas" });
    await user.click(more);
    expect(screen.getByText("idea 11")).toBeVisible();
    // The same button stays, so the keyboard focus stays.
    expect(screen.getByRole("button", { name: "Show less" })).toHaveFocus();
  });

  it("opens keyword details without dead Studio controls even when every idea has the same source", async () => {
    const user = userEvent.setup();
    const { workspace } = savedKeywordWorkspace();
    const idea = (
      index: number,
      source: "gap" | "opportunity",
    ): ProjectSeoWorkspace["keywords"][number] => ({
      ...workspace.keywords[0],
      id: `idea-${index}`,
      keyword: `idea ${index}`,
      saved: false,
      version: 0,
      source,
      countryCode: "US",
      languageCode: "en",
      positionStatus: "unavailable",
      device: null,
      checkedResults: null,
      volume: 100 - index,
    });
    workspace.keywords = [idea(0, "opportunity"), idea(1, "opportunity")];
    const { unmount } = renderWorkspace(workspace);
    expect(screen.getByText("idea 1")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "idea 1" }));
    expect(
      screen.queryByRole("button", { name: /Draft in Content Studio/ }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Ask the SEO agent" }),
    ).toBeVisible();
    expect(screen.getByText("Related search")).toBeVisible();
    unmount();
    workspace.keywords[1] = idea(1, "gap");
    renderWorkspace(workspace);
    // The reason is no column of its own: a click on the info button opens it under the keyword.
    expect(screen.getAllByRole("columnheader")).toHaveLength(3);
    expect(screen.queryByText("From competitors")).toBeNull();
    const [first, second] = screen.getAllByRole("button", {
      name: /^idea \d+$/,
    });
    await user.click(second);
    expect(second).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("From competitors")).toBeVisible();
    // One row opens, not every row.
    expect(first).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Related search")).toBeNull();
    await user.click(second);
    expect(screen.queryByText("From competitors")).toBeNull();
  });

  it('says "and its page" over the ideas only when an idea in view names a page', () => {
    const { workspace } = savedKeywordWorkspace();
    // One primary page and one related page: the copy of the primary page in the fixture goes.
    workspace.pages = [workspace.pages[0]];
    workspace.pages.push({
      ...workspace.pages[0],
      id: crypto.randomUUID(),
      url: "https://example.com/guides",
      label: "Guides",
      relationship: "related",
      relatedToPageId: workspace.pages[0].id,
    });
    workspace.scope.pageIds = workspace.pages.map((page) => page.id);
    const idea = (id: string, pageUrl: string) => ({
      ...workspace.keywords[0],
      id,
      keyword: `idea ${id}`,
      pageUrl,
      saved: false,
      version: 0,
      source: "opportunity" as const,
      countryCode: "US",
      languageCode: "en",
    });
    // Every idea is on the primary page, which no row names.
    workspace.keywords = [
      idea("a", workspace.pages[0].url),
      idea("b", workspace.pages[0].url),
    ];
    const { unmount } = renderWorkspace(workspace);
    expect(screen.getByText("idea a")).toBeVisible();
    expect(
      screen.queryByRole("columnheader", { name: "Keyword and its page" }),
    ).toBeNull();
    expect(screen.getByRole("columnheader", { name: "Keyword" })).toBeVisible();
    unmount();
    workspace.keywords[1] = idea("b", "https://example.com/guides");
    renderWorkspace(workspace);
    expect(
      screen.getByRole("columnheader", { name: "Keyword and its page" }),
    ).toBeVisible();
  });

  it("shows the evidence for an idea with high goal fit but unknown difficulty", async () => {
    const { workspace } = savedKeywordWorkspace();
    const base = {
      ...workspace.keywords[0],
      saved: false,
      version: 0,
      countryCode: "US",
      languageCode: "en",
    };
    workspace.keywords = [
      { ...base, id: "read", keyword: "battery app", source: "focus" },
      {
        ...base,
        id: "alerts",
        keyword: "low battery alert",
        source: "opportunity",
        volume: 50,
        difficulty: null,
        clicks: null,
        conversion: "high",
        feature: "Low battery alerts",
      },
      {
        ...base,
        id: "gap",
        keyword: "battery widget",
        source: "gap",
        volume: 900,
      },
    ];
    renderWorkspace(workspace);
    // Only the Ideas list has an estimate: the Keywords list gets no empty column.
    expect(
      screen.queryByRole("columnheader", { name: "Chance to convert" }),
    ).toBeNull();
    const ideas = screen
      .getByRole("heading", { name: "2 keyword ideas" })
      .closest("section");
    if (!ideas) throw new Error("no Ideas section");
    const [, first, second] = within(ideas).getAllByRole("row");
    // The estimate leads, not the searches.
    expect(within(first).getByText("low battery alert")).toBeVisible();
    await userEvent.click(
      within(first).getByRole("button", { name: "low battery alert" }),
    );
    expect(screen.getByText("Difficulty has not been measured.")).toBeVisible();
    // The feature names itself: "High 80% charge limit" would read as one value.
    expect(within(ideas).getByText("Low battery alerts")).toBeVisible();
    expect(within(second).getByText("battery widget")).toBeVisible();
    // An estimate the check did not make shows nothing, on a desktop as on a phone.
    expect(within(second).queryByText("Not available")).toBeNull();
    expect(within(second).getAllByRole("cell")).toHaveLength(
      within(first).getAllByRole("cell").length,
    );
  });

  it("shows the estimate of a checked keyword, and its daily positions still span every column", async () => {
    const user = userEvent.setup();
    const workspace = searchQueryWorkspace();
    if (!workspace.searchQueries) throw new Error("fixture");
    workspace.searchQueries.keywordSeries = {
      rowLimit: 10_000,
      truncated: false,
      keywords: [
        {
          keyword: "stablecoins",
          points: [
            { date: "2026-10-01", clicks: 1, impressions: 6, position: 3.2 },
          ],
        },
      ],
    };
    workspace.keywords[0] = {
      ...workspace.keywords[0],
      difficulty: null,
      clicks: null,
      conversion: "medium",
      feature: "Yield tracker",
      intentClass: "problem",
      fit: "direct",
    };
    renderWorkspace(workspace);
    const header = screen.getByRole("columnheader", {
      name: "Conversion",
    });
    const table = header.closest("table");
    if (!table) throw new Error("no Keywords table");
    const row = within(table).getByText("Stablecoins").closest("tr");
    if (!row) throw new Error("no keyword row");
    expect(within(row).getByText("Medium")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Daily positions" }));
    const chart = screen
      .getByRole("group", { name: "Average position for “Stablecoins”" })
      .closest("td");
    // The expanded detail panel holds why the conversion level is medium, keeping the table row compact.
    expect(chart).toHaveTextContent(
      "Has a problem to solve, matches your offer",
    );
    expect(chart).toHaveTextContent("Feature: Yield tracker");
    expect(chart).toHaveAttribute(
      "colspan",
      // The chart holds a table of its own: count the header cells of this table only.
      String(table.querySelectorAll(":scope > thead th").length),
    );
  });

  it("scales the search bars of the ideas to the most searched row in view", async () => {
    const user = userEvent.setup();
    const { workspace } = savedKeywordWorkspace();
    const base = {
      ...workspace.keywords[0],
      saved: false,
      version: 0,
      countryCode: "US",
      languageCode: "en",
      source: "opportunity" as const,
      difficulty: null,
      clicks: null,
    };
    workspace.keywords = [
      { ...base, id: "read", keyword: "battery app", source: "focus" },
      // Eleven ideas with a high estimate lead the list; the most searched idea has none and starts beyond the fold.
      ...Array.from({ length: 11 }, (_, index) => ({
        ...base,
        id: `idea-${index}`,
        keyword: `idea ${index}`,
        volume: 40 - index,
        conversion: "high" as const,
      })),
      { ...base, id: "widget", keyword: "battery widget", volume: 900 },
    ];
    renderWorkspace(workspace);
    const ideas = screen
      .getByRole("heading", { name: "12 keyword ideas" })
      .closest("section");
    if (!ideas) throw new Error("no Ideas section");
    const barOf = (keyword: string) =>
      within(ideas)
        .getByText(keyword)
        .closest("tr")
        ?.querySelector<HTMLElement>(".bg-chart-4")?.style.width;
    // A scale from the fold-hidden 900 left every bar in view a stub.
    expect(barOf("idea 0")).toBe("100%");
    expect(barOf("idea 9")).toBe("78%");
    await user.click(
      within(ideas).getByRole("button", { name: "Show 2 more ideas" }),
    );
    expect(barOf("battery widget")).toBe("100%");
    expect(barOf("idea 0")).toBe("4%");
  });

  it("shows no conversion column for a check without an estimate", () => {
    const { workspace } = savedKeywordWorkspace();
    workspace.keywords = [
      {
        ...workspace.keywords[0],
        id: "gap",
        saved: false,
        version: 0,
        source: "gap",
      },
    ];
    renderWorkspace(workspace);
    expect(
      screen.getByRole("heading", { name: "1 keyword idea" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("columnheader", { name: "Chance to convert" }),
    ).toBeNull();
    expect(screen.queryByText(/^Chance to convert is the check's/)).toBeNull();
  });

  it("dates a row from an older check and names an idea's market when the markets differ", () => {
    const { workspace } = savedKeywordWorkspace();
    const [saved] = workspace.keywords;
    const read = {
      ...saved,
      saved: false,
      version: 0,
      source: "focus",
      countryCode: "US",
      languageCode: "en",
      device: "mobile",
      positionStatus: "ranked",
    } as const;
    const idea = {
      ...read,
      keyword: "battery widget",
      source: "gap",
      device: null,
      position: null,
      positionStatus: "unavailable",
    } as const;
    workspace.keywords = [
      {
        ...read,
        id: "new",
        keyword: "new read",
        position: 2,
        observedAt: new Date("2026-11-10T12:00:00Z"),
        observationId: "0d4c7f0e-58a5-4f3a-9d43-0c7f3a1b2c01",
      },
      {
        ...read,
        id: "old",
        keyword: "old read",
        position: 5,
        observedAt: new Date("2026-09-01T12:00:00Z"),
        observationId: "0d4c7f0e-58a5-4f3a-9d43-0c7f3a1b2c02",
      },
      { ...idea, id: "idea-us" },
      { ...idea, id: "idea-de", countryCode: "DE", languageCode: "de" },
    ];
    renderWorkspace(workspace);
    const row = (keyword: string) =>
      within(screen.getByText(keyword).closest("tr") as HTMLElement);
    // The result line carries the newest date; only the older row repeats its own.
    expect(row("old read").getByText(/^Last checked:/)).toBeVisible();
    expect(row("new read").queryByText(/^Last checked:/)).toBeNull();
    expect(screen.getByText("Germany · German")).toBeVisible();
    // Two checked rows and one idea name the other market.
    expect(screen.getAllByText("United States · English")).toHaveLength(3);
  });

  it("does not ask for a check above the ideas a check already found", () => {
    const { workspace } = savedKeywordWorkspace();
    workspace.keywords = [
      {
        ...workspace.keywords[0],
        keyword: "battery widget",
        saved: false,
        version: 0,
        source: "gap",
      },
    ];
    renderWorkspace(workspace);
    expect(
      screen.getByRole("heading", {
        name: "1 keyword idea",
      }),
    ).toBeVisible();
    expect(screen.queryByText("No tracked keywords yet")).toBeNull();
  });

  it("counts keywords, not device rows, and says when a read failed", () => {
    const { workspace } = savedKeywordWorkspace();
    const [saved] = workspace.keywords;
    // Five keywords on two devices: ten rows from Core, five rows in the list.
    workspace.keywords = Array.from({ length: 10 }, (_, index) => ({
      ...saved,
      id: `row-${index}`,
      keyword: `focus ${index % 5}`,
      saved: false,
      version: 0,
      source: "focus",
      device: index < 5 ? ("mobile" as const) : ("desktop" as const),
    }));
    renderWorkspace(workspace);
    expect(screen.getAllByText("No position read")).toHaveLength(5);
    expect(screen.queryByText("Not checked yet")).toBeNull();
    // Too few keywords for a search field.
    expect(document.getElementById("seo-keyword-search")).toBeNull();
  });

  it("shows the ten best checked keywords first and the rest on request", async () => {
    const user = userEvent.setup();
    const { workspace } = savedKeywordWorkspace();
    const [saved] = workspace.keywords;
    workspace.keywords = Array.from({ length: 21 }, (_, index) => ({
      ...saved,
      id: `read-${index}`,
      keyword: `read ${index}`,
      saved: false,
      version: 0,
      source: "focus",
      device: "mobile",
      position: index + 1,
      positionStatus: "ranked",
      checkedResults: 20,
      observedAt: new Date("2026-11-11T00:26:00Z"),
    }));
    renderWorkspace(workspace);
    expect(screen.getByText("read 9")).toBeVisible();
    expect(screen.queryByText("read 10")).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Show 11 more keywords" }),
    );
    expect(screen.getByText("read 10")).toBeVisible();
    // A search narrows the rows; the result line still speaks for every keyword.
    const search = document.getElementById("seo-keyword-search");
    if (!search) throw new Error("Keyword search missing");
    await user.type(search, "read 10");
    expect(screen.queryByText("read 9")).toBeNull();
    expect(screen.getByText("21 of 21 keywords ranking")).toBeVisible();
    // A search without a match says so; it does not ask for a first check.
    await user.clear(search);
    await user.type(search, "nothing");
    expect(
      screen.getByText("No tracked or checked keyword matches this search"),
    ).toBeVisible();
    expect(screen.queryByText("No tracked keywords yet")).toBeNull();
  });
});

describe("Search Console queries", () => {
  it("sorts by impressions first and by best position after a header click", async () => {
    const user = userEvent.setup();
    renderWorkspace(searchQueryWorkspace());
    // Tracked keywords share the column names; check the query table only.
    const queries = () =>
      within(
        screen
          .getByRole("columnheader", { name: "Query" })
          .closest("table") as HTMLElement,
      );
    expect(queryOrder()).toEqual(["usdc", "stablecoins", "usdt"]);
    expect(
      queries().getByRole("columnheader", { name: "Search impressions" }),
    ).toHaveAttribute("aria-sort", "descending");
    await user.click(screen.getByRole("button", { name: "Average position" }));
    expect(queryOrder()).toEqual(["usdt", "stablecoins", "usdc"]);
    expect(
      queries().getByRole("columnheader", { name: "Average position" }),
    ).toHaveAttribute("aria-sort", "ascending");
    expect(
      queries().getByRole("columnheader", { name: "Search impressions" }),
    ).not.toHaveAttribute("aria-sort");
  });

  it("opens a tracked keyword's daily positions under its row", async () => {
    const user = userEvent.setup();
    const workspace = searchQueryWorkspace();
    if (!workspace.searchQueries) throw new Error("fixture");
    workspace.searchQueries.keywordSeries = {
      rowLimit: 10_000,
      truncated: false,
      keywords: [
        {
          keyword: "stablecoins",
          points: [
            { date: "2026-10-01", clicks: 1, impressions: 6, position: 3.2 },
          ],
        },
        // The sync read it and Search Console had no impressions.
        { keyword: "frax", points: [] },
      ],
    };
    workspace.keywords.push(
      {
        ...workspace.keywords[0],
        id: "later-keyword",
        keyword: "usdt",
      },
      // Tracked from their check, with no choice of the reader: one the sync did not read, one it read empty.
      {
        ...workspace.keywords[0],
        id: "check-keyword",
        keyword: "dai",
        version: 0,
      },
      {
        ...workspace.keywords[0],
        id: "check-keyword-empty",
        keyword: "frax",
        version: 0,
        positionStatus: "ranked",
        position: 4,
      },
    );
    renderWorkspace(workspace);
    // When a subset of keywords ranks, Ranked is focused by default; switch to All to inspect unranked tracked rows.
    await user.click(screen.getByRole("button", { name: /^All\b/ }));
    expect(
      screen.queryByText("No Search Console impressions in any country"),
    ).toBeNull();
    // A keyword the reader chose says that the last sync did not read it. A keyword tracked from its
    // check says nothing: the same line on every row of a check would be noise.
    expect(screen.getAllByText(/^Not read in the last sync\./)).toHaveLength(1);
    const toggle = screen.getByRole("button", { name: "Daily positions" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByRole("group", { name: "Average position for “Stablecoins”" }),
    ).toBeVisible();
  });

  it("says once that a tracked keyword had no impressions in the daily read", async () => {
    const user = userEvent.setup();
    const workspace = searchQueryWorkspace();
    if (!workspace.searchQueries) throw new Error("fixture");
    workspace.searchQueries.keywordSeries = {
      rowLimit: 10_000,
      truncated: false,
      keywords: [
        { keyword: "stablecoin yield", points: [] },
        { keyword: "stablecoin rate", points: [] },
      ],
    };
    workspace.keywords.push({
      ...workspace.keywords[0],
      id: "later-keyword",
      keyword: "stablecoin yield",
    });
    // A ranked keyword keeps its rank in the cell; the line under it says the daily read was empty.
    workspace.keywords.push({
      ...workspace.keywords[0],
      id: "ranked-keyword",
      keyword: "stablecoin rate",
      positionStatus: "ranked",
      position: 4,
    });
    // Not among the listed queries, so the daily read is the only word on it.
    renderWorkspace(workspace);
    await user.click(screen.getByRole("button", { name: /^All\b/ }));
    const table = screen
      .getByRole("columnheader", { name: "Keyword" })
      .closest("table");
    const row = within(table!).getByText("stablecoin yield").closest("tr");
    expect(
      within(row!).getAllByText("No Search Console impressions in any country"),
    ).toHaveLength(1);
    expect(within(row!).queryByText("Not in Search Console's list")).toBeNull();
    expect(
      within(row!).queryByRole("button", { name: "Daily positions" }),
    ).toBeNull();
    const ranked = within(table!).getByText("stablecoin rate").closest("tr");
    expect(within(ranked!).getByText("4")).toBeVisible();
    expect(
      within(ranked!).getAllByText(
        "No Search Console impressions in any country",
      ),
    ).toHaveLength(1);
  });

  it("names the queries' sync only when it differs from the saved Search Console totals", () => {
    // Same sync as the Search Console totals: their card above names the period and sync.
    const view = renderWorkspace(searchQueryWorkspace());
    expect(screen.queryByText(/Last synced/)).toBeNull();
    view.unmount();
    // Queries from an older sync say when they were read.
    const older = searchQueryWorkspace();
    if (!older.searchQueries) throw new Error("fixture");
    older.searchQueries.observedAt = new Date("2026-10-20T12:00:00.000Z");
    const olderView = renderWorkspace(older);
    expect(screen.getByText(/Last synced/)).toBeVisible();
    olderView.unmount();
    // The same sync over another window names its own period.
    const otherWindow = searchQueryWorkspace();
    if (!otherWindow.searchQueries) throw new Error("fixture");
    otherWindow.searchQueries.from = "2026-09-01";
    renderWorkspace(otherWindow);
    expect(screen.getByText(/Last synced/)).toBeVisible();
  });

  it("names the impressions Google listed under no query", () => {
    renderWorkspace(searchQueryWorkspace());
    expect(
      screen.getByText(
        /Google shows the search words for only 40 of your 100 impressions/,
      ),
    ).toBeVisible();
  });

  it("shows the Search Console average for a tracked keyword without a measured position", () => {
    renderWorkspace(searchQueryWorkspace());
    const table = screen
      .getByRole("columnheader", { name: "Keyword" })
      .closest("table");
    const row = within(table!).getByText("Stablecoins").closest("tr");
    expect(within(row!).getByText("3.0 avg. · 12 impressions")).toBeVisible();
    expect(within(row!).getByText(/Search Console average/)).toBeVisible();
    expect(within(row!).queryByText("Not measured")).toBeNull();
    expect(
      within(row!).queryByText("Not among Google's listed searches"),
    ).toBeNull();
  });

  it("shows no Position column where no keyword is found, and names the days of the checks once", () => {
    const { workspace } = savedKeywordWorkspace();
    const missed = (
      patch: Partial<ProjectSeoWorkspace["keywords"][number]>,
    ): ProjectSeoWorkspace["keywords"][number] => ({
      ...workspace.keywords[0],
      saved: false,
      version: 0,
      source: "focus",
      countryCode: "US",
      languageCode: "en",
      device: "desktop",
      position: null,
      positionStatus: "not_in_range",
      checkedResults: 17,
      observedAt: new Date("2026-11-11T00:26:00Z"),
      ...patch,
    });
    // The strategy comes from the newest check of the list.
    workspace.strategy = seoTestStrategy();
    workspace.keywords = [
      missed({
        id: "new",
        keyword: "battery app",
        observationId: workspace.strategy.observationId,
      }),
      missed({
        id: "old",
        keyword: "charge timer",
        observedAt: new Date("2026-10-11T00:26:00Z"),
        observationId: "6d0c7a1e-7f0d-4a53-9f58-7d1f4f0f6a11",
      }),
    ];
    const { unmount } = renderWorkspace(workspace);
    // The result line says once that no keyword is found: a column of "Not found" repeats it on every row.
    expect(screen.queryByRole("columnheader", { name: "Position" })).toBeNull();
    expect(screen.queryByText("Not found")).toBeNull();
    // No row has a place for the day of its check: the line names the oldest and the newest day once.
    expect(
      screen.getByText("Position checks Oct 11 to Nov 11, 2026"),
    ).toBeVisible();
    expect(screen.queryByText(/Last checked/)).toBeNull();
    expect(screen.queryByText(/^Last position check/)).toBeNull();
    // The line dates the check of the strategy too: the open strategy line does not say the day again.
    expect(screen.queryByText(/From the check of/)).toBeNull();
    unmount();
    // The runs row over the tabs names both days: the line names the results alone.
    const run = (observedAt: string) => ({
      observationId: crypto.randomUUID(),
      kind: "audit_full" as const,
      observedAt: new Date(observedAt),
      issues: 0,
      seconds: 60,
    });
    workspace.runs = [run("2026-11-11T00:26:00Z"), run("2026-10-11T00:26:00Z")];
    // Without results to open the words would be no link: the line keeps its dates.
    const untasked = renderWorkspace(workspace);
    expect(
      screen.getByText("Position checks Oct 11 to Nov 11, 2026"),
    ).toBeVisible();
    untasked.unmount();
    workspace.observations = [
      {
        ...seoTestObservation(workspace),
        id: workspace.strategy.observationId,
        sourceTaskId: "task-positions",
      },
    ];
    const named = renderWorkspace(workspace);
    expect(
      screen.getByRole("link", { name: "View the position checks" }),
    ).toHaveAttribute("href", "/tasks/task-positions");
    expect(screen.queryByText(/^Position checks Oct 11/)).toBeNull();
    named.unmount();
    workspace.runs = [];
    workspace.observations = [];
    // A strategy of another check says its own day, also on the day of the list's check: the line is the
    // only link to the results of that check.
    const listCheck = workspace.strategy.observationId;
    const otherCheck = "6d0c7a1e-7f0d-4a53-9f58-7d1f4f0f6a12";
    workspace.strategy = { ...seoTestStrategy(), observationId: otherCheck };
    const other = renderWorkspace(workspace);
    expect(screen.getByText(/From the check of/)).toHaveTextContent(
      "From the check of Nov 11, 2026",
    );
    other.unmount();
    // Two checks of one Task open the same results: the list's date line is the link for both.
    workspace.observations = [listCheck, otherCheck].map((id) => ({
      ...seoTestObservation(workspace),
      id,
      sourceTaskId: "task-1",
    }));
    const oneTask = renderWorkspace(workspace);
    expect(screen.queryByText(/From the check of/)).toBeNull();
    oneTask.unmount();
    workspace.observations = [];
    workspace.strategy = null;
    // A read without a depth gives no depth sentence; the result line still says that no keyword is found.
    workspace.keywords = [
      missed({ id: "new", keyword: "battery app", checkedResults: null }),
    ];
    renderWorkspace(workspace);
    expect(screen.queryByRole("columnheader", { name: "Position" })).toBeNull();
    expect(screen.queryByText(/the check read the first/)).toBeNull();
    expect(screen.getByText("0 of 1 keyword ranking")).toBeVisible();
    cleanup();
    // The tracking sentence stands over rows with a Track button: without a row it has no place.
    workspace.keywords = [];
    renderWorkspace(workspace);
    expect(screen.getByRole("heading", { name: "Keywords" })).toBeVisible();
    expect(screen.queryByText(/Track one to see/)).toBeNull();
    cleanup();
    // It names the next position check too: it has no place where no position check can run.
    // The Ideas list follows the same rule.
    workspace.keywords = [
      missed({ id: "new", keyword: "battery app", checkedResults: null }),
      missed({
        id: "gap",
        keyword: "battery widget",
        source: "gap",
        positionStatus: "unavailable",
        device: null,
        checkedResults: null,
      }),
    ];
    workspace.availableActions = {
      ...workspace.availableActions,
      canUsePaidSearchData: false,
    };
    renderWorkspace(workspace);
    expect(screen.getByText("battery app")).toBeVisible();
    expect(screen.queryByText(/Track one to see/)).toBeNull();
    cleanup();
    // A reader who cannot edit has no Track button, so no sentence about it.
    workspace.availableActions = {
      ...workspace.availableActions,
      canUsePaidSearchData: true,
      canEdit: false,
    };
    renderWorkspace(workspace);
    expect(screen.getByText("battery app")).toBeVisible();
    expect(screen.queryByText(/Track one to see/)).toBeNull();
  });

  it("opens the paid check positions and SERP marks of a keyword", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    const read = (day: string, position: number | null) => ({
      observedAt: new Date(`${day}T08:00:00Z`),
      // One observation per check.
      observationId: `observation-${day}`,
      position,
      positionStatus:
        position === null ? ("not_in_range" as const) : ("ranked" as const),
      device: "desktop" as const,
    });
    workspace.keywords.push(
      seoTestKeyword({
        positionHistory: [read("2026-10-01", 9), read("2026-10-08", 4)],
      }),
    );
    const check = (day: string, aiOverview: { shown: boolean } | null) => ({
      observedAt: new Date(`${day}T08:00:00Z`),
      // One observation per check.
      observationId: `observation-${day}`,
      pages: [0],
      itemTypes: ["organic", "video"],
      aiOverview: aiOverview && {
        ...aiOverview,
        asyncLoaded: true,
        citedDomains: [],
        pageCited: false,
      },
      featured: null,
      paaOwned: false,
      suspect: false,
    });
    workspace.serpHistory = [
      {
        keyword: "battery app",
        device: "desktop",
        countryCode: "US",
        languageCode: "en",
        pageUrls: ["https://example.com/"],
        points: [
          check("2026-10-01", null),
          check("2026-10-08", { shown: false }),
        ],
      },
    ];
    renderWorkspace(workspace);
    await user.click(screen.getByRole("button", { name: "History" }));
    expect(
      screen.getByRole("group", {
        name: "Desktop: position in paid checks for “battery app”",
      }),
    ).toBeVisible();
    // A read that did not ask for an AI Overview never says there was none.
    const marks = screen
      .getByRole("columnheader", { name: "AI Overview" })
      .closest("table");
    // Newest check first; the first cell of a row is its AI Overview.
    const [, newest, oldest] = within(marks!).getAllByRole("row");
    expect(newest).toHaveTextContent("Oct 8, 2026");
    expect(within(newest).getAllByRole("cell")[0]).toHaveTextContent("None");
    expect(oldest).toHaveTextContent("Oct 1, 2026");
    expect(within(oldest).getAllByRole("cell")[0]).toHaveTextContent(
      "AI Overview not checked",
    );
    expect(within(oldest).getAllByRole("cell")[3]).toHaveTextContent("Videos");
    // Without a Search Console sync there is no daily average to set next to it.
    expect(
      screen.queryByText("Search Console average position, daily"),
    ).toBeNull();
  });

  it("shows the estimated share of voice of the newest week with its change", async () => {
    const workspace = seoTestWorkspace();
    workspace.shareOfVoice = {
      ctrSource: "awr-2026-07",
      weeks: [
        {
          weekStart: "2026-09-28",
          reads: 3,
          site: 0.1,
          competitors: [{ domain: "rival.test", share: 0.3 }],
          others: 0.6,
          unattributed: 0,
        },
        {
          weekStart: "2026-10-05",
          reads: 4,
          site: 0.25,
          competitors: [{ domain: "rival.test", share: 0.3 }],
          others: 0.45,
          unattributed: 0,
        },
      ],
    };
    function CompetitorsHarness() {
      const model = useSeoWorkspace(workspace);
      return <SeoCompetitorsTab model={model} />;
    }
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(workspace)),
    );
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
            <CompetitorsHarness />
          </NuqsTestingAdapter>
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    const card = screen
      .getByRole("heading", { name: "Estimated share of search clicks" })
      .closest("section");
    expect(card).toHaveTextContent("Week of Oct 5, 2026 · 4 keyword reads");
    expect(
      within(card!).getByText("Your pages").closest("li"),
    ).toHaveTextContent("25%+15 pts");
    expect(
      within(card!).getByText("rival.test").closest("li"),
    ).toHaveTextContent("30%0 pts");
  });

  it("keeps the history of a device the newest check did not read", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    const read = (day: string, position: number) => ({
      observedAt: new Date(`${day}T08:00:00Z`),
      observationId: "observation-old",
      position,
      positionStatus: "ranked" as const,
      device: "desktop" as const,
    });
    // The newest check read mobile only; desktop's reads are from older checks.
    workspace.keywords.push(
      seoTestKeyword({
        id: "mobile-now",
        device: "mobile",
        observationId: "observation-new",
        observedAt: new Date("2026-10-15T08:00:00Z"),
        positionHistory: [
          {
            ...read("2026-10-15", 3),
            device: "mobile",
            observationId: "observation-new",
          },
        ],
      }),
      seoTestKeyword({
        id: "desktop-before",
        observationId: "observation-old",
        positionHistory: [read("2026-10-01", 9), read("2026-10-08", 4)],
      }),
    );
    workspace.serpHistory = [
      {
        keyword: "battery app",
        device: "desktop",
        countryCode: "US",
        languageCode: "en",
        pageUrls: ["https://example.com/"],
        points: [
          {
            observedAt: new Date("2026-10-08T08:00:00Z"),
            observationId: "observation-old",
            pages: [0],
            itemTypes: ["organic"],
            aiOverview: null,
            featured: null,
            paaOwned: false,
            suspect: false,
          },
        ],
      },
    ];
    renderWorkspace(workspace);
    await user.click(screen.getByRole("button", { name: "History" }));
    expect(
      screen.getByRole("group", {
        name: "Desktop: position in paid checks for “battery app”",
      }),
    ).toBeVisible();
    const marks = screen
      .getByRole("columnheader", { name: "AI Overview" })
      .closest("table");
    expect(within(marks!).getAllByRole("row")).toHaveLength(2);
  });

  it("keeps two checks read at the same time apart in the SERP marks", async () => {
    const user = userEvent.setup();
    const errors = vi.spyOn(console, "error");
    const workspace = seoTestWorkspace();
    workspace.keywords.push(seoTestKeyword());
    const check = (observationId: string, shown: boolean | null) => ({
      observedAt: new Date("2026-10-08T08:00:00Z"),
      observationId,
      pages: [0],
      itemTypes: ["organic"],
      aiOverview:
        shown === null
          ? null
          : { shown, asyncLoaded: true, citedDomains: [], pageCited: false },
      featured: null,
      paaOwned: false,
      suspect: false,
    });
    workspace.serpHistory = [
      {
        keyword: "battery app",
        device: "desktop",
        countryCode: "US",
        languageCode: "en",
        pageUrls: ["https://example.com/"],
        points: [check("observation-a", true), check("observation-b", null)],
      },
    ];
    renderWorkspace(workspace);
    await user.click(screen.getByRole("button", { name: "History" }));
    const marks = screen
      .getByRole("columnheader", { name: "AI Overview" })
      .closest("table");
    expect(within(marks!).getAllByRole("row")).toHaveLength(3);
    expect(
      errors.mock.calls.filter((call) => String(call[0]).includes("same key")),
    ).toEqual([]);
    errors.mockRestore();
  });

  it("focuses Ranked by default when a subset ranks, scans all keywords on search, and opens single-check history snapshots", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    const checkedAt = new Date("2026-11-28T08:00:00Z");
    workspace.keywords.push(
      seoTestKeyword({
        id: "ranked-mobile",
        keyword: "battery health app",
        device: "mobile",
        position: 11,
        positionStatus: "ranked",
        observedAt: checkedAt,
        positionHistory: [
          {
            observedAt: checkedAt,
            observationId: "obs-1",
            position: 11,
            positionStatus: "ranked",
            device: "mobile",
            checkedResults: 20,
          },
        ],
      }),
      seoTestKeyword({
        id: "ranked-desktop",
        keyword: "battery health app",
        device: "desktop",
        position: 12,
        positionStatus: "ranked",
        observedAt: checkedAt,
        positionHistory: [
          {
            observedAt: checkedAt,
            observationId: "obs-1",
            position: 12,
            positionStatus: "ranked",
            device: "desktop",
            checkedResults: 20,
          },
        ],
      }),
      seoTestKeyword({
        id: "unranked-one",
        keyword: "macbook charger guide",
        device: "mobile",
        position: null,
        positionStatus: "not_in_range",
        checkedResults: 20,
        observedAt: checkedAt,
      }),
      ...Array.from({ length: 20 }, (_, index) =>
        seoTestKeyword({
          id: `unranked-extra-${index}`,
          keyword: `extra keyword ${index + 1}`,
          device: "mobile",
          position: null,
          positionStatus: "not_in_range",
          checkedResults: 20,
          observedAt: checkedAt,
        }),
      ),
    );
    renderWorkspace(workspace);
    expect(screen.getByText("1 of 22 keywords ranking")).toBeVisible();
    // Ranked is selected by default so the ranking keyword leads without 197 Not-found rows.
    expect(screen.getByRole("button", { name: /^Ranked\b/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByText("battery health app")).toBeVisible();
    expect(screen.queryByText("macbook charger guide")).toBeNull();

    // Even a single-check ranked keyword opens a clean history snapshot panel.
    await user.click(screen.getByRole("button", { name: "History" }));
    expect(
      screen.getByText(
        "1 check recorded so far. Future checks will plot position movement over time.",
      ),
    ).toBeVisible();

    // Active search scans across all tracked keywords, including unranked ones, and hides status pills.
    const search = document.getElementById("seo-keyword-search");
    if (!search) throw new Error("Keyword search missing");
    await user.type(search, "macbook charger");
    expect(screen.getByText("macbook charger guide")).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Ranked\b/ })).toBeNull();

    // Clearing search restores the Ranked focus and status pills.
    await user.clear(search);
    expect(screen.getByRole("button", { name: /^Ranked\b/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.queryByText("macbook charger guide")).toBeNull();
  });
});

describe("Keyword exports", () => {
  // happy-dom applies no Tailwind: a list switched away is a `hidden` ancestor, so only the list in view counts.
  const shownMenus = (name: string) =>
    screen
      .queryAllByRole("button", { name })
      .filter((button) => !button.closest(".hidden"));
  async function copyFrom(
    user: ReturnType<typeof userEvent.setup>,
    menu: HTMLElement,
  ) {
    await user.click(menu);
    await user.click(
      await screen.findByRole("menuitem", { name: "Copy to a table" }),
    );
    await waitFor(() => expect(tables.batch).toHaveBeenCalledOnce());
    const [, batch] = tables.batch.mock.calls[0] as unknown as [
      string,
      { insert: { values: Record<string, unknown> }[] },
    ];
    return batch.insert.flatMap((row) => Object.values(row.values));
  }

  it("offers a keyword tracked by hand, never checked, as a CSV and as a Table", async () => {
    const user = userEvent.setup();
    const { workspace } = savedKeywordWorkspace();
    renderWorkspace(workspace);
    await user.click(
      await screen.findByRole("button", { name: "Export: Keywords" }),
    );
    expect(
      await screen.findByRole("menuitem", { name: "Download CSV" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "Copy to a table" }),
    ).toBeInTheDocument();
  });

  /** A checked keyword and one idea, "battery saver": both lists have rows. */
  function bothLists() {
    const { workspace } = savedKeywordWorkspace();
    workspace.keywords.push(
      seoTestKeyword({
        keyword: "battery saver",
        source: "gap",
        saved: false,
        volume: 300,
        position: null,
        positionStatus: "unavailable",
        observedAt: null,
        observationId: null,
        device: null,
      }),
    );
    return workspace;
  }

  it("keeps a copy in flight busy when the list switches, so it cannot start twice", async () => {
    let finish: (table: { id: string }) => void = () => {};
    tables.create.mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );
    const user = userEvent.setup();
    renderWorkspace(bothLists());
    await screen.findByRole("button", { name: "Tracked", pressed: true });
    const menu = shownMenus("Export: Keywords")[0];
    await user.click(menu);
    await user.click(
      await screen.findByRole("menuitem", { name: "Copy to a table" }),
    );
    await user.click(screen.getByRole("button", { name: "Ideas" }));
    await user.click(screen.getByRole("button", { name: "Tracked" }));
    expect(menu).toHaveAttribute("aria-busy", "true");
    await user.click(menu);
    expect(
      await screen.findByRole("menuitem", { name: "Copy to a table" }),
    ).toHaveAttribute("aria-disabled", "true");
    act(() => finish({ id: "table-1" }));
    await waitFor(() => expect(tables.batch).toHaveBeenCalledOnce());
    expect(tables.create).toHaveBeenCalledOnce();
  });

  it("gives each list its own export: the keywords hold the checked keywords, the ideas the ideas", async () => {
    const workspace = bothLists();
    const user = userEvent.setup();
    const view = renderWorkspace(workspace);
    await screen.findByRole("button", { name: "Tracked", pressed: true });
    expect(shownMenus("Export: Keyword ideas")).toHaveLength(0);
    const keywords = await copyFrom(user, shownMenus("Export: Keywords")[0]);
    expect(keywords).not.toContain("battery saver");
    // The Table copy keeps the Difficulty the list shows; the CSV keeps its old columns.
    const [created] = tables.create.mock.calls[0] as unknown as [
      { columns: { name: string }[] },
    ];
    expect(created.columns.map((column) => column.name)).toContain(
      "Difficulty",
    );
    view.unmount();
    tables.batch.mockClear();
    renderWorkspace(workspace);
    await user.click(await screen.findByRole("button", { name: "Ideas" }));
    expect(shownMenus("Export: Keywords")).toHaveLength(0);
    const ideas = await copyFrom(user, shownMenus("Export: Keyword ideas")[0]);
    expect(ideas).toContain("battery saver");
  });
});
