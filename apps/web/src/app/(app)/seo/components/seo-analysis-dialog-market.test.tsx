import type {
  ProjectSeoKeyword,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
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
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import messages from "../../../../../messages/en.json";
import { SeoAnalysisDialog } from "./seo-analysis-dialog";
import type { SeoCheckKind } from "./seo-form-model";
import { SeoSearchConsoleWarning } from "./seo-search-console-warning";
import {
  openCheckOptions,
  seoTestMetric,
  seoTestWorkspace,
} from "./seo-test-fixture";
import { useSeoWorkspace } from "./use-seo-workspace";

const { mutate, toastError } = vi.hoisted(() => ({
  mutate: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("@/lib/actions/seo/action", () => ({ mutateSeo: mutate }));
vi.mock("sonner", () => ({
  toast: { error: toastError, success: vi.fn() },
}));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: { session: { activeOrganizationId: "org" }, user: { id: "owner" } },
  }),
}));
const clients: QueryClient[] = [];
function savedKeyword(
  keyword: string,
  countryCode: string,
  languageCode: string,
): ProjectSeoKeyword {
  return {
    id: `${countryCode}-${keyword}`,
    keyword,
    countryCode,
    languageCode,
    saved: true,
    pageUrl: null,
    targetPageId: null,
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
    priority: "medium",
    version: 1,
  };
}
function workspace() {
  const data = seoTestWorkspace();
  data.keywords = [
    savedKeyword("Akku Zustand", "DE", "de"),
    savedKeyword("battery health", "US", "en"),
  ];
  data.keywords.push({
    ...data.keywords[0],
    id: "observed-mobile",
    source: "rank_refresh",
    device: "mobile",
    keyword: "AKKU   ZUSTAND",
  });
  return data;
}
function DialogHarness({
  workspace,
  monitor,
  kind,
  ui,
}: {
  workspace: ProjectSeoWorkspace;
  monitor?: boolean;
  /** The check an opener named: the form opens on it and does not change it. */
  kind?: SeoCheckKind;
  /** Renders this in place of the dialog. */
  ui?: (model: ReturnType<typeof useSeoWorkspace>) => ReactNode;
}) {
  const model = useSeoWorkspace(workspace);
  if (ui) return ui(model);
  return (
    <SeoAnalysisDialog
      model={kind ? { ...model, analysisKind: kind } : model}
      monitor={monitor}
    />
  );
}
function showDialog(
  data: ProjectSeoWorkspace,
  monitor = false,
  kind?: SeoCheckKind,
  ui?: (model: ReturnType<typeof useSeoWorkspace>) => ReactNode,
  read: (url: string, init?: RequestInit) => Promise<Response> = async () =>
    Response.json(data),
) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
      mutations: { gcTime: Number.POSITIVE_INFINITY },
    },
  });
  clients.push(client);
  // The page has read this connection before a form opens.
  client.setQueryData(["seo-connection", "org", "owner", "ga4"], {
    provider: "ga4",
    name: "Google Analytics",
    status: "not_connected",
    source: "none",
  });
  vi.stubGlobal("fetch", vi.fn(read));
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <NuqsTestingAdapter hasMemory>
          <DialogHarness
            workspace={data}
            monitor={monitor}
            kind={kind}
            ui={ui}
          />
        </NuqsTestingAdapter>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  return screen.getByRole("dialog");
}
function optionsOf(dialog: HTMLElement) {
  return within(dialog).getByRole("button", {
    name: "Change options",
  });
}
/** The main market is always in view: its country and its language, each in its own list. */
function expectMarket(dialog: HTMLElement, country: string, language: string) {
  for (const [name, value] of [
    ["Search country", country],
    ["Search language", language],
  ])
    expect(within(dialog).getByRole("combobox", { name })).toHaveTextContent(
      value,
    );
}
async function selectCountry(
  user: ReturnType<typeof userEvent.setup>,
  country: string,
) {
  await user.click(screen.getByRole("combobox", { name: "Search country" }));
  await user.click(screen.getByRole("option", { name: country }));
}
async function selectLanguage(
  user: ReturnType<typeof userEvent.setup>,
  language: string,
) {
  await user.click(screen.getByRole("combobox", { name: "Search language" }));
  await user.click(screen.getByRole("option", { name: language }));
}
beforeEach(() => {
  vi.clearAllMocks();
  mutate.mockResolvedValue({ ok: true, value: null });
});
afterEach(() => {
  localStorage.clear();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});

describe("SEO check defaults", () => {
  it("reviews a full audit on its pages and its price, keeps the Google data in by default, and starts it with nothing else to set", async () => {
    const data = workspace();
    data.pages.push({
      ...data.pages[0],
      id: "outside-scope",
      url: "https://other.example/",
    });
    const user = userEvent.setup(),
      dialog = showDialog(data);
    const summary = within(dialog).getByTestId("seo-analysis-summary");
    expect(
      within(dialog).getByRole("heading", { name: "Run full audit" }),
    ).toBeVisible();
    expect(
      within(dialog).getByText(/Tests up to 10 links between your pages/),
    ).toBeVisible();
    expect(within(dialog).getByText("Approximately 750 credits")).toBeVisible();
    // The line says the pages: no device and no typed keyword are defaults, and the market has its own fields.
    expect(summary).toHaveTextContent(/^All pages/);
    expect(summary).not.toHaveTextContent("Mobile");
    // Clickable options button shows live market and opens sitemap, market, and Google data fields.
    expect(
      within(dialog).queryByRole("button", { name: "Change options" }),
    ).toBeNull();
    expectMarket(dialog, "Germany", "German");
    await user.click(
      within(dialog).getByRole("button", { name: /Use a link or file/ }),
    );
    expect(
      within(dialog).getByLabelText("Public sitemap URL (optional)"),
    ).toBeVisible();
    expect(
      within(dialog).queryByRole("combobox", { name: "Check type" }),
    ).toBeNull();
    expect(within(dialog).getByLabelText("Search country")).toBeVisible();
    expect(within(dialog).getByLabelText("Search language")).toHaveTextContent(
      "German",
    );
    expect(within(dialog).queryByRole("group", { name: "Devices" })).toBeNull();
    expect(
      within(dialog).queryByLabelText("Keywords, one per line"),
    ).toBeNull();
    expect(
      within(dialog).queryByRole("checkbox", {
        name: "Include Google search data",
      }),
    ).toBeNull();
    await user.click(
      within(dialog).getByRole("button", { name: "Run full audit" }),
    );
    await waitFor(() => expect(mutate).toHaveBeenCalled());
    // Core still requires a market and both devices: the form sends the defaults, and no keyword.
    expect(mutate.mock.calls[0][0].command.body).toMatchObject({
      kind: "audit_full",
      countryCode: "DE",
      languageCode: "de",
      keywords: [],
      devices: ["mobile", "desktop"],
    });
  });

  it.each([false, true])(
    "sends the saved GA4 property with the Google data of a full audit (monitor: %s) and offers no opt-out",
    async (monitor) => {
      const data = workspace();
      data.metrics = [
        seoTestMetric(),
        {
          ...seoTestMetric(),
          id: "sync:sessions",
          key: "sessions",
          source: "ga4",
          propertyId: "properties/123456",
        },
      ];
      const user = userEvent.setup();
      const dialog = showDialog(
        data,
        monitor,
        monitor ? "audit_full" : undefined,
        undefined,
        async (url) =>
          Response.json(
            url.endsWith("/connections/ga4")
              ? {
                  provider: "ga4",
                  name: "Google Analytics",
                  status: "connected",
                  source: "native",
                }
              : url.includes("statistics/properties")
                ? {
                    provider: "ga4",
                    status: "available",
                    reason: null,
                    properties: [
                      { id: "properties/123456", name: "Main property" },
                    ],
                  }
                : data,
          ),
      );
      const start = within(dialog).getByRole("button", {
        name: monitor
          ? messages.App.Seo.monitor.schedule.audit_full
          : "Run full audit",
      });
      expect(
        await within(dialog).findByRole("combobox", {
          name: messages.App.Seo.analysis.analytics.label,
        }),
      ).toHaveTextContent("Main property");
      await user.click(start);
      await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
      const sent = mutate.mock.calls[0][0].command.body;
      expect((monitor ? sent.analysis : sent).requireAnalytics).toBe(true);
      expect((monitor ? sent.analysis : sent).analyticsPropertyId).toBe(
        "properties/123456",
      );
      expect(
        within(dialog).queryByLabelText("Include Google search data"),
      ).toBeNull();
      expect((monitor ? sent.analysis : sent).includePropertyTotals).toBe(true);
    },
  );

  it.each(["file", "link"])(
    "sends one sitemap source, the last one given: the %s",
    async (last) => {
      const user = userEvent.setup();
      const dialog = within(showDialog(workspace()));
      await user.click(
        dialog.getByRole("button", { name: /Use a link or file/ }),
      );
      const base = "https://example.com/";
      const sitemapUrl = base + "public-map.xml";
      const link = dialog.getByLabelText("Public sitemap URL (optional)");
      await user.type(link, sitemapUrl);
      const xml =
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
        [base + "guide", base + "profile/person", "https://away.example/x"]
          .map((url) => `<url><loc>${url}</loc></url>`)
          .join("") +
        "</urlset>";
      const file = dialog.getByLabelText<HTMLInputElement>(
        "Import a sitemap XML file (optional)",
      );
      await user.upload(
        file,
        new File([xml], "pages.xml", { type: "application/xml" }),
      );
      expect(await dialog.findByText(base + "guide")).toBeVisible();
      expect(dialog.queryByText(base + "profile/person")).toBeNull();
      expect(dialog.getByText("Using your XML file")).toBeVisible();
      expect(link).toHaveValue("");
      if (last === "link") {
        await user.type(link, sitemapUrl);
        expect(file.files).toHaveLength(0);
        expect(dialog.queryByText(base + "guide")).toBeNull();
      }
      await user.click(dialog.getByRole("button", { name: "Run full audit" }));
      await waitFor(() => expect(mutate).toHaveBeenCalled());
      const { body } = mutate.mock.calls[0][0].command;
      expect(body.kind).toBe("audit_full");
      expect(body.publicSitemapUrl).toBe(
        last === "link" ? sitemapUrl : undefined,
      );
      expect(body.sitemapPageHints).toEqual(
        last === "file" ? [base + "guide"] : undefined,
      );
    },
  );

  it("keeps the summary true to a changed field of a focused check, and sends nothing while a keyword is missing", async () => {
    const data = workspace();
    data.keywords = [];
    const user = userEvent.setup(),
      dialog = showDialog(data, false, "rankings");
    const summary = within(dialog).getByTestId("seo-analysis-summary");
    // No saved keyword and a .com page: the market falls back to US English.
    expectMarket(dialog, "United States", "English");
    // Both devices are the default and go unsaid.
    expect(summary).not.toHaveTextContent("Mobile");
    expect(
      within(dialog).getByLabelText("Keywords, one per line"),
    ).toBeVisible();
    await user.click(optionsOf(dialog));
    await user.click(within(dialog).getByLabelText("Mobile"));
    expect(optionsOf(dialog)).toHaveAttribute("aria-expanded", "true");
    expect(
      within(dialog).getByRole("heading", { name: "Keyword positions" }),
    ).toBeVisible();
    // One device is a choice, so the line says it.
    expect(summary).toHaveTextContent("Desktop");
    // No keyword means no paid request yet, so no price in credits.
    expect(within(dialog).queryByText(/credits/)).toBeNull();
    // Keyword positions need a keyword: the request is not sent.
    expect(
      within(dialog).getByRole("button", {
        name: "Start keyword positions check",
      }),
    ).toBeDisabled();
    expect(mutate).not.toHaveBeenCalled();
  });
});

