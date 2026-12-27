import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SeoResultMessagesProvider } from "@/i18n/use-seo-result-translations";
import deMessages from "../../../../../messages/de.json";
import messages from "../../../../../messages/en.json";
import { SeoKeywordIdeas } from "./seo-keyword-ideas";
import { keywordGroups, type SeoKeywordGroup } from "./seo-keyword-rows-model";
import {
  seoTestKeyword,
  seoTestStrategy,
  seoTestWorkspace,
} from "./seo-test-fixture";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));

type Keyword = ProjectSeoWorkspace["keywords"][number];

afterEach(cleanup);

/** Clicks now and at the first-page places, with `extra` more at position 10 and twice that at position 3. */
function clicks(extra: number) {
  return { now: 0, top10: extra, top3: extra * 2, top1: extra * 3 };
}

/** A keyword a check lists without a position read. */
function idea(keyword: string, patch: Partial<Keyword> = {}): Keyword {
  return seoTestKeyword({
    id: keyword,
    keyword,
    source: "opportunity",
    saved: false,
    version: 0,
    device: null,
    position: null,
    positionStatus: "unavailable",
    checkedResults: null,
    observationId: null,
    observedAt: null,
    ...patch,
  });
}

const APP = "mac app battery health";
const CYCLES = "battery cycle count on macbook";
const ZERO = "zero traffic";
const POPULAR = "popular unmeasured query";
const UNKNOWN = "unknown traffic";
const ideas = keywordGroups([
  idea(CYCLES, { volume: 480, difficulty: 0, clicks: clicks(4) }),
  idea(APP, {
    volume: 110,
    difficulty: 4,
    conversion: "high",
    // 6 more clicks at position 3 clears the floor of 5.
    clicks: clicks(3),
  }),
  idea(ZERO, { volume: 0, difficulty: 2, clicks: clicks(0) }),
  idea(POPULAR, { volume: 960 }),
  idea(UNKNOWN),
]).ideas;

