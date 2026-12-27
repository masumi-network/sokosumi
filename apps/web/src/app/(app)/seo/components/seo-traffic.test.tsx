import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { nextDynamicLoaded } from "@sokosumi/lazy-chunk/next-dynamic-test";
import { SEO_STATISTICS_SEARCH_CONSOLE_FINAL_DATA_NOTE } from "@sokosumi/utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createFormats } from "@/i18n/time-format";
import messages from "../../../../../messages/en.json";
import { SeoSiteTrafficPages, SeoSiteTrafficTrend } from "./seo-site-traffic";
import {
  SEO_TEST_PROJECT,
  seoTestMetric,
  seoTestWorkspace,
} from "./seo-test-fixture";
import { seoKeyEvents } from "./seo-traffic-model";
import { SeoWorkspace } from "./seo-workspace";

// The workspace loads its tabs and dialogs on their own chunks; these tests read them in the first render.
vi.mock("next/dynamic", () => import("@sokosumi/lazy-chunk/next-dynamic-test"));
beforeAll(nextDynamicLoaded);

const { mutate } = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock("@/lib/actions/seo/action", () => ({ mutateSeo: mutate }));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: { session: { activeOrganizationId: "org" }, user: { id: "owner" } },
  }),
}));
vi.mock("next/navigation", async () => ({
  ...(await vi.importActual<typeof import("next/navigation")>(
    "next/navigation",
  )),
  useRouter: () => ({ push: vi.fn() }),
}));

const clients: QueryClient[] = [];
/** Workspace reads of the current test, and a wait the traffic route does before it answers. */
let workspaceReads = 0;
let beforeTraffic: (() => Promise<void>) | undefined;
function renderTraffic(
  workspace: ProjectSeoWorkspace,
  searchParams = "",
  searchConnected = false,
  searchConsoleStatus?: Promise<Response>,
  propertyIds?: string[],
) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 0, gcTime: Number.POSITIVE_INFINITY },
      mutations: { gcTime: Number.POSITIVE_INFINITY },
    },
  });
  clients.push(client);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, "https://web.test");
      if (
        searchConsoleStatus &&
        url.pathname.endsWith("/connections/search_console")
      )
        return searchConsoleStatus;
      if (url.pathname.endsWith("/statistics/traffic")) {
        await beforeTraffic?.();
        const { scope, from, to, pageUrls, propertyId } = JSON.parse(
          String(init?.body),
        );
        const site = scope === "site";
        const noDays = Boolean(workspace.brandTerms?.includes("nodays"));
        // The term "older" stands for a list that another tab replaced after this one loaded:
        // Core splits by the saved list, and the next workspace read returns that list.
        const replaced = Boolean(workspace.brandTerms?.includes("older"));
        if (replaced) workspace.brandTerms = ["newer"];
        const madeWith = replaced
          ? ["newer"]
          : workspace.brandTerms?.includes("other-list")
            ? ["never saved here"]
            : // One term of two lines is not the list of its two lines.
              workspace.brandTerms?.flatMap((term) => term.split("\n"));
        const home = {
          url: "https://www.example.com/",
          clicks: 3,
          impressions: 78,
        };
        const about = {
          url: "https://example.com/about",
          clicks: 6,
          impressions: 12,
        };
        const aboutOnly = pageUrls?.length === 1 && pageUrls[0] === about.url;
        const totals = site
          ? { clicks: 9, impressions: 90 }
          : aboutOnly
            ? { clicks: 6, impressions: 12 }
            : { clicks: 3, impressions: 78 };
        return Response.json({
          site: "example.com",
          propertyId,
          from,
          to,
          limited: false,
          totals,
          // The term "nodays" stands for a report whose daily read failed.
          ...(!noDays && { daily: [{ date: from, ...totals }] }),
          ...(workspace.brandTerms?.length && {
            brand: {
              limited: false,
              // The term "legacy" stands for a Core from before the split named its terms.
              ...(!workspace.brandTerms?.includes("legacy") && {
                terms: madeWith,
              }),
              daily: noDays
                ? []
                : [
                    {
                      date: from,
                      branded: { clicks: 2, impressions: 20 },
                      nonBranded: { clicks: 1, impressions: 10 },
                    },
                  ],
            },
          }),
          pages: [
            ...(!aboutOnly
              ? [
                  {
                    ...home,
                    submitted: ["https://example.com/"],
                    variants: [home],
                  },
                ]
              : []),
            ...(site || aboutOnly
              ? [{ ...about, submitted: [], variants: [about] }]
              : []),
          ],
        });
      }
      if (init?.method === "POST" && url.pathname.endsWith("/statistics"))
        return Response.json(null);
      if (searchConnected && url.pathname.includes("/connections/")) {
        const provider = url.pathname.split("/").at(-1);
        return Response.json({
          provider,
          name: provider,
          status: provider === "search_console" ? "connected" : "not_connected",
          source: "native",
        });
      }
      if (searchConnected && url.pathname.endsWith("statistics/properties"))
        return Response.json({
          provider: "search_console",
          status: "available",
          reason: null,
          properties: propertyIds?.map((id) => ({ id, name: id })) ?? [
            { id: "sc-domain:second-site.test", name: "second-site.test" },
            { id: "sc-domain:example.com", name: "example.com" },
          ],
        });
      workspaceReads++;
      return Response.json(workspace);
    }),
  );
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <NuqsTestingAdapter
          searchParams={`?tab=traffic${searchParams}`}
          hasMemory
        >
          <SeoWorkspace workspace={workspace} />
        </NuqsTestingAdapter>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  workspaceReads = 0;
  beforeTraffic = undefined;
});
afterEach(() => {
  sessionStorage.clear();
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});

it("ranks five pages at a time and keeps Google's total when only some pages were returned", async () => {
  const pages = Array.from({ length: 7 }, (_, i) => {
    const row = {
      url: `https://www.example.com/page-${i}`,
      clicks: 6 - i,
      impressions: i * 10,
    };
    return { ...row, submitted: [], variants: [row] };
  });
  const report = {
    site: "example.com",
    propertyId: "sc-domain:example.com",
    from: "2026-08-22",
    to: "2026-11-19",
    totals: { clicks: 50, impressions: 800 },
    limited: true,
    pages,
  };
  render(
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      messages={messages}
      formats={createFormats()}
    >
      <SeoSiteTrafficTrend report={report} />
      <SeoSiteTrafficPages report={report} />
    </NextIntlClientProvider>,
  );
  expect(screen.getByText("800", { selector: "dd" })).toBeVisible();
  expect(screen.getAllByRole("row")).toHaveLength(6);
  expect(within(screen.getByRole("table")).queryByText("/page-6")).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: "Show more pages" }),
  );
  expect(within(screen.getByRole("table")).getByText("/page-6")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Show more pages" })).toBeNull();
});

