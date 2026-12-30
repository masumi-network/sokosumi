import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { nextDynamicLoaded } from "@sokosumi/lazy-chunk/next-dynamic-test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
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
import { mutateSeo } from "@/lib/actions/seo/action";
import messages from "../../../../../messages/en.json";
import { SeoGithubSuggestion } from "./seo-github-suggestion";
import { SeoSetupCard } from "./seo-setup";
import { seoSetup } from "./seo-setup-model";
import {
  SEO_TEST_AUDIT,
  seoTestCheckedAudit,
  seoTestMetric,
  seoTestWorkspace,
} from "./seo-test-fixture";
import { SeoWorkspace } from "./seo-workspace";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

// The workspace loads its tabs and dialogs on their own chunks; these tests read them in the first render.
vi.mock("next/dynamic", () => import("@sokosumi/lazy-chunk/next-dynamic-test"));
beforeAll(nextDynamicLoaded);

const { setupViewer } = vi.hoisted(() => ({
  setupViewer: { id: "owner", org: "org" },
}));

vi.mock("@/lib/actions/seo/action", () => ({ mutateSeo: vi.fn() }));
vi.mock("@/lib/actions/competitors/action", () => ({
  addCompetitor: vi.fn(),
}));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: {
      session: { activeOrganizationId: setupViewer.org },
      user: { id: setupViewer.id },
    },
  }),
}));

const copy = messages.App.Seo;
const clients: QueryClient[] = [];

function page(
  content: React.ReactNode,
  searchParams = "",
  onUrlUpdate?: (event: { searchParams: URLSearchParams }) => void,
) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
      mutations: { gcTime: Number.POSITIVE_INFINITY },
    },
  });
  clients.push(client);
  return (
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <NuqsTestingAdapter
          searchParams={searchParams}
          onUrlUpdate={onUrlUpdate}
          hasMemory
        >
          {content}
        </NuqsTestingAdapter>
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
}

async function renderWorkspace(
  workspace: ProjectSeoWorkspace,
  searchParams = "",
) {
  const view = render(
    page(<SeoWorkspace workspace={workspace} />, searchParams),
  );
  await waitFor(() =>
    expect(
      clients
        .at(-1)
        ?.getQueryData([
          "seo-connection",
          setupViewer.org,
          setupViewer.id,
          "search_console",
        ]),
    ).toBeDefined(),
  );
  return view;
}

/** The setup card alone, for a state change the page gets from a new read. */
function setupCard(workspace: ProjectSeoWorkspace, googleReady = true) {
  const setup = seoSetup(workspace, undefined, googleReady);
  if (!setup) throw new Error("This workspace has no setup");
  const model = { data: workspace, setDialog: vi.fn() };
  return (
    <SeoSetupCard model={model as unknown as SeoWorkspaceModel} setup={setup} />
  );
}

type Reply = Response | Promise<Response>;
/** Workspace reads answer with the workspace; the other routes answer as given. */
function network(
  workspace: ProjectSeoWorkspace,
  routes: {
    connection?: (provider: string) => object;
    properties?: { id: string; name: string }[] | (() => Reply);
    suggestion?: object | (() => Reply);
    brief?: object;
    chat?: (init?: RequestInit) => Reply;
    unfiltered?: ProjectSeoWorkspace | (() => Reply);
  } = {},
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const { pathname, search } = new URL(input, "https://web.test");
      const connection = pathname.match(/\/api\/seo\/connections\/(\w+)$/);
      if (connection)
        return Response.json(
          (await routes.connection?.(connection[1])) ?? {
            provider: connection[1],
            name: connection[1],
            // The properties below are those of Search Console.
            status: connection[1] === "ga4" ? "not_connected" : "connected",
            source: "personal_assistant",
          },
        );
      if (pathname.endsWith("statistics/properties")) {
        if (typeof routes.properties === "function") return routes.properties();
        return Response.json({
          provider: "search_console",
          status: "available",
          reason: null,
          properties: routes.properties ?? [],
        });
      }
      if (pathname.endsWith("/brief") && routes.brief)
        return Response.json(routes.brief);
      if (pathname.endsWith("/brief/suggestion") && routes.suggestion)
        return typeof routes.suggestion === "function"
          ? routes.suggestion()
          : Response.json(routes.suggestion);
      if (pathname.endsWith("/chat"))
        return (
          routes.chat?.(init) ??
          Response.json({ sharing: "personal", turns: [] })
        );
      if (!search && routes.unfiltered)
        return typeof routes.unfiltered === "function"
          ? routes.unfiltered()
          : Response.json(routes.unfiltered);
      return Response.json(workspace);
    }),
  );
}

/** No tab holds a thread or a question field: the floating button opens the sheet on each of them. */
async function openChat(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole("button", { name: copy.chat.title }),
  );
  return screen.findByRole("dialog", { name: copy.chat.title });
}

const primaryButtons = (scope: HTMLElement) =>
  within(scope)
    .getAllByRole("button")
    .filter((button) => button.className.split(" ").includes("bg-primary"))
    .map((button) => button.textContent);

// The page also listens for a change of the screen width, so the stub takes listeners.
const media = (matches: boolean) =>
  ({
    matches,
    addEventListener: () => {},
    removeEventListener: () => {},
  }) as unknown as MediaQueryList;

