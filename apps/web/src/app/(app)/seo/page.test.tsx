import { nextDynamicLoaded } from "@sokosumi/lazy-chunk/next-dynamic-test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import german from "../../../../messages/de.json";
import messages from "../../../../messages/en.json";
import { SEO_AUDIT_LIST_PAGE_MAX } from "./components/seo-audit-status";
import {
  SEO_TEST_AUDIT,
  SEO_TEST_PAGE,
  SEO_TEST_PROJECT,
  seoTestWorkspace,
} from "./components/seo-test-fixture";
import SeoPage from "./page";

// The workspace loads its tabs and dialogs on their own chunks; these tests read them in the first render.
vi.mock("@/lib/actions/soko-bot/action", () => ({
  connectSokoBotIntegrationAction: vi.fn(),
}));
vi.mock("next/dynamic", () => import("@sokosumi/lazy-chunk/next-dynamic-test"));
// Waited for at collection: a cold load here would spend a hook timeout.
await nextDynamicLoaded();

const m = vi.hoisted(() => ({
  listAudits: vi.fn(),
  getWorkspace: vi.fn(),
  coworkers: vi.fn(),
  createAudit: vi.fn(),
  push: vi.fn(),
  locale: vi.fn<() => Promise<"en" | "de">>(),
  connection: vi.fn(async () => {}),
  githubOffer: vi.fn(),
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: m.connection,
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ push: m.push, refresh: vi.fn() }),
}));
vi.mock("next/headers", () => ({ cookies: async () => new Map() }));
vi.mock("next/cache", () => ({ cacheLife: () => undefined }));
vi.mock("next-intl/server", () => ({
  getLocale: m.locale,
  getTranslations: async (namespace: "App.Seo" | "App.PageSearch") =>
    createTranslator({ locale: "en", messages, namespace }),
}));
vi.mock("@/lib/services/seo.service", () => ({
  seoService: { listAudits: m.listAudits, getWorkspace: m.getWorkspace },
}));
vi.mock("@/lib/actions/seo-connections/action", () => ({
  personalGithubAction: async () => ({
    ok: true,
    value: { connected: false, managed: true },
  }),
  seoGithubAction: async () => ({
    ok: true,
    value: {
      accounts: [],
      grant: null,
      githubAppConfigured: true,
      installUrl: "https://github.com/apps/reader/installations/new",
    },
  }),
}));
vi.mock("./seo-github-data", () => ({
  loadSeoGithubOffer: m.githubOffer,
}));
vi.mock("@/lib/services/coworker.service", () => ({
  coworkerService: { listCoworkers: m.coworkers },
}));
vi.mock("@/lib/actions/seo/create-audit", () => ({
  createSeoAuditAction: m.createAudit,
}));
vi.mock("@/lib/actions/competitors/action", () => ({
  addCompetitor: vi.fn(),
}));
vi.mock("@/lib/actions/seo/action", () => ({
  mutateSeo: vi.fn(),
}));
vi.mock("@/lib/actions/seo/set-audit-archived", () => ({
  setSeoAuditArchivedAction: vi.fn(),
}));
vi.mock("@/lib/actions/seo/save-brief", () => ({
  saveSeoBriefAction: vi.fn(),
}));
vi.mock("@/app/chat/actions", () => ({
  ensureSokoBotDirectRoomAction: vi.fn(),
}));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: { session: { activeOrganizationId: "org" }, user: { id: "owner" } },
  }),
}));

const clients: QueryClient[] = [];
async function show(
  params: Record<string, string> = {},
  locale: "en" | "de" = "en",
) {
  m.locale.mockResolvedValue(locale);
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
      mutations: { gcTime: Number.POSITIVE_INFINITY },
    },
  });
  clients.push(client);
  const page = await SeoPage({ searchParams: Promise.resolve(params) });
  // The GitHub offer streams in: render inside act so its promise settles.
  return act(async () =>
    render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider
          locale={locale}
          timeZone="UTC"
          formats={createFormats()}
          messages={locale === "en" ? messages : german}
        >
          <NuqsTestingAdapter
            searchParams={new URLSearchParams(params)}
            hasMemory
          >
            {page}
          </NuqsTestingAdapter>
        </NextIntlClientProvider>
      </QueryClientProvider>,
    ),
  );
}
beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  m.listAudits.mockResolvedValue({
    audits: [],
    pagination: { nextCursor: null },
  });
  m.coworkers.mockResolvedValue([]);
  m.githubOffer.mockResolvedValue(null);
  m.createAudit.mockResolvedValue({
    ok: true,
    value: {
      ...seoTestWorkspace(),
      projectId: null,
      auditId: SEO_TEST_AUDIT,
      auditName: "Launch pages",
    },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ projects: [], nextCursor: null })),
  );
});
afterEach(() => {
  clients.splice(0).forEach((client) => client.clear());
  vi.unstubAllGlobals();
});