describe("Search Console audit launch", () => {
  it.each([false, true])(
    "requires explicit limited consent after Core refuses the launch (monitor %s)",
    async (monitor) => {
      mutate.mockResolvedValueOnce({
        ok: false,
        error: {
          kind: "seo_gsc_not_connected",
          status: 409,
          message: "private account diagnostic",
        },
      });
      const user = userEvent.setup();
      // A schedule opens on the Light audit: the full audit is the reader's choice here.
      const dialog = showDialog(
        workspace(),
        monitor,
        monitor ? "audit_full" : undefined,
      );
      await user.click(
        within(dialog).getByRole("button", {
          name: monitor
            ? messages.App.Seo.monitor.schedule.audit_full
            : "Run full audit",
        }),
      );
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Connect Search Console",
      );
      expect(
        screen.getByRole("dialog", { name: "Search Console coverage" }),
      ).toHaveAccessibleDescription(
        monitor
          ? /Approximately 750 credits per run/
          : /1 full audit · about 750 credits/,
      );
      expect(screen.queryByText(/private account diagnostic/)).toBeNull();
      expect(screen.getByRole("button", { name: "Cancel" })).toBeVisible();
      expect(mutate).toHaveBeenCalledTimes(1);
      await user.dblClick(
        screen.getByRole("button", {
          name: monitor ? "Schedule limited audits" : "Start limited audit",
        }),
      );
      await waitFor(() => expect(mutate).toHaveBeenCalledTimes(2));
      const [initial, limited] = mutate.mock.calls.map(
        ([{ command }]) => command.body,
      );
      const first = monitor ? initial.analysis : initial;
      const next = monitor ? limited.analysis : limited;
      expect(first.includePropertyTotals).toBe(true);
      expect(next.includePropertyTotals).toBeUndefined();
      expect(first.includeSitemaps).toBe(true);
      expect(next.includeSitemaps).toBeUndefined();
      expect(first.allowLimitedAudit).toBeUndefined();
      expect(next).toMatchObject({
        idempotencyKey: first.idempotencyKey,
        allowLimitedAudit: true,
      });
      if (monitor) expect(limited.operationId).toBe(initial.operationId);
    },
  );
});

describe("uncertain audit launches", () => {
  it("resolves the original request without authorizing an edited audit", async () => {
    let finish!: () => void;
    mutate.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      throw new Error("Response lost");
    });
    mutate.mockResolvedValueOnce({
      ok: false,
      error: { kind: "seo_gsc_property", status: 409 },
    });
    const user = userEvent.setup();
    const dialog = showDialog(workspace());
    const start = within(dialog).getByRole("button", {
      name: "Run full audit",
    });
    await user.click(start);
    await act(async () => finish());
    await user.click(
      within(dialog).getByRole("button", { name: /Use a link or file/ }),
    );
    const sitemap = "https://example.com/edited-map.xml";
    await user.type(
      within(dialog).getByLabelText("Public sitemap URL (optional)"),
      sitemap,
    );
    await user.click(start);
    expect(mutate).toHaveBeenCalledTimes(1);
    const retry = toastError.mock.lastCall?.[1]?.action;
    expect(retry?.label).toBe(messages.App.Seo.analysis.retryPrevious);
    await act(async () => retry.onClick());
    expect(mutate).toHaveBeenCalledTimes(2);
    expect(mutate.mock.calls[1][0]).toEqual(mutate.mock.calls[0][0]);
    expect(
      screen.queryByRole("button", { name: "Start limited audit" }),
    ).toBeNull();
    expect(toastError).toHaveBeenCalledWith(
      messages.App.Seo.analysis.coverage.property,
    );
    await act(async () => retry.onClick());
    expect(mutate).toHaveBeenCalledTimes(2);
    await user.click(start);
    expect(mutate.mock.calls[2][0].command.body.publicSitemapUrl).toBe(sitemap);
    expect(
      mutate.mock.calls[2][0].command.body.allowLimitedAudit,
    ).toBeUndefined();
  });

  it.each([false, true])(
    "keeps a changed market separate from an uncertain request (monitor %s)",
    async (monitor) => {
      mutate.mockRejectedValueOnce(new Error("Response lost after commit"));
      const user = userEvent.setup();
      const dialog = showDialog(
        workspace(),
        monitor,
        monitor ? "audit_full" : undefined,
      );
      const start = within(dialog).getByRole("button", {
        name: monitor
          ? messages.App.Seo.monitor.schedule.audit_full
          : "Run full audit",
      });
      await user.click(start);
      await waitFor(() => expect(toastError).toHaveBeenCalled());
      await selectCountry(user, "United Kingdom");
      await user.click(start);
      expect(mutate).toHaveBeenCalledTimes(1);
      const retry = toastError.mock.lastCall?.[1]?.action;
      mutate.mockResolvedValueOnce({
        ok: false,
        error: { kind: "seo_gsc_property", status: 409 },
      });
      await act(async () => retry.onClick());
      expect(mutate.mock.calls[1][0]).toEqual(mutate.mock.calls[0][0]);
      await user.click(start);
      const first = mutate.mock.calls[0][0].command.body;
      const changed = mutate.mock.calls[2][0].command.body;
      expect((monitor ? first.analysis : first).includePageDiscovery).toBe(
        true,
      );
      expect(monitor ? changed.analysis : changed).toMatchObject({
        countryCode: "GB",
        includePageDiscovery: true,
        includePropertyTotals: true,
        includeSitemaps: true,
      });
      expect((monitor ? changed.analysis : changed).idempotencyKey).not.toBe(
        (monitor ? first.analysis : first).idempotencyKey,
      );
    },
  );

  it.each([false, true])(
    "replays the exact limited request after an uncertain acknowledgement (monitor %s)",
    async (monitor) => {
      mutate.mockResolvedValueOnce({
        ok: false,
        error: { kind: "seo_gsc_not_connected", status: 409 },
      });
      let finish!: () => void;
      mutate.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        if (!monitor) throw new Error("Response lost after commit");
        return {
          ok: false,
          error: { code: "INTERNAL_SERVER_ERROR", status: 503 },
        };
      });
      const user = userEvent.setup();
      const dialog = showDialog(
        workspace(),
        monitor,
        monitor ? "audit_full" : undefined,
      );
      const start = within(dialog).getByRole("button", {
        name: monitor
          ? messages.App.Seo.monitor.schedule.audit_full
          : "Run full audit",
      });
      await user.click(start);
      await user.click(
        await screen.findByRole("button", {
          name: monitor ? "Schedule limited audits" : "Start limited audit",
        }),
      );
      expect(mutate).toHaveBeenCalledTimes(2);
      finish();
      await waitFor(() => expect(start).not.toHaveAttribute("aria-busy"));
      await user.click(start);
      await waitFor(() => expect(mutate).toHaveBeenCalledTimes(3));
      expect(mutate.mock.calls[2][0]).toEqual(mutate.mock.calls[1][0]);
    },
  );
});

describe("SEO check credits", () => {
  it("says the balance is too low when Core refuses the check for credits", async () => {
    mutate.mockResolvedValueOnce({
      ok: false,
      error: {
        kind: CORE_API_ERROR_KINDS.INSUFFICIENT_BALANCE,
        message: "Not enough credits.",
      },
    });
    const user = userEvent.setup(),
      dialog = showDialog(workspace());
    await user.click(
      within(dialog).getByRole("button", { name: "Run full audit" }),
    );
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        messages.App.Seo.notEnoughCredits,
      ),
    );
  });
});

describe("full-audit price terms", () => {
  it("shows one price estimate and sends no price terms from the browser", async () => {
    const user = userEvent.setup(),
      dialog = showDialog(workspace());
    expect(within(dialog).getByText("Approximately 750 credits")).toBeVisible();
    // How the price is made up is said once, and who pays.
    expect(
      within(dialog).getByText("The final charge may be higher."),
    ).toBeVisible();
    expect(within(dialog).getByText(/^Uses .* credits$/)).toBeVisible();
    expect(dialog).not.toHaveTextContent(
      /50\s*%|markup|provider cost|actual cost|no upper limit|api costs|there is no maximum|for example, usd/i,
    );
    // A full audit has a minimum and no maximum: the line never says "up to".
    expect(within(dialog).queryByText(/up to [\d,.]+ credits/i)).toBeNull();
    expect(within(dialog).queryByRole("spinbutton")).toBeNull();
    expect(
      within(dialog).queryByRole("checkbox", { name: /price|credits/i }),
    ).toBeNull();
    await user.click(
      within(dialog).getByRole("button", { name: "Run full audit" }),
    );
    await waitFor(() => expect(mutate).toHaveBeenCalled());
    const body = mutate.mock.calls[0][0].command.body;
    expect(body).not.toHaveProperty("fullAuditPrice");
    expect(body).not.toHaveProperty("fullAuditCredits");
  });

  it("shows only the per-run estimate for a schedule of full audits, with its runs", async () => {
    const user = userEvent.setup(),
      dialog = showDialog(workspace(), true, "audit_full");
    // The runs and the estimate of one run are the one line; the footer adds no price.
    expect(
      within(dialog).getByTestId("seo-schedule-commitment"),
    ).toHaveTextContent("4 runs · Approximately 750 credits per run");
    expect(
      within(dialog).getAllByText(/Approximately 750 credits/),
    ).toHaveLength(1);
    expect(dialog).not.toHaveTextContent(
      /api costs|there is no maximum|for example, usd|AI Gateway/i,
    );
    expect(within(dialog).queryByText(/up to [\d,.]+ credits/i)).toBeNull();
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.App.Seo.monitor.schedule.audit_full,
      }),
    );
    await waitFor(() => expect(mutate).toHaveBeenCalled());
    const body = mutate.mock.calls[0][0].command.body;
    expect(body.analysis).not.toHaveProperty("fullAuditPrice");
    expect(body.analysis).not.toHaveProperty("fullAuditCredits");
  });

  it("keeps the end of the schedule when the check changes", async () => {
    const user = userEvent.setup(),
      dialog = showDialog(workspace(), true),
      runs = () => within(dialog).getByTestId("seo-schedule-commitment"),
      check = async (name: string) => {
        await user.click(
          within(dialog).getByRole("combobox", {
            name: messages.App.Seo.monitor.check,
          }),
        );
        await user.click(await screen.findByRole("option", { name }));
      },
      ends = () => within(dialog).getByRole("button", { name: /^Ends/ });
    fireEvent.change(
      within(dialog).getByLabelText("Ends", { selector: "input" }),
      { target: { value: "7" } },
    );
    await check("Full audit");
    expect(ends()).toBeVisible();
    expect(runs()).toHaveTextContent(
      "7 runs · Approximately 750 credits per run",
    );
    await check("Light audit");
    expect(ends()).toBeVisible();
    expect(runs()).toHaveTextContent(/^7 runs/);
  });

  it("schedules the full audit with its timing once the reader chooses it", async () => {
    const user = userEvent.setup(),
      dialog = showDialog(workspace(), true, "audit_full");
    expect(
      within(dialog).getByRole("heading", { name: "Schedule full audit" }),
    ).toBeVisible();
    expect(
      within(dialog).getByTestId("seo-analysis-summary"),
    ).toHaveTextContent(workspace().pages[0].url);
    expect(within(dialog).getByRole("radio", { name: "Weekly" })).toBeChecked();
    // The check and the end of the schedule change what runs and what it costs: both are in view from the start.
    expect(
      within(dialog).getByRole("combobox", {
        name: messages.App.Seo.monitor.check,
      }),
    ).toHaveTextContent("Full audit");
    expect(within(dialog).getByRole("button", { name: /^Ends/ })).toBeVisible();
    expect(
      within(dialog).queryByRole("combobox", { name: "Check type" }),
    ).toBeNull();
    await user.click(
      within(dialog).getByRole("button", {
        name: messages.App.Seo.monitor.schedule.audit_full,
      }),
    );
    await waitFor(() => expect(mutate).toHaveBeenCalled());
    expect(mutate.mock.calls[0][0].command.body.analysis).toMatchObject({
      kind: "audit_full",
      keywords: [],
      devices: ["mobile", "desktop"],
    });
  });
});

