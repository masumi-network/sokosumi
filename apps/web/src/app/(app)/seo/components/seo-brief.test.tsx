import type { SeoAuditBrief } from "@sokosumi/core-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, expect, it, vi } from "vitest";
import messages from "../../../../../messages/en.json";
import { SeoActions } from "./seo-actions";
import { SeoAnalysisDialog } from "./seo-analysis-dialog";
import { SeoBriefDialog } from "./seo-brief-dialog";
import { selectedBriefPages } from "./seo-brief-model";
import { SeoBriefControl, SeoBriefDetails } from "./seo-brief-summary";
import { SeoSiteHealthTab } from "./seo-site-health-tab";
import { seoTestWorkspace } from "./seo-test-fixture";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

// The export menu of the Actions list opens a saved Table with the router.
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

afterEach(cleanup);
const data = seoTestWorkspace();
const page = data.pages[0];
const fixture: SeoAuditBrief = {
  revision: 3,
  updatedAt: null,
  objective: "sales",
  outcome: "More demo requests",
  audience: "Technical buyers",
  constraints: "Do not change checkout",
  pages: [
    {
      pageId: page.id,
      role: "guide",
      action: "read",
      job: "Private page requirements",
      indexIntent: "exclude",
    },
  ],
  followUps: [],
  priorities: [],
};
const followUp = {
  pageId: page.id,
  changedAt: new Date("2026-03-08T12:00:00Z"),
  lastCrawlAt: null,
  status: "unknown",
  indexReview: "unknown",
} as const;
const privateCounts = {
  event: "purchase" as const,
  latest: { from: "2026-03-09", to: "2026-03-15", count: 19 },
  comparison: {
    before: { from: "2026-03-01", to: "2026-03-07", count: 0 },
    after: { from: "2026-03-09", to: "2026-03-15", count: 19 },
  },
};
const model = (
  brief: SeoAuditBrief,
  save = vi.fn().mockResolvedValue("saved"),
) =>
  ({
    data,
    owner: { kind: "project", id: data.projectId },
    filters: { pageId: page.id },
    setDialog: vi.fn(),
    brief: { data: brief, save, reload: vi.fn() },
  }) as unknown as SeoWorkspaceModel;
// No viewer is signed in, so no test reads the page.
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({ data: null }),
}));
const client = new QueryClient();
// The page has read this connection before a form opens.
client.setQueryData(["seo-connection", undefined, undefined, "ga4"], {
  provider: "ga4",
  name: "Google Analytics",
  status: "not_connected",
  source: "none",
});
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={client}>
    <NextIntlClientProvider messages={messages} timeZone="UTC" locale="en">
      {children}
    </NextIntlClientProvider>
  </QueryClientProvider>
);

it("includes only reviewed page IDs and rejects stale revisions and pages outside the scope", () => {
  const saved = model(fixture);
  const { container, rerender } = render(
    <form>
      <SeoBriefDetails model={saved} />
    </form>,
    { wrapper },
  );
  const form = container.querySelector("form")!;
  expect(screen.queryByText(fixture.audience!)).toBeNull();
  expect(screen.queryByText(fixture.constraints!)).toBeNull();
  expect(
    screen.getByText(
      /Only the URL, role and goals go to the SEO agent and task viewers/,
    ),
  ).toBeVisible();
  expect(screen.getByText("Guide · Read")).toBeVisible();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.getByText(page.url.replace("https://", ""))).toBeVisible();
  const original = new FormData(form);
  expect(selectedBriefPages(new FormData(form), fixture, [page.id])).toEqual({
    revision: 3,
    pageIds: [page.id],
  });
  expect(() => selectedBriefPages(new FormData(form), fixture, [])).toThrow();
  const changed = { ...fixture, revision: 4 };
  rerender(
    <form>
      <SeoBriefDetails model={model(changed)} />
    </form>,
  );
  expect(() => selectedBriefPages(original, changed, [page.id])).toThrow();
  expect(selectedBriefPages(new FormData(form), changed, [page.id])).toEqual({
    revision: 4,
    pageIds: [page.id],
  });
});