describe("native SEO audit entry", () => {
  it("opens the audit index without a selected Project or assistant", async () => {
    await show();
    expect(screen.getByRole("button", { name: "Create audit" })).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "Start your first SEO audit" }),
    ).toBeVisible();
    // One form under the title: no eyebrow, no single-step list around it.
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
    expect(screen.getByRole("form", { name: "Create audit" })).toBeVisible();
    expect(
      screen.getByText(/read the public page to suggest settings/),
    ).toBeVisible();
    expect(screen.getByText(/Also run a free HTML check/)).toBeVisible();
    // One heading for the first run: the list's own title waits for a first audit.
    expect(screen.queryByRole("heading", { name: "Saved audits" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Select project|Create project/ }),
    ).toBeNull();
    expect(
      screen.queryByText(
        /personal project manager|inbox and calendar|Soko Bot/i,
      ),
    ).toBeNull();
    expect(m.listAudits).toHaveBeenCalledWith({
      cursor: undefined,
      projectId: undefined,
    });
    expect(m.getWorkspace).not.toHaveBeenCalled();
    expect(m.coworkers).not.toHaveBeenCalled();
  });

  it.each<[string, Record<string, string>]>([
    ["list", {}],
    ["audit", { auditId: SEO_TEST_AUDIT }],
    ["project", { projectId: SEO_TEST_PROJECT, view: "project" }],
  ])("offers GitHub on the %s view", async (_view, params) => {
    const user = userEvent.setup();
    const copy = messages.App.Seo.github;
    m.githubOffer.mockResolvedValue({ viewer: "owner:org" });
    const workspace = {
      ...seoTestWorkspace(),
      ...(params.auditId && { auditId: params.auditId, auditName: "Launch" }),
    };
    m.getWorkspace.mockResolvedValue(workspace);
    // The workspace reads itself again after the first render.
    if (params.auditId || params.projectId)
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json(workspace)),
      );
    await show(params);
    expect(screen.getByRole("region", { name: copy.title })).toBeVisible();
    await user.click(screen.getByRole("button", { name: copy.dismiss }));
    expect(screen.queryByRole("region", { name: copy.title })).toBeNull();
    await user.keyboard("{Enter}");
    const github = screen.getByRole("menuitem", { name: copy.manage });
    if (params.auditId) {
      await user.click(github);
      const dialog = await screen.findByRole("dialog", { name: copy.manage });
      expect(
        await within(dialog).findByRole("button", { name: copy.connect }),
      ).toBeEnabled();
    } else {
      await user.click(github);
      expect(
        await screen.findByRole("button", {
          name: messages.App.SokoBot.Integrations.githubAuthorize,
        }),
      ).toBeEnabled();
    }
  });

  it("clears invalid audit filters without changing a valid project selection", async () => {
    await show({
      projectId: SEO_TEST_PROJECT,
      auditId: SEO_TEST_AUDIT,
      tab: "invalid",
    });
    expect(
      screen.getByRole("link", { name: messages.App.Seo.resetFilters }),
    ).toHaveAttribute("href", `/seo?projectId=${SEO_TEST_PROJECT}`);
    expect(m.getWorkspace).not.toHaveBeenCalled();
  });

  it("finds archived reports across pages when search starts from a later page", async () => {
    const audit = (id: string, name: string) => ({
      id,
      name,
      projectId: SEO_TEST_PROJECT,
      pageCount: 1,
      createdAt: new Date("2026-01-02T12:00:00Z"),
    });
    m.listAudits
      .mockResolvedValueOnce({
        audits: [audit("unrelated", "Unrelated report")],
        pagination: { nextCursor: "second" },
      })
      .mockResolvedValueOnce({
        audits: [audit("matching", "Launch pages")],
        pagination: { nextCursor: null },
      });
    await show({
      view: "archived",
      projectId: SEO_TEST_PROJECT,
      cursor: "previous",
      q: "Launch",
    });
    expect(screen.getByRole("heading", { name: "Launch pages" })).toBeVisible();
    expect(screen.queryByText("Unrelated report")).toBeNull();
    // Every match fits: no note says some were left out.
    expect(screen.queryByText(/Refine your search/)).toBeNull();
    expect(
      m.listAudits.mock.calls.map(([input]) => [
        input.cursor,
        input.projectId,
        input.status,
      ]),
    ).toEqual([
      [undefined, SEO_TEST_PROJECT, "archived"],
      ["second", SEO_TEST_PROJECT, "archived"],
    ]);
  });

  it("shows a search's best matches up to one list page", async () => {
    m.listAudits.mockResolvedValueOnce({
      audits: Array.from(
        { length: SEO_AUDIT_LIST_PAGE_MAX + 1 },
        (_, index) => ({
          id: `audit-${index}`,
          name: `Launch ${index}`,
          projectId: null,
          pageCount: 1,
          createdAt: new Date("2026-01-02T12:00:00Z"),
        }),
      ),
      pagination: { nextCursor: null },
    });
    await show({ q: "Launch" });
    expect(screen.getByRole("heading", { name: "Launch 0" })).toBeVisible();
    expect(
      screen.getByRole("heading", {
        name: `Launch ${SEO_AUDIT_LIST_PAGE_MAX - 1}`,
      }),
    ).toBeVisible();
    expect(
      screen.queryByRole("heading", {
        name: `Launch ${SEO_AUDIT_LIST_PAGE_MAX}`,
      }),
    ).toBeNull();
    // The match it leaves out is not dropped in silence.
    const note = screen.getByText(
      messages.App.Seo.audits.searchTruncated.replace(
        "{count}",
        String(SEO_AUDIT_LIST_PAGE_MAX),
      ),
    );
    expect(note).toBeVisible();
    expect(note).toHaveAttribute("role", "status");
    // Above the list, where the reader refines the search.
    expect(
      note.compareDocumentPosition(
        screen.getByRole("heading", { name: "Launch 0" }),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("reads archived reports in the chosen project and keeps the cursor in the archive", async () => {
    m.listAudits.mockResolvedValue({
      audits: [],
      pagination: { nextCursor: SEO_TEST_AUDIT },
    });
    await show({
      view: "archived",
      projectId: SEO_TEST_PROJECT,
      cursor: SEO_TEST_PAGE,
    });
    expect(m.listAudits).toHaveBeenCalledWith({
      projectId: SEO_TEST_PROJECT,
      cursor: SEO_TEST_PAGE,
      status: "archived",
    });
    expect(
      screen.getByRole("link", { name: messages.App.Seo.more }),
    ).toHaveAttribute(
      "href",
      `/seo?projectId=${SEO_TEST_PROJECT}&view=archived&cursor=${SEO_TEST_AUDIT}`,
    );
    expect(m.getWorkspace).not.toHaveBeenCalled();
  });

  it("opens the form for a new Audit from the workspace switch prompt's link", async () => {
    m.listAudits.mockResolvedValue({
      audits: [
        {
          id: SEO_TEST_AUDIT,
          name: "Launch pages",
          projectId: null,
          pageCount: 1,
          createdAt: new Date("2026-01-02T12:00:00Z"),
        },
      ],
      pagination: { nextCursor: null },
    });
    await show({ add: "1" });
    expect(screen.getByRole("dialog", { name: "Create audit" })).toBeVisible();
  });

  it("creates an audit with its first page and navigates by auditId without a Project ID", async () => {
    const user = userEvent.setup();
    await show();
    const form = screen.getByRole("form", { name: "Create audit" });
    await user.type(within(form).getByLabelText(/Audit name/), "Launch pages");
    await user.type(
      within(form).getByLabelText("First page URL"),
      "https://example.test/launch",
    );
    await user.click(
      within(form).getByRole("button", { name: "Create audit" }),
    );
    expect(m.createAudit).toHaveBeenCalledExactlyOnceWith({
      body: {
        name: "Launch pages",
        firstPage: { url: "https://example.test/launch" },
        idempotencyKey: expect.any(String),
      },
    });
    expect(m.push).toHaveBeenCalledWith(`/seo?auditId=${SEO_TEST_AUDIT}`);
  });

  it("shows German instructions while preserving the original French search term", async () => {
    const workspace = seoTestWorkspace();
    workspace.auditId = SEO_TEST_AUDIT;
    workspace.seasonalIdeas = [
      {
        keyword: "Pièces détachées",
        audience: "repair shops",
        country: "FR",
        language: "fr",
        url: workspace.pages[0].url,
        asOf: new Date("2026-11-01"),
        pageQuote: "Pièces détachées pour vélos",
        action: "investigate_angle",
        limitations: [],
        event: null,
        comparison: null,
        windows: [],
      },
    ];
    m.getWorkspace.mockResolvedValue(workspace);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(workspace)),
    );
    await show(
      { auditId: SEO_TEST_AUDIT, projectId: SEO_TEST_PROJECT, tab: "rankings" },
      "de",
    );
    expect(
      screen.getByRole("button", { name: german.App.Seo.keywords.ideas.short }),
    ).toBeVisible();
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("tab", { name: german.App.Seo.tabs.actions }),
    );
    expect(screen.getByText("Pièces détachées")).toBeVisible();
    await user.click(screen.getByText("Pièces détachées"));
    expect(
      screen.getByText(/Die Frage hinter „Pièces détachées“/),
    ).toBeVisible();
  });

  it("opens an existing Audit without consulting a generic Coworker catalog", async () => {
    const workspace = {
      ...seoTestWorkspace(),
      auditId: SEO_TEST_AUDIT,
      auditName: "Launch pages",
    };
    m.getWorkspace.mockResolvedValue(workspace);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(workspace)),
    );
    await show({ auditId: SEO_TEST_AUDIT, projectId: SEO_TEST_PROJECT });
    expect(screen.getByRole("heading", { name: "Launch pages" })).toBeVisible();
    // The audit name is the page's one h1: the shell adds no second.
    expect(
      screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent),
    ).toEqual(["Launch pages"]);
    expect(m.coworkers).not.toHaveBeenCalled();
  });

  it("loads a channel only on Traffic and drops a stale one from the URL", async () => {
    m.getWorkspace.mockResolvedValue({
      ...seoTestWorkspace(),
      auditId: SEO_TEST_AUDIT,
    });
    const open = { auditId: SEO_TEST_AUDIT, projectId: SEO_TEST_PROJECT };
    await expect(
      SeoPage({ searchParams: Promise.resolve({ ...open, channel: "all" }) }),
    ).rejects.toMatchObject({
      digest: expect.stringContaining(
        `/seo?auditId=${SEO_TEST_AUDIT}&projectId=${SEO_TEST_PROJECT};`,
      ),
    });
    expect(m.getWorkspace).not.toHaveBeenCalled();
    await SeoPage({
      searchParams: Promise.resolve({
        ...open,
        tab: "traffic",
        channel: "all",
      }),
    });
    expect(m.getWorkspace).toHaveBeenCalledWith(
      { kind: "audit", id: SEO_TEST_AUDIT },
      { channel: "all" },
    );
  });

  it("loads a search type only on Traffic and drops a stale one from the URL", async () => {
    m.getWorkspace.mockResolvedValue({
      ...seoTestWorkspace(),
      auditId: SEO_TEST_AUDIT,
    });
    const open = { auditId: SEO_TEST_AUDIT, projectId: SEO_TEST_PROJECT };
    await expect(
      SeoPage({
        searchParams: Promise.resolve({
          ...open,
          tab: "agent",
          searchType: "discover",
        }),
      }),
    ).rejects.toMatchObject({
      digest: expect.stringContaining(
        `/seo?auditId=${SEO_TEST_AUDIT}&projectId=${SEO_TEST_PROJECT}&tab=agent;`,
      ),
    });
    expect(m.getWorkspace).not.toHaveBeenCalled();
    await SeoPage({
      searchParams: Promise.resolve({
        ...open,
        tab: "traffic",
        searchType: "discover",
      }),
    });
    expect(m.getWorkspace).toHaveBeenCalledWith(
      { kind: "audit", id: SEO_TEST_AUDIT },
      { searchType: "discover" },
    );
  });

  it.each([
    [undefined, SEO_TEST_PROJECT],
    ["01951111-1111-7111-8111-999999999999", SEO_TEST_PROJECT],
    [SEO_TEST_PROJECT, null],
  ] as const)(
    "keeps the list scope %s when opening an audit owned by %s",
    async (listProjectId, ownerProjectId) => {
      const workspace = {
        ...seoTestWorkspace(),
        auditId: SEO_TEST_AUDIT,
        auditName: "Battery health",
        projectId: ownerProjectId,
      };
      m.getWorkspace.mockResolvedValue(workspace);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json(workspace)),
      );
      await show({
        auditId: SEO_TEST_AUDIT,
        ...(listProjectId && { projectId: listProjectId }),
        tab: "rankings",
        pageId: SEO_TEST_PAGE,
      });
      expect(m.getWorkspace).toHaveBeenCalledWith(
        { kind: "audit", id: SEO_TEST_AUDIT },
        { pageId: SEO_TEST_PAGE },
      );
      expect(screen.getByRole("link", { name: "All audits" })).toHaveAttribute(
        "href",
        listProjectId ? `/seo?projectId=${listProjectId}` : "/seo",
      );
    },
  );

  it("opens the Project's own SEO workspace, where its Soko Bot keeps pages, and links to it from the Project's Audits", async () => {
    m.getWorkspace.mockResolvedValue(seoTestWorkspace());
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(seoTestWorkspace())),
    );
    await show({ projectId: SEO_TEST_PROJECT, view: "project" });
    expect(m.getWorkspace).toHaveBeenCalledWith(
      { kind: "project", id: SEO_TEST_PROJECT },
      expect.anything(),
    );
    expect(m.listAudits).not.toHaveBeenCalled();
    cleanup();
    await show({ projectId: SEO_TEST_PROJECT });
    expect(
      screen.getByRole("link", { name: "Project SEO workspace" }),
    ).toHaveAttribute(
      "href",
      `/seo?projectId=${SEO_TEST_PROJECT}&view=project`,
    );
  });

  it("lists the scoped Project's Audits and links a new Audit to that Project", async () => {
    const user = userEvent.setup();
    await show({ projectId: SEO_TEST_PROJECT });
    expect(m.listAudits).toHaveBeenCalledWith({
      cursor: undefined,
      projectId: SEO_TEST_PROJECT,
    });
    expect(
      screen.getByRole("heading", {
        name: "Start this project's first SEO audit",
      }),
    ).toBeVisible();
    const form = screen.getByRole("form", { name: "Create audit" });
    await user.type(within(form).getByLabelText(/Audit name/), "Launch pages");
    await user.type(
      within(form).getByLabelText("First page URL"),
      "https://example.test/launch",
    );
    await user.click(
      within(form).getByRole("button", { name: "Create audit" }),
    );
    expect(m.createAudit).toHaveBeenCalledExactlyOnceWith({
      body: {
        name: "Launch pages",
        firstPage: { url: "https://example.test/launch" },
        projectId: SEO_TEST_PROJECT,
        idempotencyKey: expect.any(String),
      },
    });
    expect(m.push).toHaveBeenCalledWith(
      `/seo?projectId=${SEO_TEST_PROJECT}&auditId=${SEO_TEST_AUDIT}`,
    );
  });

  it("names an Audit after the page host when the name is left empty", async () => {
    const user = userEvent.setup();
    await show();
    const form = screen.getByRole("form", { name: "Create audit" });
    await user.type(
      within(form).getByLabelText("First page URL"),
      "https://www.example.test/launch",
    );
    await user.click(
      within(form).getByRole("button", { name: "Create audit" }),
    );
    expect(m.createAudit).toHaveBeenCalledExactlyOnceWith({
      body: {
        name: "example.test",
        firstPage: { url: "https://www.example.test/launch" },
        idempotencyKey: expect.any(String),
      },
    });
  });

  it("keeps the inline form and entered pages when audit creation fails", async () => {
    m.createAudit.mockResolvedValue({
      ok: false,
      error: { code: "BAD_INPUT" },
    });
    const user = userEvent.setup();
    await show();
    const form = screen.getByRole("form", { name: "Create audit" });
    await user.type(within(form).getByLabelText(/Audit name/), "Launch pages");
    await user.type(
      within(form).getByLabelText("First page URL"),
      "https://example.test/launch",
    );
    await user.click(
      within(form).getByRole("button", { name: "Create audit" }),
    );
    expect(await within(form).findByRole("alert")).toHaveTextContent(
      "Could not create the audit",
    );
    expect(within(form).getByLabelText("First page URL")).toHaveValue(
      "https://example.test/launch",
    );
    expect(m.push).not.toHaveBeenCalled();
  });
});

describe("SEO link prefetch", () => {
  // The Audit list read is cached, so a link prefetch carries it.
  it("reads the Audit list without deferring to the request", async () => {
    await SeoPage({ searchParams: Promise.resolve({}) });
    expect(m.connection).not.toHaveBeenCalled();
  });

  // A workspace read is not cached, so a link prefetch must stop before it.
  it.each([
    ["an Audit", { auditId: SEO_TEST_AUDIT }],
    ["a Project's", { projectId: SEO_TEST_PROJECT, view: "project" }],
  ])("keeps %s workspace out of the link prefetch", async (_, params) => {
    m.getWorkspace.mockResolvedValue(seoTestWorkspace());
    // A prefetch never resolves connection(), so the page must wait on it.
    m.connection.mockReturnValueOnce(new Promise<void>(() => {}));
    void SeoPage({ searchParams: Promise.resolve(params) });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(m.connection).toHaveBeenCalledOnce();
    expect(m.getWorkspace).not.toHaveBeenCalled();
  });
});
