import type {
  ProjectSeoMonitor,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import messages from "../../../../../messages/en.json";
import { SeoAutomation } from "./seo-monitors";
import { SEO_TEST_PAGE, seoTestWorkspace } from "./seo-test-fixture";
import { useSeoWorkspace } from "./use-seo-workspace";

const { mutate } = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock("next/navigation", async () => ({
  ...(await vi.importActual<typeof import("next/navigation")>(
    "next/navigation",
  )),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/lib/actions/seo/action", () => ({ mutateSeo: mutate }));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: {
      session: { activeOrganizationId: "org" },
      user: { id: "owner" },
    },
  }),
}));

const MONITOR_ID = "6b0b1f8e-1f61-4a49-9b8e-2f0f3a7c1d01";
const t = messages.App.Seo.monitor;

function monitor(patch: Partial<ProjectSeoMonitor> = {}): ProjectSeoMonitor {
  return {
    id: MONITOR_ID,
    name: "SEO weekly page_check",
    state: "ACTIVE",
    revision: 3,
    createdAt: new Date("2026-11-01T08:00:00Z"),
    nextRunAt: new Date("2026-11-16T08:00:00Z"),
    rule: {
      expr: "0 9 * * MON",
      timezone: "Europe/Berlin",
      endsMode: "AFTER",
      targetRunCount: 4,
    },
    releasedCount: 2,
    pageIds: [SEO_TEST_PAGE],
    scopeVersion: 2,
    countryCode: "US",
    languageCode: "en",
    devices: ["mobile", "desktop"],
    kind: "page_check",
    maxProviderCalls: 0,
    isOwner: true,
    lastRun: {
      at: new Date("2026-11-09T08:00:00Z"),
      status: "completed",
      taskId: null,
    },
    change: null,
    ...patch,
  };
}

function Panel({ workspace }: { workspace: ProjectSeoWorkspace }) {
  return <SeoAutomation model={useSeoWorkspace(workspace)} />;
}
function mountCard(
  workspace: ProjectSeoWorkspace,
  read: typeof fetch = async () => Response.json(workspace),
) {
  vi.stubGlobal("fetch", vi.fn(read));
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: Infinity,
        gcTime: Number.POSITIVE_INFINITY,
      },
      mutations: { gcTime: Number.POSITIVE_INFINITY },
    },
  });
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <NuqsTestingAdapter>
          <Panel workspace={workspace} />
        </NuqsTestingAdapter>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}
function renderCard(workspace: ProjectSeoWorkspace) {
  mountCard(workspace);
  return screen.getByTestId("seo-automation");
}
function withMonitors(...monitors: ProjectSeoMonitor[]) {
  const workspace = seoTestWorkspace();
  workspace.monitors = monitors;
  return workspace;
}