describe("SEO monitor credits", () => {
  it("says the ceiling is per run, and prices only the requests one run makes", async () => {
    const dialog = showDialog(workspace(), true, "rankings");
    expect(
      within(dialog).getByRole("heading", {
        name: "Schedule keyword positions check",
      }),
    ).toBeVisible();
    expect(
      within(dialog).getByRole("button", {
        name: "Schedule keyword positions check",
      }),
    ).toBeEnabled();
    // The runs and the price of one, once: no label and no fine print.
    expect(
      within(dialog).getByTestId("seo-schedule-commitment"),
    ).toHaveTextContent("4 runs · Up to 15 credits per run");
    expect(within(dialog).queryByText(/costs nothing/)).toBeNull();
    // A focused check keeps its own ceiling and shows no full-audit terms.
    expect(within(dialog).queryByText(/Vercel AI Gateway/)).toBeNull();
  });
});

describe("SEO check closed fields", () => {
  it("shows the fields when the browser refuses a value in a closed field", () => {
    const dialog = showDialog(workspace());
    const sitemap = within(dialog).getByRole("button", {
      name: /Use a link or file/,
    });
    expect(sitemap).toHaveAttribute("aria-expanded", "false");
    // A closed field cannot take focus, so the browser could not show its message.
    fireEvent.invalid(
      within(dialog).getByLabelText("Public sitemap URL (optional)"),
    );
    expect(sitemap).toHaveAttribute("aria-expanded", "true");
  });

  it("reruns an audit after discovery with the primary page and the oldest related pages", async () => {
    const data = workspace();
    const [main] = data.pages;
    data.pages = Array.from({ length: 11 }, (_, i) => ({
      ...main,
      id: `related-${i}`,
      url: `https://example.com/related-${i}`,
      relationship: "related",
      relatedToPageId: main.id,
      createdAt: new Date(+main.createdAt + i + 1),
    }));
    data.pages.push(main);
    data.scope = {
      ...data.scope,
      id: null,
      version: 0,
      pageIds: data.pages.map((page) => page.id),
    };
    const dialog = showDialog(data);
    expect(
      within(dialog).getByTestId("seo-analysis-summary"),
    ).toHaveTextContent("10 of 12 pages");
    await userEvent
      .setup()
      .click(within(dialog).getByRole("button", { name: "Run full audit" }));
    await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
    expect(mutate.mock.calls[0][0].command.body.pageIds).toEqual([
      main.id,
      ...data.scope.pageIds.slice(0, 9),
    ]);
  });

  it("says why the check cannot start with more than ten pages, and offers no sitemap there", async () => {
    const data = workspace();
    data.pages = Array.from({ length: 11 }, (_, index) => ({
      ...data.pages[0],
      id: `page-${index}`,
      url: `https://example.com/page-${index}`,
    }));
    data.scope = { ...data.scope, pageIds: data.pages.map((page) => page.id) };
    const dialog = showDialog(data);
    // The audit adds no page from a sitemap once the selection fills the limit.
    expect(
      within(dialog).queryByLabelText("Public sitemap URL (optional)"),
    ).toBeNull();
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "Choose a single page or a group with up to 10 pages for this check.",
    );
    expect(
      within(dialog).getByRole("button", { name: "Run full audit" }),
    ).toBeDisabled();
  });

  it("says nothing about Search Console while it is connected, and still sends its data", async () => {
    const user = userEvent.setup();
    const dialog = showDialog(workspace(), false, undefined, (model) => (
      <SeoAnalysisDialog
        model={{
          ...model,
          googleConnected: true,
          brief: {
            ...model.brief,
            data: {
              revision: 0,
              updatedAt: null,
              objective: null,
              outcome: null,
              audience: null,
              constraints: null,
              pages: [],
              followUps: [],
              priorities: [],
            },
            error: false,
            retrying: false,
          },
        }}
      />
    ));
    expectMarket(dialog, "Germany", "German");
    expect(
      within(dialog).getByRole("button", { name: "Add brief" }),
    ).toBeVisible();
    expect(dialog).not.toHaveTextContent("Search Console");
    await user.click(
      within(dialog).getByRole("button", { name: "Run full audit" }),
    );
    await waitFor(() => expect(mutate).toHaveBeenCalled());
    expect(mutate.mock.calls[0][0].command.body.includePropertyTotals).toBe(
      true,
    );
  });
});