/** A workspace whose audit found article ideas. */
function withArticleIdeas() {
  const data = seoTestWorkspace();
  data.strategy = {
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
  return data;
}

const RESTORE = "Restore recommended order";
const NO_ESTIMATES =
  "No idea with a high chance to convert and low competition has a click estimate yet.";
const SEARCHES = /Est. searches a month/;
const GAIN = /Est\. gain at #10/;

const model = {
  data: seoTestWorkspace(),
  pending: false,
  keywordSearch: "",
  openChat: vi.fn(),
  toggleKeyword: vi.fn(),
} as unknown as SeoWorkspaceModel;

function renderIdeas(ideas: SeoKeywordGroup[], viewer = model) {
  render(
    <NuqsTestingAdapter hasMemory>
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <SeoKeywordIdeas ideas={ideas} model={viewer} />
      </NextIntlClientProvider>
    </NuqsTestingAdapter>,
  );
  return screen.getByRole("table");
}

/** The keywords of the rows in view, top to bottom. */
function order(table: HTMLElement) {
  return bodyRows(table).map(
    (row) => within(row).getByRole("button", { expanded: false }).textContent,
  );
}

function bodyRows(table: HTMLElement) {
  return within(table).getAllByRole("row").slice(1);
}

function column(table: HTMLElement, name: RegExp) {
  return within(table).getByRole("columnheader", { name });
}

function sortButton(table: HTMLElement, name: RegExp) {
  return within(column(table, name)).getByRole("button", { name });
}

describe("SEO keyword idea sorting", () => {
  it("says when every click estimate is missing", () => {
    // Assessed ideas: an unassessed list names that cause first.
    const table = renderIdeas(
      keywordGroups([
        idea(APP, { conversion: "high", difficulty: 4 }),
        idea(CYCLES, { conversion: "high", difficulty: 0 }),
      ]).ideas,
    );
    expect(
      within(table).queryByRole("columnheader", { name: GAIN }),
    ).toBeNull();
    expect(screen.getByText(NO_ESTIMATES)).toBeVisible();
  });

  it("names missing estimates from the matched ideas that pass fit and competition", () => {
    // A low-fit match has an estimate, and a recommended idea sits outside the search: neither explains why the
    // easy match is not recommended.
    const matches = keywordGroups([
      idea(CYCLES, { conversion: "high", difficulty: 0 }),
      idea(ZERO, { conversion: "low", difficulty: 2, clicks: clicks(3) }),
    ]).ideas;
    const outside = keywordGroups([
      idea(APP, { conversion: "high", difficulty: 4, clicks: clicks(3) }),
    ]).ideas;
    render(
      <NuqsTestingAdapter hasMemory>
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <SeoKeywordIdeas
            ideas={matches}
            comparisonIdeas={[...matches, ...outside]}
            model={{ ...model, data: withArticleIdeas() }}
            onArticleIdeas={vi.fn()}
          />
        </NextIntlClientProvider>
      </NuqsTestingAdapter>,
    );
    expect(screen.getByText(NO_ESTIMATES)).toBeVisible();
    expect(screen.queryByText(/room to gain/)).toBeNull();
    // The audit has a recommended idea: the topic is not difficult, and the article ideas stay out of the way.
    expect(screen.queryByText("No recommendations")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Show the article ideas" }),
    ).toBeNull();
  });

  it.each([
    ["no", 0],
    ["a small", 2],
  ])(
    "names too few clicks when an easy, high-fit idea has %s measured gain",
    (_, extra) => {
      renderIdeas(
        keywordGroups([
          idea(CYCLES, { conversion: "high", difficulty: 0 }),
          idea(APP, {
            conversion: "high",
            difficulty: 4,
            clicks: clicks(extra),
          }),
        ]).ideas,
      );
      expect(screen.getByText(/room to gain/)).toBeVisible();
      expect(screen.queryByText(NO_ESTIMATES)).toBeNull();
    },
  );

  it("gives the article ideas link in the app language when estimates are missing", async () => {
    const user = userEvent.setup();
    const onArticleIdeas = vi.fn();
    const data = withArticleIdeas();
    render(
      <NuqsTestingAdapter hasMemory>
        <NextIntlClientProvider
          locale="de"
          messages={deMessages}
          timeZone="UTC"
        >
          <SeoResultMessagesProvider messages={messages.App.Seo}>
            <SeoKeywordIdeas
              ideas={
                keywordGroups([
                  idea(CYCLES, { conversion: "high", difficulty: 0 }),
                ]).ideas
              }
              model={{ ...model, data }}
              onArticleIdeas={onArticleIdeas}
            />
          </SeoResultMessagesProvider>
        </NextIntlClientProvider>
      </NuqsTestingAdapter>,
    );
    expect(
      screen.getByText(deMessages.App.Seo.keywords.shortlist.missingEstimate),
    ).toBeVisible();
    expect(
      screen.getByText(deMessages.App.Seo.keywords.shortlist.noEstimates),
    ).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "Artikelideen anzeigen" }),
    );
    expect(onArticleIdeas).toHaveBeenCalledOnce();
  });

  it.each([
    {
      header: SEARCHES,
      direction: "descending",
      first: [POPULAR, CYCLES, APP, ZERO, UNKNOWN],
      reverse: [ZERO, APP, CYCLES, POPULAR, UNKNOWN],
    },
    {
      header: GAIN,
      direction: "descending",
      first: [CYCLES, APP, ZERO, POPULAR, UNKNOWN],
      reverse: [ZERO, APP, CYCLES, POPULAR, UNKNOWN],
    },
    {
      header: /Difficulty/,
      direction: "ascending",
      first: [CYCLES, ZERO, APP, POPULAR, UNKNOWN],
      reverse: [APP, ZERO, CYCLES, POPULAR, UNKNOWN],
    },
  ])(
    "sorts all ideas by $header, including folded rows, then restores the default",
    async ({ header, direction, first, reverse }) => {
      const user = userEvent.setup();
      const table = renderIdeas(ideas);
      expect(order(table)).toEqual([APP]);

      await user.click(sortButton(table, header));
      expect(column(table, header)).toHaveAttribute("aria-sort", direction);
      // A sort swaps the rows in view and keeps how many show.
      expect(order(table)).toEqual([first[0]]);
      await user.click(
        screen.getByRole("button", { name: "Show 4 more ideas" }),
      );
      expect(order(table)).toEqual(first);
      expect(
        within(table).getByText("Recommended").closest("tr"),
      ).toHaveTextContent(APP);

      await user.click(sortButton(table, header));
      expect(column(table, header)).toHaveAttribute(
        "aria-sort",
        direction === "ascending" ? "descending" : "ascending",
      );
      expect(order(table)).toEqual(reverse);
      await user.click(screen.getByRole("button", { name: "Show less" }));
      expect(order(table)).toEqual([reverse[0]]);
      await user.click(screen.getByRole("button", { name: RESTORE }));
      expect(order(table)).toEqual([APP]);
      expect(sortButton(table, /Keyword/)).toHaveFocus();
      expect(column(table, header)).not.toHaveAttribute("aria-sort");
    },
  );

  it("sorts alphabetically and uses the page to break keyword ties", async () => {
    const user = userEvent.setup();
    const data = seoTestWorkspace();
    const [home] = data.pages;
    data.pages.push({
      ...home,
      id: crypto.randomUUID(),
      url: "https://example.com/guide",
      label: "https://example.com/guide",
      relationship: "related",
      relatedToPageId: home.id,
    });
    data.scope.pageIds = data.pages.map((page) => page.id);
    const table = renderIdeas(
      keywordGroups([
        idea("zebra guide", { volume: 100 }),
        idea("aardvark tips", { volume: 100 }),
        idea("battery guide", {
          id: "battery guide on the guide",
          volume: 100,
          pageUrl: "https://example.com/guide",
        }),
        idea("battery guide", { volume: 100 }),
      ]).ideas,
      { ...model, data } as SeoWorkspaceModel,
    );
    expect(column(table, /Keyword and its page/)).toBeVisible();

    await user.click(sortButton(table, /Keyword and its page/));
    const rows = bodyRows(table);
    expect(order(table)).toEqual([
      "aardvark tips",
      "battery guide",
      "battery guide",
      "zebra guide",
    ]);
    // The same keyword on two pages: the page address breaks the tie.
    expect(rows[1]).not.toHaveTextContent("/guide");
    expect(rows[2]).toHaveTextContent("/guide");
  });
});

