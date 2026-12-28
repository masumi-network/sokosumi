import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createFormatter, createTranslator } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import messages from "@/messages/en.json";
import AdminSeoAlertsPage from "./page";

const { read, readImpact, markHandled, reopen, zone } = vi.hoisted(() => ({
  read: vi.fn(),
  readImpact: vi.fn(),
  markHandled: vi.fn(),
  reopen: vi.fn(),
  zone: { current: "UTC" },
}));
vi.mock("@/lib/actions/admin-seo-alerts/action", () => ({
  markSeoAlertHandledAction: markHandled,
  reopenSeoAlertAction: reopen,
}));
vi.mock("@/lib/services/admin-seo-alerts.service", () => ({
  readAdminSeoAlerts: read,
  readAdminSeoActionImpact: readImpact,
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () =>
    createTranslator({
      locale: "en",
      messages,
      namespace: "App.Admin.SeoAlerts",
    }),
  getFormatter: async () =>
    createFormatter({
      locale: "en",
      timeZone: zone.current,
      formats: createFormats(),
    }),
}));
afterEach(() => {
  zone.current = "UTC";
});

const alert = {
  id: "audit",
  auditId: null,
  projectId: null,
  workspaceId: null,
  workspaceName: null,
  workspaceOrganizationSlug: null,
  workspaceUserId: null,
  taskId: "task/one",
  at: new Date("2026-10-01T01:02:03Z"),
  startedAt: new Date("2026-10-01T00:00:00Z"),
  severity: "warning",
  reasons: ["pageFailureRate"],
  failedPages: 1,
  attemptedPages: 3,
  auditName: "Winery audit",
  siteUrl: "https://winery.test",
  kind: "full",
  requesterId: null,
  requesterName: null,
  requesterEmail: null,
  taskName: null,
  taskStatus: null,
  failureReason: null,
  workerMessage: null,
  failedPageUrls: [],
  searchConsole: null,
  runId: "00000000-0000-4000-8000-000000000001",
  handled: null,
  reopened: null,
  runs: [
    {
      id: "audit",
      taskId: "task/one",
      at: new Date("2026-10-01T01:02:03Z"),
      severity: "warning",
      reasons: ["pageFailureRate"],
    },
  ],
};
const counts = {
  total: 12,
  critical: 3,
  warning: 8,
  info: 1,
  handled: 0,
  reopened: 0,
  pageSize: 25,
  failurePercent: 25,
  importGraceMinutes: 15,
  connectionTotal: 0,
  billingTotal: 0,
  connections: [],
  billing: [],
  items: [],
};

it("shows each run's problem, page impact and task link, with the fix behind Details", async () => {
  read.mockResolvedValue({ ...counts, total: 1, items: [alert] });
  render(
    await AdminSeoAlertsPage({
      searchParams: Promise.resolve({ period: "all" }),
    }),
  );
  expect(screen.getByText("Many pages failed")).toBeVisible();
  expect(screen.getByText("1 / 3")).toBeVisible();
  expect(
    screen.getByRole("link", { name: "Open source task" }).getAttribute("href"),
  ).toBe("/admin/tasks/task%2Fone");
  expect(document.querySelector("time")?.dateTime).toBe(
    "2026-10-01T01:02:03.000Z",
  );
  const sentence = screen.getByText("1 of 3 attempted pages failed.");
  expect(sentence).not.toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /^Details/ }));
  expect(sentence).toBeVisible();
  // Core counted a failed page but listed no URL.
  expect(screen.getByText(/keeps only the count/)).toBeVisible();
  expect(read).toHaveBeenCalledWith({
    period: "all",
    page: 1,
    state: "open",
  });
});