describe("SEO check market selection", () => {
  it("submits only saved keywords for the selected market instead of mixing DE/de with US/en", async () => {
    const user = userEvent.setup(),
      dialog = showDialog(workspace(), false, "rankings");
    await openCheckOptions(user);
    expect(within(dialog).getByLabelText("Search language")).toHaveTextContent(
      "German",
    );
    expect(within(dialog).getByLabelText("Keywords, one per line")).toHaveValue(
      "Akku Zustand",
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: "Start keyword positions check",
      }),
    );
    await waitFor(() => expect(mutate).toHaveBeenCalled());
    expect(mutate.mock.calls[0][0].command.body).toMatchObject({
      kind: "rankings",
      countryCode: "DE",
      languageCode: "de",
      keywords: ["Akku Zustand"],
    });
  });

  it("restores edited and empty keyword drafts for each country and language", async () => {
    const user = userEvent.setup(),
      dialog = showDialog(workspace(), false, "rankings");
    await openCheckOptions(user);
    const keywords = within(dialog).getByLabelText("Keywords, one per line");
    await user.clear(keywords);
    await user.type(keywords, "Mein Entwurf");
    await selectCountry(user, "United States");
    await selectLanguage(user, "English");
    expect(keywords).toHaveValue("battery health");
    await user.clear(keywords);
    await user.type(keywords, "My edited keyword");
    await selectCountry(user, "Germany");
    await selectLanguage(user, "German");
    expect(keywords).toHaveValue("Mein Entwurf");
    await user.clear(keywords);
    await selectCountry(user, "United States");
    await selectLanguage(user, "English");
    expect(keywords).toHaveValue("My edited keyword");
    await selectCountry(user, "Germany");
    await selectLanguage(user, "German");
    expect(keywords).toHaveValue("");
  });

  it("opens on the full audit where the pages use different hosts: one audit per focus page, the rest checked for free", async () => {
    const data = workspace();
    const otherPage = {
      ...data.pages[0],
      id: "other-host-page",
      url: "https://blog.example.com/",
      label: "Blog",
      createdAt: new Date("2026-01-02T12:00:00Z"),
    };
    data.pages.push(otherPage);
    data.scope.pageIds.push(otherPage.id);
    const user = userEvent.setup();
    const dialog = within(showDialog(data));
    expect(
      dialog.getByRole("heading", { name: "Run full audit" }),
    ).toBeVisible();
    expect(
      dialog.queryByText(messages.App.Seo.analysis.fullNeedsOneHost),
    ).toBeNull();
    // The default focus is the first page that stands alone; the other site goes to additional checks.
    const checks = dialog.getByRole("button", {
      name: /^Additional checks.*1 page \(free\)$/,
    });
    expect(dialog.getByText(otherPage.url)).not.toBeVisible();
    expect(dialog.getByText("Approximately 750 credits")).toBeVisible();
    expect(dialog.getByText("1 additional check free")).toBeVisible();
    expect(dialog.queryByRole("button", { name: /^Remove / })).toBeNull();
    await user.click(checks);
    expect(dialog.getByText(otherPage.url)).toBeVisible();
    await user.click(dialog.getByRole("button", { name: /Main pages?/ }));
    await user.click(await screen.findByRole("option", { name: "Blog" }));
    expect(
      dialog.getByRole("heading", { name: "Run 2 full audits" }),
    ).toBeVisible();
    expect(dialog.getByText("Approximately 1,500 credits")).toBeVisible();
    expect(dialog.getByText("2 full audits")).toBeVisible();
    expect(checks).not.toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "Remove Blog" })).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "Run 2 full audits" }));
    await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
    expect(mutate.mock.calls[0][0].command.body).toMatchObject({
      kind: "audit_full",
      primaryPageIds: [data.pages[0].id, otherPage.id],
    });
  });

  it("starts no full audit and names no count when no selected page is left to focus on", async () => {
    const data = workspace();
    data.scope.pageIds = ["removed-page"];
    const user = userEvent.setup();
    const element = showDialog(data);
    const dialog = within(element);
    expect(
      dialog.getByRole("heading", { name: "Run full audit" }),
    ).toBeVisible();
    // No price line: neither a count of audits nor the price of one.
    expect(dialog.queryByText(/approximately/i)).toBeNull();
    // No focus page to name.
    expect(dialog.queryByText(/^Main pages?:/)).toBeNull();
    const submit = dialog.getByRole("button", { name: "Run full audit" });
    expect(submit).toBeDisabled();
    await user.click(submit);
    // Enter in a field submits the form past the disabled button.
    const form = element.querySelector("form");
    if (!form) throw new Error("No form");
    fireEvent.submit(form);
    await act(async () => {});
    expect(mutate).not.toHaveBeenCalled();
  });

  it("asks for the Search Console property of the focus page Core names, and retries the same request with it", async () => {
    const data = workspace();
    const otherPage = {
      ...data.pages[0],
      id: "other-host-page",
      url: "https://blog.example.com/",
      label: "Blog",
      createdAt: new Date("2026-01-02T12:00:00Z"),
    };
    data.pages.push(otherPage);
    data.scope.pageIds.push(otherPage.id);
    mutate.mockResolvedValueOnce({
      ok: false,
      error: {
        code: "CONFLICT",
        kind: "seo_gsc_property",
        status: 409,
        propertyChoice: {
          focusPageId: otherPage.id,
          propertyIds: ["sc-domain:example.com", "https://blog.example.com/"],
        },
      },
    });
    const user = userEvent.setup();
    const dialog = within(showDialog(data));
    await user.click(dialog.getByRole("button", { name: /Main pages?/ }));
    await user.click(await screen.findByRole("option", { name: "Blog" }));
    await user.click(dialog.getByRole("button", { name: "Run 2 full audits" }));
    const choice = await screen.findByRole("radiogroup", {
      name: /Search Console site for the audit of blog\.example\.com/,
    });
    const retry = screen.getByRole("button", { name: "Retry and start audit" });
    expect(retry).toBeDisabled();
    await user.click(
      within(choice).getByRole("radio", { name: "https://blog.example.com/" }),
    );
    await user.click(retry);
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(2));
    const [first, second] = mutate.mock.calls.map(
      ([call]) => call.command.body,
    );
    expect(first.focusSearchConsoleProperties).toBeUndefined();
    expect(second).toEqual({
      ...first,
      focusSearchConsoleProperties: [
        { pageId: otherPage.id, propertyId: "https://blog.example.com/" },
      ],
    });
  });

  it("opens the focus list in the dialog, says the focus pages, and keeps the place when a chip goes", async () => {
    const data = workspace();
    const page = (id: string, url: string, label: string, day: number) => ({
      ...data.pages[0],
      id,
      url,
      label,
      createdAt: new Date(`2026-01-0${day}T12:00:00Z`),
    });
    data.pages.push(
      page("page-blog", "https://blog.example.com/", "Home", 2),
      page("page-shop", "https://shop.example.com/", "Shop", 3),
    );
    data.scope.pageIds.push("page-blog", "page-shop");
    const user = userEvent.setup();
    const element = showDialog(data);
    const dialog = within(element);
    const trigger = dialog.getByRole("button", { name: /Main pages?/ });
    // The search field in the list is the combobox: the trigger is a button.
    expect(dialog.queryByRole("combobox", { name: /Main pages?/ })).toBeNull();
    await user.click(trigger);
    // The list opens inside the dialog, where it can scroll.
    expect(element).toContainElement(await screen.findByRole("listbox"));
    // A page is found by its name or address, not by its id.
    await user.type(screen.getByPlaceholderText("Search pages"), "page-shop");
    expect(screen.getByText("No page found.")).toBeVisible();
    await user.clear(screen.getByPlaceholderText("Search pages"));
    await user.click(
      screen.getByRole("option", { name: /Home/, checked: false }),
    );
    await user.click(screen.getByRole("option", { name: "Shop" }));
    await user.keyboard("{Escape}");
    // Two focus pages named Home say their site.
    const status = dialog.getByText(/^Main pages?:/);
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent(
      "Main pages: Home · example.com, Home · blog.example.com, and Shop",
    );
    dialog.getByRole("button", { name: "Remove Home · example.com" }).focus();
    await user.keyboard("{Enter}");
    expect(dialog.getByRole("button", { name: "Remove Home" })).toHaveFocus();
    await user.keyboard("{Enter}");
    // The last focus page cannot go: the menu keeps the place.
    expect(trigger).toHaveFocus();
    expect(status).toHaveTextContent("Main pages: Shop");
  });

  it("names the focus list by its label, and two focus pages of one name and site by their path", async () => {
    const data = workspace();
    data.pages.push({
      ...data.pages[0],
      id: "page-de",
      url: "https://example.com/de",
      createdAt: new Date("2026-01-02T12:00:00Z"),
    });
    data.scope.pageIds.push("page-de");
    const user = userEvent.setup();
    const dialog = within(showDialog(data));
    // The name holds the label and the currently selected focus page text.
    await user.click(dialog.getByRole("button", { name: "Main page Home" }));
    expect(
      await screen.findByRole("combobox", { name: "Search pages" }),
    ).toBeVisible();
    // The list names two pages of one name and site by their path, as the chips do.
    expect(
      screen.getByRole("option", { name: "Home · example.com/de" }),
    ).toBeVisible();
    await user.click(
      screen.getByRole("option", { name: /Home/, checked: false }),
    );
    await user.keyboard("{Escape}");
    expect(dialog.getByText(/^Main pages?:/)).toHaveTextContent(
      "Main pages: Home · example.com/ and Home · example.com/de",
    );
  });

  it("keeps a schedule of pages on different hosts off the full audit, and says why", () => {
    const data = workspace();
    const otherPage = {
      ...data.pages[0],
      id: "other-host-page",
      url: "https://blog.example.com/",
    };
    data.pages.push(otherPage);
    data.scope.pageIds.push(otherPage.id);
    const dialog = within(showDialog(data, true));
    expect(
      dialog.getByRole("heading", { name: "Schedule light audit" }),
    ).toBeVisible();
    expect(
      dialog.getByText(messages.App.Seo.analysis.fullNeedsOneHost),
    ).toBeVisible();
  });

  it.each([false, true])(
    "starts the page check with the market and devices Core requires and the reader never sets (monitor %s)",
    async (monitor) => {
      const user = userEvent.setup();
      const dialog = within(showDialog(workspace(), monitor, "page_check"));
      expect(
        dialog.getByRole("heading", {
          name: monitor ? "Schedule page check" : "Page check",
        }),
      ).toBeVisible();
      // A page check has no optional list, and the end of a schedule never folds away.
      expect(
        dialog.queryByRole("button", { name: "Change options" }),
      ).toBeNull();
      expect(dialog.queryByLabelText("Search country")).toBeNull();
      expect(dialog.queryByLabelText("Search language")).toBeNull();
      expect(dialog.queryByRole("group", { name: "Devices" })).toBeNull();
      expect(
        dialog.getByText(
          monitor ? "4 runs · Free, 0 credits per run" : "Free, 0 credits",
        ),
      ).toBeVisible();
      await user.click(
        dialog.getByRole("button", {
          name: monitor ? "Schedule page check" : "Start page check",
        }),
      );
      await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
      const body = mutate.mock.calls[0][0].command.body;
      expect(monitor ? body.analysis : body).toMatchObject({
        kind: "page_check",
        devices: ["mobile", "desktop"],
        languageCode: expect.stringMatching(/^[a-z]{2}$/),
        maxProviderCalls: 0,
      });
    },
  );

  it.each([false, true])(
    "keeps HTML-only checks independent of keyword drafts and paid calls (monitor %s)",
    async (monitor) => {
      const data = workspace();
      data.availableActions.canUsePaidSearchData = false;
      const user = userEvent.setup(),
        dialog = showDialog(data, monitor);
      expect(
        within(dialog).getByRole("heading", {
          name: monitor ? "Schedule page check" : "Page check",
        }),
      ).toBeVisible();
      expect(
        within(dialog).getByTestId("seo-analysis-summary"),
      ).toHaveTextContent(monitor ? data.pages[0].url : /^All pages/);
      expect(
        within(dialog).getByText(
          monitor ? "4 runs · Free, 0 credits per run" : "Free, 0 credits",
        ),
      ).toBeVisible();
      expect(
        within(dialog).getByText(messages.App.Seo.analysis.htmlOnly),
      ).toBeVisible();
      expect(
        within(dialog).queryByRole("button", { name: "Change options" }),
      ).toBeNull();
      expect(within(dialog).queryByLabelText("Search country")).toBeNull();
      expect(within(dialog).queryByLabelText("Search language")).toBeNull();
      expect(
        within(dialog).queryByRole("group", { name: "Devices" }),
      ).toBeNull();
      expect(
        within(dialog).queryByLabelText("Keywords, one per line"),
      ).toBeNull();
      await user.click(
        within(dialog).getByRole("button", {
          name: monitor ? "Schedule page check" : "Start page check",
        }),
      );
      await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
      const body = mutate.mock.calls[0][0].command.body;
      expect(monitor ? body.analysis : body).toMatchObject({
        kind: "page_check",
        keywords: [],
        countryCode: "DE",
        languageCode: "de",
        maxProviderCalls: 0,
      });
    },
  );
});

describe("SEO custom check", () => {
  const moduleBox = (dialog: HTMLElement, name: string) =>
    within(dialog).getByRole("checkbox", { name });

  it("opens on the page inspection alone, free, with its choice in the open and no market or device to set", async () => {
    const user = userEvent.setup(),
      dialog = showDialog(workspace(), false, "audit_lite");
    expect(
      within(dialog).getByRole("heading", { name: "Custom check" }),
    ).toBeVisible();
    // The checks are the custom check: they show outright, not under a fold.
    expect(
      within(dialog).queryByRole("button", { name: "Change options" }),
    ).toBeNull();
    expect(moduleBox(dialog, "Page check")).toBeChecked();
    expect(moduleBox(dialog, "Keyword positions")).not.toBeChecked();
    expect(moduleBox(dialog, "Backlink overview")).not.toBeChecked();
    expect(
      within(dialog).queryByLabelText("Keywords, one per line"),
    ).toBeNull();
    expect(
      within(dialog).queryByLabelText("Competitor URLs, one per line"),
    ).toBeNull();
    expect(within(dialog).queryByLabelText("Search country")).toBeNull();
    expect(within(dialog).queryByLabelText("Search language")).toBeNull();
    expect(within(dialog).queryByRole("group", { name: "Devices" })).toBeNull();
    expect(within(dialog).getByText("Free, 0 credits")).toBeVisible();
    await user.click(
      within(dialog).getByRole("button", { name: "Start custom check" }),
    );
    await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
    expect(mutate.mock.calls[0][0].command.body).toMatchObject({
      kind: "audit_lite",
      analyses: ["page.inspect"],
      keywords: [],
      competitorUrls: [],
      countryCode: "DE",
      languageCode: "de",
      devices: ["mobile", "desktop"],
      maxProviderCalls: 0,
    });
  });

  it("reads the saved keywords and the confirmed competitors of the checks the reader adds, and prices their requests", async () => {
    const data = workspace();
    data.competitors.push({
      id: "competitor-1",
      url: "https://rival.example/",
      confirmed: true,
      version: 1,
    } as (typeof data.competitors)[number]);
    const user = userEvent.setup(),
      dialog = showDialog(data, false, "audit_lite");
    await user.click(moduleBox(dialog, "Keyword positions"));
    expect(within(dialog).getByLabelText("Keywords, one per line")).toHaveValue(
      "Akku Zustand",
    );
    // One keyword on two devices: two requests.
    expect(within(dialog).getByText("Up to 15 credits")).toBeVisible();
    expect(
      within(dialog).getByText("For up to 2 data requests."),
    ).toBeVisible();
    expect(
      within(dialog).getByText(/^Uses (?:organization|personal) credits$/),
    ).toBeVisible();
    await user.click(moduleBox(dialog, "Backlink overview"));
    expect(
      within(dialog).getByLabelText("Competitor URLs, one per line"),
    ).toHaveValue("https://rival.example/");
    // Two keyword requests, one for the page and one for the competitor.
    expect(within(dialog).getByText("Up to 30 credits")).toBeVisible();
    await user.click(
      within(dialog).getByRole("button", { name: "Start custom check" }),
    );
    await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
    expect(mutate.mock.calls[0][0].command.body).toMatchObject({
      kind: "audit_lite",
      analyses: ["page.inspect", "keyword.refresh", "links.refresh"],
      keywords: ["Akku Zustand"],
      competitorUrls: ["https://rival.example/"],
      maxProviderCalls: 4,
    });
  });

  it("sends nothing while a chosen keyword check has no keyword, and says what to check", async () => {
    const data = workspace();
    data.keywords = [];
    const user = userEvent.setup(),
      dialog = showDialog(data, false, "audit_lite");
    await user.click(moduleBox(dialog, "Keyword positions"));
    const start = within(dialog).getByRole("button", {
      name: "Start custom check",
    });
    expect(start).toBeDisabled();
    expect(
      within(dialog).getByText(messages.App.Seo.analysis.priceNeedsKeywords),
    ).toBeVisible();
    await user.click(moduleBox(dialog, "Backlink overview"));
    expect(start).toBeDisabled();
    expect(
      within(dialog).getByText(messages.App.Seo.analysis.priceNeedsKeywords),
    ).toBeVisible();
    await user.type(
      within(dialog).getByLabelText("Keywords, one per line"),
      "travel",
    );
    expect(start).toBeEnabled();
    expect(mutate).not.toHaveBeenCalled();
  });
});