it("keeps other pages, the private visibility decision and the original revision when the reader edits the site goal", async () => {
  const user = userEvent.setup();
  const save = vi.fn().mockResolvedValue("saved");
  const other = {
    ...fixture.pages[0],
    pageId: "b8eaba6a-50dd-4ef7-a822-a777088d49ae",
    job: "Keep the support answer",
  };
  const initial = { ...fixture, pages: [...fixture.pages, other] };
  render(<SeoBriefDialog model={model(initial, save)} />, { wrapper });
  const dialog = within(screen.getByRole("dialog"));
  await user.clear(dialog.getByLabelText("What result matters to you?"));
  await user.type(
    dialog.getByLabelText("What result matters to you?"),
    "Qualified demos",
  );
  await user.type(
    dialog.getByLabelText("What should visitors accomplish here?"),
    " first",
  );
  await user.click(dialog.getByRole("button", { name: "Save brief" }));
  expect(save).toHaveBeenCalledWith({
    expectedRevision: 3,
    audience: initial.audience,
    objective: "sales",
    outcome: "Qualified demos",
    constraints: initial.constraints,
    pages: [
      { ...initial.pages[0], job: initial.pages[0].job + " first" },
      other,
    ],
  });
});

it("keeps an unsaved draft open after a revision conflict", async () => {
  const user = userEvent.setup();
  const m = model(fixture, vi.fn().mockResolvedValue("conflict"));
  render(<SeoBriefDialog model={m} />, { wrapper });
  await user.type(
    screen.getByLabelText("What result matters to you?"),
    " in Oslo",
  );
  await user.click(screen.getByRole("button", { name: "Save brief" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "changed while you were editing",
  );
  expect(screen.getByLabelText("What result matters to you?")).toHaveValue(
    "More demo requests in Oslo",
  );
  expect(m.setDialog).not.toHaveBeenCalled();
});

it("sends only the selected goal reference when the reader starts a full audit", async () => {
  const user = userEvent.setup();
  const execute = vi.fn().mockResolvedValue(true);
  const confirmed = {
    ...model({
      ...fixture,
      followUps: [{ ...followUp, outcomes: [privateCounts] }],
    }),
    execute,
    analysisKind: "audit_full" as const,
    operationKey: () => "1cbd4274-d331-4ad1-a45c-d4dc20b34f05",
  };
  render(<SeoAnalysisDialog model={confirmed} />, { wrapper });
  expect(
    screen.queryByText("Purchases and signups from organic search"),
  ).toBeNull();
  expect(screen.getByText("Guide · Read")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Run full audit" }));
  expect(execute).toHaveBeenCalledOnce();
  const command = execute.mock.calls[0][0];
  expect(command.kind).toBe("request_analysis");
  expect(command.body.sharedBrief).toEqual({
    revision: fixture.revision,
    pageIds: [page.id],
  });
  const sent = JSON.stringify(command);
  for (const privateValue of [
    fixture.outcome,
    fixture.audience,
    fixture.constraints,
    fixture.pages[0].job,
    fixture.pages[0].indexIntent,
    "purchase",
    privateCounts.latest.from,
  ]) {
    expect(sent).not.toContain(privateValue);
  }
});

it("shows why rankings cannot save a draft and includes the changed goal in full audits", async () => {
  const user = userEvent.setup();
  const execute = vi.fn().mockResolvedValue(true);
  const review = (analysisKind: "audit_full" | "rankings") => ({
    ...model(fixture),
    analysisKind,
    reviewGoal: {
      scopeKey: "audit-scope",
      pageId: page.id,
      revision: fixture.revision,
      action: "buy" as const,
      changed: true,
    },
    execute,
    operationKey: () => "7aef7be8-3fcb-488f-84d8-35283331c737",
  });
  const rankings = render(<SeoAnalysisDialog model={review("rankings")} />, {
    wrapper,
  });
  const hint = messages.App.Seo.setup.goal.unsupportedCheck;
  expect(screen.getByText(hint)).toBeVisible();
  expect(screen.queryByRole("checkbox", { name: /Guide · Buy/ })).toBeNull();
  rankings.unmount();
  render(<SeoAnalysisDialog model={review("audit_full")} />, { wrapper });
  expect(screen.queryByText(hint)).toBeNull();
  expect(screen.getByText("Guide · Buy")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Run full audit" }));
  expect(execute).toHaveBeenCalledOnce();
  const body = execute.mock.calls[0][0].body;
  expect(body.setupGoal).toEqual({
    pageId: page.id,
    expectedRevision: fixture.revision,
    action: "buy",
  });
  expect(body.sharedBrief).toEqual({
    revision: fixture.revision,
    pageIds: [page.id],
  });
});

it("ranks the brief's pages on the Pages sub tab of Advanced, and shows the advice for the page of an action in its detail", async () => {
  const user = userEvent.setup();
  const price = {
    ...page,
    url: "https://example.com/pricing",
    label: "Pricing",
  };
  const support = {
    ...page,
    id: "b8eaba6a-50dd-4ef7-a822-a777088d49ae",
    url: "https://example.com/help",
    label: "Help",
  };
  const action = {
    id: "change",
    observationId: "962a86bb-5702-4d64-a6c4-15be5bf8ed80",
    pageUrl: support.url,
    findingIds: [],
    title: "Update the help page",
    why: "An obsolete answer is still visible.",
    effort: "low",
    expectedEffect: "A current answer",
    edit: null,
    taskId: null,
    status: "recommended",
    kind: "fix",
    evidence: [],
  } as const;
  const workspace = {
    ...data,
    pages: [price, support],
    scope: { ...data.scope, pageIds: [price.id, support.id] },
    actions: [{ ...action, findingIds: [], evidence: [] }],
  };
  const sales = {
    pageId: price.id,
    nextStep: "Review the demo request form.",
    why: ["The pricing page supports the sales goal."],
  };
  const help = {
    pageId: support.id,
    nextStep: "Check that the answer resolves the support question.",
    why: ["The help page supports the customer support goal."],
  };
  function withGoal(
    objective: "sales" | "support",
    priorities: typeof fixture.priorities,
  ) {
    return {
      ...model({
        ...fixture,
        objective,
        priorities,
        followUps: [
          { ...followUp, pageId: support.id, outcomes: [privateCounts] },
        ],
      }),
      data: workspace,
      filters: {
        ...model(fixture).filters,
        pageId: null,
        tab: "health" as const,
      },
    };
  }
  // The ranked list lives on Advanced > Pages: a page with a priority and no open action shows it only there.
  const onPages = ({ children }: { children: React.ReactNode }) => (
    <NuqsTestingAdapter searchParams="?advancedView=pages">
      {wrapper({ children })}
    </NuqsTestingAdapter>
  );
  const { rerender, unmount } = render(
    <SeoSiteHealthTab
      model={withGoal("sales", [sales, help])}
      openPage={vi.fn()}
    />,
    { wrapper: onPages },
  );
  const recommendation = () =>
    within(screen.getByRole("region", { name: "Priority from your brief" }));
  expect(
    recommendation().getByRole("link", { name: "Pricing" }),
  ).toHaveAttribute("href", price.url);
  expect(recommendation().getByText(sales.nextStep)).toBeVisible();
  rerender(
    <SeoSiteHealthTab
      model={withGoal("support", [help, sales])}
      openPage={vi.fn()}
    />,
  );
  expect(recommendation().getAllByRole("listitem")[0]).toHaveTextContent(
    help.nextStep,
  );
  expect(recommendation().getByText(help.why[0])).toBeVisible();
  unmount();
  // The sales page ranks first; the action on the help page still shows the help page's advice.
  render(
    <SeoActions
      model={{
        ...withGoal("sales", [sales, help]),
        filters: {
          ...withGoal("sales", [sales, help]).filters,
          actions: "fixes" as const,
        },
      }}
    />,
    { wrapper },
  );
  await user.click(screen.getByRole("button", { name: action.title }));
  const detail = within(
    await screen.findByRole("dialog", { name: action.title }),
  );
  expect(
    detail.getByRole("region", { name: "Priority from your brief" }),
  ).toHaveTextContent(help.nextStep);
  expect(detail.queryByText(sales.nextStep)).toBeNull();
  const priority = within(
    detail.getByRole("region", { name: "Priority from your brief" }),
  );
  expect(priority.getByText(fixture.audience!)).toBeVisible();
  expect(priority.getByText(fixture.constraints!)).toBeVisible();
  expect(
    detail.getByRole("region", {
      name: "Purchases and signups from organic search",
    }),
  ).toHaveTextContent("19 events");
  expect(detail.getByRole("link", { name: "Help" })).toHaveAttribute(
    "href",
    support.url,
  );
});

it("shows the reported GA4 event, private periods and counts, without treating an unavailable signup count as zero", () => {
  const create = (
    outcomes:
      | NonNullable<SeoAuditBrief["followUps"][number]["outcomes"]>
      | undefined,
    changedAt: Date | null = followUp.changedAt,
  ) => (
    <SeoBriefDialog
      model={model({
        ...fixture,
        followUps: [
          { ...followUp, changedAt, ...(outcomes ? { outcomes } : {}) },
        ],
      })}
    />
  );
  const { rerender } = render(create(undefined), { wrapper });
  expect(
    screen.queryByRole("region", {
      name: "Purchases and signups from organic search",
    }),
  ).toBeNull();
  rerender(create([], null));
  expect(screen.queryByText(/No verified purchase or signup count/)).toBeNull();
  rerender(create([]));
  expect(
    screen.queryByRole("region", {
      name: "Purchases and signups from organic search",
    }),
  ).toBeNull();
  expect(
    screen.getByText(/No verified purchase or signup count/),
  ).toBeVisible();
  rerender(create([privateCounts]));
  const outcomes = within(
    screen.getByRole("region", {
      name: "Purchases and signups from organic search",
    }),
  );
  expect(outcomes.getByText("purchase")).toBeVisible();
  const before = outcomes.getByText("Before the change").parentElement;
  const after = outcomes.getByText("After the change").parentElement;
  expect(before).toHaveTextContent(/Mar 1.*7, 2026/);
  expect(before).toHaveTextContent("0 events");
  expect(after).toHaveTextContent(/Mar 9.*15, 2026/);
  expect(after).toHaveTextContent("19 events");
  expect(outcomes.queryByText("Latest reported period")).toBeNull();
  expect(outcomes.queryByText("sign_up")).toBeNull();
  expect(outcomes.getByText(/Other factors/)).toBeVisible();
  rerender(
    create([
      {
        event: "sign_up",
        latest: { from: "2026-03-19", to: "2026-03-25", count: 1 },
      },
    ]),
  );
  expect(outcomes.getByText("sign_up")).toBeVisible();
  expect(
    outcomes.getByText("Latest reported period").parentElement,
  ).toHaveTextContent("1 event");
  expect(outcomes.getByText(/comparable periods/)).toBeVisible();
  expect(outcomes.queryByText("Before the change")).toBeNull();
});

type BriefRead = { data?: SeoAuditBrief; error?: boolean; retrying?: boolean };
const showBriefLine = (brief: BriefRead) => {
  const reload = vi.fn();
  const edit = vi.fn();
  const component = (read: BriefRead) => {
    const lineModel = {
      data,
      brief: { ...read, reload },
    } as unknown as SeoWorkspaceModel;
    return (
      <>
        <SeoBriefControl model={lineModel} edit={edit} />
        <SeoBriefDetails model={lineModel} />
      </>
    );
  };
  const { rerender } = render(component(brief), { wrapper });
  return {
    reload,
    edit,
    update: (read: BriefRead) => rerender(component(read)),
  };
};

it("names the running brief read and offers no button until it ends", () => {
  const { edit } = showBriefLine({ data: undefined, error: false });
  expect(screen.getByRole("status")).toHaveTextContent(
    messages.App.Seo.brief.loading,
  );
  expect(screen.queryByText(messages.App.Seo.loading)).toBeNull();
  expect(screen.queryByRole("button", { name: /brief/i })).toBeNull();
  expect(edit).not.toHaveBeenCalled();
});

it("retries a failed brief read in place of Add brief", async () => {
  const { reload, update } = showBriefLine({ data: undefined, error: true });
  expect(screen.getByRole("alert")).toHaveTextContent(
    messages.App.Seo.brief.readFailed,
  );
  expect(screen.queryByRole("button", { name: /brief/i })).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: messages.App.Seo.brief.retry }),
  );
  expect(reload).toHaveBeenCalledTimes(1);
  update({ retrying: true });
  const retry = screen.getByRole("button", {
    name: messages.App.Seo.brief.retry,
  });
  expect(retry).toHaveFocus();
  expect(retry).toHaveAttribute("aria-busy", "true");
});

it("offers Add brief only once a read says there is none", async () => {
  const { edit } = showBriefLine({
    data: {
      ...fixture,
      revision: 0,
      updatedAt: null,
      objective: null,
      outcome: null,
      audience: null,
      constraints: null,
      pages: [],
    },
    error: false,
  });
  expect(screen.queryByRole("status")).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: messages.App.Seo.brief.add }),
  );
  expect(edit).toHaveBeenCalledTimes(1);
});