it("shows the evidence staff need to fix a failed run", async () => {
  read.mockResolvedValue({
    ...counts,
    items: [
      {
        ...alert,
        id: "audit-1",
        auditId: "audit-1",
        workspaceId: "workspace-3",
        taskId: null,
        severity: "critical",
        reasons: ["reportRejected"],
        attemptedPages: 0,
        failedPages: 0,
        requesterId: "user/7",
        requesterName: "Ada",
        requesterEmail: "ada@example.test",
        failureReason:
          "The source report or its current authority could not be validated",
        failedPageUrls: ["https://winery.test/shop", "javascript:alert(1)"],
      },
    ],
  });
  render(await AdminSeoAlertsPage({ searchParams: Promise.resolve({}) }));
  // No attempted pages: the pages cell shows no ratio.
  expect(screen.getByRole("cell", { name: "—" })).toBeVisible();
  expect(screen.queryByRole("link", { name: "Open source task" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Details/ }));
  expect(
    screen.getByText(
      "The source report or its current authority could not be validated",
    ),
  ).toBeVisible();
  expect(screen.getByText(/assigned organization seat/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Ada" })).toHaveAttribute(
    "href",
    "/admin/users/user%2F7",
  );
  expect(
    screen.getByRole("link", { name: "https://winery.test/shop" }),
  ).toHaveAttribute("target", "_blank");
  // A stored value that is not a web URL never becomes a link.
  expect(screen.getByText("javascript:alert(1)").closest("a")).toBeNull();
  expect(screen.getByText("audit-1").tagName).toBe("CODE");
  expect(screen.getByText("workspace-3").tagName).toBe("CODE");
});

it("sorts on the server through links that keep the filters and flip the active column", async () => {
  // 60 runs in all, 8 of them warnings.
  read.mockResolvedValue({ ...counts, total: 60, items: [alert] });
  render(
    await AdminSeoAlertsPage({
      searchParams: Promise.resolve({
        period: "90",
        severity: "warning",
        sort: "pages",
        order: "desc",
        page: "2",
      }),
    }),
  );
  expect(read).toHaveBeenLastCalledWith({
    period: "90",
    page: 2,
    severity: "warning",
    state: "open",
    sort: "pages",
    order: "desc",
  });
  const pages = screen.getByRole("columnheader", { name: "Pages failed" });
  expect(pages).toHaveAttribute("aria-sort", "descending");
  expect(within(pages).getByRole("link")).toHaveAttribute(
    "href",
    "/admin/seo-alerts?period=90&severity=warning&sort=pages&order=asc",
  );
  // A first click on a name column sorts A to Z.
  expect(
    within(screen.getByRole("columnheader", { name: "Customer" })).getByRole(
      "link",
    ),
  ).toHaveAttribute(
    "href",
    "/admin/seo-alerts?period=90&severity=warning&sort=customer&order=asc",
  );
  // The severity filter counts its own rows: 8 warnings fit on page 1, so page 2 is the last.
  expect(screen.queryByRole("link", { name: "Next" })).toBeNull();
  expect(screen.getByRole("link", { name: "Previous" })).toHaveAttribute(
    "href",
    "/admin/seo-alerts?period=90&severity=warning&sort=pages&order=desc",
  );
  const warning = screen.getByRole("link", { name: /Warning/ });
  expect(warning).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: /^All\s*60$/ })).toHaveAttribute(
    "href",
    "/admin/seo-alerts?period=90&sort=pages&order=desc",
  );
});

it("drops a sort or severity the list does not allow before it reads Core", async () => {
  read.mockResolvedValue({ ...counts, connectionTotal: 0 });
  await AdminSeoAlertsPage({
    searchParams: Promise.resolve({
      view: "connections",
      sort: "cost",
      order: "asc",
      severity: "critical",
      state: "handled",
    }),
  });
  // Only the audit runs list switches state; the other tabs count open alerts.
  expect(read).toHaveBeenLastCalledWith({
    period: "30",
    page: 1,
    view: "connections",
    state: "open",
  });
  await AdminSeoAlertsPage({
    searchParams: Promise.resolve({
      sort: "id; drop",
      order: "up",
      state: "all",
    }),
  });
  expect(read).toHaveBeenLastCalledWith({
    period: "30",
    page: 1,
    state: "open",
  });
});

it("shows the hub counts and distinguishes a failed read from zero alerts", async () => {
  const { SeoAlertSummary } = await import("./seo-alert-summary");
  read.mockResolvedValueOnce({
    critical: 2,
    warning: 3,
    reconnect: 1,
    pricingAttention: 1,
  });
  render(await SeoAlertSummary());
  expect(
    screen.getByText("Open or from the last 30 days: 2 critical, 3 warnings"),
  ).toBeInTheDocument();
  expect(screen.getByText("Connections to reconnect: 1")).toBeInTheDocument();
  expect(read).toHaveBeenLastCalledWith({
    period: "30",
    page: 1,
    view: "counts",
    state: "open",
  });
  read.mockRejectedValueOnce(new Error("unavailable"));
  render(await SeoAlertSummary());
  expect(
    screen.getByText(/Alert counts are unavailable\./),
  ).toBeInTheDocument();
  expect(screen.getByText("Audit payments to check: 1")).toBeInTheDocument();
});

