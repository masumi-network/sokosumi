import type { ProjectSeoAction } from "@sokosumi/core-client";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import messages from "../../../../../messages/en.json";
import { SeoActionWorklist } from "./seo-action-worklist";
import { seoActionsExport } from "./seo-export-model";
import type { SeoIssueSeverity } from "./seo-overview-model";
import { seoTestObservation, seoTestWorkspace } from "./seo-test-fixture";
import type { SeoEvidenceAction } from "./seo-worklist-evidence";
import { type SeoWorkspaceModel, seoActionKey } from "./use-seo-workspace";

afterEach(cleanup);

const model = {
  data: seoTestWorkspace(),
  pending: false,
} as unknown as SeoWorkspaceModel;

function action(id: string, title: string): ProjectSeoAction {
  return {
    id,
    observationId: "962a86bb-5702-4d64-a6c4-15be5bf8ed80",
    pageUrl: model.data.pages[0].url,
    findingIds: [],
    title,
    why: "Why",
    effort: "low",
    expectedEffect: "Effect",
    edit: null,
    taskId: null,
    status: "recommended",
    kind: "fix",
    evidence: [],
  };
}

const high = action("high", "Fix the price");
const low = action("low", "Fix the redirect");
const severity = (item: ProjectSeoAction): SeoIssueSeverity | null =>
  item.id === "high" ? "major" : "minor";

function view(actions: ProjectSeoAction[], currentModel = model) {
  return (
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <SeoActionWorklist
        actions={actions}
        severity={severity}
        model={currentModel}
      />
    </NextIntlClientProvider>
  );
}

const titles = () =>
  within(screen.getByRole("list", { name: "Actions" }))
    .getAllByRole("button")
    .map((row) => row.getAttribute("aria-labelledby"))
    .map((id) => document.getElementById(id ?? "")?.textContent);