it("opens a daily chart when the newest provider only has totals", () => {
  const workspace = seoTestWorkspace();
  workspace.metrics = [
    { ...seoTestMetric(), points: [] },
    {
      ...seoTestMetric(),
      id: "ga4:sessions",
      source: "ga4",
      key: "sessions",
      label: "Sessions",
      observedAt: new Date("2026-01-02T00:00:00Z"),
    },
  ];
  renderTraffic(workspace);
  expect(screen.getByText("Sessions per day")).toBeVisible();
});

it("keeps the setup prompt out of view while the first Search Console report loads", async () => {
  const report = Promise.withResolvers<void>();
  beforeTraffic = () => report.promise;
  const status = Promise.withResolvers<Response>();
  renderTraffic(seoTestWorkspace(), "", true, status.promise);
  expect(screen.queryByText("See how these pages perform")).toBeNull();
  status.resolve(
    Response.json({
      provider: "search_console",
      status: "connected",
      source: "native",
      name: "Google",
    }),
  );
  await screen.findByRole("combobox", { name: "Traffic filter" });

  await screen.findByText("Loading Search Console traffic.");
  expect(screen.queryByText("See how these pages perform")).toBeNull();

  report.resolve();
  expect(
    await screen.findByRole("heading", { name: "Daily search traffic" }),
  ).toBeVisible();
  expect(screen.queryByText("Loading Search Console traffic.")).toBeNull();
});

it("loads the whole website when the workspace also tracks a different domain and more than ten pages", async () => {
  const workspace = seoTestWorkspace();
  const home = workspace.pages[0];
  const extra = Array.from({ length: 12 }, (_, i) => ({
    ...home,
    id: crypto.randomUUID(),
    url: i === 0 ? "https://second-site.test/" : home.url + i,
  }));
  workspace.pages.push(...extra);
  workspace.scope.pageIds.push(...extra.map((page) => page.id));
  renderTraffic(workspace, "", true);
  expect(await screen.findByText("90", { selector: "dd" })).toBeVisible();
  const call = vi
    .mocked(fetch)
    .mock.calls.find(([url]) => String(url).endsWith("/statistics/traffic"));
  const body = JSON.parse(String(call?.[1]?.body));
  expect(body.propertyId).toBe("sc-domain:example.com");
  expect(body.pageIds).toHaveLength(10);
  expect(body.pageIds).not.toContain(extra[0].id);
});
it("opens traffic for the current website and narrows it to the selected page and its verified URL", async () => {
  const workspace = seoTestWorkspace();
  renderTraffic(workspace, "&to=2024-03-01", true);
  const user = userEvent.setup();
  const filter = await screen.findByRole("combobox", {
    name: "Traffic filter",
  });
  expect(filter).toHaveTextContent("Whole site");
  const ranking = () =>
    screen
      .getByRole("heading", { name: "Traffic by page" })
      .closest("section")!;
  const daily = () =>
    screen
      .getByRole("heading", { name: "Daily search traffic" })
      .closest("section")!;
  const open = (name: string) => user.click(screen.getByRole("tab", { name }));
  expect(await screen.findByText("90", { selector: "dd" })).toBeVisible();
  await open("Pages");
  expect(within(ranking()).getAllByRole("row")[1]).toHaveTextContent("/about");
  await user.click(
    within(ranking()).getByRole("button", { name: "Times shown" }),
  );
  expect(within(ranking()).getAllByRole("row")[1]).toHaveTextContent(
    "Home page",
  );
  await user.click(filter);
  await user.click(screen.getByRole("option", { name: "Selected pages" }));
  await user.click(
    (await screen.findByRole("heading", { name: "Traffic by page" }))
      .closest("section")!
      .querySelector("summary")!,
  );
  expect(
    within(ranking()).getByRole("link", { name: "https://example.com/" }),
  ).toBeVisible();
  expect(
    within(ranking()).queryByRole("link", {
      name: "https://example.com/about",
    }),
  ).toBeNull();
  await user.click(screen.getByRole("button", { name: "Choose pages (1)" }));
  await user.click(
    screen.getByRole("checkbox", { name: "https://www.example.com/" }),
  );
  await user.click(
    screen.getByRole("checkbox", { name: "https://example.com/about" }),
  );
  await user.click(screen.getByRole("button", { name: "Apply filter" }));
  expect(
    await within(ranking()).findByRole("link", {
      name: "https://example.com/about",
    }),
  ).toBeVisible();
  expect(
    within(ranking()).queryByRole("link", { name: "https://www.example.com/" }),
  ).toBeNull();
  await open("Overview");
  expect(await screen.findByText("12", { selector: "dd" })).toBeVisible();
  expect(within(daily()).getByRole("table")).toHaveTextContent("12");
  const calls = vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => String(url).endsWith("/statistics/traffic"))
    .map(([, init]) => JSON.parse(String(init?.body)));
  expect(calls[0]).toMatchObject({ from: "2023-12-03", to: "2024-03-01" });
  expect(calls.map(({ scope, propertyId }) => [scope, propertyId])).toEqual([
    ["site", "sc-domain:example.com"],
    ["selected", "sc-domain:example.com"],
    ["selected", "sc-domain:example.com"],
  ]);
  expect(calls.at(-1)).toMatchObject({
    pageUrls: ["https://example.com/about"],
    includeDaily: true,
  });
  cleanup();
  renderTraffic(workspace, "&to=2024-03-01&trafficScope=selected", true);
  expect(await screen.findByText("12", { selector: "dd" })).toBeVisible();
  expect(within(daily()).getByRole("table")).toHaveTextContent("12");
});

it("keeps a property covering both a tracked and a discovered page in a mixed selection", async () => {
  const user = userEvent.setup();
  const workspace = seoTestWorkspace();
  const root = "https://example.com/";
  const blog = root + "blog/";
  workspace.pages[0].url = blog + "post";
  workspace.pages.push({
    ...workspace.pages[0],
    id: crypto.randomUUID(),
    url: root,
  });
  renderTraffic(workspace, "", true, undefined, [root, blog]);
  await screen.findByText("90", { selector: "dd" });
  await user.click(screen.getByRole("combobox", { name: "Traffic filter" }));
  await user.click(screen.getByRole("option", { name: "Selected pages" }));
  await user.click(screen.getByRole("button", { name: "Choose pages (1)" }));
  await user.click(screen.getByRole("checkbox", { name: root + "about" }));
  await user.click(screen.getByRole("button", { name: "Apply filter" }));
  await waitFor(() =>
    expect(
      vi
        .mocked(fetch)
        .mock.calls.filter(([url]) =>
          String(url).endsWith("/statistics/traffic"),
        )
        .map(([, init]) => JSON.parse(String(init?.body)))
        .at(-1),
    ).toMatchObject({
      scope: "selected",
      propertyId: root,
      pageUrls: [root + "about", blog + "post"],
    }),
  );
});