it("lets phone readers sort all ideas by gain and restore the recommendation", async () => {
  const user = userEvent.setup();
  renderIdeas(ideas);
  const sort = screen.getByRole("combobox", { name: "Sort by" });
  await user.click(sort);
  await user.click(
    screen.getByRole("option", { name: "Est. gain at #10, highest first" }),
  );
  const first = within(screen.getByRole("table")).getAllByRole("row")[1];
  expect(first).toHaveTextContent("battery cycle count on macbook");
  await user.click(sort);
  await user.click(screen.getByRole("option", { name: "Recommended order" }));
  expect(screen.queryByText("battery cycle count on macbook")).toBeNull();
  expect(
    screen.getByRole("button", { name: "mac app battery health" }),
  ).toBeVisible();
});

it.each(["filter", "track"])(
  "keeps the phone sort selector when %s leaves one idea",
  async (operation) => {
    const user = userEvent.setup();
    const view = (matches: SeoKeywordGroup[]) => (
      <NuqsTestingAdapter hasMemory>
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <SeoKeywordIdeas
            ideas={matches}
            comparisonIdeas={operation === "filter" ? ideas : matches}
            model={model}
          />
        </NextIntlClientProvider>
      </NuqsTestingAdapter>
    );
    const { rerender } = render(view(ideas));
    const sort = screen.getByRole("combobox", { name: "Sort by" });
    await user.click(sort);
    await user.click(
      screen.getByRole("option", { name: "Est. gain at #10, highest first" }),
    );
    // The idea left in view has no click estimate.
    rerender(
      view(
        ideas
          .filter((idea) => idea.lead.keyword === CYCLES)
          .map((idea) => ({ ...idea, clicks: null })),
      ),
    );
    expect(sort).toHaveTextContent("Est. gain at #10, highest first");
    await user.click(sort);
    await user.click(screen.getByRole("option", { name: "Recommended order" }));
    expect(screen.getByRole("combobox", { name: "Sort by" })).toBe(sort);
    // A search keeps the market's columns: the gain sort stays on offer.
    await user.click(sort);
    const gain = screen.queryByRole("option", {
      name: "Est. gain at #10, highest first",
    });
    if (operation === "filter") expect(gain).toBeInTheDocument();
    else expect(gain).toBeNull();
  },
);

it("lists only the recommended ideas, and their file says so", async () => {
  const user = userEvent.setup();
  const table = renderIdeas(ideas);
  const filter = screen.getByRole("group", { name: "Filter keyword ideas" });
  await user.click(
    within(filter).getByRole("button", { name: "Recommended 1" }),
  );
  expect(order(table)).toEqual([APP]);
  // The hint speaks for ideas without an estimate, not for recommended ones.
  expect(
    screen.queryByText(/^We haven’t estimated conversion potential/),
  ).toBeNull();
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:ideas");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => {});
  await user.click(
    screen.getByRole("button", { name: "Export: Keyword ideas" }),
  );
  await user.click(
    await screen.findByRole("menuitem", { name: "Download CSV" }),
  );
  expect((click.mock.contexts[0] as HTMLAnchorElement).download).toMatch(
    /^keyword-ideas-recommended-\d{4}-\d{2}-\d{2}\.csv$/,
  );
});