it("shows a provider incident with its customer, account and audit count", async () => {
  read.mockResolvedValue({
    ...counts,
    total: 0,
    connectionTotal: 1,
    connections: [
      {
        id: "conn",
        workspaceId: "same-user-second-workspace",
        workspaceName: null,
        workspaceOrganizationSlug: "studio/rental",
        workspaceUserId: null,
        userId: "user/1",
        userName: "Bea",
        userEmail: "bea@example.test",
        provider: "ga4",
        status: "NEEDS_RECONNECT",
        at: new Date("2026-11-01T09:00:00Z"),
        auditCount: 4,
      },
    ],
  });
  render(
    await AdminSeoAlertsPage({
      searchParams: Promise.resolve({ view: "connections" }),
    }),
  );
  // No workspace name: the short workspace ID names the customer.
  expect(screen.getByRole("link", { name: "same-use" })).toHaveAttribute(
    "href",
    "/admin/organizations/studio%2Frental",
  );
  expect(screen.getByText("Google Analytics 4")).toBeInTheDocument();
  expect(screen.getByText("Needs reconnection")).toBeInTheDocument();
  expect(screen.getByText("bea@example.test")).toBeInTheDocument();
  expect(screen.getByRole("cell", { name: "4" })).toBeInTheDocument();
  expect(
    screen.getByRole("link", { name: "Open account" }).getAttribute("href"),
  ).toBe("/admin/users/user%2F1");
  expect(screen.queryByRole("link", { name: "Open source task" })).toBeNull();
});

const billingRun = {
  id: "new-run",
  taskId: "new/run",
  auditId: null,
  projectId: null,
  workspaceId: null,
  workspaceName: "Acme",
  workspaceOrganizationSlug: "acme",
  workspaceUserId: null,
  auditName: "Acme audit",
  siteUrl: null,
  at: new Date("2026-11-19T00:00:00Z"),
  status: "receiptsPending",
  approvedMaxCredits: null,
  attemptedCredits: null,
  dataBudgetUsd: null,
  chargedCredits: null,
  cost: null,
};

it("previews delivered text even without a PDF or settled billing", async () => {
  read.mockResolvedValue({
    ...counts,
    billingTotal: 1,
    billing: [
      {
        ...billingRun,
        status: "unverified",
        reportFormats: ["json", "markdown"],
      },
    ],
  });
  render(
    await AdminSeoAlertsPage({
      searchParams: Promise.resolve({ view: "billing" }),
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: /^Details/ }));
  expect(
    screen.getByRole("link", { name: "View full report" }),
  ).toHaveAttribute(
    "href",
    "/api/admin/seo-alerts/new-run/report/markdown?view=1",
  );
  expect(screen.queryByRole("link", { name: "Download PDF" })).toBeNull();
});