describe("SEO Traffic search type", () => {
  it("shows saved measurements directly with a quiet snapshot banner when the connection check fails", async () => {
    const response = Promise.withResolvers<Response>();
    const workspace = seoTestWorkspace();
    workspace.metrics = [
      {
        ...seoTestMetric(),
        source: "ga4",
        key: "sessions",
        propertyId: "properties/1",
      },
    ];
    renderTraffic(workspace, "", false, response.promise);
    const section = screen
      .getByRole("heading", { name: "Search Console queries" })
      .closest("section");
    if (!section) throw new Error("Missing search queries section");
    const queries = within(section);
    expect(queries.queryByText("Search Console is not connected")).toBeNull();
    response.resolve(new Response(null, { status: 503 }));
    const banner = await screen.findByTestId("seo-traffic-saved-banner");
    expect(banner).toHaveAttribute("role", "alert");
    expect(banner).toHaveTextContent(messages.App.Seo.siteTraffic.savedBanner);
    // Saved data covers tracked pages whatever the scope, so no "Whole site" pick sits above it.
    expect(
      screen.queryByRole("combobox", { name: "Traffic filter" }),
    ).toBeNull();
    // Saved measurements render directly as the primary view without a duplicate disclosure wrapper.
    expect(
      screen.queryByText(messages.App.Seo.siteTraffic.savedReports),
    ).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Traffic for tracked pages" }),
    ).toBeVisible();
    const failed = await screen.findByText("Could not check this connection.");
    expect(failed).toBeVisible();
    expect(
      within(failed.closest("section")!).getByRole("button", {
        name: messages.App.Seo.retry,
      }),
    ).toBeVisible();
    const connectionReads = () =>
      vi
        .mocked(fetch)
        .mock.calls.filter(([url]) =>
          String(url).endsWith("/connections/search_console"),
        ).length;
    const before = connectionReads();
    await userEvent.click(
      within(banner).getByRole("button", {
        name: messages.App.Seo.siteTraffic.retryLive,
      }),
    );
    await waitFor(() => expect(connectionReads()).toBe(before + 1));
  });

  it("keeps the alert error card with Try again when live traffic fails and no saved data exists", async () => {
    const response = Promise.withResolvers<Response>();
    renderTraffic(seoTestWorkspace(), "", false, response.promise);
    response.resolve(new Response(null, { status: 503 }));
    expect(
      await screen.findByText(messages.App.Seo.siteTraffic.failed),
    ).toBeVisible();
    expect(screen.queryByTestId("seo-traffic-saved-banner")).toBeNull();
    const connectionReads = () =>
      vi
        .mocked(fetch)
        .mock.calls.filter(([url]) =>
          String(url).endsWith("/connections/search_console"),
        ).length;
    const before = connectionReads();
    const report = screen
      .getByText(messages.App.Seo.siteTraffic.failed)
      .closest<HTMLElement>("[role='alert']");
    if (!report) throw new Error("Missing failed traffic report");
    await userEvent.click(
      within(report).getByRole("button", { name: messages.App.Seo.retry }),
    );
    await waitFor(() => expect(connectionReads()).toBe(before + 1));
  });

  it("shows live traffic as primary with queries below and keeps saved metrics collapsed when live succeeds", async () => {
    const workspace = twoPageWorkspace();
    renderTraffic(workspace, "", true);
    expect(
      await screen.findByRole("heading", { name: "Daily search traffic" }),
    ).toBeVisible();
    expect(screen.queryByTestId("seo-traffic-saved-banner")).toBeNull();
    // Saved queries stay visible directly below the live report, as the Overview's top rows.
    expect(screen.getByRole("heading", { name: "Top queries" })).toBeVisible();
    // Saved per-page metrics stay collapsed inside a single disclosure so two Search Console charts never stack open.
    const summary = screen.getByText(messages.App.Seo.siteTraffic.savedReports);
    const details = summary.closest("details");
    expect(details).not.toBeNull();
    expect(details).not.toHaveAttribute("open");
  });

  it("keeps saved measurements visible with a subtle loading bar while live traffic loads", async () => {
    const report = Promise.withResolvers<void>();
    beforeTraffic = () => report.promise;
    const workspace = twoPageWorkspace();
    renderTraffic(workspace, "", true);
    const loading = await screen.findByTestId("seo-site-traffic-loading");
    expect(loading).toHaveTextContent(messages.App.Seo.siteTraffic.loading);
    // Saved measurements remain visible instead of blanking the view with a full skeleton.
    expect(
      screen.getByRole("heading", { name: "Traffic for tracked pages" }),
    ).toBeVisible();
    expect(
      screen.queryByText(messages.App.Seo.siteTraffic.savedReports),
    ).toBeNull();
    report.resolve();
    expect(
      await screen.findByRole("heading", { name: "Daily search traffic" }),
    ).toBeVisible();
  });

  it("shows the queries as loading, not as a setup prompt, while the connection is read", async () => {
    const response = Promise.withResolvers<Response>();
    const workspace = seoTestWorkspace();
    workspace.metrics = [
      {
        ...seoTestMetric(),
        source: "ga4",
        key: "sessions",
        propertyId: "properties/1",
      },
    ];
    renderTraffic(workspace, "", false, response.promise);
    const section = screen
      .getByRole("heading", { name: "Search Console queries" })
      .closest("section");
    if (!section) throw new Error("Missing search queries section");
    const queries = within(section);
    const loading = queries.getByRole("status");
    expect(loading).not.toHaveAttribute("aria-busy", "true");
    expect(loading).toHaveTextContent("Loading Search Console queries.");
    expect(loading.querySelector('[data-slot="skeleton"]')).not.toBeNull();
    // No cause is named and no connection is offered: the connection is not read yet.
    expect(queries.queryByRole("button")).toBeNull();
    expect(queries.queryByText("Search Console", { exact: true })).toBeNull();
    response.resolve(
      Response.json({
        provider: "search_console",
        name: "Search Console",
        status: "not_connected",
        source: "none",
        canResume: false,
        pendingConnectionId: null,
      }),
    );
    expect(
      await queries.findByText("Search Console is not connected"),
    ).toBeVisible();
    expect(queries.queryByRole("status")).toBeNull();
  });

  it("shows a scoped Search Console investigation only for complete matched weeks from the personal workspace", async () => {
    const workspace = seoTestWorkspace();
    workspace.sharing = "personal";
    workspace.metrics = (["clicks", "impressions", "position"] as const).map(
      (key) => ({
        ...seoTestMetric(),
        id: "verified-read:" + key,
        coverage: "partial",
        notes: [SEO_STATISTICS_SEARCH_CONSOLE_FINAL_DATA_NOTE],
        key,
        unit: key === "position" ? "position" : "count",
        source: "search_console",
        from: "2026-01-01",
        to: "2026-01-14",
        timeZone: "America/Los_Angeles",
        observedAt: new Date("2026-01-18T12:00:00Z"),
        propertyId: "sc-domain:example.com",
        points: Array.from({ length: 14 }, (_, i) => ({
          date: "2026-01-" + String(i + 1).padStart(2, "0"),
          value:
            key === "clicks"
              ? i < 7
                ? 10
                : 6
              : key === "impressions"
                ? 100
                : 5,
        })),
      }),
    );
    const headline = "Clicks fell while impressions held up";
    const ui = renderTraffic(workspace);
    expect(
      await screen.findByRole("heading", { name: headline }),
    ).toBeVisible();
    expect(
      screen.getByText(/1 selected page on sc-domain:example.com/),
    ).toBeVisible();
    expect(
      screen.getByText(/70 clicks, 700 impressions, average position 5/),
    ).toBeVisible();
    expect(
      screen.getByText(/42 clicks, 700 impressions, average position 5/),
    ).toBeVisible();
    ui.unmount();
    workspace.sharing = "organization";
    const shared = renderTraffic(workspace);
    expect(
      screen.queryByRole("heading", { name: headline }),
    ).not.toBeInTheDocument();
    shared.unmount();
    workspace.sharing = "personal";
    workspace.metrics[2].points[10].value = null;
    const missing = renderTraffic(workspace);
    expect(
      screen.queryByRole("heading", { name: headline }),
    ).not.toBeInTheDocument();
    missing.unmount();
    workspace.metrics[2].points[10].value = 5;
    workspace.metrics[2].id = "different-read:position";
    renderTraffic(workspace);
    expect(
      screen.queryByRole("heading", { name: headline }),
    ).not.toBeInTheDocument();
  });
  it("explains a shift in organic landing mix without reporting better engagement on individual pages", async () => {
    const workspace = seoTestWorkspace();
    workspace.landingEngagementChange = {
      propertyId: "properties/31",
      timeZone: "Europe/Madrid",
      pageCount: 2,
      before: {
        from: "2025-05-01",
        to: "2025-05-28",
        sessions: 100,
        observationId: "f1111111-1111-4111-8111-111111111111",
      },
      after: {
        from: "2025-05-29",
        to: "2025-06-25",
        sessions: 100,
        observationId: "f2222222-2222-4222-8222-222222222222",
      },
      engagementSecondsPerSession: {
        before: 72,
        after: 132,
        withinPageChange: 0,
        mixChange: 60,
      },
      viewsPerSession: {
        before: 1.2,
        after: 2.2,
        withinPageChange: 0,
        mixChange: 1,
      },
    };
    renderTraffic(workspace, "&channel=organic");
    expect(
      await screen.findByRole("heading", {
        name: "What changed in organic visits",
      }),
    ).toBeVisible();
    expect(
      screen.getByText(
        /distribution of visits across landing pages accounted for the change/,
      ),
    ).toBeVisible();
    expect(
      screen.getByText(/Compare which entry pages gained visits/),
    ).toBeVisible();
    await userEvent.setup().click(screen.getByText("Why this recommendation"));
    const row = screen.getByRole("row", {
      name: /Engagement seconds per session/,
    });
    expect(within(row).getByText("72")).toBeVisible();
    expect(within(row).getByText("132")).toBeVisible();
    expect(within(row).getByText("+60")).toBeVisible();
  });
  it.each(["ga4", "search_console"] as const)(
    "labels the full %s aggregate period when the last day had no traffic",
    (source) => {
      const workspace = seoTestWorkspace();
      workspace.metrics = [
        {
          ...seoTestMetric(),
          source,
          points: [{ date: "2026-01-01", value: 2 }],
          ...(source === "search_console"
            ? { previous: { from: "2025-12-30", to: "2025-12-31", value: 3 } }
            : {}),
        },
      ];
      renderTraffic(workspace);
      const section = screen
        .getByRole("heading", { name: "Traffic for tracked pages" })
        .closest("section");
      if (!section) throw new Error("Measurements section missing");
      expect(within(section).getByText(/Jan 1.*2, 2026/)).toBeVisible();
    },
  );

  it("reads the chosen Search Console search type and offers no choice without Search Console data", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    workspace.metrics = [{ ...seoTestMetric(), searchType: "web" }];
    renderTraffic(workspace);
    const choice = screen.getByRole("combobox", { name: "Search type" });
    expect(choice).toHaveTextContent("Web");
    await user.click(choice);
    await user.click(screen.getByRole("option", { name: "Discover" }));
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining("searchType=discover"),
        expect.anything(),
      ),
    );
    cleanup();
    const analytics = seoTestWorkspace();
    analytics.metrics = [{ ...seoTestMetric(), source: "ga4" }];
    renderTraffic(analytics);
    expect(screen.queryByRole("combobox", { name: "Search type" })).toBeNull();
  });

  it("keeps the channel on Traffic: another tab hides and clears it", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    workspace.metrics = [{ ...seoTestMetric(), source: "ga4", channel: "all" }];
    renderTraffic(workspace, "&channel=all");
    expect(screen.getByRole("combobox", { name: "Traffic" })).toBeVisible();
    await user.click(screen.getByRole("tab", { name: "Actions" }));
    // The workspace read: the only call with a query right after the owner's SEO path.
    const reads = () =>
      vi
        .mocked(fetch)
        .mock.calls.map(([url]) => String(url))
        .filter((url) =>
          url.includes(`/api/projects/${SEO_TEST_PROJECT}/seo?`),
        );
    await waitFor(() => expect(reads().at(-1)).not.toContain("channel"));
    expect(reads().some((url) => url.includes("channel=all"))).toBe(true);
    expect(screen.queryByRole("combobox", { name: "Traffic" })).toBeNull();
    await user.click(screen.getByRole("tab", { name: "Traffic" }));
    expect(
      await screen.findByRole("combobox", { name: "Traffic" }),
    ).toHaveTextContent("All measured segments");
  });

  it("keeps the search type on Traffic: another tab reads web search and clears it", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    workspace.metrics = [{ ...seoTestMetric(), searchType: "discover" }];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = new URL(input, "https://web.test");
        if (url.pathname.includes("/connections/")) {
          const provider = url.pathname.split("/").at(-1);
          return Response.json({
            provider,
            name: provider,
            status:
              provider === "search_console" ? "connected" : "not_connected",
            source: "native",
          });
        }
        if (url.pathname.endsWith("statistics/properties"))
          return Response.json({
            provider: "search_console",
            status: "available",
            reason: null,
            properties: [{ id: "sc-domain:example.com", name: "example.com" }],
          });
        return Response.json(workspace);
      }),
    );
    renderTraffic(workspace, "&searchType=discover");
    await user.click(screen.getByRole("tab", { name: "Keywords" }));
    await waitFor(() =>
      expect(vi.mocked(fetch).mock.calls.at(-1)?.[0]).not.toContain(
        "searchType",
      ),
    );
    await user.click(screen.getByRole("tab", { name: "Traffic" }));
    expect(
      await screen.findByRole("combobox", { name: "Search type" }),
    ).toHaveTextContent("Web");
  });

  it("shows a Discover split by device beside the no query data note", async () => {
    const workspace = seoTestWorkspace();
    workspace.metrics = [{ ...seoTestMetric(), searchType: "discover" }];
    workspace.searchBreakdown = {
      observationId: "c6b8a2c4-5b8e-4f0e-9a51-1f2f8a3f7c11",
      propertyId: "sc-domain:example.com",
      from: "2026-10-01",
      to: "2026-10-28",
      observedAt: new Date("2026-10-29T00:00:00Z"),
      devices: {
        rowLimit: 250,
        truncated: false,
        rows: [
          {
            key: "mobile",
            clicks: 3,
            impressions: 40,
            ctr: 0.075,
            averagePosition: null,
          },
        ],
      },
    };
    renderTraffic(workspace, "&searchType=discover");
    expect(
      screen.getByText("This search type has no query data"),
    ).toBeVisible();
    expect(
      screen.getByText("Clicks by device: Mobile 3/3 (100%)"),
    ).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "View all: Markets" }),
    );
    const heading = screen.getByRole("heading", {
      name: "Countries and devices",
    });
    await userEvent.click(heading);
    const section = heading.closest("details");
    if (!section) throw new Error("Breakdown section missing");
    const mobile = within(section).getByRole("row", { name: /Mobile/ });
    expect(within(mobile).getAllByRole("cell").at(-1)).toHaveTextContent(
      "Not available",
    );
  });

  it("automatically collects the search type in view", async () => {
    mutate.mockResolvedValue({ ok: true, value: null });
    const workspace = seoTestWorkspace();
    workspace.metrics = [{ ...seoTestMetric(), searchType: "discover" }];
    renderTraffic(workspace, "&searchType=discover", true);
    // Discover syncs no query rows, so the query table says that instead of asking for a sync.
    expect(
      screen.getByText("This search type has no query data"),
    ).toBeVisible();
    expect(screen.queryByText("No query rows saved yet")).toBeNull();
    expect(screen.queryByRole("button", { name: "Sync now" })).toBeNull();
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        expect.stringMatching(/\/statistics$/),
        expect.objectContaining({ method: "POST", body: expect.any(String) }),
      ),
    );
    const request = vi
      .mocked(fetch)
      .mock.calls.find(
        ([url, init]) =>
          String(url).endsWith("/statistics") && init?.method === "POST",
      );
    expect(JSON.parse(String(request?.[1]?.body))).toMatchObject({
      searchType: "discover",
      automatic: true,
    });
  });
});