it("renders compact brief control and details across loading, retry, saved, and read-only states", async () => {
  const reload = vi.fn();
  const edit = vi.fn();
  const renderCompact = (read: BriefRead, canEdit = true) => {
    const m = {
      data: {
        ...data,
        availableActions: { ...data.availableActions, canEdit },
      },
      brief: { ...read, reload },
    } as unknown as SeoWorkspaceModel;
    return (
      <>
        <SeoBriefControl model={m} edit={edit} />
        <SeoBriefDetails model={m} />
      </>
    );
  };
  const { rerender } = render(
    renderCompact({ data: undefined, error: false }),
    {
      wrapper,
    },
  );
  expect(screen.getByRole("status")).toHaveTextContent(
    messages.App.Seo.brief.loading,
  );
  rerender(renderCompact({ data: undefined, error: true }));
  expect(screen.getByRole("alert")).toHaveTextContent(
    messages.App.Seo.brief.readFailed,
  );
  await userEvent.click(
    screen.getByRole("button", { name: messages.App.Seo.brief.retry }),
  );
  expect(reload).toHaveBeenCalledTimes(1);
  rerender(renderCompact({ data: fixture, error: false }));
  await userEvent.click(screen.getByRole("button", { name: "Brief: Sales" }));
  expect(edit).toHaveBeenCalledTimes(1);
  rerender(renderCompact({ data: fixture, error: false }, false));
  expect(screen.queryByRole("button", { name: "Brief: Sales" })).toBeNull();
  expect(screen.getByText("Brief: Sales")).toBeVisible();
});