it("shows each metered run's charge and our cost, with the split behind Details", async () => {
  read.mockResolvedValue({
    ...counts,
    billingTotal: 3,
    billing: [
      billingRun,
      {
        ...billingRun,
        id: "canceled-run",
        taskId: "canceled",
        status: "abandoned",
        attemptedCredits: 777,
        dataBudgetUsd: 3,
      },
      {
        ...billingRun,
        id: "done-run",
        reportFormats: ["pdf", "markdown", "json"],
        taskId: "done",
        status: "settled",
        chargedCredits: 900,
        cost: {
          version: 1,
          gatewayMicroUsd: 1500000,
          directModelMicroUsd: 2200000,
          dataForSeoMicroUsd: 2299986,
          otherApiMicroUsd: 14,
        },
        recheck: {
          baselineId: "prior",
          baselineAt: new Date("2026-11-18T10:00:00Z"),
          actions: { passed: 2, partial: 1, stillOpen: 3, unverified: 4 },
          findings: { passed: 5, stillOpen: 6, unverified: 7 },
        },
        recovery: {
          version: 1,
          brightData: { succeeded: 2, failed: 1, skipped: 0 },
          archive: { succeeded: 1, failed: 0, skipped: 1 },
          unresolved: 1,
          limitSkipped: 1,
          failures: [
            { url: "https://example.test/missing", reason: "unresolved" },
            { url: "https://example.test/limit", reason: "limit" },
          ],
        },
      },
    ],
  });
  render(
    await AdminSeoAlertsPage({
      searchParams: Promise.resolve({ view: "billing" }),
    }),
  );
  const rows = screen.getAllByRole("row").filter((row) => !row.hidden);
  const cells = (index: number) =>
    within(rows[index]!)
      .getAllByRole("cell")
      .map((cell) => cell.textContent);
  expect(cells(1).slice(0, 6)).toEqual([
    "Waiting for cost receipts",
    "Acme",
    "Acme audit",
    "—",
    "—",
    "—",
  ]);
  expect(cells(2).slice(3, 6)).toEqual(["0 credits", "—", "—"]);
  expect(cells(3).slice(3, 6)).toEqual(["900 credits", "—", "$6.00"]);
  const [, canceled, done] = screen.getAllByRole("button", {
    name: /^Details/,
  });
  fireEvent.click(canceled!);
  expect(screen.getByText("777 credits")).toBeVisible();
  expect(screen.getByText("$3.00")).toBeVisible();
  expect(screen.getByRole("link", { name: "canceled" })).toHaveAttribute(
    "href",
    "/admin/tasks/canceled",
  );
  expect(screen.queryByRole("link", { name: "View full report" })).toBeNull();
  expect(
    screen.queryByRole("heading", { name: /Compared with the audit/ }),
  ).toBeNull();
  fireEvent.click(done!);
  expect(
    screen.getByRole("heading", {
      name: /Compared with the audit from Nov 18, 2026/,
    }),
  ).toBeVisible();
  expect(
    screen.getByText("2 of 10 passed, 1 partial, 3 still open, 4 unverified"),
  ).toBeVisible();
  expect(
    screen.getByText("5 of 18 passed, 6 still open, 7 unverified"),
  ).toBeVisible();
  expect(screen.getByText(/at no extra charge/)).toBeVisible();
  for (const [name, path] of [
    ["View full report", "pdf?view=1"],
    ["Download PDF", "pdf"],
    ["Markdown", "markdown"],
    ["Raw data (JSON)", "json"],
  ]) {
    expect(screen.getByRole("link", { name })).toHaveAttribute(
      "href",
      "/api/admin/seo-alerts/done-run/report/" + path,
    );
  }
  expect(screen.getByText("$0.000014")).toBeVisible();
  expect(screen.getByText("Page recovery")).toBeVisible();
  expect(screen.getByText("2 recovered, 1 failed, 0 skipped")).toBeVisible();
  expect(
    screen.getByText("Unrecovered URLs (2)").closest("summary"),
  ).toBeInTheDocument();
  expect(screen.getByText(/Recovery limit reached/)).toBeInTheDocument();
});

it("shows a settled run's cost breakdown with unpriced models and the Unattributed gap", async () => {
  read.mockResolvedValue({
    ...counts,
    billingTotal: 1,
    billing: [
      {
        ...billingRun,
        id: "done-run",
        taskId: "done",
        status: "settled",
        chargedCredits: 900,
        cost: {
          version: 1,
          gatewayMicroUsd: 1_500_000,
          directModelMicroUsd: 0,
          dataForSeoMicroUsd: 2_000_000,
          otherApiMicroUsd: 20,
        },
        costDetail: {
          version: 1,
          models: [
            {
              model: "openai/gpt-5",
              provider: "openai",
              calls: 4,
              microUsd: 1_500_000,
            },
            { model: "local", provider: null, calls: 1, microUsd: null },
          ],
          dataForSeo: [
            {
              endpoint: "/v3/serp/google/organic/task_post",
              reads: 7,
              microUsd: 1_250_000,
            },
          ],
          otherApi: [
            { provider: "Bright Data", reads: 2, microUsd: 12 },
            { provider: "Internet Archive", reads: 1, microUsd: null },
          ],
          steps: [
            {
              step: "keywords",
              modelMicroUsd: 1_500_000,
              dataForSeoMicroUsd: 2_000_000,
              otherApiMicroUsd: 20,
            },
          ],
        },
      },
    ],
  });
  render(
    await AdminSeoAlertsPage({
      searchParams: Promise.resolve({ view: "billing" }),
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: /^Details/ }));
  expect(screen.getByText("Cost breakdown")).toBeVisible();
  expect(screen.getAllByText("Unpriced")).toHaveLength(2);
  expect(screen.getByText("Unknown")).toBeInTheDocument();
  const dataForSeoRows = screen
    .getByText("/v3/serp/google/organic/task_post")
    .closest("tbody")!
    .querySelectorAll("tr");
  expect([...dataForSeoRows].map((row) => row.textContent)).toEqual([
    "/v3/serp/google/organic/task_post7$1.25",
    "Unattributed$0.75",
  ]);
  expect(
    screen.getByRole("region", { name: "By API provider" }),
  ).toHaveAttribute("tabindex", "0");
  const providerRows = screen
    .getByRole("table", { name: "By API provider" })
    .querySelectorAll("tbody tr");
  expect([...providerRows].map((row) => row.textContent)).toEqual([
    "Bright Data2$0.000012",
    "Internet Archive1Unpriced",
    "Unattributed$0.000008",
  ]);
  expect(screen.getAllByText("Unattributed")).toHaveLength(2);
});