describe("SEO Light audit", () => {
  const lightBody = {
    kind: "audit_lite",
    analyses: ["page.inspect", "links.refresh"],
    keywords: [],
    competitorUrls: [],
    lightAudit: true,
  };

  it.each([false, true])(
    "offers exact replay after losing the Light audit response (schedule %s)",
    async (monitor) => {
      mutate.mockRejectedValueOnce(new Error("Response lost after commit"));
      const user = userEvent.setup();
      const dialog = within(showDialog(workspace(), monitor, "audit_light"));
      await user.click(
        dialog.getByRole("button", {
          name: monitor ? /schedule light audit/i : /start light audit/i,
        }),
      );
      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          messages.App.Seo.analysis.unconfirmed,
          expect.objectContaining({ action: expect.any(Object) }),
        ),
      );
      const retry = toastError.mock.calls.find(
        ([message]) => message === messages.App.Seo.analysis.unconfirmed,
      )![1].action;
      await act(async () => {
        retry.onClick();
      });
      await waitFor(() => expect(mutate).toHaveBeenCalledTimes(2));
      expect(mutate.mock.calls[1][0]).toEqual(mutate.mock.calls[0][0]);
    },
  );

  it("runs on paid pages of several hosts from the menu: page inspection and backlinks of the selected pages, at its floor price", async () => {
    const data = workspace();
    const otherPage = {
      ...data.pages[0],
      id: "other-host-page",
      url: "https://blog.example.com/",
    };
    data.pages.push(otherPage);
    data.scope.pageIds.push(otherPage.id);
    // A confirmed competitor is not a page of the Light audit.
    data.competitors.push({
      id: "competitor-1",
      url: "https://rival.example/",
      confirmed: true,
      version: 1,
    } as (typeof data.competitors)[number]);
    const user = userEvent.setup();
    const dialog = within(showDialog(data, false, "audit_light"));
    expect(dialog.getByRole("heading", { name: "Light audit" })).toBeVisible();
    expect(dialog.getByText(messages.App.Seo.analysis.lightOnly)).toBeVisible();
    expect(dialog.getByText("Approximately 150 credits")).toBeVisible();
    expect(dialog.queryByText(/Free/)).toBeNull();
    expect(dialog.queryByRole("button", { name: "Change options" })).toBeNull();
    expect(dialog.queryByLabelText("Competitor URLs, one per line")).toBeNull();
    await user.click(dialog.getByRole("button", { name: "Start light audit" }));
    await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
    expect(mutate.mock.calls[0][0].command.body).toMatchObject({
      ...lightBody,
      maxProviderCalls: 2,
    });
  });

  it("is the schedule's default, and says its runs and its price per run once", async () => {
    const user = userEvent.setup();
    const dialog = within(showDialog(workspace(), true));
    expect(
      dialog.getByRole("heading", { name: "Schedule light audit" }),
    ).toBeVisible();
    expect(dialog.getByTestId("seo-schedule-commitment")).toHaveTextContent(
      "4 runs · Approximately 150 credits per run",
    );
    expect(dialog.getAllByText(/Approximately 150 credits/)).toHaveLength(1);
    await user.click(
      dialog.getByRole("button", { name: "Schedule light audit" }),
    );
    await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
    expect(mutate.mock.calls[0][0].command.body.analysis).toMatchObject(
      lightBody,
    );
  });

  it("gives way to the full audit as an explicit schedule choice with its price", async () => {
    const user = userEvent.setup();
    const dialog = within(showDialog(workspace(), true));
    await user.click(
      dialog.getByRole("combobox", { name: messages.App.Seo.monitor.check }),
    );
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual(
      expect.arrayContaining(["Full audit", "Light audit", "Custom check"]),
    );
    expect(screen.getAllByRole("option")).toHaveLength(3);
    await user.click(screen.getByRole("option", { name: "Full audit" }));
    expect(
      dialog.getByRole("heading", { name: "Schedule full audit" }),
    ).toBeVisible();
    expect(dialog.getByTestId("seo-schedule-commitment")).toHaveTextContent(
      "4 runs · Approximately 750 credits per run",
    );
    await user.click(
      dialog.getByRole("button", { name: "Schedule full audit" }),
    );
    await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
    const body = mutate.mock.calls[0][0].command.body.analysis;
    expect(body.kind).toBe("audit_full");
    expect(body).not.toHaveProperty("lightAudit");
  });

  it("is refused, never swapped for the free page check, when paid search data is gone", () => {
    const data = workspace();
    data.availableActions.canUsePaidSearchData = false;
    const dialog = within(showDialog(data, false, "audit_light"));
    expect(dialog.getByRole("heading", { name: "Light audit" })).toBeVisible();
    expect(dialog.getByRole("alert")).toHaveTextContent(
      messages.App.Seo.analysis.paidUnavailable,
    );
    expect(
      dialog.getByRole("button", { name: "Start light audit" }),
    ).toBeDisabled();
    expect(dialog.queryByText("Free, 0 credits")).toBeNull();
    expect(dialog.queryByText(messages.App.Seo.analysis.htmlOnly)).toBeNull();
    expect(mutate).not.toHaveBeenCalled();
  });

  it("leaves the custom check a custom check when the reader picks the same checks", async () => {
    const user = userEvent.setup();
    const dialog = showDialog(workspace(), false, "audit_lite");
    await user.click(
      within(dialog).getByRole("checkbox", { name: "Backlink overview" }),
    );
    expect(within(dialog).queryByText(/Approximately 150 credits/)).toBeNull();
    await user.click(
      within(dialog).getByRole("button", { name: "Start custom check" }),
    );
    await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
    expect(mutate.mock.calls[0][0].command.body).toMatchObject({
      kind: "audit_lite",
      analyses: ["page.inspect", "links.refresh"],
    });
    expect(mutate.mock.calls[0][0].command.body).not.toHaveProperty(
      "lightAudit",
    );
  });
});