beforeEach(() => {
  vi.clearAllMocks();
  mutate.mockResolvedValue({ ok: true, value: null });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SEO monitor card", () => {
  it("shows no card before the first monitor, where a schedule can be made: the run's arrow makes it", () => {
    const workspace = withMonitors();
    expect(workspace.availableActions.canCreateMonitor).toBe(true);
    mountCard(workspace);
    expect(screen.queryByTestId("seo-automation")).toBeNull();
    expect(screen.queryByRole("heading", { name: t.title })).toBeNull();
  });

  it("shows the plan in words, the last run, the runs left, and keeps the create button", () => {
    const card = renderCard(withMonitors(monitor()));
    expect(
      within(card).getByRole("heading", { name: "Page check" }),
    ).toBeVisible();
    expect(
      within(card).getByText("every Monday at 9:00 AM (Europe/Berlin)"),
    ).toBeVisible();
    expect(within(card).getByText(/Completed,/)).toBeVisible();
    // The term names the unit once: "Runs left", then the count alone.
    const left = within(card).getByText("Runs left");
    expect(left.nextElementSibling).toHaveTextContent("2");
    expect(within(card).getByText(t.change.none)).toBeVisible();
    expect(
      within(card).getByRole("button", { name: t.createAnother }),
    ).toBeEnabled();
  });

  it("reads every N days up to a date, and counts no runs left where the end is a date", () => {
    const card = renderCard(
      withMonitors(
        monitor({
          rule: {
            expr: "0 9 * * *",
            timezone: "Europe/Berlin",
            intervalDays: 3,
            anchorAt: new Date("2026-12-01T08:00:00Z"),
            endsMode: "ON",
            endsOn: new Date("2027-01-01T22:59:59.999Z"),
            targetRunCount: null,
          },
        }),
      ),
    );
    expect(
      within(card).getByText("every 3 days at 9:00 AM (Europe/Berlin)"),
    ).toBeVisible();
    expect(within(card).queryByText(t.left)).toBeNull();
    expect(
      within(card).getByText(t.endsOn).nextElementSibling,
    ).toHaveTextContent("Jan 1, 2027");
  });

  it("shows a new schedule without an end as its plan, next run and cost only", () => {
    const card = renderCard(
      withMonitors(
        monitor({
          kind: "audit_lite",
          minimumCredits: 150,
          lastRun: null,
          rule: {
            expr: "0 9 * * MON",
            timezone: "UTC",
            endsMode: "NEVER",
            targetRunCount: null,
          },
        }),
      ),
    );
    expect(
      within(card).getByRole("heading", { name: "Light audit" }),
    ).toBeVisible();
    expect(
      within(card)
        .getAllByRole("term")
        .map((term) => term.textContent),
    ).toEqual([t.next, t.price]);
    expect(within(card).getByText("Approximately 150 credits")).toBeVisible();
    expect(within(card).queryByText(t.change.none)).toBeNull();
  });

  it("names what got worse and what got better, with the items one press away", async () => {
    const user = userEvent.setup();
    const card = renderCard(
      withMonitors(
        monitor({
          change: {
            from: new Date("2026-11-02T08:00:00Z"),
            to: new Date("2026-11-09T08:00:00Z"),
            comparable: true,
            newFailureCount: 1,
            fixedCount: 1,
            newFailures: [
              {
                rowId: "title",
                title: "Title too long",
                pageUrl: "https://example.com/pricing",
                device: "desktop",
              },
            ],
            fixed: [
              {
                rowId: "h1",
                title: "Missing H1",
                pageUrl: "https://example.com/",
                device: "mobile",
              },
            ],
            moves: [
              {
                keyword: "agent payments",
                pageUrl: "https://example.com/",
                device: "mobile",
                from: 2,
                to: 9,
              },
            ],
            moveCount: 1,
            dropCount: 1,
            lostCitations: [],
            lostCitationCount: 0,
          },
        }),
      ),
    );
    const summary = within(card).getByRole("button", {
      name: "Since the last run: 1 new failure, 1 fixed, and 1 ranking drop",
    });
    // Each part carries its own tone: only the bad news is red.
    const parts = within(summary);
    expect(summary).not.toHaveClass("text-status-destructive");
    expect(parts.getByText("1 new failure")).toHaveClass(
      "text-status-destructive",
    );
    expect(parts.getByText("1 fixed")).toHaveClass("text-status-success");
    expect(parts.getByText("1 ranking drop")).toHaveClass(
      "text-status-destructive",
    );
    expect(within(card).queryByText("Title too long")).toBeNull();
    await user.click(summary);
    expect(within(card).getByText("Title too long")).toBeVisible();
    expect(within(card).getByText("Missing H1")).toBeVisible();
    expect(
      within(card).getByText("agent payments: position 2 → 9"),
    ).toBeVisible();
  });

  // Cast: the older response this stands for has no citation fields.
  const lostChange = (
    patch: Partial<NonNullable<ProjectSeoMonitor["change"]>>,
  ) =>
    ({
      from: new Date("2026-11-02T08:00:00Z"),
      to: new Date("2026-11-09T08:00:00Z"),
      comparable: true,
      newFailureCount: 0,
      fixedCount: 0,
      newFailures: [],
      fixed: [],
      moves: [
        {
          keyword: "agent payments",
          pageUrl: "https://example.com/",
          device: "mobile" as const,
          from: 2,
          to: 9,
        },
      ],
      moveCount: 1,
      dropCount: 1,
      ...patch,
    }) as ProjectSeoMonitor["change"];

  it("shows the change of a Core build from before the lost citations", async () => {
    const user = userEvent.setup();
    const card = renderCard(
      withMonitors(
        // The older response has neither citation field.
        monitor({ change: lostChange({}) }),
      ),
    );
    await user.click(
      within(card).getByRole("button", {
        name: "Since the last run: 1 ranking drop",
      }),
    );
    expect(
      within(card).getByText("agent payments: position 2 → 9"),
    ).toBeVisible();
    expect(within(card).queryByText(t.change.lostCitationsTitle)).toBeNull();
  });

  it("names the device of each lost citation and says when the list is cut", async () => {
    const user = userEvent.setup();
    const card = renderCard(
      withMonitors(
        monitor({
          change: lostChange({
            lostCitations: [
              { keyword: "x402", device: "mobile", shown: true },
              { keyword: "x402", device: "desktop", shown: false },
            ],
            lostCitationCount: 12,
          }),
        }),
      ),
    );
    await user.click(
      within(card).getByRole("button", {
        name: /12 lost AI Overview citations/,
      }),
    );
    const rows = within(card)
      .getAllByRole("listitem")
      .map((row) => row.textContent);
    expect(rows).toContain(
      "x402: the AI Overview no longer cites your page Mobile",
    );
    expect(rows).toContain(
      "x402: the AI Overview that cited your page no longer shows Desktop",
    );
    expect(within(card).getByText("Showing 2 of 12")).toBeVisible();
  });

  it("pauses an active monitor and resumes a paused one", async () => {
    const user = userEvent.setup();
    let card = renderCard(withMonitors(monitor()));
    await user.click(within(card).getByRole("button", { name: t.more }));
    await user.click(screen.getByRole("menuitem", { name: t.pause }));
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
    expect(mutate.mock.calls[0][0].command).toEqual({
      kind: "monitor_state",
      monitorId: MONITOR_ID,
      action: "pause",
    });
    document.body.innerHTML = "";
    card = renderCard(withMonitors(monitor({ state: "PAUSED" })));
    expect(within(card).getByText(t.pausedNext)).toBeVisible();
    await user.click(within(card).getByRole("button", { name: t.resume }));
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(2));
    expect(mutate.mock.calls[1][0].command.action).toBe("resume");
  });

  it("lets another member pause, but only the owner run now or edit", async () => {
    const user = userEvent.setup();
    const card = renderCard(withMonitors(monitor({ isOwner: false })));
    expect(
      within(card).queryByRole("button", { name: t.runNow }),
    ).not.toBeInTheDocument();
    expect(
      within(card).queryByRole("button", { name: t.edit }),
    ).not.toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: t.more }));
    await user.click(screen.getByRole("menuitem", { name: t.pause }));
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
  });

  it("shows no cost when the saved schedule has no minimum", () => {
    const card = renderCard(withMonitors(monitor({ kind: "audit_full" })));
    expect(within(card).queryByText(t.price)).toBeNull();
  });

  it("cancels or confirms one limited manual audit using the refused revision", async () => {
    const user = userEvent.setup();
    const refusal = {
      ok: false,
      error: { kind: "seo_gsc_unavailable", status: 409 },
    };
    mutate.mockResolvedValueOnce(refusal).mockResolvedValueOnce(refusal);
    const card = renderCard(
      withMonitors(monitor({ kind: "audit_full", minimumCredits: 750 })),
    );
    const run = within(card).getByRole("button", {
      name: t.runNow,
    });
    expect(within(card).getByText("Approximately 750 credits")).toBeVisible();
    await user.click(run);
    const warning = await screen.findByRole("dialog", {
      name: "Search Console coverage",
    });
    expect(within(warning).getByRole("alert")).toHaveTextContent(
      "could not verify",
    );
    await user.click(within(warning).getByRole("button", { name: "Cancel" }));
    expect(mutate).toHaveBeenCalledTimes(1);
    await user.click(run);
    await user.dblClick(
      await screen.findByRole("button", { name: "Start limited audit" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mutate).toHaveBeenCalledTimes(3);
    expect(mutate.mock.calls[2][0].command).toEqual({
      kind: "monitor_run_now",
      monitorId: MONITOR_ID,
      expectedRevision: 3,
      allowLimitedAudit: true,
    });
  });

  it("repairs the property for the manual Run's saved pages while a different page is in view", async () => {
    const user = userEvent.setup();
    const frozenId = "1aae1a34-1809-46b5-b54d-cade84bf5faf";
    const frozenProperty = "sc-domain:frozen.example";
    const workspace = withMonitors(
      monitor({ kind: "audit_full", pageIds: [frozenId] }),
    );
    workspace.pages.push({
      ...workspace.pages[0],
      id: frozenId,
      url: "https://frozen.example/",
    });
    mutate.mockResolvedValueOnce({
      ok: false,
      error: { kind: "seo_gsc_property", status: 409 },
    });
    let failCheck!: () => void;
    mutate.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        failCheck = resolve;
      });
      return { ok: false, error: { kind: "seo_gsc_unavailable", status: 409 } };
    });
    mutate.mockRejectedValueOnce(new Error("Run acknowledgement lost"));
    mountCard(workspace, async (input) => {
      const path = String(input);
      if (path.includes("/connections/"))
        return Response.json({
          name: "Search Console",
          status: path.endsWith("/ga4") ? "not_connected" : "connected",
        });
      if (path.includes("/statistics/properties"))
        return Response.json({
          status: "available",
          properties: [
            { id: frozenProperty, name: "Scheduled site" },
            { id: "sc-domain:example.com", name: "Site currently in view" },
          ],
        });
      return Response.json(workspace);
    });
    await user.click(screen.getByRole("button", { name: t.runNow }));
    await user.click(
      await screen.findByRole("button", { name: "Analytics connections" }),
    );
    const settings = await screen.findByRole("dialog", {
      name: "Analytics connections",
    });
    await user.click(
      await within(settings).findByRole("combobox", { name: "Property" }),
    );
    expect(
      screen.queryByRole("option", { name: "Site currently in view" }),
    ).toBeNull();
    await user.click(
      await screen.findByRole("option", { name: "Scheduled site" }),
    );
    await user.keyboard("{Escape}");
    expect(mutate).toHaveBeenCalledTimes(1);
    await user.click(
      await screen.findByRole("button", { name: "Retry and start audit" }),
    );
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(2));
    failCheck();
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("could not verify"),
    );
    await user.click(
      screen.getByRole("button", { name: "Retry and start audit" }),
    );
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(3));
    expect(mutate.mock.calls[2][0].command).toEqual(
      mutate.mock.calls[1][0].command,
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(screen.getByRole("button", { name: t.runNow }));
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(4));
    expect(mutate.mock.calls[3][0]).toEqual(mutate.mock.calls[2][0]);
    expect(mutate.mock.calls[1][0].command).toEqual({
      kind: "monitor_run_now",
      monitorId: MONITOR_ID,
      expectedRevision: 3,
      searchConsolePropertyId: frozenProperty,
    });
  });

  it("runs now against the revision it shows", async () => {
    const user = userEvent.setup();
    const card = renderCard(withMonitors(monitor()));
    await user.click(within(card).getByRole("button", { name: t.runNow }));
    await waitFor(() => expect(mutate).toHaveBeenCalled());
    expect(mutate.mock.calls[0][0].command).toEqual({
      kind: "monitor_run_now",
      monitorId: MONITOR_ID,
      expectedRevision: 3,
    });
  });

  it("ends a monitor only after the reader confirms", async () => {
    const user = userEvent.setup();
    const workspace = withMonitors(monitor());
    const card = renderCard(workspace);
    await user.click(within(card).getByRole("button", { name: t.more }));
    await user.click(screen.getByRole("menuitem", { name: t.end }));
    expect(mutate).not.toHaveBeenCalled();
    const confirm = await screen.findByRole("alertdialog");
    expect(within(confirm).getByText(workspace.pages[0].url)).toBeVisible();
    await user.click(
      within(confirm).getByRole("button", { name: t.endConfirm }),
    );
    await waitFor(() => expect(mutate).toHaveBeenCalled());
    expect(mutate.mock.calls[0][0].command.action).toBe("end");
    await waitFor(() =>
      expect(within(card).getByRole("button", { name: t.more })).toHaveFocus(),
    );
  });

  it("edits only the rule, and refuses a count at or below the runs already made", async () => {
    const user = userEvent.setup();
    const card = renderCard(withMonitors(monitor()));
    await user.click(within(card).getByRole("button", { name: t.edit }));
    const count = within(card).getByLabelText("Ends", { selector: "input" });
    fireEvent.change(count, { target: { value: "2" } });
    expect(
      within(card).getByText(
        "This check already ran 2 times. Choose a higher count, or let it run until someone stops it.",
      ),
    ).toBeVisible();
    const save = within(card).getByRole("button", { name: t.saveRule });
    expect(save).toBeDisabled();
    fireEvent.change(count, { target: { value: "6" } });
    await user.click(within(card).getByRole("radio", { name: "Daily" }));
    await user.click(save);
    await waitFor(() => expect(mutate).toHaveBeenCalled());
    expect(mutate.mock.calls[0][0].command).toEqual({
      kind: "monitor_update",
      monitorId: MONITOR_ID,
      expectedRevision: 3,
      rule: {
        expr: "0 9 * * *",
        timezone: "Europe/Berlin",
        intervalDays: null,
        anchorAt: null,
        endsMode: "AFTER",
        endsOn: null,
        targetRunCount: 6,
      },
    });
  });

  it("warns when the page group changed after the monitor froze its pages", () => {
    const workspace = withMonitors(monitor());
    workspace.scope.pageIds = [
      SEO_TEST_PAGE,
      "9b1d3c55-7b70-4ad1-9a43-7b7f0f6c2a10",
    ];
    const card = renderCard(workspace);
    expect(
      within(card).getByText(/The selected page group changed/),
    ).toBeVisible();
  });

  it("shows an ended monitor without commands, and a read-only reader no commands at all", () => {
    let card = renderCard(withMonitors(monitor({ state: "ENDED" })));
    expect(within(card).getByRole("link", { name: t.manage })).toBeVisible();
    expect(within(card).queryByRole("button", { name: t.runNow })).toBeNull();
    expect(within(card).queryByRole("button", { name: t.edit })).toBeNull();
    document.body.innerHTML = "";
    const workspace = withMonitors(monitor());
    workspace.availableActions.canEdit = false;
    card = renderCard(workspace);
    expect(within(card).getByText(t.blocked.readOnly)).toBeVisible();
    expect(within(card).queryByRole("button", { name: t.more })).toBeNull();
    expect(
      within(card).getByRole("button", { name: t.createAnother }),
    ).toBeDisabled();
  });
});