/** Two pages with Search Console rows each: the Top pages table shows. */
function twoPageWorkspace() {
  const workspace = seoTestWorkspace();
  const home = workspace.pages[0];
  const shop = {
    ...home,
    id: "8f9d3c55-2f5d-4c55-9e43-7d1a5a0c2b61",
    url: "https://example.com/shop",
    relationship: "related" as const,
    relatedToPageId: home.id,
  };
  workspace.pages.push(shop);
  workspace.scope.pageIds = [home.id, shop.id];
  const row = (pageUrl: string, query: string) => ({
    id: `${pageUrl}:${query}`,
    query,
    pageUrl,
    clicks: 3,
    impressions: 40,
    ctr: 0.075,
    averagePosition: 4,
  });
  workspace.metrics = [seoTestMetric()];
  workspace.searchQueries = {
    observationId: "c6b8a2c4-5b8e-4f0e-9a51-1f2f8a3f7c11",
    propertyId: "sc-domain:example.com",
    from: "2026-01-01",
    to: "2026-01-02",
    timeZone: "UTC",
    observedAt: new Date("2026-01-03T00:00:00Z"),
    rowLimit: 250,
    truncated: false,
    rows: [row(home.url, "example"), row(shop.url, "example shop")],
  };
  return workspace;
}
function landingPages(
  rows: Array<{ pageUrl: string; keyEvents: number }>,
  // The pages the read asked for: both pages of the workspace.
  pageUrls = ["https://example.com/", "https://example.com/shop"],
) {
  return {
    channel: "organic" as const,
    pageUrls,
    observationId: "0b6f6a3e-1c55-4b1a-9a43-1f3d2c4b5a69",
    propertyId: "properties/123",
    from: "2026-01-01",
    to: "2026-01-02",
    observedAt: new Date("2026-01-03T00:00:00Z"),
    rows: rows.map((row) => ({ ...row, sessions: 9 })),
  };
}
function topPagesTable() {
  const section = screen
    .getByRole("heading", { name: "Top pages" })
    .closest("section");
  if (!section) throw new Error("Top pages section missing");
  return section;
}