it("shows one row per done action with its change, and keeps the window across pages", async () => {
  read.mockResolvedValue(counts);
  const window = { from: "2026-05-27", to: "2026-06-09" };
  readImpact.mockResolvedValue({
    hasNext: true,
    pageSize: 10,
    items: [
      {
        auditId: "audit-1",
        projectId: null,
        workspaceId: "workspace-1",
        workspaceOrganizationSlug: null,
        workspaceUserId: "ada",
        workspaceName: "Ada's shop",
        auditName: null,
        siteUrl: null,
        userId: "ada/1",
        userName: "Ada",
        actions: [
          {
            id: "a",
            pageUrl: "https://example.test/a",
            title: "Fix the title",
            impact: {
              anchor: "2026-06-10",
              anchorKind: "completed",
              days: 14,
              state: "measured",
              before: {
                ...window,
                clicks: 40,
                impressions: 1000,
                position: 8.25,
              },
              after: {
                ...window,
                clicks: 60,
                impressions: 1000,
                position: null,
              },
            },
          },
          {
            id: "b",
            pageUrl: "https://example.test/b",
            title: "Fix the links",
            impact: {
              anchor: "2026-06-20",
              anchorKind: "verified",
              days: 14,
              state: "too_early",
              before: null,
              after: null,
            },
          },
        ],
      },
      {
        auditId: null,
        projectId: "project-2",
        workspaceId: "workspace-2",
        workspaceOrganizationSlug: "acme",
        workspaceUserId: null,
        workspaceName: "Acme",
        auditName: null,
        siteUrl: null,
        userId: "bob",
        userName: null,
        actions: [],
      },
    ],
  });
  // Noon UTC is the next day in Auckland. The day of the action stays a Search Console day.
  zone.current = "Pacific/Auckland";
  render(
    await AdminSeoAlertsPage({
      searchParams: Promise.resolve({ view: "impact", days: "14" }),
    }),
  );
  // The other tabs' counts load without a page of their rows.
  expect(read).toHaveBeenLastCalledWith({
    period: "30",
    page: 1,
    view: "counts",
    state: "open",
  });
  expect(readImpact).toHaveBeenLastCalledWith({ days: 14, page: 1 });
  const first = screen.getByText("Fix the title").closest("tr")!;
  expect(
    within(first)
      .getAllByRole("cell")
      .slice(3, 8)
      .map((cell) => cell.textContent),
  ).toEqual(["Measured", "+50%", "0%", "—", "Jun 10, 2026"]);
  expect(
    within(screen.getByText("Fix the links").closest("tr")!)
      .getAllByRole("cell")
      .slice(4, 7)
      .map((cell) => cell.textContent),
  ).toEqual(["—", "—", "—"]);
  fireEvent.click(within(first).getByRole("button", { name: /^Details/ }));
  expect(screen.getByText(/Task completed on Jun 10, 2026/)).toBeVisible();
  expect(screen.getByText("No impressions")).toBeVisible();
  expect(
    screen.getByText("No done action on a page with stored daily data."),
  ).toBeVisible();
  expect(screen.getAllByRole("link", { name: "Ada" })[0]).toHaveAttribute(
    "href",
    "/admin/users/ada%2F1",
  );
  expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
    "href",
    "/admin/seo-alerts?period=30&view=impact&days=14&page=2",
  );
});