describe("Search Console property of a focus page", () => {
  const BLOG = ["sc-domain:example.com", "https://blog.example.com/"];
  function sites() {
    const data = workspace();
    const page = (id: string, url: string, label: string, day: number) => ({
      ...data.pages[0],
      id,
      url,
      label,
      createdAt: new Date(`2026-01-0${day}T12:00:00Z`),
    });
    data.pages.push(
      page("page-blog", "https://blog.example.com/", "Blog", 2),
      page("page-shop", "https://shop.example.com/", "Shop", 3),
      page("page-pricing", "https://example.com/pricing", "Pricing", 4),
    );
    data.scope.pageIds.push("page-blog", "page-shop", "page-pricing");
    return data;
  }
  function refusal(
    focusPageId: string,
    propertyIds: string[],
    kind: string = CORE_API_ERROR_KINDS.SEO_GSC_PROPERTY,
  ) {
    return {
      ok: false,
      error: {
        code: "CONFLICT",
        kind,
        status: 409,
        propertyChoice: { focusPageId, propertyIds },
      },
    };
  }
  const bodies = () => mutate.mock.calls.map(([call]) => call.command.body);
  async function run(
    user: ReturnType<typeof userEvent.setup>,
    focus: string[],
  ) {
    const dialog = within(showDialog(sites()));
    await user.click(dialog.getByRole("button", { name: /Main pages?/ }));
    for (const name of focus)
      await user.click(await screen.findByRole("option", { name }));
    await user.keyboard("{Escape}");
    await user.click(
      dialog.getByRole("button", { name: /^Run \d full audits$/ }),
    );
  }
  async function choose(
    user: ReturnType<typeof userEvent.setup>,
    site: RegExp,
    propertyId: string,
  ) {
    const choice = await screen.findByRole("radiogroup", { name: site });
    await user.click(within(choice).getByRole("radio", { name: propertyId }));
    await user.click(
      screen.getByRole("button", { name: "Retry and start audit" }),
    );
  }
  async function reviewConnections(user: ReturnType<typeof userEvent.setup>) {
    await user.click(
      await screen.findByRole("button", { name: "Analytics connections" }),
    );
    await user.keyboard("{Escape}");
  }

  it("asks afresh for a second focus page, and sends the properties of both", async () => {
    mutate
      .mockResolvedValueOnce(refusal("page-blog", BLOG))
      .mockResolvedValueOnce(
        refusal("page-shop", [BLOG[0], "https://shop.example.com/"]),
      );
    const user = userEvent.setup();
    await run(user, ["Blog", "Shop"]);
    await choose(user, /audit of blog\.example\.com\./, BLOG[0]);
    const choice = await screen.findByRole("radiogroup", {
      name: /audit of shop\.example\.com\./,
    });
    // The site chosen for the blog is no answer for the shop.
    expect(
      within(choice).getByRole("radio", { name: BLOG[0] }),
    ).not.toBeChecked();
    expect(
      screen.getByRole("button", { name: "Retry and start audit" }),
    ).toBeDisabled();
    await choose(
      user,
      /audit of shop\.example\.com\./,
      "https://shop.example.com/",
    );
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(3));
    const [first, , third] = bodies();
    expect(third).toEqual({
      ...first,
      focusSearchConsoleProperties: [
        { pageId: "page-blog", propertyId: BLOG[0] },
        { pageId: "page-shop", propertyId: "https://shop.example.com/" },
      ],
    });
  });

  it("forgets a chosen property that Core no longer offers for the same focus page", async () => {
    mutate
      .mockResolvedValueOnce(refusal("page-blog", BLOG))
      .mockResolvedValueOnce(refusal("page-blog", [BLOG[0]]));
    const user = userEvent.setup();
    await run(user, ["Blog"]);
    await choose(user, /audit of blog\.example\.com\./, BLOG[1]);
    await waitFor(() => expect(screen.getAllByRole("radio")).toHaveLength(1));
    expect(screen.getByRole("radio", { name: BLOG[0] })).not.toBeChecked();
    expect(
      screen.getByRole("button", { name: "Retry and start audit" }),
    ).toBeDisabled();
  });

  it("names the site when no property covers it, and retries the same request once the reader reviews the connections", async () => {
    mutate.mockResolvedValueOnce(refusal("page-blog", []));
    const user = userEvent.setup();
    await run(user, ["Blog"]);
    expect(
      await screen.findByText(/audit of blog\.example\.com\./),
    ).toBeVisible();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Retry and start audit" }),
    ).toBeNull();
    await reviewConnections(user);
    await user.click(
      await screen.findByRole("button", { name: "Retry and start audit" }),
    );
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(2));
    const [first, second] = bodies();
    expect(second).toEqual(first);
  });

  it("asks afresh when Core refuses the same focus page again with properties to pick", async () => {
    mutate
      .mockResolvedValueOnce(refusal("page-blog", []))
      .mockResolvedValueOnce(refusal("page-blog", BLOG));
    const user = userEvent.setup();
    await run(user, ["Blog"]);
    await reviewConnections(user);
    await user.click(
      await screen.findByRole("button", { name: "Retry and start audit" }),
    );
    const choice = await screen.findByRole("radiogroup");
    for (const radio of within(choice).getAllByRole("radio"))
      expect(radio).not.toBeChecked();
    expect(
      screen.getByRole("button", { name: "Retry and start audit" }),
    ).toBeDisabled();
  });

  it("drops a chosen property once the reader reviews the connections", async () => {
    mutate
      .mockResolvedValueOnce(refusal("page-blog", BLOG))
      .mockResolvedValueOnce(refusal("page-shop", []));
    const user = userEvent.setup();
    await run(user, ["Blog", "Shop"]);
    await choose(user, /audit of blog\.example\.com\./, BLOG[1]);
    await reviewConnections(user);
    await user.click(
      await screen.findByRole("button", { name: "Retry and start audit" }),
    );
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(3));
    const [first, , third] = bodies();
    expect(third).toEqual(first);
  });

  it("clears a picked property once the reader reviews the connections", async () => {
    mutate.mockResolvedValueOnce(refusal("page-blog", BLOG));
    const user = userEvent.setup();
    await run(user, ["Blog"]);
    const choice = await screen.findByRole("radiogroup");
    await user.click(within(choice).getByRole("radio", { name: BLOG[1] }));
    await reviewConnections(user);
    expect(screen.getByRole("radio", { name: BLOG[1] })).not.toBeChecked();
    await user.click(
      screen.getByRole("button", { name: "Retry and start audit" }),
    );
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(2));
    const [first, second] = bodies();
    expect(second).toEqual(first);
  });

  it("drops a chosen property when Core refuses the access, not the property", async () => {
    mutate
      .mockResolvedValueOnce(refusal("page-blog", BLOG))
      .mockResolvedValueOnce({
        ok: false,
        error: {
          code: "CONFLICT",
          kind: CORE_API_ERROR_KINDS.SEO_GSC_UNAVAILABLE,
          status: 409,
        },
      });
    const user = userEvent.setup();
    await run(user, ["Blog"]);
    await choose(user, /audit of blog\.example\.com\./, BLOG[1]);
    await user.click(
      await screen.findByRole("button", { name: "Retry and start audit" }),
    );
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(3));
    const [first, , third] = bodies();
    expect(third).toEqual(first);
  });

  it("retries the request Core refused, not the form as the reader changed it since", async () => {
    mutate.mockResolvedValueOnce(refusal("page-blog", BLOG));
    const user = userEvent.setup();
    await run(user, ["Blog"]);
    await screen.findByRole("radiogroup");
    const language = document.getElementById("seo-analysis-language");
    if (!language) throw new Error("Missing market field");
    fireEvent.click(language);
    fireEvent.click(
      await screen.findByRole("option", { name: "French", hidden: true }),
    );
    await choose(user, /audit of blog\.example\.com\./, BLOG[1]);
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(2));
    const [first, second] = bodies();
    expect(second).toEqual({
      ...first,
      focusSearchConsoleProperties: [
        { pageId: "page-blog", propertyId: BLOG[1] },
      ],
    });
  });

  it("keeps the choice open while the retry runs", async () => {
    let finish: (value: unknown) => void = () => {};
    mutate
      .mockResolvedValueOnce(refusal("page-blog", BLOG))
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
    const user = userEvent.setup();
    await run(user, ["Blog"]);
    await choose(user, /audit of blog\.example\.com\./, BLOG[1]);
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("radiogroup")).toBeVisible();
    await act(async () => finish({ ok: true, value: null }));
    await waitFor(() => expect(screen.queryByRole("radiogroup")).toBeNull());
  });

  it("keeps the choice open when Core refuses the retry for credits", async () => {
    mutate
      .mockResolvedValueOnce(refusal("page-blog", BLOG))
      .mockResolvedValueOnce({
        ok: false,
        error: {
          kind: CORE_API_ERROR_KINDS.INSUFFICIENT_BALANCE,
          message: "Not enough credits.",
        },
      });
    const user = userEvent.setup();
    await run(user, ["Blog"]);
    await choose(user, /audit of blog\.example\.com\./, BLOG[1]);
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        messages.App.Seo.notEnoughCredits,
      ),
    );
    expect(screen.getByRole("radiogroup")).toBeVisible();
  });

  it("prices the audits of the refused request, not the focus pages the reader changed since", async () => {
    let refuse: (value: unknown) => void = () => {};
    mutate.mockReturnValueOnce(
      new Promise((resolve) => {
        refuse = resolve;
      }),
    );
    const user = userEvent.setup();
    await run(user, ["Blog", "Shop"]);
    await user.click(screen.getByRole("button", { name: "Remove Shop" }));
    expect(screen.getByText(/^2 full audits ·/)).toBeVisible();
    await act(async () => refuse(refusal("page-blog", BLOG)));
    const warning = await screen.findByRole("radiogroup");
    expect(
      within(
        warning.closest("[role=alertdialog],[role=dialog]") as HTMLElement,
      ).getByText(/^3 full audits ·/),
    ).toBeVisible();
  });

  it("names a focus page by its path where another focus page shares its host", async () => {
    mutate.mockResolvedValueOnce(refusal("page-pricing", BLOG));
    const user = userEvent.setup();
    await run(user, ["Pricing"]);
    expect(
      await screen.findByRole("radiogroup", {
        name: /audit of example\.com\/pricing\./,
      }),
    ).toBeVisible();
  });

  it("asks no property for a page that the refused request did not focus on", async () => {
    mutate.mockResolvedValueOnce(refusal("page-shop", BLOG));
    const user = userEvent.setup();
    await run(user, ["Blog"]);
    expect(
      await screen.findByText(messages.App.Seo.analysis.coverage.property),
    ).toBeVisible();
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("waits for the property selection before a retry", async () => {
    const retry = vi.fn();
    const user = userEvent.setup();
    showDialog(sites(), false, undefined, (model) => (
      <SeoSearchConsoleWarning
        reason="property"
        mode="audit"
        model={model}
        selectingProperty
        propertyChoice={{ site: "blog.example.com", propertyIds: BLOG }}
        onClose={() => {}}
        onRetry={retry}
        onLimited={() => {}}
      />
    ));
    await user.click(screen.getByRole("radio", { name: BLOG[1] }));
    const button = screen.getByRole("button", {
      name: "Retry and start audit",
    });
    expect(button).toHaveAttribute("aria-busy", "true");
    await user.click(button);
    expect(retry).not.toHaveBeenCalled();
  });
});