describe("SEO Traffic sub tabs", () => {
  it("opens the sub tab the URL names, and Overview for one without data", () => {
    renderTraffic(twoPageWorkspace(), "&trafficView=queries");
    expect(screen.getByRole("tab", { name: "Queries" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      screen.getByRole("heading", { name: "Search Console queries" }),
    ).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Top queries" })).toBeNull();
    cleanup();
    // No AI Assistant read: that sub tab is not offered, so the link lands on Overview.
    renderTraffic(twoPageWorkspace(), "&trafficView=ai");
    expect(screen.queryByRole("tab", { name: "AI assistants" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("heading", { name: "Top queries" })).toBeVisible();
    cleanup();
    // A link from before the split names the Breakdown tab, which is Markets now.
    const split = twoPageWorkspace();
    split.searchBreakdown = {
      observationId: "c6b8a2c4-5b8e-4f0e-9a51-1f2f8a3f7c11",
      propertyId: "sc-domain:example.com",
      from: "2026-10-01",
      to: "2026-10-28",
      observedAt: new Date("2026-10-29T00:00:00Z"),
      devices: {
        rowLimit: 250,
        truncated: false,
        rows: [
          {
            key: "mobile",
            clicks: 3,
            impressions: 40,
            ctr: 0.075,
            averagePosition: null,
          },
        ],
      },
    };
    renderTraffic(split, "&trafficView=breakdown");
    expect(screen.getByRole("tab", { name: "Markets" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("says on Pages that the live read failed, not that Search Console is missing", async () => {
    beforeTraffic = async () => {
      throw new Error("Core is down");
    };
    renderTraffic(seoTestWorkspace(), "&trafficView=pages", true);
    // A failed read is an error, as on the Overview.
    expect(await screen.findByRole("alert")).toHaveTextContent(
      messages.App.Seo.siteTraffic.failed,
    );
    expect(screen.getByRole("tab", { name: "Pages" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      screen.queryByText(messages.App.Seo.siteTraffic.unavailable),
    ).toBeNull();
  });

  it("shows a lone Overview as the page, not as the panel of a tab that is not there", () => {
    renderTraffic(seoTestWorkspace());
    expect(screen.queryByRole("tab", { name: "Overview" })).toBeNull();
    // Every panel names an element that is on the page.
    for (const panel of screen.queryAllByRole("tabpanel"))
      expect(
        document.getElementById(panel.getAttribute("aria-labelledby") ?? ""),
      ).not.toBeNull();
  });

  it("opens the whole section from its View all, and moves between sub tabs with the arrow keys", async () => {
    const user = userEvent.setup();
    renderTraffic(twoPageWorkspace());
    await user.click(screen.getByRole("button", { name: "View all: Pages" }));
    const pages = screen.getByRole("tab", { name: "Pages" });
    expect(pages).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(pages).toHaveFocus());
    expect(within(topPagesTable()).getAllByRole("row").length).toBeGreaterThan(
      1,
    );
    expect(screen.queryByRole("heading", { name: "Top queries" })).toBeNull();
    // Manual activation: the arrow moves the focus, Enter opens the sub tab.
    await user.keyboard("{ArrowLeft}");
    const queries = screen.getByRole("tab", { name: "Queries" });
    expect(queries).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(queries).toHaveAttribute("aria-selected", "true");
    expect(
      screen.getByRole("heading", { name: "Search Console queries" }),
    ).toBeVisible();
  });
});

describe("SEO Traffic key events", () => {
  it("shows organic key events per page beside the clicks", () => {
    const workspace = twoPageWorkspace();
    workspace.landingPages = landingPages([
      { pageUrl: "https://example.com/shop", keyEvents: 3 },
    ]);
    renderTraffic(workspace, "&trafficView=pages");
    const table = within(topPagesTable());
    expect(
      table.getByRole("columnheader", { name: "Key events (organic)" }),
    ).toBeVisible();
    const shop = table.getByRole("row", { name: /example\.com\/shop/ });
    expect(within(shop).getAllByRole("cell").at(-2)).toHaveTextContent("3");
    // The read asked for the home page and Google Analytics has no row for it: no organic session, so 0.
    const home = table.getByRole("row", { name: /example\.com\/(?!shop)/ });
    expect(within(home).getAllByRole("cell").at(-2)).toHaveTextContent(/^0$/);
    expect(topPagesTable()).not.toHaveTextContent("recorded no key events");
    // The key events read names its own period beside the Search Console one.
    expect(topPagesTable()).toHaveTextContent(/Key events \(organic\) Jan 1/);
  });

  it("keeps the saved top pages and their key events below the live pages, for the whole site only", async () => {
    const workspace = twoPageWorkspace();
    workspace.landingPages = landingPages([
      { pageUrl: "https://example.com/shop", keyEvents: 3 },
    ]);
    renderTraffic(workspace, "&trafficView=pages&trafficScope=site", true);
    expect(
      await screen.findByRole("heading", { name: "Traffic by page" }),
    ).toBeVisible();
    expect(
      within(topPagesTable()).getByRole("columnheader", {
        name: "Key events (organic)",
      }),
    ).toBeVisible();
    cleanup();
    // A page set lists its own pages; the saved table would list the whole site's.
    renderTraffic(workspace, "&trafficView=pages&trafficScope=selected", true);
    expect(
      await screen.findByRole("heading", { name: "Traffic by page" }),
    ).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Top pages" })).toBeNull();
  });

  it("gives no number to a page the read did not ask for, and joins a page written with www and a slash", () => {
    const workspace = twoPageWorkspace();
    workspace.landingPages = landingPages(
      // Google Analytics names the page with "www." and a trailing slash; Search Console does not.
      [{ pageUrl: "https://www.example.com/shop/", keyEvents: 3 }],
      ["https://www.example.com/shop/"],
    );
    renderTraffic(workspace, "&trafficView=pages");
    const table = within(topPagesTable());
    const shop = table.getByRole("row", { name: /example\.com\/shop/ });
    expect(within(shop).getAllByRole("cell").at(-2)).toHaveTextContent("3");
    // The home page was not in the read: 0 would claim a measurement nobody made.
    const home = table.getByRole("row", { name: /example\.com\/(?!shop)/ });
    expect(within(home).getAllByRole("cell").at(-2)).toHaveTextContent(
      "Not included in this sync",
    );
  });

  it("says a page left out of the landing read was not read", () => {
    const workspace = twoPageWorkspace();
    workspace.landingPages = {
      ...landingPages([{ pageUrl: "https://example.com/shop", keyEvents: 3 }]),
      skippedUrls: ["https://example.com/"],
    };
    renderTraffic(workspace, "&trafficView=pages");
    const table = within(topPagesTable());
    const home = table.getByRole("row", { name: /example\.com\/(?!shop)/ });
    expect(within(home).getAllByRole("cell").at(-2)).toHaveTextContent(
      "Unavailable because two selected pages share the same path",
    );
    const shop = table.getByRole("row", { name: /example\.com\/shop/ });
    expect(within(shop).getAllByRole("cell").at(-2)).toHaveTextContent("3");
  });

  it("reads a page by its URL as written before another spelling, and takes a value that is no URL", () => {
    const read = seoKeyEvents({
      ...landingPages(
        [{ pageUrl: "https://example.com/shop", keyEvents: 3 }],
        ["https://example.com/shop", "https://example.com/blog/"],
      ),
      skippedUrls: ["https://example.com/shop/"],
    });
    // The row's own spelling keeps its number; the spelling the read left out says so.
    expect(read?.cell("https://example.com/shop")).toBe(3);
    expect(read?.cell("https://example.com/shop/")).toBe(
      "traffic.keyEventsNotRead",
    );
    // Another spelling of a selected page with no row is the same page: a measured 0.
    expect(read?.cell("https://www.example.com/blog")).toBe(0);
    // A selected page whose row has another spelling keeps the row's number.
    expect(read?.cell("https://www.example.com/shop")).toBe(3);
    expect(read?.cell("/shop")).toBe("traffic.keyEventsNotSelected");
    // A page the read left out, under another spelling and with no row, is not read: 0 would be a claim.
    const left = seoKeyEvents({
      ...landingPages([], ["https://example.com/shop/"]),
      skippedUrls: ["https://example.com/shop/"],
    });
    expect(left?.cell("https://www.example.com/shop")).toBe(
      "traffic.keyEventsNotRead",
    );
    // An AI assistant read from an older Core version is no organic count.
    expect(
      seoKeyEvents({ ...landingPages([]), channel: "ai_assistant" as never }),
    ).toBeNull();
    // A response of an older Core version has no pageUrls: the row keeps its number, no page gets a 0.
    const { pageUrls: _, ...older } = landingPages([
      { pageUrl: "https://example.com/shop", keyEvents: 3 },
    ]);
    const old = seoKeyEvents(older as ReturnType<typeof landingPages>);
    expect(old?.cell("https://example.com/shop/")).toBe(3);
    expect(old?.cell("https://example.com/")).toBe(
      "traffic.keyEventsNotSelected",
    );
  });

  it("says when Google Analytics recorded no key events and shows no column without a read", () => {
    const workspace = twoPageWorkspace();
    workspace.landingPages = landingPages([
      { pageUrl: "https://example.com/shop", keyEvents: 0 },
    ]);
    renderTraffic(workspace, "&trafficView=pages");
    expect(topPagesTable()).toHaveTextContent(
      "Google Analytics shows no key events for these pages.",
    );
    cleanup();
    renderTraffic(twoPageWorkspace(), "&trafficView=pages");
    expect(
      within(topPagesTable()).queryByRole("columnheader", {
        name: "Key events (organic)",
      }),
    ).toBeNull();
  });
});

describe("SEO Traffic AI assistant channel", () => {
  it("reads AI assistant traffic when that channel is chosen, and keeps its key events out of the organic column", async () => {
    const user = userEvent.setup();
    const workspace = twoPageWorkspace();
    workspace.metrics.push({ ...seoTestMetric(), source: "ga4" });
    workspace.aiAssistantPages = {
      ...landingPages([{ pageUrl: "https://example.com/", keyEvents: 1 }]),
      channel: "ai_assistant",
    };
    renderTraffic(workspace);
    // The Top pages rows are organic search: an AI assistant read gives them no key events column.
    expect(
      within(topPagesTable()).queryByRole("columnheader", {
        name: /Key events/,
      }),
    ).toBeNull();
    await user.click(screen.getByRole("combobox", { name: "Traffic" }));
    await user.click(
      screen.getByRole("option", {
        name: "AI assistants (ChatGPT, Gemini, Copilot)",
      }),
    );
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining("channel=ai_assistant"),
        expect.anything(),
      ),
    );
  });
});

describe("SEO Traffic AI assistants", () => {
  it("names each assistant per landing page, or says the channel had no data", async () => {
    const workspace = seoTestWorkspace();
    workspace.metrics = [
      { ...seoTestMetric(), source: "ga4", channel: "ai_assistant" },
    ];
    const assistants = {
      ...landingPages([{ pageUrl: "https://example.com/", keyEvents: 1 }]),
      channel: "ai_assistant" as const,
      sources: [
        {
          pageUrl: "https://example.com/",
          source: "chatgpt.com",
          sessions: 5,
          keyEvents: 1,
        },
        {
          pageUrl: "https://example.com/",
          source: "perplexity.ai",
          sessions: 2,
          keyEvents: 0,
        },
      ],
      truncated: false,
    };
    workspace.aiAssistantPages = assistants;
    renderTraffic(workspace, "&channel=ai_assistant&trafficView=ai");
    const heading = screen.getByRole("heading", { name: "AI assistants" });
    await userEvent.click(heading);
    const section = heading.closest("details");
    if (!section) throw new Error("AI assistants section missing");
    const chatgpt = within(section).getByRole("row", { name: /chatgpt\.com/ });
    expect(chatgpt).toHaveTextContent("5");
    expect(
      within(section).getByRole("row", { name: /perplexity\.ai/ }),
    ).toBeVisible();
    cleanup();
    workspace.aiAssistantPages = { ...assistants, rows: [], sources: [] };
    renderTraffic(workspace, "&channel=ai_assistant&trafficView=ai");
    expect(screen.getByText("No AI Assistant channel data")).toBeVisible();
    // An empty read is no key events claim either.
    expect(screen.queryByText(/recorded no key events/)).toBeNull();
  });
});

describe("SEO Traffic branded split", () => {
  function brandWorkspace(terms?: string[]) {
    const workspace = twoPageWorkspace();
    workspace.searchQueries?.rows.push({
      id: "acme",
      query: "Acmé shoes",
      pageUrl: "https://example.com/",
      clicks: 9,
      impressions: 50,
      ctr: 0.18,
      averagePosition: 1.5,
    });
    if (terms) workspace.brandTerms = terms;
    return workspace;
  }
  /** The term editor opens on the list the workspace holds. */
  async function expectTermEditor(
    section: ReturnType<typeof within>,
    terms: string,
  ) {
    await userEvent.click(
      section.getByRole("button", { name: "Edit brand terms" }),
    );
    expect(section.getByLabelText("Brand terms")).toHaveValue(terms);
  }
  const queriesSection = () => {
    const section = screen
      .getByRole("heading", { name: "Search Console queries" })
      .closest("section");
    if (!section) throw new Error("Queries section missing");
    return within(section);
  };
  /** The Search traffic card on the Overview, with the brand split as its chart filter. */
  const trafficCard = async () => {
    const heading = await screen.findByRole("heading", {
      name: "Daily search traffic",
    });
    const section = heading.closest("section");
    if (!section) throw new Error("Search traffic card missing");
    return within(section);
  };

  it("lists branded or non-branded queries and gives the clicks on each side", async () => {
    const user = userEvent.setup();
    renderTraffic(brandWorkspace(["acme"]), "&trafficView=queries");
    expect(screen.getByTestId("seo-brand-totals")).toHaveTextContent(
      "Listed queries: 9 clicks branded (60%), 6 clicks non-branded (40%)",
    );
    await user.click(screen.getByRole("radio", { name: "Branded" }));
    expect(queriesSection().getByText("Acmé shoes")).toBeVisible();
    expect(queriesSection().queryByText("example shop")).toBeNull();
    await user.click(screen.getByRole("radio", { name: "Non-branded" }));
    expect(queriesSection().queryByText("Acmé shoes")).toBeNull();
    expect(queriesSection().getByText("example shop")).toBeVisible();
  });

  it("filters the Search traffic chart by the brand split, the traffic with no listed query too", async () => {
    const user = userEvent.setup();
    renderTraffic(brandWorkspace(["acme"]), "", true);
    const card = await trafficCard();
    const filter = within(
      await card.findByRole("group", { name: "Brand split" }),
    );
    // 90 impressions in total: 20 branded, 10 non-branded, 60 under no query.
    expect(filter.getByRole("button", { name: "All" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(filter.getByRole("button", { name: "Branded 22%" })).toBeVisible();
    expect(
      filter.getByRole("button", { name: "Non-branded 11%" }),
    ).toBeVisible();
    await user.click(
      filter.getByRole("button", { name: "No query listed 67%" }),
    );
    expect(card.getByRole("table")).toHaveTextContent(
      "No query listed · Times shown",
    );
    expect(card.getByRole("table")).toHaveTextContent("60");
    expect(
      card.getByText(
        "Google hides some rare searches. We include their traffic in the total under “No query listed”.",
      ),
    ).toBeVisible();
    await user.click(filter.getByRole("button", { name: "All" }));
    expect(card.getByRole("table")).not.toHaveTextContent("No query listed");
    expect(card.getByText("Brand terms:", { exact: false })).toHaveTextContent(
      "Brand terms: acme",
    );
    expect(card.queryByText(/Detected from your site/)).toBeNull();
  });

  it("names brand terms the audit found as detected", async () => {
    const workspace = brandWorkspace(["acme"]);
    workspace.brandTermsSource = "detected";
    renderTraffic(workspace, "", true);
    const card = await trafficCard();
    await card.findByRole("group", { name: "Brand split" });
    expect(card.getByText("Brand terms:", { exact: false })).toHaveTextContent(
      "Brand terms: acme · Detected from your site",
    );
    await expectTermEditor(card, "acme");
  });

  it("shows the split without a chart when no day has data", async () => {
    renderTraffic(brandWorkspace(["nodays"]), "", true);
    const card = await trafficCard();
    expect(await card.findByRole("button", { name: /^Branded/ })).toBeVisible();
    expect(card.queryByRole("table")).toBeNull();
  });

  it("reads the term list again when Core split by a newer one", async () => {
    // The reads of the first render end before the report answers. Only the report can
    // then start the workspace read that brings the newer list.
    let readsBefore = -1;
    beforeTraffic = async () => {
      if (readsBefore >= 0) return;
      await waitFor(() => expect(workspaceReads).toBeGreaterThan(0));
      await new Promise((resolve) => setTimeout(resolve, 100));
      readsBefore = workspaceReads;
    };
    renderTraffic(brandWorkspace(["older"]), "", true);
    const section = await trafficCard();
    expect(
      await section.findByRole("button", { name: /^Branded/ }),
    ).toBeVisible();
    expect(workspaceReads).toBeGreaterThan(readsBefore);
    await expectTermEditor(section, "newer");
  });

  it.each(["other-list", "legacy", "two\nlines"])(
    "shows the report without a split that is not proved for this list (%s)",
    async (term) => {
      renderTraffic(brandWorkspace([term]), "", true);
      const section = await trafficCard();
      expect(
        await section.findByText(
          "Search terms are unavailable for this period, so we can’t separate branded searches from other searches.",
          { exact: false },
        ),
      ).toBeVisible();
      expect(section.queryByRole("button", { name: /^Branded/ })).toBeNull();
    },
  );

  it("reads the report again for a saved term list and keeps the totals in view", async () => {
    const user = userEvent.setup();
    const workspace = brandWorkspace(["acme"]);
    renderTraffic(workspace, "", true);
    const section = await trafficCard();
    await section.findByRole("button", { name: /^Branded/ });
    // The read for the new list waits, so the page shows what it holds meanwhile.
    const read = vi.mocked(fetch).getMockImplementation() as typeof fetch;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const trafficBodies: string[] = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).endsWith("/statistics/traffic")) {
        trafficBodies.push(String(init?.body));
        await held;
      }
      return read(input, init);
    });
    mutate.mockImplementation(async () => {
      workspace.brandTerms = ["acme", "acme shop"];
      return { ok: true, value: null };
    });
    await user.click(section.getByRole("button", { name: "Edit brand terms" }));
    await user.type(section.getByLabelText("Brand terms"), "{enter}acme shop");
    await user.click(section.getByRole("button", { name: "Save brand terms" }));
    expect(
      await section.findByText("Comparing branded and non-branded searches…"),
    ).toBeVisible();
    expect(trafficBodies).toHaveLength(1);
    expect(section.queryByRole("button", { name: /^Branded/ })).toBeNull();
    expect(section.getByText("90", { selector: "dd" })).toBeVisible();
    release();
    expect(
      await section.findByRole("button", { name: /^Branded/ }),
    ).toBeVisible();
  });

  it("shows no share when the listed queries have no click", async () => {
    const workspace = brandWorkspace(["acme"]);
    for (const row of workspace.searchQueries?.rows ?? []) row.clicks = 0;
    renderTraffic(workspace, "&trafficView=queries");
    expect(await screen.findByTestId("seo-brand-totals")).toHaveTextContent(
      "Listed queries: 0 clicks branded, 0 clicks non-branded",
    );
  });

  it("reads a report with the split of another list again at the next chance", async () => {
    renderTraffic(brandWorkspace(["other-list"]), "", true);
    await trafficCard();
    const reads = () =>
      vi
        .mocked(fetch)
        .mock.calls.filter(([input]) =>
          String(input).endsWith("/statistics/traffic"),
        ).length;
    expect(reads()).toBe(1);
    // A fresh report waits five minutes. This one does not: the window gets the focus again.
    window.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(reads()).toBe(2));
  });

  it("shows no split for a feed, which has no queries", async () => {
    renderTraffic(brandWorkspace(["acme"]), "&searchType=discover", true);
    const card = await trafficCard();
    expect(card.queryByRole("group", { name: "Brand split" })).toBeNull();
    expect(card.queryByText("Brand terms:", { exact: false })).toBeNull();
  });

  it("offers the site name as the first brand terms", async () => {
    const user = userEvent.setup();
    renderTraffic(brandWorkspace(), "", true);
    const section = await trafficCard();
    await user.click(section.getByRole("button", { name: "Add brand terms" }));
    expect(section.getByLabelText("Brand terms")).toHaveValue("example");
  });

  it("counts only the queries the search filter lists", async () => {
    const user = userEvent.setup();
    const workspace = brandWorkspace(["acme"]);
    // The filter box shows once the list is long enough to need it.
    for (let index = 0; index < 20; index++)
      workspace.searchQueries?.rows.push({
        id: `filler-${index}`,
        query: `garden tool ${index}`,
        pageUrl: "https://example.com/",
        clicks: 1,
        impressions: 5,
        ctr: 0.2,
        averagePosition: 9,
      });
    renderTraffic(workspace, "&trafficView=queries");
    await user.type(await screen.findByRole("searchbox"), "acm");
    expect(screen.getByTestId("seo-brand-totals")).toHaveTextContent(
      "Listed queries: 9 clicks branded (100%), 0 clicks non-branded (0%)",
    );
  });

  it("saves the brand terms the owner types, one per line", async () => {
    const user = userEvent.setup();
    mutate.mockResolvedValue({ ok: true, value: null });
    renderTraffic(brandWorkspace(), "&trafficView=queries");
    expect(screen.queryByRole("group", { name: "Brand split" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Add brand terms" }));
    await user.type(
      screen.getByLabelText("Brand terms"),
      "Acme{enter}acme shop",
    );
    await user.click(screen.getByRole("button", { name: "Save brand terms" }));
    await waitFor(() =>
      expect(mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          command: {
            kind: "save_brand_terms",
            body: { terms: ["Acme", "acme shop"] },
          },
        }),
      ),
    );
  });
});

it("does not call the first country the leader when search clicks are tied", () => {
  const workspace = twoPageWorkspace();
  const countries = (clicks: number[]) => ({
    rowLimit: 250,
    truncated: false,
    rows: clicks.map((count, i) => ({
      key: ["DE", "US"][i],
      clicks: count,
      impressions: 20,
      ctr: count / 20,
      averagePosition: 4,
    })),
  });
  const breakdown = {
    observationId: "c6b8a2c4-5b8e-4f0e-9a51-1f2f8a3f7c11",
    propertyId: "sc-domain:example.com",
    from: "2026-01-01",
    to: "2026-01-02",
    observedAt: new Date("2026-01-03T00:00:00Z"),
  };
  workspace.searchBreakdown = { ...breakdown, countries: countries([1, 1]) };
  renderTraffic(workspace);
  expect(screen.queryByText(/Most search clicks by country/)).toBeNull();
  cleanup();
  workspace.searchBreakdown = { ...breakdown, countries: countries([1, 2]) };
  renderTraffic(workspace);
  expect(
    screen.getByText("Most search clicks by country: United States"),
  ).toBeVisible();
});