it("reads handled alerts only and labels the Handled switch with its count", async () => {
  read.mockResolvedValue({ ...counts, total: 0, handled: 4 });
  render(
    await AdminSeoAlertsPage({
      searchParams: Promise.resolve({ state: "handled", sort: "at" }),
    }),
  );
  expect(read).toHaveBeenLastCalledWith({
    period: "30",
    page: 1,
    state: "handled",
    sort: "at",
  });
  const states = screen.getByRole("navigation", { name: "Alert state" });
  const handled = within(states).getByRole("link", { name: /^Handled\s*4$/ });
  expect(handled).toHaveAttribute("aria-current", "page");
  // Open is the default, so its link carries no state; it keeps the sort.
  expect(within(states).getByRole("link", { name: "Open" })).toHaveAttribute(
    "href",
    "/admin/seo-alerts?period=30&sort=at",
  );
  // Sort and severity links keep the state; a tab change drops it.
  expect(screen.getByRole("link", { name: /Critical/ })).toHaveAttribute(
    "href",
    "/admin/seo-alerts?period=30&severity=critical&state=handled&sort=at",
  );
  expect(screen.getByRole("link", { name: /Connections/ })).toHaveAttribute(
    "href",
    "/admin/seo-alerts?period=30&view=connections",
  );
  expect(
    screen.getByText("No handled alerts in this period."),
  ).toBeInTheDocument();
});

const grouped = {
  ...alert,
  id: "audit-9",
  auditId: "audit-9",
  runId: "11111111-1111-4111-8111-111111111111",
  severity: "critical",
  reasons: ["workerFailed", "pageFailureRate"],
  handled: null,
  runs: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      taskId: "task-new",
      at: new Date("2026-10-03T00:00:00Z"),
      severity: "critical",
      reasons: ["workerFailed"],
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      taskId: null,
      at: new Date("2026-10-02T00:00:00Z"),
      severity: "warning",
      reasons: ["pageFailureRate"],
    },
    {
      id: "33333333-3333-4333-8333-333333333333",
      taskId: "task-old",
      at: new Date("2026-10-01T00:00:00Z"),
      severity: "warning",
      reasons: ["pageFailureRate"],
    },
  ],
};

it("shows a grouped alert's run count and lists its runs in Details", async () => {
  read.mockResolvedValue({ ...counts, total: 1, items: [grouped] });
  render(await AdminSeoAlertsPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByText("3 runs")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /^Details/ }));
  const runs = screen.getByRole("heading", { name: "Runs of this audit" })
    .parentElement as HTMLElement;
  const items = within(runs).getAllByRole("listitem");
  expect(items).toHaveLength(3);
  expect(within(items[0]).getByText("Critical")).toBeVisible();
  expect(
    within(items[0]).getByRole("link", { name: "task-new" }),
  ).toHaveAttribute("href", "/admin/tasks/task-new");
  // A run without a Task has no Task link.
  expect(within(items[1]).queryByRole("link")).toBeNull();
});

it("copies a ticket summary with the IDs, each problem and its fix", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  read.mockResolvedValue({ ...counts, total: 1, items: [grouped] });
  render(await AdminSeoAlertsPage({ searchParams: Promise.resolve({}) }));
  fireEvent.click(screen.getByRole("button", { name: /^Details/ }));
  fireEvent.click(screen.getByRole("button", { name: "Copy issue summary" }));
  expect(await screen.findByRole("button", { name: "Copied" })).toBeVisible();
  const text: string = writeText.mock.calls[0][0];
  expect(text).toContain("Alert ID: audit-9");
  // The alert's own run ID line, not only the run list entry.
  expect(text).toContain("\nRun ID: 11111111-1111-4111-8111-111111111111\n");
  expect(text).toContain("Task ID: task/one");
  expect(text).toContain("- 1 of 3 attempted pages failed.");
  expect(text).toContain(
    `How to fix: ${messages.App.Admin.SeoAlerts.fix.pageFailureRate}`,
  );
  expect(text).toContain("Run ID: 33333333-3333-4333-8333-333333333333");
  expect(text).toContain(
    "Run ID: 11111111-1111-4111-8111-111111111111 · Task ID: task-new",
  );
  expect(text).not.toContain("Run ID: audit-9");
  expect(text).toContain("Task ID: task-old");

  writeText.mockRejectedValueOnce(new Error("denied"));
  fireEvent.click(screen.getByRole("button", { name: "Copied" }));
  expect(
    await screen.findByText(
      "Could not copy. Allow clipboard access or copy the details below.",
    ),
  ).toBeVisible();
});