beforeEach(() => {
  setupViewer.id = "owner";
  setupViewer.org = "org";
  // A pointer device: Enter sends. A touch keyboard has its own test.
  vi.spyOn(window, "matchMedia").mockImplementation((query) =>
    media(query === "(hover: hover)"),
  );
});
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("SEO audit first run", () => {
  it("starts once with the displayed matching property when both a domain and URL prefix cover the page", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    workspace.searchConsolePropertyId = null;
    const domain = "sc-domain:example.com";
    let finishDiscovery!: () => void;
    const waiting = new Promise<void>((resolve) => {
      finishDiscovery = resolve;
    });
    network(workspace, {
      properties: async () => {
        await waiting;
        return Response.json({
          status: "available",
          properties: [
            { id: "https://example.com/", name: "Site prefix" },
            { id: domain, name: "Whole domain" },
          ],
        });
      },
    });
    const action = vi.mocked(mutateSeo);
    action.mockReset().mockResolvedValue({ ok: true, value: null });
    await renderWorkspace(workspace);
    await user.click(
      await screen.findByRole("button", { name: "Run full audit" }),
    );
    const start = await screen.findByRole("button", {
      name: "Run full audit",
    });
    expect(start).toHaveAttribute("aria-busy", "true");
    await user.click(start);
    expect(action).not.toHaveBeenCalled();
    finishDiscovery();
    await waitFor(() => expect(start).not.toHaveAttribute("aria-busy"));
    await user.click(start);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(action).toHaveBeenCalledTimes(1);
    expect(action.mock.calls[0][0].command).toMatchObject({
      kind: "request_analysis",
      body: { searchConsolePropertyId: domain },
    });
  });

  it("keeps shared property hints out of the request and retries the repaired choice once", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    const previous = "https://example.com/old/";
    const replacement = "sc-domain:example.com";
    workspace.sharing = "organization";
    workspace.metrics = [{ ...seoTestMetric(), propertyId: previous }];
    network(workspace, {
      properties: [{ id: replacement, name: "Authorized domain" }],
    });
    const action = vi.mocked(mutateSeo);
    action.mockReset().mockResolvedValue({ ok: true, value: null });
    const refused = {
      ok: false,
      error: { code: "BAD_INPUT", kind: "seo_gsc_property", status: 409 },
    } as const;
    action.mockResolvedValueOnce(refused).mockResolvedValueOnce(refused);
    await renderWorkspace(workspace);
    async function start() {
      await user.click(
        await screen.findByRole("button", { name: "Run full audit" }),
      );
      await user.click(
        await screen.findByRole("button", { name: "Run full audit" }),
      );
      return screen.findByRole("dialog", { name: "Search Console coverage" });
    }
    const first = await start();
    expect(
      within(first).getByRole("heading", { name: "Without Search Console" }),
    ).toBeVisible();
    expect(
      within(first).getByText(
        /skip Search Console clicks, impressions and indexing data/,
      ),
    ).toBeVisible();
    expect(
      within(first).queryByRole("button", { name: "Retry and start audit" }),
    ).toBeNull();
    expect(within(first).getByRole("alert")).toHaveTextContent(
      "every selected page",
    );
    await user.click(within(first).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(action).toHaveBeenCalledTimes(1);

    const warning = await start();
    await user.click(
      within(warning).getByRole("button", { name: "Analytics connections" }),
    );
    const settings = await screen.findByRole("dialog", {
      name: "Analytics connections",
    });
    const section = within(settings).getByRole("region", {
      name: "Search Console",
    });
    await user.click(
      within(section).getByRole("combobox", { name: "Property" }),
    );
    await user.click(
      await screen.findByRole("option", { name: "Authorized domain" }),
    );
    await user.keyboard("{Escape}");
    expect(action).toHaveBeenCalledTimes(2);
    await user.click(
      within(warning).getByRole("button", { name: "Retry and start audit" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const bodies = action.mock.calls.map(([{ command }]) =>
      command.kind === "request_analysis" ? command.body : undefined,
    );
    expect(bodies).toHaveLength(3);
    expect(bodies[1]).not.toHaveProperty("searchConsolePropertyId");
    expect(bodies[2]).toMatchObject({
      searchConsolePropertyId: replacement,
      idempotencyKey: bodies[1]?.idempotencyKey,
    });
    expect(bodies[2]).not.toHaveProperty("allowLimitedAudit");
  });

  it("keeps Continue disabled until both Google sources and the page read settle, including retries", async () => {
    const workspace = seoTestWorkspace();
    const ga = Promise.withResolvers<void>();
    const first = Promise.withResolvers<Response>();
    const retry = Promise.withResolvers<Response>();
    let reads = 0;
    network(workspace, {
      connection: async (provider) => {
        if (provider === "ga4") await ga.promise;
        return {
          provider,
          name: provider,
          status: "not_connected",
          source: "none",
        };
      },
      suggestion: () => (++reads === 1 ? first.promise : retry.promise),
    });
    await renderWorkspace(workspace);
    const setup = within(screen.getByTestId("seo-setup"));
    const skip = () =>
      setup.getByRole("button", { name: copy.setup.skipGoogle });
    expect(skip()).toBeDisabled();
    expect(
      setup.getByRole("progressbar", { name: copy.connections.checking }),
    ).toBeVisible();
    ga.resolve();
    expect(
      await setup.findByRole("progressbar", {
        name: copy.analysis.checkingPage,
      }),
    ).toBeVisible();
    expect(skip()).toBeDisabled();
    first.resolve(new Response(null, { status: 503 }));
    const again = await setup.findByRole("button", {
      name: copy.analysis.retryDetection,
    });
    expect(skip()).toBeEnabled();
    await userEvent.setup().click(again);
    await waitFor(() => expect(skip()).toBeDisabled());
    retry.resolve(Response.json({ action: null, primaryLocale: "de-AT" }));
    expect(await setup.findByText("Austria · German")).toBeVisible();
    expect(setup.queryByRole("progressbar")).toBeNull();
    expect(skip()).toBeEnabled();
  });

  it("allows another page read after a failed check without starting the audit", async () => {
    const workspace = seoTestWorkspace();
    let attempts = 0;
    network(workspace, {
      connection: (provider) => ({
        provider,
        name: provider,
        status: "not_connected",
        source: "none",
      }),
      suggestion: () =>
        ++attempts === 1
          ? new Response(null, { status: 503 })
          : Response.json({ action: null, primaryLocale: "de-AT" }),
    });
    await renderWorkspace(workspace);
    const setup = within(screen.getByTestId("seo-setup"));
    await userEvent.setup().click(
      await setup.findByRole("button", {
        name: copy.analysis.retryDetection,
      }),
    );
    expect(await setup.findByText("Austria · German")).toBeVisible();
    expect(attempts).toBe(2);
    expect(setup.queryByRole("button", { name: "Run full audit" })).toBeNull();
  });

  it("shows page signals at the connection step without a Google account or an audit", async () => {
    const workspace = seoTestWorkspace();
    network(workspace, {
      connection: (provider) => ({
        provider,
        name: provider,
        status: "not_connected",
        source: "none",
      }),
      suggestion: {
        primaryLocale: "de",
        locales: ["de", "fr", "it", "en", "es", "nl", "ja", "pt", "pl", "sv"],
        alternatePages: [{ locale: "fr", url: "https://example.com/fr/" }],
        shippingCountries: ["AT", "FR"],
        marketAdvice: [
          { countryCode: "FR", languageCode: "fr", reason: "shipping" },
        ],
        action: "buy",
        sitemapUrl: "https://example.com/sitemap.xml",
      },
    });
    await renderWorkspace(workspace);
    const setup = within(screen.getByTestId("seo-setup"));
    expect(await setup.findByText("Austria · German")).toBeVisible();
    expect(setup.getByText(copy.analysis.marketSuggested)).toBeVisible();
    expect(
      setup.getByText(/Optional ranking checks for France.*French.*500/),
    ).toBeVisible();
    expect(setup.getByText("Suggested goal · Buy")).toBeVisible();
    await userEvent
      .setup()
      .click(setup.getByText("This page has 9 other language versions"));
    const french = setup.getByRole("link", { name: "French" });
    expect(french).toHaveAttribute("href", "https://example.com/fr/");
    expect(french).toHaveAttribute("target", "_blank");
    expect(setup.queryByRole("link", { name: "Spanish" })).toBeNull();
    expect(setup.getByText("Spanish")).toBeVisible();
    expect(setup.getByText("Sitemap detected")).toBeVisible();
    expect(setup.getByRole("button", { name: "Connect Google" })).toBeVisible();
    expect(setup.queryByRole("button", { name: "Run full audit" })).toBeNull();
  });

  it("carries the goal, market and sitemap to review without adding paid markets", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    const action = vi.mocked(mutateSeo);
    action.mockReset().mockResolvedValue({ ok: true, value: null });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Storage unavailable");
    });
    network(workspace, {
      connection: (provider) => ({
        provider,
        name: provider,
        status: "not_connected",
        source: "none",
      }),
      brief: { revision: 0, pages: [], followUps: [], priorities: [] },
      suggestion: {
        primaryLocale: "de",
        locales: ["de", "fr"],
        action: "buy",
        sitemapUrl: "https://example.com/sitemap.xml",
      },
    });
    await renderWorkspace(workspace);
    const setup = within(screen.getByTestId("seo-setup"));
    await user.click(
      await setup.findByRole("button", { name: "Suggested goal · Buy" }),
    );
    await user.click(
      setup.getByRole("combobox", { name: copy.setup.goal.question }),
    );
    await user.click(await screen.findByRole("option", { name: "Read" }));
    await user.click(
      setup.getByRole("button", { name: /Search market.*Germany/ }),
    );
    await user.click(setup.getByRole("combobox", { name: "Search country" }));
    await user.click(screen.getByRole("option", { name: "France" }));
    await user.click(setup.getByRole("combobox", { name: "Search language" }));
    await user.click(screen.getByRole("option", { name: "French" }));
    await user.click(
      setup.getByRole("button", { name: copy.setup.skipGoogle }),
    );
    expect(await setup.findByText("Page goal: Read")).toBeVisible();
    expect(
      setup.queryByRole("checkbox", { name: "Share this goal" }),
    ).toBeNull();
    expect(setup.getByText("France · French")).toBeVisible();
    await user.click(setup.getByRole("button", { name: "Run full audit" }));
    const review = within(await screen.findByRole("dialog"));
    expect(action).not.toHaveBeenCalled();
    await user.click(review.getByRole("button", { name: "Run full audit" }));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    const { command } = action.mock.calls[0][0];
    if (command.kind !== "request_analysis") throw new Error(command.kind);
    const { body } = command;
    expect(body).toMatchObject({
      countryCode: "FR",
      languageCode: "fr",
      setupGoal: { action: "read" },
    });
    expect(body.sharedBrief).toEqual({
      revision: 0,
      pageIds: [workspace.scope.pageIds[0]],
    });
    expect(body.publicSitemapUrl).toBe("https://example.com/sitemap.xml");
    expect(
      vi
        .mocked(fetch)
        .mock.calls.filter(([url]) =>
          String(url).includes("/brief/suggestion"),
        ),
    ).toHaveLength(1);
    expect(body).not.toHaveProperty("fullAuditPrice.markets");
  });

  it("keeps newsletter signup separate from purchases through setup, review and launch", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    const action = vi.mocked(mutateSeo);
    action.mockReset().mockResolvedValue({ ok: true, value: null });
    network(workspace, {
      connection: (provider) => ({
        provider,
        name: provider,
        status: "not_connected",
        source: "none",
      }),
      brief: { revision: 0, pages: [], followUps: [], priorities: [] },
      suggestion: { primaryLocale: "de", action: "buy", role: "product" },
    });
    await renderWorkspace(workspace);
    const setup = within(screen.getByTestId("seo-setup"));
    await user.click(
      await setup.findByRole("button", { name: /Suggested goal.*Buy/ }),
    );
    const picker = (name = copy.brief.secondaryAction) =>
      setup.getByRole("combobox", { name });
    await user.click(picker());
    expect(screen.queryByRole("option", { name: "Buy" })).toBeNull();
    await user.click(await screen.findByRole("option", { name: "Read" }));
    await user.click(picker(copy.setup.goal.question));
    await user.click(await screen.findByRole("option", { name: "Read" }));
    expect(picker()).toHaveTextContent(copy.brief.unset);
    await user.click(picker(copy.setup.goal.question));
    await user.click(await screen.findByRole("option", { name: "Buy" }));
    await user.click(picker());
    await user.click(
      await screen.findByRole("option", { name: "Newsletter signup" }),
    );
    expect(
      setup.getByRole("button", { name: /Buy.*Newsletter signup/ }),
    ).toBeVisible();
    await user.click(picker());
    await user.click(
      await screen.findByRole("option", { name: copy.brief.unset }),
    );
    await user.click(picker());
    await user.click(
      await screen.findByRole("option", { name: "Newsletter signup" }),
    );
    await user.click(
      setup.getByRole("button", { name: copy.setup.skipGoogle }),
    );
    await user.click(
      await setup.findByRole("button", { name: copy.setup.goal.reviewBrief }),
    );
    const editor = within(await screen.findByRole("dialog"));
    expect(
      editor.getByRole("combobox", { name: "Secondary goal" }),
    ).toHaveTextContent("Newsletter signup");
    await user.click(editor.getByRole("button", { name: copy.cancel }));
    await user.click(
      await setup.findByRole("button", { name: "Run full audit" }),
    );
    const review = within(await screen.findByRole("dialog"));
    expect(review.getByText("Secondary · Newsletter signup")).toBeVisible();
    await user.click(review.getByRole("button", { name: "Run full audit" }));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(action.mock.calls[0][0].command).toMatchObject({
      kind: "request_analysis",
      body: { setupGoal: { action: "buy", secondaryAction: "newsletter" } },
    });
  });

  it("asks for Google before offering the first audit, then permits an explicit skip", async () => {
    const workspace = seoTestWorkspace();
    network(workspace, {
      connection: (provider) => ({
        provider,
        name: provider,
        status: "not_connected",
        source: "none",
      }),
    });
    await renderWorkspace(workspace);
    const setup = screen.getByTestId("seo-setup");
    expect(
      await within(setup).findByRole("button", { name: "Connect Google" }),
    ).toBeVisible();
    // The step names its benefit; only the button says "Connect Google".
    expect(
      within(setup).getByRole("heading", { name: copy.setup.googleTitle }),
    ).toBeVisible();
    expect(within(setup).getAllByText("Connect Google")).toHaveLength(1);
    expect(within(setup).getByText(copy.setup.googleBody)).toBeVisible();
    expect(
      within(setup).queryByRole("button", { name: "Run full audit" }),
    ).toBeNull();
    expect(
      within(setup).getByRole("button", { name: "1 page in this audit" }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(within(setup).getAllByRole("listitem")).toHaveLength(2);
    await userEvent
      .setup()
      .click(
        within(setup).getByRole("button", { name: "Continue without Google" }),
      );
    expect(
      await within(setup).findByRole("button", { name: "Run full audit" }),
    ).toBeVisible();
    expect(
      within(setup).getByRole("heading", {
        name: copy.statistics.title,
      }),
    ).toBeVisible();
    expect(within(setup).queryByText(copy.setup.googleBody)).toBeNull();
  });

  it("does not expose a header run on another tab while Google setup waits", async () => {
    const workspace = seoTestWorkspace();
    network(workspace, {
      connection: (provider) => ({
        provider,
        name: provider,
        status: "not_connected",
        source: "none",
      }),
    });
    await renderWorkspace(workspace, "tab=traffic");
    await screen.findByRole("tab", { name: /Traffic/ });
    expect(screen.queryByRole("button", { name: "Run full audit" })).toBeNull();
  });

  it.each(["viewer", "audit"] as const)(
    "does not carry a skipped Google step into another %s",
    async (change) => {
      const workspace = { ...seoTestWorkspace(), auditId: SEO_TEST_AUDIT };
      const disconnected = (provider: string) => ({
        provider,
        name: provider,
        status: "not_connected",
        source: "none",
      });
      network(workspace, { connection: disconnected });
      const view = await renderWorkspace(workspace);
      await userEvent.setup().click(
        await screen.findByRole("button", {
          name: "Continue without Google",
        }),
      );
      expect(
        await screen.findByRole("button", { name: "Run full audit" }),
      ).toBeVisible();
      const next = { ...workspace };
      if (change === "viewer") setupViewer.id = "another-owner";
      else next.auditId = "3e172eec-844c-45c9-9fbd-252312b502a8";
      network(next, { connection: disconnected });
      view.rerender(page(<SeoWorkspace workspace={next} />));
      expect(
        await screen.findByRole("button", { name: "Continue without Google" }),
      ).toBeVisible();
      expect(
        screen.queryByRole("button", { name: "Run full audit" }),
      ).toBeNull();
    },
  );

  it("uses full Audit history when the selected page has never been checked", async () => {
    const workspace = { ...seoTestWorkspace(), auditId: SEO_TEST_AUDIT };
    const history = {
      ...workspace,
      analyses: [
        {
          id: "prior",
          kind: "page_check" as const,
          status: "completed" as const,
          taskId: null,
          pageIds: ["a-different-page"],
          scopeVersion: 2,
          createdAt: new Date(),
        },
      ],
    };
    network(workspace, {
      unfiltered: history,
      connection: (provider) => ({
        provider,
        name: provider,
        status: "not_connected",
        source: "none",
      }),
    });
    await renderWorkspace(
      workspace,
      `?tab=traffic&pageId=${workspace.scope.pageIds[0]}`,
    );
    expect(
      await screen.findByRole("button", { name: "Run full audit" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Continue without Google" }),
    ).toBeNull();
  });

  it("can retry a failed whole-Audit setup read without connecting Google again", async () => {
    const workspace = { ...seoTestWorkspace(), auditId: SEO_TEST_AUDIT };
    let recovered = false;
    const history = {
      ...workspace,
      analyses: [
        {
          id: "prior",
          kind: "page_check" as const,
          status: "completed" as const,
          taskId: null,
          pageIds: ["a-different-page"],
          scopeVersion: 2,
          createdAt: new Date(),
        },
      ],
    };
    network(workspace, {
      unfiltered: () =>
        recovered
          ? Response.json(history)
          : new Response(null, { status: 404 }),
      connection: (provider) => ({
        provider,
        name: provider,
        status: "not_connected",
        source: "none",
      }),
    });
    await renderWorkspace(
      workspace,
      `?tab=traffic&pageId=${workspace.scope.pageIds[0]}`,
    );
    expect(
      await screen.findByText(copy.setup.historyUnavailable),
    ).toBeVisible();
    recovered = true;
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: copy.retry }));
    expect(
      await screen.findByRole("button", { name: "Run full audit" }),
    ).toBeVisible();
    expect(screen.queryByText(copy.setup.historyUnavailable)).toBeNull();
  });

  it("keeps a completed check runnable without requiring a new Google connection", async () => {
    const workspace = seoTestWorkspace();
    workspace.analyses = [
      {
        id: "done",
        kind: "page_check",
        status: "completed",
        taskId: null,
        pageIds: workspace.scope.pageIds,
        scopeVersion: 2,
        createdAt: new Date(),
      },
    ];
    network(workspace, {
      connection: (provider) => ({
        provider,
        name: provider,
        status: "not_connected",
        source: "none",
      }),
    });
    await renderWorkspace(workspace);
    expect(
      screen.getByRole("button", { name: "Run full audit" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Continue without Google" }),
    ).toBeNull();
  });

  it("keeps only one Google control while a disconnected first check runs", async () => {
    const workspace = seoTestWorkspace();
    workspace.analyses = [
      {
        id: "running",
        kind: "page_check",
        status: "running",
        taskId: null,
        pageIds: workspace.scope.pageIds,
        scopeVersion: 2,
        createdAt: new Date(),
      },
    ];
    network(workspace, {
      connection: (provider) => ({
        provider,
        name: provider,
        status: "not_connected",
        source: "none",
      }),
    });
    await renderWorkspace(workspace);
    expect(
      screen.getAllByRole("button", { name: "Connect Google" }),
    ).toHaveLength(1);
    expect(screen.queryByTestId("seo-statistics-banner")).toBeNull();
  });

  it("keeps the Google step current while the free first check waits to start", async () => {
    const workspace = seoTestWorkspace();
    workspace.analyses = [
      {
        id: "queued",
        kind: "page_check",
        status: "requested",
        taskId: null,
        pageIds: workspace.scope.pageIds,
        scopeVersion: 2,
        createdAt: new Date(),
      },
    ];
    network(workspace, {
      connection: (provider) => ({
        provider,
        name: provider,
        status: "not_connected",
        source: "none",
      }),
    });
    await renderWorkspace(workspace);
    const current = await screen.findAllByRole("listitem", { current: "step" });
    expect(current).toHaveLength(1);
    expect(
      within(current[0]).getByRole("button", { name: "Connect Google" }),
    ).toBeVisible();
  });

  it("marks only the check as the current step while it waits for its owner and Google is not set up", () => {
    const workspace = seoTestWorkspace();
    workspace.activeCheck = {
      analysisId: "a1",
      kind: "audit_full",
      status: "requested",
      pageIds: workspace.scope.pageIds,
      createdAt: new Date(),
      taskId: "task-1",
      needsAttention: true,
    };
    network(workspace);
    render(page(setupCard(workspace, false)));
    const steps = within(screen.getByTestId("seo-setup")).getAllByRole(
      "listitem",
    );
    const current = steps.filter(
      (step) => step.getAttribute("aria-current") === "step",
    );
    expect(current).toEqual([steps[2]]);
  });

  it("has three steps, and a connected account unlocks the first audit", async () => {
    const workspace = seoTestWorkspace();
    network(workspace);
    await renderWorkspace(workspace);
    const setup = screen.getByTestId("seo-setup");
    const steps = within(setup).getAllByRole("listitem");
    expect(steps).toHaveLength(3);
    expect(
      within(steps[2]).getByRole("heading", { name: copy.setup.audit }),
    ).toBeVisible();
    expect(steps[2]).toHaveAttribute("aria-current", "step");
    expect(primaryButtons(setup)).toEqual(["Run full audit"]);
    // The connected account is a completed step; the check is the primary action.

    expect(screen.queryByTestId("seo-statistics-banner")).toBeNull();
    expect(
      screen.queryByRole("heading", { name: copy.agent.nextTitle }),
    ).toBeNull();
  });

  it("names the page check where the workspace has no paid search data", async () => {
    const workspace = seoTestWorkspace();
    workspace.availableActions.canUsePaidSearchData = false;
    network(workspace);
    await renderWorkspace(workspace);
    const setup = screen.getByTestId("seo-setup");
    expect(
      within(setup).getByRole("heading", { name: copy.setup.check }),
    ).toBeVisible();
    expect(within(setup).getByText(copy.setup.checkBody)).toBeVisible();
    expect(primaryButtons(setup)).toEqual(["Run page check"]);
  });

  it("keeps statistics setup inside its existing step while the first check runs", async () => {
    const workspace = seoTestWorkspace();
    workspace.analyses = [
      {
        id: "a1",
        kind: "page_check",
        status: "running",
        taskId: null,
        pageIds: workspace.scope.pageIds,
        scopeVersion: 2,
        // A check that started three hours ago or more is no check in flight.
        createdAt: new Date(),
      },
    ];
    network(workspace, {
      connection: (provider) => ({
        provider,
        name: provider,
        status: provider === "search_console" ? "connected" : "not_connected",
        source: "native",
      }),
    });
    await renderWorkspace(workspace);
    // The check needs no more input, so the wait is the time for the statistics.
    expect(screen.queryByTestId("seo-statistics-banner")).toBeNull();
    const setup = screen.getByTestId("seo-setup");
    // The settings are in the account card's menu: no second button stands under the card.
    expect(
      await within(setup).findByRole("button", {
        name: copy.connections.options,
      }),
    ).toBeVisible();
    expect(
      within(setup).queryByRole("button", { name: "Analytics connections" }),
    ).toBeNull();
    expect(within(setup).getByText(copy.setup.checkRunning)).toBeVisible();
    expect(primaryButtons(setup)).toEqual([]);
  });

  it("keeps the first running audit controls visible, and starts a second check from them", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    workspace.analyses = [
      {
        id: "first-audit",
        kind: "audit_full",
        status: "running",
        taskId: null,
        pageIds: workspace.scope.pageIds,
        scopeVersion: workspace.scope.version,
        createdAt: new Date(),
      },
    ];
    network(workspace);
    await renderWorkspace(workspace);
    expect(screen.getByRole("group", { name: "Checks" })).toBeVisible();
    const setup = screen.getByTestId("seo-setup");
    // A check in flight does not hold back another: each run names the check a press starts, not the one that runs.
    const runButtons = screen.getAllByRole("button", {
      name: copy.runFullAudit,
    });
    expect(
      screen.queryByRole("button", { name: copy.setup.checkRunningBadge }),
    ).toBeNull();
    const headerRun = runButtons.find((button) => !setup.contains(button));
    expect(headerRun).toBeDefined();
    for (const button of runButtons)
      expect(button).not.toHaveAttribute("aria-disabled");
    await user.click(screen.getByRole("button", { name: copy.runMenu.label }));
    expect(
      screen.getByRole("menuitem", { name: "Targeted checks" }),
    ).not.toHaveAttribute("aria-disabled");
    expect(
      screen.queryByRole("menuitem", { name: /^(Light audit|Custom check)/ }),
    ).toBeNull();
    await user.click(
      screen.getByRole("menuitem", { name: copy.monitor.create }),
    );
    // A schedule opens on the Light audit: the full audit stays the default of a one-off run.
    expect(
      await screen.findByRole("dialog", {
        name: copy.monitor.schedule.audit_light,
      }),
    ).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: copy.runMenu.label }),
      ).toHaveFocus(),
    );
    await user.click(headerRun as HTMLElement);
    expect(await screen.findByRole("dialog")).toBeVisible();
  });

  it("explains automatic collection on Traffic once the account is connected", async () => {
    const workspace = seoTestWorkspace();
    network(workspace, {
      properties: [{ id: "sc-domain:example.com", name: "Example" }],
      connection: (provider) => ({
        provider,
        name: provider,
        status: provider === "search_console" ? "connected" : "not_connected",
        source: "native",
      }),
    });
    await renderWorkspace(workspace, "?tab=traffic");
    expect(
      await screen.findByText(copy.overview.trafficSyncBody),
    ).toBeVisible();
    expect(screen.queryByText(copy.queries.notConnected)).toBeNull();
    expect(
      screen.queryByRole("button", { name: copy.queries.connect }),
    ).toBeNull();
    // Nothing is measured yet: one card asks for the sync, and no second empty card asks again.
    expect(screen.queryByText(copy.queries.notSynced)).toBeNull();
    expect(
      screen.getAllByRole("button", { name: "Analytics connections" }),
    ).toHaveLength(1);
  });

  it.each([1, 9])(
    "keeps Google connected without an exact metrics snapshot for %i pages",
    async (count) => {
      const workspace = seoTestCheckedAudit();
      for (let i = 1; i < count; i++) {
        const id = crypto.randomUUID();
        workspace.pages.push({
          ...workspace.pages[0],
          id,
          url: "https://example.com/" + i,
        });
        workspace.scope.pageIds.push(id);
      }
      network(workspace, {
        connection: (provider) => ({
          provider,
          name: provider,
          status: "connected",
          source: "native",
        }),
      });
      const pageId = workspace.pages[0].id;
      await renderWorkspace(workspace, count === 1 ? "?pageId=" + pageId : "");
      const verdict = await screen.findByTestId("seo-agent-verdict");
      expect(
        await screen.findByTestId("seo-plan-inline-chat"),
      ).toContainElement(verdict);
      expect(
        screen.queryByRole("button", { name: "Ask the SEO agent" }),
      ).toBeNull();
      expect(screen.queryByTestId("seo-statistics-banner")).toBeNull();
      expect(screen.queryByTestId("seo-agent-statistics")).toBeNull();
    },
  );
  it("keeps the click trend inside a single scoped conversation", async () => {
    const workspace = seoTestCheckedAudit();
    const metric = seoTestMetric();
    metric.points.unshift({ date: "2026-01-01", value: 1 });
    workspace.metrics = [metric];
    network(workspace);
    await renderWorkspace(workspace, "?pageId=" + workspace.pages[0].id);
    expect(await screen.findByTestId("seo-plan-inline-chat")).toContainElement(
      screen.getByTestId("seo-agent-graphics"),
    );
  });
  it("does not offer a transient single-provider approval while Analytics is loading", async () => {
    const workspace = seoTestCheckedAudit();
    const waiting = Promise.withResolvers<void>();
    network(workspace, {
      connection: async (provider) => {
        if (provider === "ga4") await waiting.promise;
        return {
          provider,
          name: provider,
          status: "not_connected",
          source: "none",
        };
      },
    });
    await renderWorkspace(workspace);
    await screen.findByTestId("seo-agent-verdict");
    expect(screen.queryByTestId("seo-agent-statistics")).toBeNull();
    waiting.resolve();
    expect(
      await screen.findByText(copy.agent.analyticsNotice.titleBoth),
    ).toBeVisible();
  });
  it("keeps GitHub directly above Analytics and leaves Analytics in place on dismissal", async () => {
    const workspace = seoTestCheckedAudit();
    network(workspace, {
      connection: (provider) => ({
        provider,
        name: provider,
        status: provider === "search_console" ? "connected" : "not_connected",
        source: "native",
      }),
    });
    const offer = Promise.resolve({ viewer: "placement:org" });
    await act(async () =>
      render(
        page(
          <SeoWorkspace
            workspace={workspace}
            githubSuggestion={<SeoGithubSuggestion offer={offer} />}
          />,
        ),
      ),
    );
    const analytics = await screen.findByTestId("seo-agent-statistics");
    const github = screen.getByRole("region", { name: copy.github.title });
    expect(github.nextElementSibling).toBe(analytics);
    await userEvent.click(
      screen.getByRole("button", { name: copy.github.dismiss }),
    );
    expect(github).not.toBeInTheDocument();
    expect(screen.getByTestId("seo-agent-statistics")).toBe(analytics);
  });

  it("only names the missing connection when no metrics match the selection", async () => {
    const workspace = seoTestCheckedAudit();
    network(workspace, {
      connection: (provider) => ({
        provider,
        name: provider,
        status: provider === "search_console" ? "connected" : "not_connected",
        source: "native",
      }),
    });
    await renderWorkspace(workspace);
    expect(
      await screen.findByText(copy.agent.analyticsNotice.title),
    ).toBeVisible();
    expect(screen.queryByTestId("seo-statistics-banner")).toBeNull();
  });

  it("asks for the account on the Traffic tab while no account is connected", async () => {
    const workspace = seoTestWorkspace();
    network(workspace, {
      connection: (provider) => ({
        provider,
        name: provider,
        status: "not_connected",
        source: "none",
      }),
    });
    await renderWorkspace(workspace, "?tab=traffic");
    // The sentence names the button under it ("Set up statistics"), not the button of the Agent banner.
    expect(
      await screen.findByText(copy.overview.trafficSetupBody),
    ).toBeVisible();
    expect(
      screen.queryByText(copy.agent.steps.connect.search_console),
    ).toBeNull();
    // The answer "not connected" is in, so the text below is not the text of a pending read.
    await waitFor(() =>
      expect(
        clients
          .at(-1)
          ?.getQueryCache()
          .findAll({ queryKey: ["seo-connection"] })
          .some((query) => query.state.data !== undefined),
      ).toBe(true),
    );
    expect(screen.queryByText(copy.overview.trafficSyncBody)).toBeNull();
    // One card and one button ask for the account: no second empty card for Search Console.
    expect(screen.queryByText(copy.queries.notConnected)).toBeNull();
    const setUp = screen.getAllByRole("button", {
      name: copy.overview.manageConnections,
    });
    expect(setUp).toHaveLength(1);
    // Statistics are optional: the set-up button is tinted, not the brand fill (owner, 2026-11-13). The run
    // stays in the secondary look. Its arrow, which schedules the follow-up, is part of the same control.
    expect(setUp[0]).toHaveClass("bg-quinary");
    expect(
      screen.queryByRole("button", { name: copy.runMenu.label }),
    ).toBeNull();
    expect(document.querySelectorAll("button.bg-primary")).toHaveLength(0);
    expect(
      screen.queryByRole("button", { name: copy.runFullAudit }),
    ).toBeNull();
  });

  it("offers the full audit and a free retry after the first page check fails", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    workspace.analyses = [
      {
        id: "a1",
        kind: "page_check",
        status: "failed",
        taskId: null,
        pageIds: workspace.scope.pageIds,
        scopeVersion: 2,
        createdAt: new Date("2026-01-02T12:00:00Z"),
      },
    ];
    network(workspace);
    await renderWorkspace(workspace);
    const setup = screen.getByTestId("seo-setup");
    const steps = within(setup).getAllByRole("listitem");
    expect(within(steps[2]).getByText(copy.setup.checkFailed)).toBeVisible();
    // A failed free first check offers the free check again, also for a paid workspace.
    expect(primaryButtons(setup)).toEqual(["Run full audit"]);
    await user.click(
      within(steps[2]).getByRole("button", { name: copy.retryPageCheck }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: copy.analysis.page_check,
    });
    expect(
      within(dialog).getByRole("button", {
        name: copy.analysis.start.page_check,
      }),
    ).toBeEnabled();
    expect(mutateSeo).not.toHaveBeenCalled();
    expect(steps[2]).toHaveAttribute("aria-current", "step");
  });

  it("keeps keyboard focus on the check button when the check starts to run, and says when it started and how far it is", async () => {
    const workspace = seoTestWorkspace();
    network(workspace);
    const client = page(setupCard(workspace));
    const view = render(client);
    const button = screen.getByRole("button", { name: "Run full audit" });
    button.focus();
    const running = seoTestWorkspace();
    const check = {
      id: "a1",
      kind: "audit_full" as const,
      status: "running" as const,
      taskId: null,
      pageIds: running.scope.pageIds,
      scopeVersion: 2,
      createdAt: new Date(),
    };
    running.analyses = [check];
    view.rerender(page(setupCard(running)));
    expect(document.activeElement).toBe(button);
    expect(button).not.toHaveAttribute("aria-disabled");
    // The button keeps the name of the check it starts; the badge beside it says one runs.
    expect(button).toHaveAccessibleName("Run full audit");
    expect(screen.getByText("Check running")).toBeVisible();
    // A pause while it runs disables the same button in place: focus stays, and the button points to the reason.
    const paused = structuredClone(running);
    paused.availableActions.canRequestAnalysis = false;
    view.rerender(page(setupCard(paused)));
    expect(document.activeElement).toBe(button);
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAccessibleDescription(copy.setup.pausedReason);
    view.rerender(page(setupCard(running)));
    // Core gives a start time and no progress. A full audit of one page has the time of that page and of the
    // four pages it adds (30 minutes) and the steps after them (20 minutes): the card says the time left, as an
    // estimate.
    expect(
      screen.getByText("Started just now. About 50 minutes left (estimate)."),
    ).toBeVisible();
    expect(
      screen.getByRole("progressbar", {
        name: "Progress of the check (estimate)",
      }),
    ).toHaveAttribute("aria-valuenow", "0");
    const at = (minutes: number, kind: "audit_full" | "page_check") => {
      const earlier = seoTestWorkspace();
      earlier.analyses = [
        {
          ...check,
          kind,
          createdAt: new Date(Date.now() - minutes * 60_000),
        },
      ];
      view.rerender(page(setupCard(earlier)));
    };
    at(12, "audit_full");
    expect(
      screen.getByText(
        "Started 12 minutes ago. About 38 minutes left (estimate).",
      ),
    ).toBeVisible();
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "24",
    );
    // Past the usual time the bar does not fill and the words promise no time.
    at(55, "audit_full");
    expect(
      screen.getByText("Started 55 minutes ago. It takes longer than usual."),
    ).toBeVisible();
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "95",
    );
    // A first page check has no usual time: the card invents no share and no time left.
    at(12, "page_check");
    expect(screen.getByText("Started 12 minutes ago.")).toBeVisible();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("starts a second check while one runs: the press opens the form", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    network(workspace);
    const view = render(
      page(<SeoWorkspace workspace={workspace} />, "?tab=actions"),
    );
    // Without a check in flight the empty Actions tab opens the check form.
    await user.click(screen.getByRole("button", { name: "Run a check" }));
    expect(await screen.findByRole("dialog")).toBeVisible();
    view.unmount();
    const running = seoTestWorkspace();
    running.analyses = [
      {
        id: "a1",
        kind: "audit_full",
        status: "running",
        taskId: null,
        pageIds: running.scope.pageIds,
        scopeVersion: 2,
        createdAt: new Date(),
      },
    ];
    network(running);
    render(page(<SeoWorkspace workspace={running} />, "?tab=actions"));
    await user.click(screen.getByRole("button", { name: "Run a check" }));
    expect(await screen.findByRole("dialog")).toBeVisible();
  });

  it("shows the runs of the site over the tabs, and the page of an older run on a press", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    const run = (observedAt: string, issues: number) => ({
      observationId: crypto.randomUUID(),
      kind: "audit_full",
      observedAt: new Date(observedAt),
      issues,
      seconds: 600,
    });
    // The first saved run keeps the timeline and the same run/schedule controls as later runs.
    workspace.runs = [run("2026-11-12T13:00:00Z", 5)];
    network(workspace);
    const view = render(page(<SeoWorkspace workspace={workspace} />));
    expect(screen.getByRole("group", { name: "Checks" })).toBeVisible();
    expect(
      within(screen.getByRole("group", { name: "Checks" })).getByRole(
        "button",
        { name: "Nov 12 5 rule issues" },
      ),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      await screen.findByRole("button", { name: copy.runFullAudit }),
    ).toBeVisible();
    expect(screen.queryByTestId("seo-setup")).toBeNull();
    await user.click(screen.getByRole("button", { name: copy.runMenu.label }));
    await user.click(
      screen.getByRole("menuitem", { name: copy.monitor.create }),
    );
    expect(
      await screen.findByRole("dialog", {
        name: copy.monitor.schedule.audit_light,
      }),
    ).toBeVisible();
    await user.keyboard("{Escape}");
    view.unmount();
    workspace.runs.push(run("2026-11-10T09:00:00Z", 6));
    const latestView = render(page(<SeoWorkspace workspace={workspace} />));
    const runs = within(screen.getByRole("group", { name: "Checks" }));
    const newest = runs.getByRole("button", {
      name: /Nov 12 5 rule issues/,
    });
    const older = runs.getByRole("button", {
      name: "Nov 10 6 rule issues",
    });
    expect(newest).toHaveAttribute("aria-pressed", "true");
    expect(older).toHaveAttribute("aria-pressed", "false");
    await user.click(older);
    await waitFor(() => expect(older).toHaveAttribute("aria-pressed", "true"));
    expect(newest).toHaveAttribute("aria-pressed", "false");
    // The row shows the pick: the date fields stay closed.
    expect(document.getElementById("seo-period-from")).toBeNull();
    // An earlier check in view says so, with the way back to the newest.
    expect(screen.getByText(/Earlier check \(Nov 10\)\./)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Show the latest" }));
    await waitFor(() => expect(newest).toHaveAttribute("aria-pressed", "true"));
    expect(screen.queryByText(/Earlier check/)).toBeNull();
    // The way back leaves with its line: focus stays in the row.
    expect(newest).toHaveFocus();
    // A direct press picks an entry and returns to the newest without a second popup click.
    await user.click(older);
    await waitFor(() => expect(older).toHaveAttribute("aria-pressed", "true"));
    await user.click(newest);
    await waitFor(() => expect(newest).toHaveAttribute("aria-pressed", "true"));
    latestView.unmount();
    await renderWorkspace(workspace, "?to=2026-11-11");
    await user.click(
      screen.getByRole("button", {
        name: /Nov 10 6 rule issues/,
        pressed: true,
      }),
    );
    expect(await screen.findByText(/Earlier check \(Nov 10\)/)).toBeVisible();
  });

  it("opens the added page count with the keyboard and lists only the current audit URLs in scope order", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    const home = workspace.pages[0];
    const pricing = {
      ...home,
      id: crypto.randomUUID(),
      label: "Pricing",
      url: "https://example.com/products/upgrade?plan=annual",
    };
    const outside = {
      ...home,
      id: crypto.randomUUID(),
      label: "Support",
      url: "https://example.com/help",
    };
    workspace.pages = [outside, home, pricing];
    workspace.scope.pageIds = [pricing.id, home.id];
    network(workspace);
    await renderWorkspace(workspace);
    const setup = within(screen.getByTestId("seo-setup"));
    const heading = setup.getByRole("heading", {
      level: 4,
      name: /2 pages in this audit/,
    });
    const toggle = within(heading).getByRole("button", {
      name: "2 pages in this audit",
    });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(setup.queryByRole("link", { name: pricing.url })).toBeNull();
    expect(setup.queryByRole("button", { name: copy.addPage })).toBeNull();
    const requests = vi.mocked(fetch).mock.calls.length;
    toggle.focus();
    await user.keyboard("{Enter}");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const links = setup.getAllByRole("link", { name: /^https:\/\// });
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      pricing.url,
      home.url,
    ]);
    expect(links.map((link) => link.textContent)).toEqual([
      pricing.url,
      home.url,
    ]);
    expect(setup.getByRole("button", { name: copy.addPage })).toBeVisible();
    await user.keyboard(" ");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveFocus();
    expect(fetch).toHaveBeenCalledTimes(requests);
  });

  it("shows only the page step before a page is added", async () => {
    const workspace = seoTestWorkspace();
    workspace.pages = [];
    workspace.scope.pageIds = [];
    workspace.availableActions.canRequestAnalysis = false;
    network(workspace, {
      connection: (provider) => ({
        provider,
        name: provider,
        status: "not_connected",
        source: "none",
      }),
    });
    await renderWorkspace(workspace);
    const setup = within(screen.getByTestId("seo-setup"));
    expect(
      setup.queryByRole("button", { name: /pages? in this audit/ }),
    ).toBeNull();
    expect(setup.getAllByRole("listitem")).toHaveLength(1);
    expect(setup.getByRole("button", { name: copy.addPage })).toBeVisible();
    expect(
      setup.queryByRole("button", { name: copy.setup.skipGoogle }),
    ).toBeNull();
    expect(setup.queryByText(copy.setup.check)).toBeNull();
  });

  it("keeps Connect or Skip before the unavailable check step on Mainnet", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    workspace.availableActions.canRequestAnalysis = false;
    network(workspace, {
      connection: (provider) => ({
        provider,
        name: provider,
        status: "not_connected",
        source: "none",
      }),
    });
    await renderWorkspace(workspace);
    expect(screen.getByTestId("seo-setup")).toBeVisible();
    expect(
      screen.getByRole("button", { name: copy.setup.skipGoogle }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: copy.runFullAudit }),
    ).toBeNull();
    expect(screen.queryByText(copy.setup.audit)).toBeNull();
    await user.click(
      screen.getByRole("button", { name: copy.setup.skipGoogle }),
    );
    const start = within(screen.getByTestId("seo-setup")).getByRole("button", {
      name: copy.setup.pausedStart,
    });
    expect(start).toBeVisible();
    expect(start).toHaveAttribute("aria-disabled", "true");
    expect(start).toHaveAccessibleDescription(copy.setup.pausedReason);
    // The reason is the line right above the button it blocks.
    expect(start.previousElementSibling).toHaveTextContent(
      copy.setup.pausedReason,
    );
    expect(
      screen.queryByRole("button", { name: copy.runFullAudit }),
    ).toBeNull();
  });

  it("reveals Run audit only after the Google step is connected or explicitly skipped", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    network(workspace, {
      connection: (provider) => ({
        provider,
        name: provider,
        status: "not_connected",
        source: "none",
      }),
    });
    await renderWorkspace(workspace);
    expect(screen.queryByText(copy.setup.audit)).toBeNull();
    await user.click(
      screen.getByRole("button", { name: copy.setup.skipGoogle }),
    );
    expect(
      screen.getByRole("button", { name: copy.runFullAudit }),
    ).toBeVisible();
  });

  it("shows submission progress and then the accepted running check", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    network(workspace);
    let finish: (value: { ok: true; value: null }) => void = () => {};
    vi.mocked(mutateSeo).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await renderWorkspace(workspace);
    await user.click(screen.getByRole("button", { name: copy.runFullAudit }));
    const submit = within(await screen.findByRole("dialog")).getByRole(
      "button",
      { name: "Run full audit" },
    );
    await user.click(submit);
    expect(vi.mocked(mutateSeo).mock.calls[0][0]).toMatchObject({
      command: { kind: "request_analysis", body: { includeSitemaps: true } },
    });
    expect(submit).toHaveAttribute("aria-busy", "true");
    workspace.analyses = [
      {
        id: crypto.randomUUID(),
        kind: "audit_full",
        status: "requested",
        taskId: null,
        pageIds: workspace.scope.pageIds,
        scopeVersion: workspace.scope.version,
        createdAt: new Date(),
      },
    ];
    finish({ ok: true, value: null });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Core accepted the check and its Task has not started: it waits, and no word says that it runs.
    expect(
      screen.getByText((text) => text.startsWith(copy.setup.checkRequestedNow)),
    ).toBeVisible();
    expect(screen.queryByText(copy.setup.checkStartedNow)).toBeNull();
    expect(screen.getByText(copy.analysis.confirmed)).toBeVisible();
    // Neither the step, a badge, nor the status region says that it runs.
    expect(screen.queryByText(copy.setup.checkRunning)).toBeNull();
    expect(screen.queryByText(copy.setup.checkRunningBadge)).toBeNull();
    // A queued check does not hold back another: the run names the check it starts.
    expect(screen.queryByRole("button", { name: copy.runs.queued })).toBeNull();
    for (const button of screen.getAllByRole("button", {
      name: copy.runFullAudit,
    }))
      expect(button).not.toHaveAttribute("aria-disabled");
  });

  it("keeps the setup run closed where no check can start, while one runs", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    workspace.availableActions.canRequestAnalysis = false;
    workspace.analyses = [
      {
        id: "first-audit",
        kind: "audit_full",
        status: "running",
        taskId: null,
        pageIds: workspace.scope.pageIds,
        scopeVersion: workspace.scope.version,
        createdAt: new Date(),
      },
    ];
    network(workspace);
    await renderWorkspace(workspace);
    // The run is disabled in place and keeps its reason while the other check runs: no second start button.
    const setup = within(screen.getByTestId("seo-setup"));
    expect(
      setup.queryByRole("button", { name: copy.setup.pausedStart }),
    ).toBeNull();
    const run = setup.getByRole("button", { name: copy.runFullAudit });
    expect(run).toHaveAttribute("aria-disabled", "true");
    expect(run).toHaveAccessibleDescription(copy.setup.pausedReason);
    expect(setup.getByText(copy.setup.checkRunningBadge)).toBeVisible();
    // The header run names the check and points to the same reason: the workspace notice gives way to setup.
    const [header, ...others] = screen
      .getAllByRole("button", { name: copy.runFullAudit })
      .filter((button) => !screen.getByTestId("seo-setup").contains(button));
    expect(others).toEqual([]);
    expect(header).toHaveAttribute("aria-disabled", "true");
    expect(header).toHaveAccessibleDescription(copy.setup.pausedReason);
    await user.click(run);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("ends setup for a filtered view, which keeps the notice", async () => {
    const workspace = seoTestWorkspace();
    workspace.availableActions.canRequestAnalysis = false;
    network(workspace);
    await renderWorkspace(workspace, `?pageId=${workspace.scope.pageIds[0]}`);
    expect(screen.queryByTestId("seo-setup")).toBeNull();
    expect(screen.getByText(copy.dispatchPaused)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Run a check" })).toBeNull();
    // The headline does not ask for a check that cannot run here.
    expect(screen.getByTestId("seo-agent-verdict")).toHaveTextContent(
      /^No check yet$/,
    );
  });

  it.each([
    [true, copy.keywords.emptyBody, copy.competitors.emptyBody],
    [false, copy.keywords.emptyBodyOff, copy.competitors.emptyBodyOff],
  ])(
    "names a check in the empty rankings only where a check can run: %s",
    async (can, keywords, competitors) => {
      const workspace = seoTestWorkspace();
      workspace.availableActions.canRequestAnalysis = can;
      network(workspace);
      await renderWorkspace(workspace, "?tab=rankings");
      expect(screen.getByText(keywords)).toBeVisible();
      await userEvent.click(screen.getByRole("tab", { name: "Competitors" }));
      expect(screen.getByRole("tab", { name: "Competitors" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      expect(screen.getByText(competitors)).toBeVisible();
    },
  );

  it("offers the Search Console searches where no keyword is tracked", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    workspace.searchQueries = {
      observationId: "c6b8a2c4-5b8e-4f0e-9a51-1f2f8a3f7c11",
      propertyId: "sc-domain:example.com",
      from: "2026-10-01",
      to: "2026-10-28",
      timeZone: "UTC",
      observedAt: new Date("2026-10-29T00:00:00Z"),
      rowLimit: 250,
      truncated: false,
      rows: [
        {
          id: "solar",
          query: "solar battery",
          pageUrl: workspace.pages[0].url,
          clicks: 0,
          impressions: 1,
          ctr: 0,
          averagePosition: 3,
        },
      ],
    };
    network(workspace);
    await renderWorkspace(workspace, "?tab=rankings");
    const offered = screen.getByTestId("seo-keyword-suggestions");
    expect(
      within(offered).getByText("Google already shows you for 1 search"),
    ).toBeVisible();
    expect(within(offered).getByText("Average position 3.0")).toBeVisible();
    // The offer replaces the empty text; it does not sit under it.
    expect(screen.queryByText(copy.keywords.empty)).toBeNull();
    await user.click(
      within(offered).getByRole("button", {
        name: "Track solar battery as a keyword",
      }),
    );
    expect(
      within(await screen.findByRole("dialog")).getByDisplayValue(
        "solar battery",
      ),
    ).toBeVisible();
  });

  it("leads with the search numbers and says once that checks are off", async () => {
    const workspace = seoTestWorkspace();
    Object.assign(workspace.availableActions, {
      canRequestAnalysis: false,
      canCreateMonitor: false,
      canUsePaidSearchData: false,
    });
    workspace.metrics = [
      seoTestMetric(),
      {
        ...seoTestMetric(),
        id: "sync:impressions",
        key: "impressions",
        value: 35,
      },
    ];
    network(workspace);
    const user = userEvent.setup();
    let params = new URLSearchParams();
    render(
      page(
        <SeoWorkspace workspace={workspace} />,
        `?pageId=${workspace.scope.pageIds[0]}&trafficScope=site&to=2026-01-03`,
        (event) => {
          params = event.searchParams;
        },
      ),
    );
    await screen.findByTestId("seo-agent-traffic");
    // No check can run: the headline is what is known, and the figure under it names the period only.
    expect(screen.getByTestId("seo-agent-verdict")).toHaveTextContent(
      /^Google search on this page: 2 clicks, 35 impressions$/,
    );
    expect(screen.getByTestId("seo-agent-traffic")).toHaveTextContent(
      // The name also says where the figure leads.
      /^Traffic: Jan 1\W+2, 2026$/,
    );
    // One notice above the tabs; no second line about schedules under the chat.
    expect(screen.getByText(copy.dispatchPaused)).toBeVisible();
    expect(screen.queryByTestId("seo-automation")).toBeNull();
    await user.click(screen.getByTestId("seo-agent-traffic"));
    await waitFor(() => {
      expect(
        vi.mocked(fetch).mock.calls.some(([url]) => {
          const params = new URL(String(url), "https://web.test").searchParams;
          return (
            params.get("pageId") === workspace.scope.pageIds[0] &&
            params.get("from") === "2026-01-01" &&
            params.get("to") === "2026-01-02"
          );
        }),
      ).toBe(true);
    });
    expect(params.get("trafficScope")).toBe("audit");
    await user.click(screen.getByRole("tab", { name: "Agent" }));
    await waitFor(() => expect(params.has("trafficTo")).toBe(false));
    expect(params.has("trafficScope")).toBe(false);
    expect(params.get("from")).toBeNull();
    expect(params.get("to")).toBe("2026-01-03");
  });

  it("offers the first check in a filtered view, which has no setup card", async () => {
    const user = userEvent.setup();
    const workspace = seoTestWorkspace();
    network(workspace);
    await renderWorkspace(workspace, `?pageId=${workspace.scope.pageIds[0]}`);
    expect(screen.queryByTestId("seo-setup")).toBeNull();
    expect(screen.getByTestId("seo-agent-verdict")).toHaveTextContent(
      /^No check yet\. Run one to find issues\.$/,
    );
    expect(screen.queryByRole("button", { name: copy.runAnalysis })).toBeNull();
    await user.click(screen.getByRole("button", { name: copy.runFullAudit }));
    expect(await screen.findByRole("dialog")).toBeVisible();
  });
});

describe("SEO agent chat", () => {
  const turn = (question: string, response: string) => ({
    id: crypto.randomUUID(),
    question,
    response,
    status: "completed",
    actions: [],
    scope: { pageIds: [] },
    createdAt: new Date().toISOString(),
  });
  // An Audit with a finished check: the result card leads, not the setup card.
  const chatWorkspace = seoTestCheckedAudit;

  it("has no question field on the page while the setup card leads: the floating button opens the chat", async () => {
    const user = userEvent.setup();
    const workspace = { ...seoTestWorkspace(), auditId: SEO_TEST_AUDIT };
    network(workspace, {});
    await renderWorkspace(workspace);
    await screen.findByTestId("seo-setup");
    expect(screen.queryByLabelText("Your question")).toBeNull();
    await user.click(screen.getByRole("button", { name: copy.chat.title }));
    expect(
      within(
        await screen.findByRole("dialog", { name: copy.chat.title }),
      ).getByLabelText("Your question"),
    ).toBeVisible();
  });

  it("offers the agent from one floating button on other tabs, and reads no conversation before it is pressed", async () => {
    const user = userEvent.setup();
    const workspace = chatWorkspace();
    const reads = vi.fn();
    network(workspace, {
      chat: () => {
        reads();
        return Response.json({ sharing: "personal", turns: [] });
      },
    });
    await renderWorkspace(workspace, "?tab=keywords");
    await screen.findByRole("button", { name: copy.chat.title });
    expect(screen.queryByLabelText("Your question")).toBeNull();
    expect(
      screen.getAllByRole("button", { name: copy.chat.title }),
    ).toHaveLength(1);
    await user.click(screen.getByRole("tab", { name: "Actions" }));
    expect(
      screen.getAllByRole("button", { name: copy.chat.title }),
    ).toHaveLength(1);
    expect(reads).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: copy.chat.title }));
    expect(
      within(
        await screen.findByRole("dialog", { name: copy.chat.title }),
      ).getByLabelText("Your question"),
    ).toBeVisible();
    await waitFor(() => expect(reads).toHaveBeenCalled());
    // The sheet has no trigger of its own: the button gets the focus back when it closes.
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: copy.agent.ask }),
      ).toHaveFocus(),
    );
  });

  it("shows HTML tag names in a reply as text, and loads no image from it", async () => {
    const workspace = chatWorkspace();
    const saved = turn(
      "Title?",
      "The <title> is 82 characters. ![x](https://outside.example/p.png)",
    );
    // A newer Core can name a dialog this build does not have.
    Object.assign(saved, { actions: [{ kind: "dialog", dialog: "future" }] });
    network(workspace, {
      chat: () => Response.json({ sharing: "personal", turns: [saved] }),
    });
    await renderWorkspace(workspace, "?tab=keywords");
    const sheet = await openChat(userEvent.setup());
    expect(
      await within(sheet).findByText(/The <title> is 82 characters\./),
    ).toBeVisible();
    // A scope that names no pages shows no "0 pages".
    expect(within(sheet).queryByText(/0 pages/)).toBeNull();
    expect(document.querySelector("img[src*='outside.example']")).toBeNull();
  });

  it("sends on Enter, and starts a new line on Shift+Enter, an IME confirm or a touch keyboard", async () => {
    const workspace = chatWorkspace();
    const posts: string[] = [];
    const turns: ReturnType<typeof turn>[] = [];
    network(workspace, {
      chat: (init) => {
        if (init?.method !== "POST")
          return Response.json({ sharing: "personal", turns });
        posts.push(JSON.parse(String(init.body)).question);
        turns.push(turn("First", "Answer one"));
        return Response.json(turns[0]);
      },
    });
    await renderWorkspace(workspace, "?tab=keywords");
    const box = within(await openChat(userEvent.setup())).getByLabelText(
      "Your question",
    );
    fireEvent.change(box, { target: { value: "First" } });
    fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
    // A text field starts no line on Ctrl+Enter by itself: the panel adds it.
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    expect(box).toHaveValue("First\n");
    (box as HTMLTextAreaElement).setSelectionRange(2, 2);
    fireEvent.keyDown(box, { key: "Enter", metaKey: true });
    expect(box).toHaveValue("Fi\nrst\n");
    // Safari reports the Enter that confirms a composition with this key code.
    fireEvent.keyDown(box, { key: "Enter", keyCode: 229 });
    vi.mocked(window.matchMedia).mockImplementation(() => media(false));
    fireEvent.keyDown(box, { key: "Enter" });
    expect(posts).toEqual([]);
    vi.mocked(window.matchMedia).mockImplementation((query) =>
      media(query === "(hover: hover)"),
    );
    fireEvent.keyDown(box, { key: "Enter" });
    expect(await screen.findByText("Answer one")).toBeVisible();
    expect(posts).toEqual(["Fi\nrst"]);
  });

  it("shows a sent question in the thread at once, and gives it back to the field when the send fails", async () => {
    const user = userEvent.setup();
    const workspace = chatWorkspace();
    let answer: (response: Response) => void = () => {};
    network(workspace, {
      chat: (init) =>
        init?.method === "POST"
          ? new Promise<Response>((resolve) => {
              answer = resolve;
            })
          : Response.json({ sharing: "personal", turns: [] }),
    });
    await renderWorkspace(workspace, "?tab=keywords");
    const sheet = await openChat(user);
    const box = within(sheet).getByLabelText("Your question");
    await user.type(box, "Why did clicks fall?");
    await user.click(
      within(sheet).getByRole("button", { name: "Send question" }),
    );
    // Core has not answered: the question is in the thread, and the field is empty.
    expect(
      await within(sheet).findByText("Reading audit results"),
    ).toBeVisible();
    expect(within(sheet).getByText("Why did clicks fall?")).toBeVisible();
    expect(box).toHaveValue("");
    expect(within(sheet).getByText(copy.chat.asked)).toBeInTheDocument();
    answer(new Response(null, { status: 500 }));
    await waitFor(() => expect(box).toHaveValue("Why did clicks fall?"));
    expect(within(sheet).getByRole("alert")).toHaveTextContent(
      copy.chat.failed,
    );
    expect(screen.queryByText("Reading audit results")).toBeNull();
  });

  it("asks about competitors only where the audit has one", async () => {
    const workspace = chatWorkspace();
    const rival = {
      id: "rival",
      url: "https://rival.example/",
      role: "competitor" as const,
      confirmed: true,
      source: "saved" as const,
      rank: null,
      backlinks: null,
      referringDomains: null,
      observedAt: null,
      observationId: null,
      version: 1,
      canConfirm: true,
      exclusionReason: null,
    };
    // The audited page's own row is in the same list; it is no competitor.
    workspace.competitors = [{ ...rival, id: "own", role: "page" }];
    network(workspace);
    await renderWorkspace(workspace, "?tab=keywords");
    const user = userEvent.setup();
    const sheet = await openChat(user);
    expect(
      await within(sheet).findByRole("button", {
        name: copy.agent.prompts.first,
      }),
    ).toBeVisible();
    expect(
      within(sheet).queryByRole("button", {
        name: copy.agent.prompts.competitors,
      }),
    ).toBeNull();
    cleanup();
    workspace.competitors.push(rival);
    await renderWorkspace(workspace, "?tab=keywords");
    expect(
      await within(await openChat(user)).findByRole("button", {
        name: copy.agent.prompts.competitors,
      }),
    ).toBeVisible();
  });

  it("puts a suggested question in the field, to send or change, in the chat sheet", async () => {
    const user = userEvent.setup();
    const workspace = chatWorkspace();
    const posts: string[] = [];
    const turns: ReturnType<typeof turn>[] = [];
    network(workspace, {
      chat: (init) => {
        if (init?.method !== "POST")
          return Response.json({ sharing: "personal", turns });
        posts.push(JSON.parse(String(init.body)).question);
        turns.push(turn(posts[0], "Start with the title."));
        return Response.json(turns[0]);
      },
    });
    await renderWorkspace(workspace, "?tab=keywords");
    const sheet = await openChat(user);
    await user.click(
      await within(sheet).findByRole("button", {
        name: copy.agent.prompts.first,
      }),
    );
    const field = within(sheet).getByLabelText("Your question");
    // The press only fills the field: nothing is sent until Send.
    expect(field).toHaveValue(copy.agent.prompts.first);
    await waitFor(() => expect(field).toHaveFocus());
    expect(posts).toEqual([]);
    // With a question in the field the suggestions step aside.
    expect(
      within(sheet).queryByRole("group", { name: copy.chat.suggestions }),
    ).toBeNull();
    await user.click(
      within(sheet).getByRole("button", { name: copy.chat.send }),
    );
    expect(
      await within(sheet).findByText("Start with the title."),
    ).toBeVisible();
    expect(posts).toEqual([copy.agent.prompts.first]);
    // The chips follow the answer: its follow-up is offered, the question asked is not.
    expect(
      within(sheet).getByRole("button", { name: copy.agent.prompts.howToDo }),
    ).toBeVisible();
    expect(
      within(sheet).queryByRole("button", { name: copy.agent.prompts.first }),
    ).toBeNull();
  });

  it("offers the question of a failed turn again, with no follow-up to it", async () => {
    const user = userEvent.setup();
    const workspace = chatWorkspace();
    const failed = {
      ...turn(copy.agent.prompts.first, ""),
      response: null,
      status: "failed",
    };
    network(workspace, {
      chat: () => Response.json({ sharing: "personal", turns: [failed] }),
    });
    await renderWorkspace(workspace, "?tab=keywords");
    const sheet = await openChat(user);
    expect(
      await within(sheet).findByRole("button", {
        name: copy.agent.prompts.first,
      }),
    ).toBeVisible();
    expect(
      within(sheet).queryByRole("button", { name: copy.agent.prompts.howToDo }),
    ).toBeNull();
  });

  it("asks a failed question of the reader again from the turn, and leaves a teammate's failed question alone", async () => {
    const user = userEvent.setup();
    const workspace = chatWorkspace();
    const failed = (question: string, authorId: string) => ({
      ...turn(question, ""),
      response: null,
      status: "failed",
      author: { id: authorId, name: authorId },
    });
    const turns: object[] = [
      failed("Why did clicks fall?", setupViewer.id),
      failed("Which page is slow?", "teammate"),
    ];
    const posts: string[] = [];
    network(workspace, {
      chat: (init) => {
        if (init?.method !== "POST")
          return Response.json({ sharing: "shared", turns });
        posts.push(JSON.parse(String(init.body)).question);
        const answered = turn(posts[0], "Clicks fell on the home page.");
        turns.push(answered);
        return Response.json(answered);
      },
    });
    await renderWorkspace(workspace, "?tab=keywords");
    const sheet = await openChat(user);
    expect(await within(sheet).findAllByText(copy.chat.failed)).toHaveLength(2);
    // One button: a re-ask of the teammate's question would carry the reader's name.
    const again = within(sheet).getByRole("button", {
      name: copy.chat.askAgain,
    });
    await user.click(again);
    expect(
      await within(sheet).findByText("Clicks fell on the home page."),
    ).toBeVisible();
    expect(posts).toEqual(["Why did clicks fall?"]);
  });

  it("opens the sheet on a touch screen with focus on the thread, so no keyboard covers the answer", async () => {
    const user = userEvent.setup();
    const workspace = chatWorkspace();
    network(workspace, {});
    vi.mocked(window.matchMedia).mockImplementation(() => media(false));
    await renderWorkspace(workspace, "?tab=keywords");
    const sheet = await openChat(user);
    await waitFor(() =>
      expect(
        within(sheet).getByRole("group", { name: copy.chat.title }),
      ).toHaveFocus(),
    );
  });

  it("keeps a question in the field, unsent and across a close, while the agent still works on another", async () => {
    const user = userEvent.setup();
    const workspace = chatWorkspace();
    const running = { ...turn("Earlier", ""), status: "running" };
    let posts = 0;
    network(workspace, {
      chat: (init) => {
        if (init?.method === "POST") posts += 1;
        return Response.json({ sharing: "personal", turns: [running] });
      },
    });
    await renderWorkspace(workspace, "?tab=keywords");
    const first = await openChat(user);
    await within(first).findByText("Earlier");
    // A turn in flight takes no second question: Enter sends nothing.
    await user.type(
      within(first).getByLabelText("Your question"),
      "Half a thought{Enter}",
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const sheet = await openChat(user);
    // Not sent and not lost.
    expect(within(sheet).getByLabelText("Your question")).toHaveValue(
      "Half a thought",
    );
    expect(posts).toBe(0);
  });

  it("does not announce the last reply for a later question that fails, and keeps both drafts", async () => {
    const user = userEvent.setup();
    const workspace = chatWorkspace();
    const turns: ReturnType<typeof turn>[] = [];
    let fail: (response: Response) => void = () => {};
    network(workspace, {
      chat: (init) => {
        if (init?.method !== "POST")
          return Response.json({ sharing: "personal", turns });
        if (turns.length)
          return new Promise<Response>((resolve) => {
            fail = resolve;
          });
        turns.push(turn("First", "Answer one"));
        return Response.json(turns[0]);
      },
    });
    await renderWorkspace(workspace, "?tab=keywords");
    const sheet = await openChat(user);
    const box = within(sheet).getByLabelText("Your question");
    await user.type(box, "First{Enter}");
    expect(await screen.findByText(copy.chat.replied)).toBeInTheDocument();
    await user.type(box, "Second{Enter}");
    await screen.findByText("Reading audit results");
    // The first reply is old news while the second question is out.
    expect(screen.queryByText(copy.chat.replied)).toBeNull();
    await user.type(box, "Third");
    fail(new Response(null, { status: 500 }));
    await waitFor(() => expect(box).toHaveValue("Second\nThird"));
    expect(screen.queryByText(copy.chat.replied)).toBeNull();
  });

  it("gives the question back at the daily limit, and says why a restored draft is too long to send", async () => {
    const workspace = chatWorkspace();
    let posts = 0;
    let limit: (response: Response) => void = () => {};
    network(workspace, {
      chat: (init) => {
        if (init?.method !== "POST")
          return Response.json({ sharing: "personal", turns: [] });
        posts += 1;
        return new Promise<Response>((resolve) => {
          limit = resolve;
        });
      },
    });
    await renderWorkspace(workspace, "?tab=keywords");
    const sheet = await openChat(userEvent.setup());
    const box = within(sheet).getByLabelText("Your question");
    const first = "a".repeat(2_500);
    const second = "b".repeat(2_500);
    fireEvent.change(box, { target: { value: first } });
    fireEvent.keyDown(box, { key: "Enter" });
    await screen.findByText(copy.chat.asked);
    fireEvent.change(box, { target: { value: second } });
    limit(new Response(null, { status: 429 }));
    // Neither draft is lost, though both together pass the limit.
    await waitFor(() => expect(box).toHaveValue(`${first}\n${second}`));
    expect(within(sheet).getByRole("alert")).toHaveTextContent(
      copy.chat.dailyLimit,
    );
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() =>
      expect(within(sheet).getByRole("alert")).toHaveTextContent(
        "over 4,000 characters",
      ),
    );
    expect(posts).toBe(1);
    // The reason leaves once the text fits again.
    fireEvent.change(box, { target: { value: first } });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