describe("Run full audit UX follow-ups", () => {
  function multiHostWorkspace() {
    const data = workspace();
    const base = data.pages[0];
    data.pages = [
      {
        ...base,
        id: "page-home",
        label: "Home",
        url: "https://example.com/",
        relationship: "primary",
        createdAt: new Date("2026-01-01T00:00:00Z"),
      },
      {
        ...base,
        id: "page-pricing",
        label: "Pricing",
        url: "https://example.com/pricing",
        relationship: "related",
        relatedToPageId: "page-home",
        createdAt: new Date("2026-01-02T00:00:00Z"),
      },
      {
        ...base,
        id: "page-blog",
        label: "Blog",
        url: "https://blog.example.com/",
        relationship: "related",
        createdAt: new Date("2026-01-03T00:00:00Z"),
      },
      {
        ...base,
        id: "page-shop",
        label: "Shop",
        url: "https://shop.example.com/",
        relationship: "related",
        createdAt: new Date("2026-01-04T00:00:00Z"),
      },
    ];
    data.scope.pageIds = data.pages.map((page) => page.id);
    return data;
  }

  it("remembers the last-used market per SEO project across scope changes and submits them", async () => {
    const user = userEvent.setup();
    const data = workspace();
    const openConnected = (ws: ProjectSeoWorkspace, kind?: SeoCheckKind) =>
      showDialog(ws, false, kind, (model) => (
        <SeoAnalysisDialog
          model={{
            ...model,
            ...(kind ? { analysisKind: kind } : {}),
            googleConnected: true,
          }}
        />
      ));
    const first = openConnected(data);
    // Changing only country still saves the complete valid market pair so later keywords cannot mix languages.
    await selectCountry(user, "United Kingdom");
    await selectLanguage(user, "English");
    expectMarket(first, "United Kingdom", "English");

    // Reopening after a scope/page selection change on the same project restores the choices and submits them.
    cleanup();
    const rescoped: ProjectSeoWorkspace = {
      ...data,
      scope: {
        ...data.scope,
        id: "new-scope-id",
        version: data.scope.version + 1,
      },
    };
    const reopened = openConnected(rescoped);
    expectMarket(reopened, "United Kingdom", "English");
    await user.click(
      within(reopened).getByRole("button", { name: "Run full audit" }),
    );
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
    expect(mutate.mock.calls[0]?.[0]?.command).toMatchObject({
      kind: "request_analysis",
      body: {
        countryCode: "GB",
        languageCode: "en",
      },
    });
    expect(mutate.mock.calls[0]?.[0]?.command?.body).toHaveProperty(
      "includePropertyTotals",
    );

    // A free page check ignores the saved market and sends the project's default market unchanged.
    cleanup();
    mutate.mockClear();
    const freeDialog = openConnected(data, "page_check");
    await user.click(
      within(freeDialog).getByRole("button", { name: "Start page check" }),
    );
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
    expect(mutate.mock.calls[0]?.[0]?.command).toMatchObject({
      kind: "request_analysis",
      body: {
        countryCode: "DE",
        languageCode: "de",
      },
    });

    // A different SEO project starts from its own defaults rather than inheriting another project's choice.
    cleanup();
    const otherProject = {
      ...data,
      projectId: "99999999-aade-4322-aed5-3f139a34b127",
    };
    const otherDialog = openConnected(otherProject);
    expectMarket(otherDialog, "Germany", "German");
  });

  it("supports 1-3 quick-select and Enter toggling with a live price without hijacking search or violating bounds", async () => {
    const user = userEvent.setup();
    const dialog = showDialog(multiHostWorkspace());
    await user.click(
      within(dialog).getByRole("button", { name: /^Main pages?/ }),
    );
    const search = screen.getByPlaceholderText("Search pages");
    expect(search).toBeVisible();
    // The price, the limit and the free checks are said once, and the search field reads them.
    expect(search).toHaveAccessibleDescription(
      "Each main page gets a separate audit for about 750 credits. Choose up to 3. Other sites get a free check.",
    );

    // Pressing "1" on the sole focus page keeps it selected (cannot leave 0 focus pages).
    await user.keyboard("1");
    expect(within(dialog).getByText("Approximately 750 credits")).toBeVisible();

    // Modifier chords are ignored and do not toggle.
    await user.keyboard("{Control>}3{/Control}");
    expect(within(dialog).getByText("Approximately 750 credits")).toBeVisible();

    // Pressing "3" with an empty search toggles the 3rd ordered page (Blog) and updates the price.
    await user.keyboard("3");
    expect(
      within(dialog).getByText("Approximately 1,500 credits"),
    ).toBeVisible();
    const blogOption = screen.getByRole("option", { name: /Blog/ });
    expect(blogOption).toHaveAttribute("aria-checked", "true");

    // Pressing "2" adds Pricing (3/3 selected), which puts Shop at the cap.
    await user.keyboard("2");
    expect(
      within(dialog).getByText("Approximately 2,250 credits"),
    ).toBeVisible();
    const shopOption = screen.getByRole("option", { name: /Shop/ });
    expect(shopOption).toHaveAttribute("aria-disabled", "true");

    // Unselect Home ("1"), select Shop via click so 3 pages are selected while #1 is unselected, then verify "1" respects cap.
    await user.keyboard("1");
    await user.click(screen.getByRole("option", { name: /Shop/ }));
    expect(
      within(dialog).getByText("Approximately 2,250 credits"),
    ).toBeVisible();
    await user.keyboard("1");
    expect(screen.getByRole("option", { name: /Home/ })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(
      within(dialog).getByText("Approximately 2,250 credits"),
    ).toBeVisible();

    // Pressing "2" removes Pricing and drops back to ~1,500 credits.
    await user.keyboard("2");
    expect(
      within(dialog).getByText("Approximately 1,500 credits"),
    ).toBeVisible();

    // Typing into search lets digits pass through normally without toggling focus pages.
    await user.type(search, "shop2");
    expect(search).toHaveValue("shop2");
    expect(
      within(dialog).getByText("Approximately 1,500 credits"),
    ).toBeVisible();

    // Clearing search and using Enter toggles the active item without closing the popover.
    await user.clear(search);
    await user.type(search, "Pricing");
    await user.keyboard("{Enter}");
    expect(
      within(dialog).getByText("Approximately 2,250 credits"),
    ).toBeVisible();
    expect(screen.getByPlaceholderText("Search pages")).toBeVisible();

    // One page leaves nothing to choose: its name stands without a menu.
    cleanup();
    const singlePage = within(showDialog(workspace()));
    expect(singlePage.getByText("Main page")).toBeVisible();
    expect(singlePage.getByText("Home")).toBeVisible();
    expect(
      singlePage.queryByRole("button", { name: /^Main pages?/ }),
    ).toBeNull();

    cleanup();
    const twoPageData = multiHostWorkspace();
    twoPageData.pages = twoPageData.pages.slice(0, 2);
    twoPageData.scope.pageIds = twoPageData.pages.map((page) => page.id);
    const twoPageDialog = showDialog(twoPageData);
    await user.click(
      within(twoPageDialog).getByRole("button", { name: /^Main pages?/ }),
    );
    // Two pages take the digits 1 and 2 only: 3 goes to the search.
    await user.keyboard("2");
    expect(
      within(twoPageDialog).getByText("Approximately 1,500 credits"),
    ).toBeVisible();
    await user.keyboard("3");
    expect(screen.getByPlaceholderText("Search pages")).toHaveValue("3");
  });

  it("opens a cost breakdown breaking down per-host, same-host, and free additional checks", async () => {
    const user = userEvent.setup();
    const dialog = showDialog(multiHostWorkspace());
    await user.click(
      within(dialog).getByRole("button", { name: "Cost breakdown" }),
    );
    const popover = screen.getByRole("dialog", { name: "Cost breakdown" });
    expect(popover).toBeVisible();
    expect(within(popover).getByText("example.com")).toBeVisible();
    expect(within(popover).getByText(/·\s*2 pages/)).toBeVisible();
    expect(
      within(popover).getByText("Additional checks (2 pages)"),
    ).toBeVisible();
    expect(within(popover).getByText("Free")).toBeVisible();

    // Adding a second focus page on the same host (Pricing) disambiguates paths; adding Blog updates free checks.
    await user.keyboard("{Escape}");
    await user.click(
      within(dialog).getByRole("button", { name: /^Main pages?/ }),
    );
    await user.click(screen.getByRole("option", { name: /Pricing/ }));
    await user.click(screen.getByRole("option", { name: /Blog/ }));
    await user.keyboard("{Escape}");
    await user.click(
      within(dialog).getByRole("button", { name: "Cost breakdown" }),
    );
    const updatedPopover = screen.getByRole("dialog", {
      name: "Cost breakdown",
    });
    expect(within(updatedPopover).getByText("example.com/")).toBeVisible();
    expect(
      within(updatedPopover).getByText("example.com/pricing"),
    ).toBeVisible();
    expect(within(updatedPopover).getByText("blog.example.com")).toBeVisible();
    expect(
      within(updatedPopover).getByText("Additional check (1 page)"),
    ).toBeVisible();

    // Single-host workspace with no unchecked hosts omits the additional-checks row entirely.
    cleanup();
    const singleHostDialog = showDialog(workspace());
    await user.click(
      within(singleHostDialog).getByRole("button", { name: "Cost breakdown" }),
    );
    const singlePopover = screen.getByRole("dialog", {
      name: "Cost breakdown",
    });
    expect(within(singlePopover).getByText("example.com")).toBeVisible();
    expect(within(singlePopover).queryByText("Free")).toBeNull();
  });
});

describe("SEO audit setup detection", () => {
  /** A site with no own keyword whose only check is the automatic one, stored in US English. */
  function newSite() {
    const data = workspace();
    data.keywords = [];
    data.observations = data.observations.map((row) => ({
      ...row,
      countryCode: "US",
      languageCode: "en",
    }));
    return data;
  }
  function detect(
    data: ProjectSeoWorkspace,
    monitor: boolean,
    /** Null: the page read fails. */
    suggestion: object | null,
  ) {
    let answer = () => {};
    const waiting = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const dialog = showDialog(
      data,
      monitor,
      "audit_full",
      undefined,
      async (url) => {
        if (!url.includes("/brief/suggestion")) return Response.json(data);
        await waiting;
        return suggestion
          ? Response.json(suggestion)
          : new Response(null, { status: 503 });
      },
    );
    return { dialog, answer };
  }
  const submitOf = (dialog: HTMLElement, monitor: boolean) =>
    within(dialog).getByRole("button", {
      name: monitor
        ? messages.App.Seo.monitor.schedule.audit_full
        : "Run full audit",
    });
  const sentBody = (monitor: boolean) => {
    const body = mutate.mock.calls[0][0].command.body;
    return monitor ? body.analysis : body;
  };
  const german = {
    action: null,
    primaryLocale: "de",
    locales: ["de", "fr"],
    sitemapUrl: "https://example.com/sitemap.xml",
  };

  it("offers supported countries without preselecting a paid check", async () => {
    const { dialog, answer } = detect(newSite(), false, {
      ...german,
      marketAdvice: [
        { countryCode: "DE", languageCode: "de", reason: "shipping" },
        { countryCode: "FR", languageCode: "fr", reason: "regional" },
        { countryCode: "CH", languageCode: "de", reason: "regional" },
        { countryCode: "AT", languageCode: "de", reason: "shipping" },
      ],
    });
    act(answer);
    const review = within(dialog);
    expect(
      await review.findByRole("checkbox", { name: /Austria/ }),
    ).not.toBeChecked();
    expect(review.getByRole("checkbox", { name: /France/ })).not.toBeChecked();
    expect(
      review.getByRole("checkbox", { name: /Switzerland/ }),
    ).not.toBeChecked();
    expect(review.queryByRole("checkbox", { name: /Germany/ })).toBeNull();
  });

  it("distinguishes language options from recommendations and never saves paid consent", async () => {
    const user = userEvent.setup();
    const advice = {
      ...german,
      marketAdvice: [
        { countryCode: "AT", languageCode: "de", reason: "shipping" },
        { countryCode: "FR", languageCode: "fr", reason: "traffic" },
      ],
    };
    const open = async () => {
      const { dialog, answer } = detect(newSite(), false, advice);
      act(answer);
      const option = await within(dialog).findByRole("checkbox", {
        name: /Austria.*German/,
      });
      return { dialog, option };
    };
    const first = await open();
    expect(
      within(first.dialog).getByRole("checkbox", {
        name: /France.*Language detected on site/,
      }),
    ).not.toBeChecked();
    expect(first.option).not.toBeChecked();
    await user.click(first.option);
    expect(first.dialog).toHaveTextContent("Approximately 1,250 credits");
    // Unchecking is a price choice: the market stays where it was, and only "Hide" takes it away.
    await user.click(first.option);
    expect(first.option).toBeVisible();
    expect(first.dialog).toHaveTextContent("Approximately 750 credits");
    await user.click(
      within(first.dialog).getByRole("button", {
        name: /^Hide suggestion: Austria/,
      }),
    );
    expect(first.option).not.toBeInTheDocument();
    expect(
      within(first.dialog).getByRole("button", { name: /show Austria/ }),
    ).toHaveFocus();
    cleanup();
    const second = detect(newSite(), false, advice);
    act(second.answer);
    await user.click(
      await within(second.dialog).findByRole("button", {
        name: /show Austria/,
      }),
    );
    const back = within(second.dialog).getByRole("checkbox", {
      name: /Austria.*German/,
    });
    expect(back).not.toBeChecked();
    await user.click(back);
    cleanup();
    const third = await open();
    expect(third.option).not.toBeChecked();
    await user.click(third.option);
    await user.click(submitOf(third.dialog, false));
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
    expect(sentBody(false)).not.toHaveProperty("fullAuditPrice");
    expect(mutate.mock.calls[0][0].command.markets).toEqual([
      { countryCode: "AT", languageCode: "de" },
    ]);
  });
  it("explains recent country traffic and submits only the chosen language market", async () => {
    const data = newSite();
    data.searchConsolePropertyId = "sc-domain:example.com";
    data.searchBreakdown = {
      observationId: "current",
      propertyId: data.searchConsolePropertyId,
      from: new Date(Date.now() - 28 * 86400000).toISOString().slice(0, 10),
      to: new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10),
      observedAt: new Date(),
      countries: {
        truncated: false,
        rowLimit: 10,
        rows: [
          {
            key: "AT",
            clicks: 23,
            impressions: 164,
            ctr: 0.14,
            averagePosition: 3,
          },
        ],
      },
    };
    const user = userEvent.setup();
    const { dialog, answer } = detect(data, false, german);
    act(answer);
    await waitFor(() => expectMarket(dialog, "Austria", "German"));
    expect(dialog).toHaveTextContent(
      "Austria had 23 search clicks from 164 impressions",
    );
    await selectCountry(user, "France");
    await selectLanguage(user, "French");
    expectMarket(dialog, "France", "French");
    await user.click(submitOf(dialog, false));
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
    expect(sentBody(false)).toMatchObject({
      countryCode: "FR",
      languageCode: "fr",
    });
  });

  it.each([false, true])(
    "waits for the page, then shows and sends its language and sitemap (monitor: %s)",
    async (monitor) => {
      const user = userEvent.setup();
      const { dialog, answer } = detect(newSite(), monitor, german);
      expect(within(dialog).getAllByText("Detecting market…")[0]).toBeVisible();
      expect(dialog).not.toHaveTextContent("United States");
      expect(submitOf(dialog, monitor)).toBeDisabled();
      act(answer);
      expect(
        await within(dialog).findByText(
          "Page language detected: German. Check the country.",
        ),
      ).toBeVisible();
      expect(within(dialog).getByText(german.sitemapUrl)).toBeVisible();
      expect(
        within(dialog).queryByRole("checkbox", { name: /Germany/ }),
      ).toBeNull();
      expectMarket(dialog, "Germany", "German");
      await user.click(submitOf(dialog, monitor));
      await waitFor(() => expect(mutate).toHaveBeenCalled());
      expect(sentBody(monitor)).toMatchObject({
        countryCode: "DE",
        languageCode: "de",
        publicSitemapUrl: german.sitemapUrl,
      });
    },
  );

  it("keeps a country chosen while the page is read, and fills only the language", async () => {
    const user = userEvent.setup();
    const { dialog, answer } = detect(newSite(), false, german);
    await selectCountry(user, "Switzerland");
    act(answer);
    await waitFor(() => expect(submitOf(dialog, false)).toBeEnabled());
    expectMarket(dialog, "Switzerland", "German");
  });

  it("adds two site languages as paid markets without replacing the included market", async () => {
    const user = userEvent.setup();
    const { dialog, answer } = detect(newSite(), false, {
      ...german,
      primaryLocale: "en-US",
      locales: ["en-US", "de-DE", "es-ES", "fr-FR", "ja-JP"],
    });
    act(answer);
    const ui = within(dialog);
    const germany = await ui.findByRole("checkbox", {
      name: /Germany.*German/,
    });
    const spain = ui.getByRole("checkbox", { name: /Spain.*Spanish/ });
    expect(
      ui.queryByRole("checkbox", { name: /Japan|United States/ }),
    ).toBeNull();
    expect(germany).not.toBeChecked();
    expect(spain).not.toBeChecked();
    await user.click(germany);
    spain.focus();
    await user.keyboard(" ");
    expect(spain).toHaveFocus();
    expect(germany).toBeChecked();
    expect(spain).toBeChecked();
    expectMarket(dialog, "United States", "English");
    expect(ui.getByRole("checkbox", { name: /France/ })).toBeDisabled();
    expect(dialog).toHaveTextContent("Approximately 1,750 credits");
    await user.click(ui.getByRole("button", { name: "Cost breakdown" }));
    expect(
      await screen.findByText(/You need 1,750 credits to start/),
    ).toBeVisible();
    expect(document.body).not.toHaveTextContent(/markup|50\s*%|provider cost/i);
    await user.keyboard("{Escape}");
    await user.click(submitOf(dialog, false));
    await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
    const command = mutate.mock.calls[0][0].command;
    expect(command.markets).toEqual([
      { countryCode: "DE", languageCode: "de" },
      { countryCode: "ES", languageCode: "es" },
    ]);
    expect(command.body).toMatchObject({
      countryCode: "US",
      languageCode: "en",
    });
    expect(command.body).not.toHaveProperty("fullAuditPrice");
  });

  it("shows the market fields before the brief and the data sources, and sends them", async () => {
    const user = userEvent.setup();
    const { dialog, answer } = detect(newSite(), false, german);
    act(answer);
    await within(dialog).findByText(german.sitemapUrl);
    const brief = await within(dialog).findByRole("button", {
      name: messages.App.Seo.brief.add,
    });
    const country = within(dialog).getByRole("combobox", {
      name: "Search country",
    });
    const language = within(dialog).getByRole("combobox", {
      name: "Search language",
    });
    country.focus();
    expect(country).toHaveFocus();
    await user.tab();
    expect(language).toHaveFocus();
    for (const later of [
      brief,
      within(dialog).getByRole("button", { name: /^Sitemap detected/ }),
    ])
      expect(
        language.compareDocumentPosition(later) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    for (const field of [country, language])
      expect(field).toHaveAccessibleDescription(
        messages.App.Seo.analysis.marketHelp,
      );
    await selectCountry(user, "Switzerland");
    await user.click(submitOf(dialog, false));
    await waitFor(() => expect(mutate).toHaveBeenCalled());
    expect(sentBody(false)).toMatchObject({
      countryCode: "CH",
      languageCode: "de",
    });
  });

  it("lets a remembered market win over the page, without waiting for it", async () => {
    const user = userEvent.setup();
    showDialog(newSite());
    await selectCountry(user, "France");
    await selectLanguage(user, "French");
    cleanup();
    const { dialog, answer } = detect(newSite(), false, german);
    expectMarket(dialog, "France", "French");
    expect(submitOf(dialog, false)).toBeEnabled();
    act(answer);
    expect(await within(dialog).findByText(german.sitemapUrl)).toBeVisible();
    expectMarket(dialog, "France", "French");
    expect(dialog).not.toHaveTextContent("Page language detected");
    // The page is in another language than the kept market: a fact, not a success.
    expect(
      within(dialog)
        .getByText("This page is in German. You’re checking French searches.")
        .closest('[role="status"]')
        ?.querySelector("svg"),
    ).toBeNull();
  });

  it.each([false, true])(
    "names the page's own language beside a saved German market, and keeps the market (monitor: %s)",
    async (monitor) => {
      const user = userEvent.setup();
      const data = newSite();
      data.keywords = [savedKeyword("Akku Zustand", "DE", "de")];
      const { dialog, answer } = detect(data, monitor, {
        action: null,
        primaryLocale: "en",
        locales: ["en", "de"],
      });
      act(answer);
      expect(
        await within(dialog).findByText(
          "This page is in English. You’re checking German searches.",
        ),
      ).toBeVisible();
      await user.click(submitOf(dialog, monitor));
      await waitFor(() => expect(mutate).toHaveBeenCalled());
      expect(sentBody(monitor)).toMatchObject({
        countryCode: "DE",
        languageCode: "de",
      });
    },
  );

  it("reads the focus page the reader switches to, not the first page in scope", async () => {
    const user = userEvent.setup();
    const data = newSite();
    data.pages.push({
      ...data.pages[0],
      id: "page-de",
      url: "https://example.com/de",
      createdAt: new Date("2026-01-02T12:00:00Z"),
    });
    data.scope.pageIds.push("page-de");
    const dialog = showDialog(
      data,
      false,
      "audit_full",
      undefined,
      async (url) =>
        Response.json(
          url.includes("/brief/suggestion")
            ? url.includes("pageId=page-de")
              ? german
              : { action: null, primaryLocale: "fr" }
            : data,
        ),
    );
    expect(
      await within(dialog).findByText(/^Page language detected: French/),
    ).toBeVisible();
    await user.click(
      within(dialog).getByRole("button", { name: /^Main pages?/ }),
    );
    await user.keyboard("2");
    await user.keyboard("1");
    await user.keyboard("{Escape}");
    expect(
      await within(dialog).findByText(/^Page language detected: German/),
    ).toBeVisible();
    // A request that names its focus page takes no sitemap.
    expect(
      within(dialog).queryByRole("button", { name: /Use a link or file/ }),
    ).toBeNull();
    await user.click(submitOf(dialog, false));
    await waitFor(() => expect(mutate).toHaveBeenCalled());
    expect(sentBody(false)).toMatchObject({
      countryCode: "DE",
      languageCode: "de",
      primaryPageIds: ["page-de"],
    });
    expect(sentBody(false)).not.toHaveProperty("publicSitemapUrl");
  });

  it("says that the market is a default, and claims no sitemap, when the page cannot be read", async () => {
    const { dialog, answer } = detect(newSite(), true, null);
    act(answer);
    expect(
      await within(dialog).findByText(messages.App.Seo.analysis.marketDefault),
    ).toBeVisible();
    expect(
      within(dialog).getByText(messages.App.Seo.analysis.mapAuto),
    ).toBeVisible();
    expect(submitOf(dialog, true)).toBeEnabled();
  });

  it("starts on the default market when the page read never answers", async () => {
    const limit = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
    const data = newSite();
    const dialog = showDialog(
      data,
      false,
      "audit_full",
      undefined,
      (url, init) =>
        url.includes("/brief/suggestion")
          ? new Promise((_, reject) =>
              init?.signal?.addEventListener("abort", () =>
                reject(init.signal?.reason),
              ),
            )
          : Promise.resolve(Response.json(data)),
    );
    expect(submitOf(dialog, false)).toBeDisabled();
    act(() => limit.abort());
    await waitFor(() => expect(submitOf(dialog, false)).toBeEnabled());
    expect(
      within(dialog).getByText(messages.App.Seo.analysis.marketDefault),
    ).toBeVisible();
    vi.restoreAllMocks();
  });

  it("asks for the country where the page names only a language", async () => {
    const { dialog, answer } = detect(newSite(), false, {
      action: null,
      primaryLocale: "ja",
    });
    act(answer);
    expect(
      await within(dialog).findByText(
        "Page language detected: Japanese. Check the country.",
      ),
    ).toBeVisible();
    expect(
      within(dialog).getByText(messages.App.Seo.analysis.mapMissing),
    ).toBeVisible();
  });

  it("finds a language by typing, picks it with the keyboard and returns the focus", async () => {
    const user = userEvent.setup();
    const { dialog, answer } = detect(newSite(), false, german);
    act(answer);
    await within(dialog).findByText(
      "Page language detected: German. Check the country.",
    );
    const language = within(dialog).getByRole("combobox", {
      name: "Search language",
    });
    language.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByText("Found on this page")).toBeVisible();
    await user.keyboard("japan{Enter}");
    expect(language).toHaveTextContent("Japanese");
    expect(language).toHaveFocus();
    // Escape closes the list, not the dialog.
    await user.keyboard("{Enter}{Escape}");
    expect(dialog).toBeVisible();
    await user.click(submitOf(dialog, false));
    await waitFor(() => expect(mutate).toHaveBeenCalled());
    expect(sentBody(false).languageCode).toBe("ja");
  });

  it("opens and closes the sitemap override, and keeps a typed link", async () => {
    const user = userEvent.setup();
    const { dialog, answer } = detect(newSite(), true, german);
    act(answer);
    await within(dialog).findByText(german.sitemapUrl);
    const override = within(dialog).getByRole("button", {
      name: /^Sitemap detected/,
    });
    expect(override).toHaveAttribute("aria-expanded", "false");
    await user.click(override);
    const link = within(dialog).getByLabelText("Public sitemap URL (optional)");
    expect(link).toHaveValue(german.sitemapUrl);
    await user.clear(link);
    await user.type(link, "https://example.com/own.xml");
    await user.click(override);
    expect(link).not.toBeVisible();
    expect(
      within(dialog).getByText("https://example.com/own.xml"),
    ).toBeVisible();
    await user.click(submitOf(dialog, true));
    await waitFor(() => expect(mutate).toHaveBeenCalled());
    expect(sentBody(true).publicSitemapUrl).toBe("https://example.com/own.xml");
  });

  it("never says a wrong sitemap link or a rejected file is in use, and says why at its field", async () => {
    const user = userEvent.setup();
    const { dialog, answer } = detect(newSite(), true, german);
    act(answer);
    await within(dialog).findByText(german.sitemapUrl);
    const override = within(dialog).getByRole("button", {
      name: /^Sitemap detected/,
    });
    await user.click(override);
    const link = within(dialog).getByLabelText("Public sitemap URL (optional)");
    await user.clear(link);
    await user.type(link, "https://other.example/sitemap.xml");
    expect(link).not.toHaveAttribute("aria-invalid");
    await user.tab();
    expect(link).toBeInvalid();
    expect(override).toHaveAccessibleName(/^Check the sitemap URL/);
    expect(
      within(dialog).getByText(messages.App.Seo.analysis.sitemapLinkInvalid),
    ).toBeVisible();

    const file = dialog.querySelector<HTMLInputElement>("#seo-import-sitemap");
    if (!file) throw new Error("Missing sitemap file field");
    await user.upload(
      file,
      new File(["<html></html>"], "page.xml", { type: "text/xml" }),
    );
    expect(
      await within(dialog).findByText(messages.App.Seo.analysis.sitemapInvalid),
    ).toBeVisible();
    expect(override).toHaveAccessibleName(/^File not used/);
    // One source at a time: the file took the place of the wrong link.
    expect(link).not.toBeInvalid();
    await user.click(submitOf(dialog, true));
    expect(mutate).not.toHaveBeenCalled();

    await user.click(
      within(dialog).getByRole("button", { name: "Remove file" }),
    );
    expect(override).toHaveAccessibleName(/^Sitemap detected/);
    expect(file).toHaveFocus();
    await user.click(submitOf(dialog, true));
    await waitFor(() => expect(mutate).toHaveBeenCalled());
  });
});