describe("SEO action worklist", () => {
  it("goes back to all rows when a filter's rows leave, and stays there when they come back", async () => {
    const user = userEvent.setup();
    const { rerender } = render(view([high, low]));
    await user.click(screen.getByRole("button", { name: "Other fixes 1" }));
    expect(titles()).toEqual(["Fix the redirect"]);
    // A new check: the low row is gone, then a later check has it again.
    rerender(view([high]));
    rerender(view([high, low]));
    expect(titles()).toEqual(["Fix the price", "Fix the redirect"]);
    expect(screen.getByRole("button", { name: "All 2" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("gives the focus to All when the pressed filter leaves", async () => {
    const user = userEvent.setup();
    const idea = {
      ...action("idea", "Write a guide"),
      kind: "opportunity",
    } as const;
    const { rerender } = render(view([high, low, idea]));
    await user.click(screen.getByRole("button", { name: "Other fixes 1" }));
    rerender(view([high, idea]));
    expect(screen.getByRole("button", { name: "All 2" })).toHaveFocus();
  });

  it("gives the focus to the first row when the whole filter line leaves", async () => {
    const user = userEvent.setup();
    const { rerender } = render(view([high, low]));
    await user.click(screen.getByRole("button", { name: "Other fixes 1" }));
    rerender(view([high]));
    expect(screen.queryByRole("group", { name: "Filter actions" })).toBeNull();
    expect(screen.getByRole("button", { name: "Fix the price" })).toHaveFocus();
  });

  it("keeps the focused row in place when a new check takes the pressed filter away", async () => {
    const user = userEvent.setup();
    const { rerender } = render(view([high, low]));
    await user.click(screen.getByRole("button", { name: "Serious issues 1" }));
    const row = screen.getByRole("button", { name: "Fix the price" });
    row.focus();
    // Only high actions are left: the filter line goes, the row stays the same element with the focus.
    rerender(view([high]));
    expect(row).toHaveFocus();
  });

  it("gives the focus to the first row when the filter line leaves with All focused, or a focused row leaves", async () => {
    const user = userEvent.setup();
    const { rerender } = render(view([high, low]));
    // The reader is elsewhere on the page: a new check moves no focus.
    rerender(view([low, high]));
    expect(document.body).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Other fixes 1" }));
    await user.click(screen.getByRole("button", { name: "All 2" }));
    rerender(view([high]));
    expect(screen.getByRole("button", { name: "Fix the price" })).toHaveFocus();
    // A new check takes the focused row away.
    rerender(view([low]));
    expect(
      screen.getByRole("button", { name: "Fix the redirect" }),
    ).toHaveFocus();
  });

  it("opens the action the Agent tab sent, and gives the focus to its row when its dialog closes", async () => {
    const user = userEvent.setup();
    const setShownAction = vi.fn();
    render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <SeoActionWorklist
          actions={[high, low]}
          evidence={Array.from({ length: 6 }, (_, index) => ({
            key: String(index),
            kind: "evidence",
            bucket: "high",
            title: "High priority " + index,
            facts: [],
          }))}
          severity={severity}
          model={
            {
              ...model,
              shownAction: seoActionKey(low),
              setShownAction,
            } as unknown as SeoWorkspaceModel
          }
        />
      </NextIntlClientProvider>,
    );
    expect(
      await screen.findByRole("dialog", { name: "Fix the redirect" }),
    ).toBeVisible();
    await user.keyboard("{Escape}");
    expect(setShownAction).toHaveBeenCalledWith(null);
    // Its row, not the first row: no row was pressed to open it.
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Fix the redirect" }),
      ).toHaveFocus(),
    );
  });

  it("closes the dialog of an action that left the list, and does not open it again when it comes back", async () => {
    const user = userEvent.setup();
    const { rerender } = render(view([high, low]));
    await user.click(screen.getByRole("button", { name: "Fix the redirect" }));
    expect(
      await screen.findByRole("dialog", { name: "Fix the redirect" }),
    ).toBeVisible();
    rerender(view([high]));
    expect(screen.queryByRole("dialog")).toBeNull();
    // Its row left with it: the focus goes to the first row, not to the page.
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Fix the price" }),
      ).toHaveFocus(),
    );
    rerender(view([high, low]));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("SEO action dismissal", () => {
  const fold = () => screen.getByText("Dismissed (1)").closest("summary");
  // The open dialog hides the page from assistive technology: the rows behind it read with hidden elements.
  const rowsBehindDialog = () =>
    within(screen.getByRole("list", { name: "Actions", hidden: true }))
      .getAllByRole("button", { hidden: true })
      .map((row) => row.getAttribute("aria-labelledby"))
      .map((id) => document.getElementById(id ?? "")?.textContent);
  function withDismissed(
    actions: ProjectSeoAction[],
    dismissed: ProjectSeoAction[],
    currentModel: Partial<SeoWorkspaceModel> = {},
  ) {
    return (
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <SeoActionWorklist
          actions={actions}
          dismissed={dismissed}
          severity={severity}
          model={{ ...model, ...currentModel } as unknown as SeoWorkspaceModel}
        />
      </NextIntlClientProvider>
    );
  }

  it("counts the active rows only and keeps the dismissed ones in a fold that opens on request", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      withDismissed([high], [{ ...low, dismissed: true }]),
    );
    expect(titles()).toEqual(["Fix the price"]);
    // The fold is the only copy: its rows stay hidden until it opens.
    expect(fold()!.closest("details")).not.toHaveAttribute("open");
    await user.click(fold()!);
    const row = screen.getByRole("button", { name: /Fix the redirect/ });
    expect(row).toBeVisible();
    // Dismissed leads the row, apart from the state a check confirms; its Restore sits beside it.
    expect(within(row).getByText("Dismissed")).toBeVisible();
    expect(within(row).queryByText("Recommended")).toBeNull();
    expect(
      within(row.parentElement!).getByRole("button", { name: "Restore" }),
    ).toBeVisible();
    // The fold stays away when nothing is dismissed.
    rerender(withDismissed([high], []));
    expect(screen.queryByText(/^Dismissed \(/)).toBeNull();
  });

  it("dismisses from the dialog with the edit right, keeps one copy in the fold, and opens the fold on close", async () => {
    const user = userEvent.setup();
    const setActionDismissed = vi.fn().mockResolvedValue(true);
    const { rerender } = render(
      withDismissed([high, low], [], { setActionDismissed }),
    );
    await user.click(screen.getByRole("button", { name: "Fix the redirect" }));
    const dialogBefore = within(screen.getByRole("dialog"));
    // A quiet word under the facts, not a button in the bar at the foot.
    const bar = dialogBefore
      .getByRole("button", { name: "Copy agent instructions" })
      .closest("div");
    expect(within(bar!).queryByRole("button", { name: "Dismiss" })).toBeNull();
    await user.click(dialogBefore.getByRole("button", { name: "Dismiss" }));
    expect(setActionDismissed).toHaveBeenCalledWith(low, true);
    // Core confirms: the row moves into the fold, and the dialog shows the new state with its Restore.
    rerender(
      withDismissed([high], [{ ...low, dismissed: true }], {
        setActionDismissed,
      }),
    );
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("Dismissed")).toBeVisible();
    expect(
      dialog.getByText(messages.App.Seo.actions.dismissed.note),
    ).toBeVisible();
    expect(dialog.getByRole("button", { name: "Restore" })).toBeVisible();
    expect(dialog.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(rowsBehindDialog()).toEqual(["Fix the price"]);
    expect(fold()!.closest("details")).not.toHaveAttribute("open");
    // Closing the dialog opens the fold and gives the focus to its title: the row has one copy.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(fold()).toHaveFocus());
    expect(fold()!.closest("details")).toHaveAttribute("open");
    expect(
      screen.getAllByRole("button", { name: /Fix the redirect/ }),
    ).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("restores from the dialog, and gives the focus to the row back in the list", async () => {
    const user = userEvent.setup();
    const setActionDismissed = vi.fn().mockResolvedValue(true);
    const { rerender } = render(
      withDismissed([high], [{ ...low, dismissed: true }], {
        setActionDismissed,
      }),
    );
    await user.click(fold()!);
    await user.click(screen.getByRole("button", { name: /Fix the redirect/ }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.queryByRole("button", { name: "Dismiss" })).toBeNull();
    await user.click(dialog.getByRole("button", { name: "Restore" }));
    expect(setActionDismissed).toHaveBeenCalledWith(
      { ...low, dismissed: true },
      false,
    );
    rerender(withDismissed([high, low], [], { setActionDismissed }));
    expect(screen.queryByText(/^Dismissed \(/)).toBeNull();
    expect(dialog.getByRole("button", { name: "Dismiss" })).toBeVisible();
    expect(
      dialog.queryByText(messages.App.Seo.actions.dismissed.note),
    ).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Fix the redirect" }),
      ).toHaveFocus(),
    );
  });

  it("restores from the fold without a dialog, and the focus follows the row back into the list", async () => {
    const user = userEvent.setup();
    const setActionDismissed = vi.fn().mockResolvedValue(true);
    const { rerender } = render(
      withDismissed([high], [{ ...low, dismissed: true }], {
        setActionDismissed,
      }),
    );
    await user.click(fold()!);
    await user.click(screen.getByRole("button", { name: "Restore" }));
    expect(setActionDismissed).toHaveBeenCalledWith(
      { ...low, dismissed: true },
      false,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    rerender(withDismissed([high, low], [], { setActionDismissed }));
    expect(screen.queryByText(/^Dismissed \(/)).toBeNull();
    expect(
      screen.getAllByRole("button", { name: /Fix the redirect/ }),
    ).toHaveLength(1);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Fix the redirect" }),
      ).toHaveFocus(),
    );
  });

  it("keeps the row, its Restore and the focus on it when Core refuses a restore", async () => {
    const user = userEvent.setup();
    const setActionDismissed = vi.fn().mockResolvedValue(false);
    render(
      withDismissed([high], [{ ...low, dismissed: true }], {
        setActionDismissed,
      }),
    );
    await user.click(fold()!);
    const restore = screen.getByRole("button", { name: "Restore" });
    await user.click(restore);
    expect(setActionDismissed).toHaveBeenCalledWith(
      { ...low, dismissed: true },
      false,
    );
    expect(fold()!.closest("details")).toHaveAttribute("open");
    expect(restore).toHaveFocus();
  });

  it("keeps the row and its dialog as they are when Core refuses the dismissal", async () => {
    const user = userEvent.setup();
    const setActionDismissed = vi.fn().mockResolvedValue(false);
    render(withDismissed([high, low], [], { setActionDismissed }));
    await user.click(screen.getByRole("button", { name: "Fix the redirect" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Dismiss",
      }),
    );
    expect(setActionDismissed).toHaveBeenCalledWith(low, true);
    // Nothing moved: the dialog still offers Dismiss, the list keeps its row, and no fold shows.
    expect(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Dismiss",
      }),
    ).toBeVisible();
    expect(rowsBehindDialog()).toEqual(["Fix the price", "Fix the redirect"]);
    expect(screen.queryByText(/^Dismissed \(/)).toBeNull();
  });

  it("requires edit rights and allows the dismissal of a verified action", async () => {
    const user = userEvent.setup();
    const verified = { ...low, status: "verified" as const };
    const { rerender } = render(
      withDismissed([high, verified], [], {
        data: {
          ...model.data,
          availableActions: { ...model.data.availableActions, canEdit: false },
        },
      }),
    );
    await user.click(screen.getByRole("button", { name: "Fix the price" }));
    expect(
      within(screen.getByRole("dialog")).queryByRole("button", {
        name: "Dismiss",
      }),
    ).toBeNull();
    await user.keyboard("{Escape}");
    rerender(withDismissed([high, verified], []));
    await user.click(screen.getByRole("button", { name: "Fix the redirect" }));
    expect(
      within(screen.getByRole("dialog")).queryByRole("button", {
        name: "Dismiss",
      }),
    ).toBeVisible();
  });

  it("shows the fold under an empty list, so a dismissed action is never lost", () => {
    render(withDismissed([], [{ ...low, dismissed: true }]));
    expect(screen.queryByRole("list", { name: "Actions" })).toBeNull();
    expect(fold()).toBeVisible();
  });
});

it("puts an idea with evidence after the major fix and before the minor cleanup", () => {
  const idea = {
    ...action("idea", "Test a cost section"),
    decision: {
      kind: "content_opportunity",
      alternative: "Keep the page as it is.",
      nextCheck: "Compare clicks next month.",
    },
  } as ProjectSeoAction;
  render(view([low, idea, high]));
  expect(titles()).toEqual([high.title, idea.title, low.title]);
});

it("shows the alternative, evidence and next check for a strategy action", async () => {
  const user = userEvent.setup();
  const item = {
    ...action("idea", "Repair the buying guide link"),
    kind: "opportunity",
    effort: "unknown",
    why: "The guide links to the old page.",
    evidence: ["Guide links to /retired."],
    decision: {
      kind: "internal_link_opportunity",
      alternative: "Update the source article.",
      nextCheck: "Crawl both pages after publication.",
    },
  } as const;
  const accepted: ProjectSeoAction = {
    ...item,
    evidence: [...item.evidence, "c".repeat(64), "rankingData.page.ranked"],
    taskId: "accepted-task",
    status: "implemented",
    completedAt: new Date("2026-06-01T12:00:00Z"),
  };
  const page = model.data.pages[0]!;
  const saved = {
    ...model,
    brief: {
      data: {
        pages: [],
        priorities: [],
        followUps: [
          {
            pageId: page.id,
            status: "unknown",
            indexReview: "unknown",
            latestClosedGoal: {
              from: "2026-06-02",
              to: "2026-06-08",
              count: 9,
              event: "sign_up",
              timeZone: "Europe/Oslo",
            },
            goalInvestigation: {
              pageUrl: page.url,
              event: "sign_up",
              timeZone: "Europe/Oslo",
              assessment: "both_declined",
              weekdayMix: "uneven",
              before: {
                from: "2026-05-26",
                to: "2026-06-01",
                organic: { rate: 0.2, sessions: 100 },
                direct: { rate: 0.1, sessions: 120 },
              },
              after: {
                from: "2026-06-02",
                to: "2026-06-08",
                organic: { rate: 0.1, sessions: 90 },
                direct: { rate: 0.05, sessions: 100 },
              },
            },
          },
        ],
      },
    },
  } as unknown as SeoWorkspaceModel;
  const { rerender } = render(view([accepted], saved));
  await user.click(screen.getByRole("button", { name: item.title }));
  const detail = within(screen.getByRole("dialog"));
  for (const text of [
    item.why,
    item.decision.alternative,
    item.decision.nextCheck,
    ...item.evidence,
  ])
    expect(detail.getByText(text)).toBeVisible();
  expect(detail.getByText("Keywords this page ranked for")).toBeVisible();
  expect(detail.queryByText("c".repeat(64))).not.toBeInTheDocument();
  expect(detail.getByText(/9 occurrences of sign_up/)).toBeVisible();
  expect(detail.getByText(/different numbers of some weekdays/)).toBeVisible();
  expect(
    detail.getByText(/flagged both goal rates as down 20% or more/),
  ).toBeVisible();
  expect(detail.getByText(/Compare tracking with confirmed/)).toBeVisible();
  expect(detail.getByRole("link", { name: "Open task" })).toHaveAttribute(
    "href",
    "/tasks/accepted-task",
  );
  rerender(
    view(
      [{ ...accepted, completedAt: new Date("2026-06-02T01:00:00Z") }],
      saved,
    ),
  );
  expect(detail.queryByText(/9 occurrences of sign_up/)).toBeNull();
});

it("shows the new observation on a completed recommendation while keeping its original Task", async () => {
  const user = userEvent.setup();
  const item: ProjectSeoAction = {
    ...low,
    status: "implemented",
    taskId: "same-task",
    followUpReview: {
      kind: "rank_crosses",
      keyword: "printed manuals",
      before: 12,
      after: 8,
      baselineObservationId: "earlier",
      baselineObservedAt: new Date("2026-09-01T00:00:00Z"),
      observationId: "later",
      observedAt: new Date("2026-11-01T00:00:00Z"),
    },
  };
  render(view([item]));
  expect(screen.getByText("Review again")).toBeVisible();
  await user.click(
    within(screen.getByRole("list", { name: "Actions" })).getByRole("button"),
  );
  expect(
    screen.getByText(
      /DataForSEO recorded “printed manuals” at position 12 on Sep 1, 2026 and 8 on Nov 1, 2026/,
    ),
  ).toBeVisible();
  expect(
    screen.getByRole("link", { name: messages.App.Seo.openTask }),
  ).toHaveAttribute("href", "/tasks/same-task");
});

it("puts a historical review first, filters it, and acknowledges without creating a task", async () => {
  const user = userEvent.setup();
  const acknowledgeReview = vi.fn();
  const item: ProjectSeoAction = {
    ...low,
    kind: "opportunity",
    status: "needs_review",
    followUpReview: {
      kind: "demand_returns",
      keyword: "電池",
      period: "2026-10",
      before: 90,
      after: 280,
      observationId: "newer",
      observedAt: new Date("2026-11-01T12:00:00Z"),
      baselineObservationId: "earlier",
      baselineObservedAt: new Date("2026-06-01T12:00:00Z"),
    },
  };
  render(view([high, item], { ...model, acknowledgeReview }));
  expect(titles()).toEqual([item.title, high.title]);
  await user.click(screen.getByRole("button", { name: "Review again 1" }));
  expect(titles()).toEqual([item.title]);
  await user.click(screen.getByRole("button", { name: item.title }));
  const dialog = within(screen.getByRole("dialog"));
  expect(
    dialog.getByText(
      /DataForSEO estimated 280 searches for “電池” in October 2026/,
    ),
  ).toBeVisible();
  expect(
    dialog.queryByRole("button", { name: messages.App.Seo.actions.createTask }),
  ).toBeNull();
  await user.click(dialog.getByRole("button", { name: "Mark reviewed" }));
  expect(acknowledgeReview).toHaveBeenCalledWith(item);
});

it("shows the private organic metric, periods and sample sizes in English without exporting the review", async () => {
  const user = userEvent.setup();
  const item: ProjectSeoAction = {
    ...low,
    status: "needs_review",
    followUpReview: {
      kind: "engagement_changed",
      before: 40,
      after: 25,
      baselineObservationId: "base",
      observationId: "later",
      baselineObservedAt: new Date("2026-09-08"),
      observedAt: new Date("2026-09-16"),
      beforePeriod: {
        from: new Date("2026-09-01"),
        to: new Date("2026-09-07"),
        sessions: 90,
      },
      afterPeriod: {
        from: new Date("2026-09-09"),
        to: new Date("2026-09-15"),
        sessions: 100,
      },
    },
  };
  render(view([item]));
  await user.click(
    within(screen.getByRole("list", { name: "Actions" })).getByRole("button"),
  );
  expect(
    screen.getByText(
      /Your private GA4 data shows average engagement seconds per organic session changed from 40 to 25.*90 sessions.*100 sessions/,
    ),
  ).toBeVisible();
  const t = createTranslator({
    locale: "en",
    messages,
    namespace: "App.Seo",
  }) as unknown as IntlTranslation<"App.Seo">;
  expect(seoActionsExport([item], t).rows).toHaveLength(0);
  const current = seoActionsExport([{ ...item, status: "implemented" }], t);
  expect(current.rows).toHaveLength(1);
  expect(current.header).not.toContain("Review again");
});

const speedRow: SeoEvidenceAction = {
  key: "lcp",
  kind: "evidence",
  bucket: "high",
  title: "Improve mobile loading speed",
  url: model.data.pages[0]!.url,
  facts: ["The largest item appeared after 7.35 s in the test."],
  review: {
    kind: "page_speed",
    observationId: "5b0f4c1e-4a55-4a43-9a41-0f2f4f7f2b10",
    targetId: JSON.stringify([model.data.pages[0]!.url, "mobile"]),
  },
};

function withEvidence(
  evidence: SeoEvidenceAction[],
  dismissedEvidence: SeoEvidenceAction[],
  currentModel: Partial<SeoWorkspaceModel> = {},
) {
  return (
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <SeoActionWorklist
        actions={[]}
        evidence={evidence}
        dismissedEvidence={dismissedEvidence}
        severity={severity}
        model={{ ...model, ...currentModel } as unknown as SeoWorkspaceModel}
      />
    </NextIntlClientProvider>
  );
}

it("dismisses a recommendation from its row, keeps one copy in the fold, and restores it", async () => {
  const user = userEvent.setup();
  const setReviewDismissed = vi.fn().mockResolvedValue(true);
  const fold = () => screen.getByText("Dismissed (1)").closest("summary");
  const { rerender } = render(
    withEvidence([speedRow], [], { setReviewDismissed }),
  );
  await user.click(screen.getByText("Improve mobile loading speed"));
  await user.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(setReviewDismissed).toHaveBeenCalledWith(speedRow.review, true);
  // Core confirms: the row left the list, and the fold holds it once, with its Restore.
  rerender(withEvidence([], [speedRow], { setReviewDismissed }));
  expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  expect(fold()).toBeVisible();
  expect(screen.getAllByText("Improve mobile loading speed")).toHaveLength(1);
  expect(screen.getByText("Improve mobile loading speed")).not.toBeVisible();
  await user.click(fold()!);
  const row = screen.getByText("Improve mobile loading speed");
  expect(row).toBeVisible();
  // Dismissed leads the row's labels, apart from its group.
  const labels = row.closest("li")!;
  expect(within(labels).getByText("Dismissed")).toBeVisible();
  expect(within(labels).getByText("Serious issues")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Restore" }));
  expect(setReviewDismissed).toHaveBeenCalledWith(speedRow.review, false);
  // Without the edit right nothing offers a change.
  rerender(
    withEvidence([speedRow], [], {
      setReviewDismissed,
      data: {
        ...model.data,
        availableActions: { ...model.data.availableActions, canEdit: false },
      },
    }),
  );
  await user.click(screen.getByText("Improve mobile loading speed"));
  expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  // A row whose check cannot carry a decision offers none either.
  rerender(
    withEvidence([{ ...speedRow, review: undefined }], [], {
      setReviewDismissed,
    }),
  );
  await user.click(screen.getByText("Improve mobile loading speed"));
  expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
});

it("shows a dismissal reason in the fold and saves a later one with a repeat dismissal", async () => {
  const user = userEvent.setup();
  const setReviewDismissed = vi.fn().mockResolvedValue(true);
  const withReason = {
    ...model.data,
    reviewDismissals: [{ ...speedRow.review!, reason: "Fixed in the CDN" }],
  };
  render(
    withEvidence([], [speedRow], { setReviewDismissed, data: withReason }),
  );
  await user.click(screen.getByText("Dismissed (1)"));
  expect(screen.getByText(/Fixed in the CDN/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Edit" }));
  const field = screen.getByRole("textbox", { name: "Reason for dismissing" });
  await user.clear(field);
  await user.type(field, "Owner accepted it");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(setReviewDismissed).toHaveBeenCalledWith(
    speedRow.review,
    true,
    "Reason saved",
    "Owner accepted it",
  );
});

it("names the issue's severity and the plan's own rating of its step apart, and shows a rating only where the plan gave one", async () => {
  const user = userEvent.setup();
  // The plan of the check the action belongs to rates the step that names it.
  const report = { ...seoTestObservation(model.data), id: high.observationId };
  const rated = {
    ...model.data,
    observations: [
      {
        ...report,
        kind: "audit_full",
        auditPlan: {
          summary: "Fix the price first.",
          steps: [
            {
              priority: "high" as const,
              action: "Give the page one price",
              why: "Two prices.",
              nextCheck: "One price.",
              actionIds: [high.id],
            },
          ],
        },
      },
    ],
  };
  const { rerender } = render(
    view([high, low], {
      ...model,
      data: rated,
    } as unknown as SeoWorkspaceModel),
  );
  const ratedRow = screen.getByRole("button", { name: /Fix the price/ });
  // The rating is the plan's, by its name; the issue keeps the severity the check found, by its own name.
  expect(within(ratedRow).getByText("Plan priority: High")).toBeVisible();
  expect(within(ratedRow).getByText("Issue severity: High")).toBeVisible();
  // An action of an unrated step shows its severity alone and no rating at all: it never reads as low.
  const unrated = screen.getByRole("button", { name: /Fix the redirect/ });
  expect(within(unrated).getByText("Issue severity: Low")).toBeVisible();
  expect(within(unrated).queryByText(/priority/)).toBeNull();
  // The dialog says what each level means in words: a touch and a keyboard cannot hover a caption.
  await user.click(ratedRow);
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText("Issue severity: High")).toBeVisible();
  expect(dialog.getByText("Plan priority: High")).toBeVisible();
  expect(dialog.getByText(messages.App.Seo.severityHint.major)).toBeVisible();
  expect(
    dialog.getByText(messages.App.Seo.planMessage.priorityHint.high),
  ).toBeVisible();
  await user.keyboard("{Escape}");
  // Without a plan no row names one.
  rerender(view([high, low]));
  expect(screen.queryByText(/priority/)).toBeNull();
  expect(screen.getByText("Issue severity: High")).toBeVisible();
});

it("names the fix groups by what they hold, so a fix without a rated issue is no low issue, and claims no outcome in search", async () => {
  const user = userEvent.setup();
  // A fix whose issue the view holds no severity for: it is a confirmed issue, rated by nobody.
  const unrated = action("unrated", "Fix the unreadable title");
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <SeoActionWorklist
        actions={[high, unrated]}
        severity={(item) => (item.id === "high" ? "critical" : null)}
        model={model}
      />
    </NextIntlClientProvider>,
  );
  // The two fix groups name what they hold; neither says impact or severity, and the counts stay the rows.
  expect(
    screen.getByRole("button", { name: "Serious issues 1" }),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Other fixes 1" })).toBeVisible();
  expect(screen.queryByRole("button", { name: /impact|severity/ })).toBeNull();
  const row = screen.getByRole("button", { name: /Fix the unreadable title/ });
  expect(within(row).getByText("Confirmed issue")).toBeVisible();
  expect(within(row).queryByText(/severity|impact/)).toBeNull();
  // A dot between two labels sits inside the label after it, so a wrapped line never ends on one.
  const dots = within(
    screen.getByRole("button", { name: /Fix the price/ }),
  ).getAllByText("·");
  for (const dot of dots) expect(dot.parentElement).toHaveTextContent(/^·\S/);
  // The dialog says what the level is, the check's rating of a failed rule, and no outcome in search.
  await user.click(screen.getByRole("button", { name: /Fix the price/ }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText("Issue severity: Critical")).toBeVisible();
  expect(
    dialog.getByText(messages.App.Seo.severityHint.critical),
  ).toBeVisible();
  expect(dialog.queryByText(/cannot appear in search results/)).toBeNull();
  expect(dialog.getByText(/not measured/)).toBeVisible();
});

it("renders Create draft task with the crisp outline button surface rather than flat grey secondary", async () => {
  const user = userEvent.setup();
  render(view([high]));
  await user.click(screen.getByRole("button", { name: "Fix the price" }));
  const dialog = within(screen.getByRole("dialog"));
  const createButton = dialog.getByRole("button", {
    name: messages.App.Seo.actions.createTask,
  });
  expect(createButton).toHaveClass("bg-background", "border-control-border");
  expect(createButton).not.toHaveClass("bg-quinary");
});