it("opens with the sort a shared link names, and restoring clears it from the link", async () => {
  const user = userEvent.setup();
  const onUrlUpdate = vi.fn();
  render(
    <NuqsTestingAdapter
      hasMemory
      searchParams="?ideaSort=volume:desc"
      onUrlUpdate={onUrlUpdate}
    >
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <SeoKeywordIdeas ideas={ideas} model={model} />
      </NextIntlClientProvider>
    </NuqsTestingAdapter>,
  );
  const table = screen.getByRole("table");
  expect(order(table)[0]).toBe(POPULAR);
  await user.click(screen.getByRole("button", { name: RESTORE }));
  expect(order(table)[0]).toBe(APP);
  expect(
    onUrlUpdate.mock.lastCall?.[0].searchParams.get("ideaSort"),
  ).toBeNull();
  await user.click(sortButton(table, SEARCHES));
  const link = onUrlUpdate.mock.lastCall?.[0].searchParams;
  expect(link.get("ideaSort")).toBe("volume:desc");
  // The sort names its section: a tracked idea must not turn the link into one for Keywords.
  expect(link.get("keywords")).toBe("ideas");
  expect(link.get("rankings")).toBeNull();
});

describe("SEO keyword ideas toolbar, seasonal highlight, and Actions handoff", () => {
  it("embeds the search filter inside the Ideas toolbar when at least 20 ideas exist", () => {
    const many = keywordGroups(
      Array.from({ length: 20 }, (_, index) =>
        idea(`battery idea ${index}`, { volume: 100 + index }),
      ),
    ).ideas;
    renderIdeas(many, {
      ...model,
      setKeywordSearch: vi.fn(),
    } as unknown as SeoWorkspaceModel);
    expect(screen.getByPlaceholderText("Filter keyword ideas")).toBeVisible();
  });

  it("keeps the inline search box and empty state visible when a search matches zero ideas", () => {
    const many = keywordGroups(
      Array.from({ length: 20 }, (_, index) =>
        idea(`battery idea ${index}`, { volume: 100 + index }),
      ),
    ).ideas;
    render(
      <NuqsTestingAdapter>
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <SeoKeywordIdeas
            ideas={[]}
            comparisonIdeas={many}
            model={
              {
                ...model,
                keywordSearch: "zzz-no-match",
                setKeywordSearch: vi.fn(),
              } as unknown as SeoWorkspaceModel
            }
          />
        </NextIntlClientProvider>
      </NuqsTestingAdapter>,
    );
    expect(screen.getByPlaceholderText("Filter keyword ideas")).toBeVisible();
    expect(screen.getByText(messages.App.Seo.keywords.noMatch)).toBeVisible();
  });

  it("counts active seasonal ideas in Recommended, highlights them, and links moves to Actions", async () => {
    const user = userEvent.setup();
    const setFilters = vi.fn();
    const data = seoTestWorkspace();
    data.seasonalIdeas = [
      {
        keyword: "macbook winter battery",
        audience: "mac users",
        country: "US",
        language: "en",
        url: data.pages[0].url,
        asOf: new Date("2026-11-01T00:00:00Z"),
        pageQuote: "Prepare your MacBook battery for winter.",
        action: "investigate_angle",
        event: null,
        limitations: [],
        comparison: null,
        windows: [
          {
            targetPeriod: "2026-11",
            historicalPeriod: "2025-11",
            historicalVolume: 1200,
            baselineMedian: 300,
          },
        ],
      },
    ];
    // A seasonal move whose keyword is no idea: it has no row, so the strip names it.
    data.seasonalIdeas.push({
      ...data.seasonalIdeas[0],
      keyword: "macbook spring cleaning",
    });
    const moveIdeas = keywordGroups([
      idea("macbook winter battery", {
        volume: 1200,
        difficulty: 45,
        conversion: "medium",
      }),
      idea("macbook battery feature", {
        volume: 800,
        difficulty: 12,
        conversion: "high",
        feature: "Cycle count",
        observationId: "obs-1",
        clicks: clicks(15),
      }),
      idea("other low query", {
        volume: 100,
        difficulty: 70,
        conversion: "low",
      }),
    ]).ideas;
    render(
      <NuqsTestingAdapter hasMemory>
        <NextIntlClientProvider
          locale="en"
          messages={messages}
          now={new Date("2026-11-10T12:00:00Z")}
          timeZone="UTC"
        >
          <SeoKeywordIdeas
            ideas={moveIdeas}
            model={
              {
                ...model,
                data,
                setFilters,
              } as unknown as SeoWorkspaceModel
            }
          />
        </NextIntlClientProvider>
      </NuqsTestingAdapter>,
    );

    // Content planning cards no longer sit above the Ideas table.
    expect(screen.queryByText("Next content move")).toBeNull();
    // Seasonal idea is counted inside Recommended alongside the standard recommended idea.
    const filter = screen.getByRole("group", { name: "Filter keyword ideas" });
    expect(
      within(filter).getByRole("button", { name: "Recommended 2" }),
    ).toBeVisible();
    expect(screen.getByText("Includes 1 seasonal")).toBeVisible();

    const seasonalRow = screen
      .getByRole("button", { name: "macbook winter battery" })
      .closest("tr")!;
    expect(seasonalRow).toHaveAttribute("data-seasonal", "now");
    await user.click(
      within(seasonalRow).getByRole("button", {
        name: "Seasonal · prepare now",
      }),
    );
    expect(setFilters).toHaveBeenCalledWith({
      tab: "actions",
      actions: "content",
    });

    // The pill names the timing only; the row's details say why the idea is seasonal.
    await user.click(
      within(seasonalRow).getByRole("button", {
        name: "macbook winter battery",
      }),
    );
    expect(screen.getByText("Why this idea is seasonal")).toBeVisible();
    expect(
      screen.getByText("Start the draft now for November 2026"),
    ).toBeVisible();
    expect(
      screen.getByText(
        "Searches rose 300% above a typical month in November 2025. This is one year of data, so the rise may not repeat.",
      ),
    ).toBeVisible();

    const contentRow = screen
      .getByRole("button", { name: "macbook battery feature" })
      .closest("tr")!;
    await user.click(
      within(contentRow).getByRole("button", { name: "Content move" }),
    );
    expect(setFilters).toHaveBeenCalledTimes(2);

    const strip = screen.getByTestId("seo-ideas-moves-strip");
    expect(strip).toHaveTextContent(
      "3 content & seasonal moves ready to brief",
    );
    expect(strip).toHaveTextContent("macbook spring cleaningprepare now");
    expect(strip).not.toHaveTextContent("macbook winter battery");
    await user.click(
      within(strip).getByRole("button", { name: "View in actions" }),
    );
    expect(setFilters).toHaveBeenCalledTimes(3);
  });

  it("explains a seasonal idea without a window month and names no month to prepare for", async () => {
    const user = userEvent.setup();
    const data = seoTestWorkspace();
    data.seasonalIdeas = [
      {
        keyword: "macbook winter battery",
        audience: "mac users",
        country: "US",
        language: "en",
        url: data.pages[0].url,
        asOf: new Date("2026-11-01T00:00:00Z"),
        pageQuote: "Prepare your MacBook battery for winter.",
        action: "investigate_angle",
        event: null,
        limitations: [],
        comparison: null,
        windows: [],
        observedMonths: [
          { period: "2025-12", volume: 40 },
          { period: "2026-10", volume: 0 },
        ],
      },
    ];
    render(
      <NuqsTestingAdapter hasMemory>
        <NextIntlClientProvider
          locale="en"
          messages={messages}
          now={new Date("2026-11-10T12:00:00Z")}
          timeZone="UTC"
        >
          <SeoKeywordIdeas
            ideas={
              keywordGroups([
                idea("macbook winter battery", {
                  volume: 1200,
                  difficulty: 45,
                  conversion: "medium",
                }),
              ]).ideas
            }
            model={{ ...model, data } as unknown as SeoWorkspaceModel}
          />
        </NextIntlClientProvider>
      </NuqsTestingAdapter>,
    );
    await user.click(
      screen.getByRole("button", { name: "macbook winter battery" }),
    );
    expect(screen.getByText("Why this idea is seasonal")).toBeVisible();
    expect(
      screen.getByText(
        "Last year, local searches did not rise clearly in this month or the next three.",
      ),
    ).toBeVisible();
    // No window month: "Prepare in November 2026 for ." would end on nothing.
    expect(screen.queryByText(/^Prepare in /)).toBeNull();
  });
});