it("offers an inline retry button beside the brief read error for read-only viewers", async () => {
  const reload = vi.fn();
  const readOnlyModel = (read: BriefRead) =>
    ({
      data: {
        ...data,
        availableActions: { ...data.availableActions, canEdit: false },
      },
      brief: { ...read, reload },
    }) as unknown as SeoWorkspaceModel;
  const { rerender } = render(
    <>
      <SeoBriefControl
        model={readOnlyModel({ data: undefined, error: true })}
        edit={vi.fn()}
      />
      <SeoBriefDetails
        model={readOnlyModel({ data: undefined, error: true })}
      />
    </>,
    { wrapper },
  );
  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent(messages.App.Seo.brief.readFailed);
  expect(alert.className).toContain("text-destructive");
  await userEvent.click(
    screen.getByRole("button", { name: messages.App.Seo.brief.retry }),
  );
  expect(reload).toHaveBeenCalledTimes(1);
  rerender(
    <>
      <SeoBriefControl
        model={readOnlyModel({ retrying: true })}
        edit={vi.fn()}
      />
      <SeoBriefDetails model={readOnlyModel({ retrying: true })} />
    </>,
  );
  const retry = screen.getByRole("button", {
    name: messages.App.Seo.brief.retry,
  });
  expect(retry).toHaveFocus();
  expect(retry).toHaveAttribute("aria-busy", "true");
});