it("marks an alert handled with the row's run and reasons, and shows Core's error", async () => {
  markHandled.mockResolvedValue({
    ok: false,
    error: { code: "FORBIDDEN", message: "Admin access required" },
  });
  read.mockResolvedValue({ ...counts, total: 1, items: [grouped] });
  render(await AdminSeoAlertsPage({ searchParams: Promise.resolve({}) }));
  fireEvent.click(screen.getByRole("button", { name: /^Details/ }));
  fireEvent.change(screen.getByLabelText("Note (optional)"), {
    target: { value: "Restarted the worker" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Mark handled" }));
  expect(await screen.findByText("Admin access required")).toBeVisible();
  expect(markHandled).toHaveBeenCalledWith({
    id: "audit-9",
    runId: "11111111-1111-4111-8111-111111111111",
    reasons: ["workerFailed", "pageFailureRate"],
    note: "Restarted the worker",
    seenAt: null,
  });
});

it("shows who handled an alert and reopens it", async () => {
  reopen.mockResolvedValue({ ok: true, value: undefined });
  read.mockResolvedValue({
    ...counts,
    total: 1,
    items: [
      {
        ...grouped,
        handled: {
          at: new Date("2026-10-04T08:00:00Z"),
          byName: "Ada",
          note: "Restarted the worker",
        },
      },
    ],
  });
  render(
    await AdminSeoAlertsPage({
      searchParams: Promise.resolve({ state: "handled" }),
    }),
  );
  // The row says who handled the alert without opening Details.
  expect(screen.getByText(/^Handled by Ada · .+ ago$/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /^Details/ }));
  expect(screen.getByText(/^Handled by Ada on Oct 4, 2026/)).toBeVisible();
  expect(screen.getByText("Restarted the worker")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Mark handled" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Reopen" }));
  await waitFor(() =>
    expect(reopen).toHaveBeenCalledWith({
      id: "audit-9",
      seenAt: new Date("2026-10-04T08:00:00Z"),
    }),
  );
});

it("reads reopened alerts and shows the handling that a newer run undid", async () => {
  read.mockResolvedValue({
    ...counts,
    total: 1,
    reopened: 2,
    items: [
      {
        ...grouped,
        reopened: {
          at: new Date("2026-10-04T08:00:00Z"),
          byName: "Ada",
          note: "Restarted the worker",
          cause: "newRun",
        },
      },
    ],
  });
  render(
    await AdminSeoAlertsPage({
      searchParams: Promise.resolve({ state: "reopened" }),
    }),
  );
  expect(read).toHaveBeenLastCalledWith({
    period: "30",
    page: 1,
    state: "reopened",
  });
  const states = screen.getByRole("navigation", { name: "Alert state" });
  expect(
    within(states).getByRole("link", { name: /^Reopened\s*2$/ }),
  ).toHaveAttribute("aria-current", "page");
  expect(within(screen.getByRole("table")).getByText("Reopened")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /^Details/ }));
  expect(
    screen.getByText(/^Handled by Ada on Oct 4, 2026.*, then reopened$/),
  ).toBeVisible();
  expect(
    screen.getByText(
      "Reason: a newer run raised an alert, or the handled run no longer exists.",
    ),
  ).toBeVisible();
  // The new note starts from the earlier one.
  expect(screen.getByLabelText("Note (optional)")).toHaveValue(
    "Restarted the worker",
  );
  // A reopened alert is open again, so staff can mark it handled over the handling they saw.
  markHandled.mockResolvedValue({ ok: true, value: undefined });
  fireEvent.click(screen.getByRole("button", { name: "Mark handled" }));
  await waitFor(() =>
    expect(markHandled).toHaveBeenLastCalledWith(
      expect.objectContaining({ seenAt: new Date("2026-10-04T08:00:00Z") }),
    ),
  );
  // Staff can drop the earlier handling; Core deletes only the one they saw.
  reopen.mockResolvedValue({ ok: true, value: undefined });
  // The form disables its buttons while the save is pending; a click before then does nothing.
  const clear = screen.getByRole("button", { name: "Clear earlier handling" });
  await waitFor(() => expect(clear).toBeEnabled());
  fireEvent.click(clear);
  await waitFor(() =>
    expect(reopen).toHaveBeenLastCalledWith({
      id: "audit-9",
      seenAt: new Date("2026-10-04T08:00:00Z"),
    }),
  );
});
