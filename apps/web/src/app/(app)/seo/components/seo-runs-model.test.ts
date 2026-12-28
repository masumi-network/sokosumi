import { describe, expect, it } from "vitest";
import {
  seoNextScheduledCheck,
  seoRunBatches,
  seoRunBatchesInView,
  seoRunBatchPartialDays,
  seoRunCountDays,
  seoRunDayDeltas,
  seoRunDays,
  seoRunInlineAlerts,
  seoRunsDateCheck,
  seoRunsNameSpan,
  seoStopRuleCheck,
} from "./seo-runs-model";
import { seoTestObservation, seoTestWorkspace } from "./seo-test-fixture";

const run = (observedAt: string, issues: number, kind = "audit_full") => ({
  observationId: observedAt,
  kind,
  observedAt: new Date(observedAt),
  issues,
  seconds: null,
});
const none = { from: null, to: null };

describe("SEO runs of a site", () => {
  it("marks a day scheduled when a monitor started one of its checks", () => {
    const { days } = seoRunDays(
      {
        runs: [
          { ...run("2026-11-12T09:00:00Z", 2), monitorId: "monitor-1" },
          run("2026-11-12T13:00:00Z", 1),
          { ...run("2026-11-11T09:00:00Z", 3), monitorId: null },
        ],
      },
      none,
    );
    expect(days.map(({ day, scheduled }) => ({ day, scheduled }))).toEqual([
      { day: "2026-11-12", scheduled: true },
      { day: "2026-11-11", scheduled: false },
    ]);
  });

  it("shows one entry per day, newest first, with the result of the newest check that tested rules", () => {
    const { days, picked } = seoRunDays(
      {
        runs: [
          run("2026-11-10T09:00:00Z", 6),
          // A keyword check tests no page rules: the audit of the same day gives the count.
          run("2026-11-12T18:00:00Z", 0, "rankings"),
          run("2026-11-12T13:00:00Z", 5),
          run("2026-11-11T08:00:00Z", 0, "links"),
        ],
      },
      none,
    );
    expect(
      days.map(({ day, issues, selected, newest }) => ({
        day,
        issues,
        selected,
        newest,
      })),
    ).toEqual([
      { day: "2026-11-12", issues: 5, selected: true, newest: true },
      { day: "2026-11-11", issues: null, selected: false, newest: false },
      { day: "2026-11-10", issues: 6, selected: false, newest: false },
    ]);
    expect(days[0].at).toEqual(new Date("2026-11-12T18:00:00Z"));
    expect(picked).toBe(false);
  });

  it("keeps the full audit's count when a later page_check read only some pages, and uses null when only that page_check ran", () => {
    const partial = {
      ...run("2026-11-12T15:00:00Z", 0, "page_check"),
      issues: null,
    };
    const withAudit = seoRunDays(
      { runs: [partial, run("2026-11-12T10:00:00Z", 5)] },
      none,
    );
    expect(withAudit.days.map((entry) => entry.issues)).toEqual([5]);
    const onlyPartial = seoRunDays({ runs: [partial] }, none);
    expect(onlyPartial.days.map((entry) => entry.issues)).toEqual([null]);
  });

  it("marks the run that an end date shows, and no run for a range of days", () => {
    const runs = [
      run("2026-11-12T13:00:00Z", 5),
      run("2026-11-10T09:00:00Z", 6),
    ];
    const marked = (filters: { from: string | null; to: string | null }) => {
      const view = seoRunDays({ runs }, filters);
      return [view.days.find((entry) => entry.selected)?.day, view.picked];
    };
    // The day of an older run is the pick of that run.
    expect(marked({ from: null, to: "2026-11-10" })).toEqual([
      "2026-11-10",
      true,
    ]);
    // A day between two runs shows the older one, but it is a date the reader set.
    expect(marked({ from: null, to: "2026-11-11" })).toEqual([
      "2026-11-10",
      false,
    ]);
    // The day of the newest run shows the newest run: no pick of an older one.
    expect(marked({ from: null, to: "2026-11-12" })).toEqual([
      "2026-11-12",
      false,
    ]);
    expect(marked({ from: null, to: "2026-11-09" })).toEqual([
      undefined,
      false,
    ]);
    expect(marked({ from: "2026-11-01", to: "2026-11-10" })).toEqual([
      undefined,
      false,
    ]);
    // A range marks the days inside it instead.
    const inRange = (filters: { from: string | null; to: string | null }) =>
      seoRunDays({ runs }, filters)
        .days.filter((entry) => entry.inRange)
        .map((entry) => entry.day);
    expect(inRange({ from: "2026-11-01", to: "2026-11-10" })).toEqual([
      "2026-11-10",
    ]);
    expect(inRange({ from: "2026-11-11", to: null })).toEqual(["2026-11-12"]);
    expect(inRange({ from: null, to: "2026-11-12" })).toEqual([]);
  });

  it("gives a range its newest page check, also on a day the row does not show", () => {
    const runs = [
      ...[5, 6, 7, 8, 9].map((day) => run(`2026-11-0${day}T09:00:00Z`, 1)),
      run("2026-11-02T10:00:00Z", 1, "rankings"),
      run("2026-11-02T09:00:00Z", 1),
      run("2026-11-01T09:00:00Z", 1),
    ];
    const rangeCheck = (from: string | null, to: string | null) =>
      seoRunDays({ runs }, { from, to }).rangeCheck;
    expect(rangeCheck("2026-11-01", "2026-11-02")).toBe("2026-11-02T09:00:00Z");
    expect(rangeCheck(null, "2026-11-01")).toBe("2026-11-01T09:00:00Z");
    expect(rangeCheck("2026-11-03", "2026-11-04")).toBeNull();
  });

  it("gives a range with no page check its newest check of any kind", () => {
    const runs = [
      run("2026-11-02T10:00:00Z", 1, "rankings"),
      run("2026-11-01T09:00:00Z", 1),
    ];
    expect(
      seoRunDays({ runs }, { from: "2026-11-02", to: "2026-11-02" }).rangeCheck,
    ).toBe("2026-11-02T10:00:00Z");
  });

  it("gives a stop the newest page check observed in its days, whatever events the filter keeps", () => {
    const workspace = {
      runs: [
        run("2026-11-03T09:00:00Z", 1),
        run("2026-11-02T10:00:00Z", 1, "rankings"),
        run("2026-11-01T09:00:00Z", 1),
      ],
    };
    expect(seoStopRuleCheck(workspace, null, "2026-11-02")).toBe(
      "2026-11-01T09:00:00Z",
    );
    expect(
      seoStopRuleCheck(workspace, "2026-11-01", "2026-11-02"),
    ).toBeUndefined();
    expect(seoStopRuleCheck(workspace, "2026-11-02", null)).toBe(
      "2026-11-03T09:00:00Z",
    );
  });

  it("keeps the five newest days, and an older day only while it is in view", () => {
    const runs = [3, 4, 5, 6, 7, 8, 9].map((day) =>
      run(`2026-11-0${day}T09:00:00Z`, day),
    );
    const shown = (to: string | null) =>
      seoRunDays({ runs }, { from: null, to }).days.map((entry) => entry.day);
    expect(shown(null)).toEqual([
      "2026-11-09",
      "2026-11-08",
      "2026-11-07",
      "2026-11-06",
      "2026-11-05",
    ]);
    expect(shown("2026-11-03")).toEqual([
      "2026-11-09",
      "2026-11-08",
      "2026-11-07",
      "2026-11-06",
      "2026-11-05",
      "2026-11-03",
    ]);
  });
  it("names the date of a check only where the run in view is that check", () => {
    const runs = [
      run("2026-11-12T18:00:00Z", 0, "rankings"),
      run("2026-11-11T18:00:00Z", 0, "rankings"),
      run("2026-11-06T13:00:00Z", 5),
    ];
    // Daily keyword reads fill the row; the rule check behind the verdict is a day the row may not show.
    expect(seoRunsDateCheck({ runs }, none, "2026-11-06T13:00:00Z")).toBe(
      false,
    );
    const checked = [run("2026-11-12T13:00:00Z", 5), ...runs.slice(1)];
    expect(
      seoRunsDateCheck({ runs: checked }, none, "2026-11-12T13:00:00Z"),
    ).toBe(true);
    // A range with a start marks no day.
    expect(
      seoRunsDateCheck(
        { runs: checked },
        { from: "2026-11-01", to: null },
        "2026-11-12T13:00:00Z",
      ),
    ).toBe(false);
    // An end on a day without a check is a range up to it: the row names no check, so the date stays.
    expect(
      seoRunsDateCheck(
        {
          runs: [
            run("2026-11-12T13:00:00Z", 5),
            run("2026-11-10T13:00:00Z", 6),
          ],
        },
        { from: null, to: "2026-11-11" },
        "2026-11-10T13:00:00Z",
      ),
    ).toBe(false);
  });

  it("names the days of the position checks only where they span the row up to the day in view", () => {
    const runs = [
      run("2026-11-12T13:00:00Z", 5),
      run("2026-11-11T13:00:00Z", 5),
      run("2026-11-10T13:00:00Z", 6),
    ];
    const name = (
      oldest: string | null,
      newest: string | null,
      filters: { from: string | null; to: string | null } = none,
    ) => seoRunsNameSpan({ runs }, filters, oldest, newest);
    // Every day of the row up to the newest: the row says them.
    expect(name("2026-11-10T20:00:00Z", "2026-11-12T08:00:00Z")).toBe(2);
    // A span that starts later, or ends before the day in view, keeps its dates.
    expect(name("2026-11-11T20:00:00Z", "2026-11-12T08:00:00Z")).toBe(0);
    expect(name("2026-11-10T20:00:00Z", "2026-11-11T08:00:00Z")).toBe(0);
    // The oldest day picked: one day.
    expect(
      name("2026-11-10T20:00:00Z", "2026-11-10T21:00:00Z", {
        from: null,
        to: "2026-11-10",
      }),
    ).toBe(1);
    // UTC days, as on the row: 23:30 UTC is still the day of the row.
    expect(name("2026-11-10T23:30:00Z", "2026-11-12T23:30:00Z")).toBe(2);
    // A range, an end on a day without a check, and an unknown time name no day.
    expect(
      name("2026-11-10T20:00:00Z", "2026-11-12T08:00:00Z", {
        from: "2026-11-10",
        to: null,
      }),
    ).toBe(0);
    expect(
      seoRunsNameSpan(
        {
          runs: [
            run("2026-11-12T13:00:00Z", 5),
            run("2026-11-10T13:00:00Z", 6),
          ],
        },
        { from: null, to: "2026-11-11" },
        "2026-11-10T20:00:00Z",
        "2026-11-10T21:00:00Z",
      ),
    ).toBe(0);
    expect(name(null, "2026-11-12T08:00:00Z")).toBe(0);
    // An end on the newest day is a range the row shows as such: no one day in view.
    expect(
      name("2026-11-10T20:00:00Z", "2026-11-12T08:00:00Z", {
        from: null,
        to: "2026-11-12",
      }),
    ).toBe(0);
    // One day on the row is no row.
    expect(
      seoRunsNameSpan(
        { runs: [run("2026-11-12T13:00:00Z", 5)] },
        none,
        "2026-11-12T08:00:00Z",
        "2026-11-12T09:00:00Z",
      ),
    ).toBe(0);
  });
});

describe("seoNextScheduledCheck", () => {
  const now = new Date("2026-11-13T12:00:00Z");
  const monitor = (state: string, nextRunAt: string | null) => ({
    state,
    nextRunAt: nextRunAt ? new Date(nextRunAt) : null,
  });

  it("gives the soonest check of a running schedule", () => {
    expect(
      seoNextScheduledCheck(
        [
          monitor("ACTIVE", "2026-12-01T09:00:00Z"),
          monitor("ACTIVE", "2026-11-17T09:00:00Z"),
        ],
        now,
      ),
    ).toEqual(new Date("2026-11-17T09:00:00Z"));
  });

  it("gives none for a paused or ended schedule, no time, or a time already passed", () => {
    expect(
      seoNextScheduledCheck(
        [
          monitor("PAUSED", "2026-11-14T09:00:00Z"),
          monitor("ENDED", "2026-11-15T09:00:00Z"),
          monitor("ACTIVE", null),
          monitor("ACTIVE", "2026-11-13T09:00:00Z"),
        ],
        now,
      ),
    ).toBeNull();
  });
});

describe("seoRunCountDays and seoRunDayDeltas", () => {
  const day = (date: string, issues: number | null) => ({ day: date, issues });

  it("shows every day that has a count, including when consecutive days match", () => {
    expect([
      ...seoRunCountDays([
        day("2026-11-13", 4),
        day("2026-11-12", 4),
        day("2026-11-11", null),
        day("2026-11-10", 6),
        day("2026-11-09", 6),
      ]),
    ]).toEqual(["2026-11-13", "2026-11-12", "2026-11-10", "2026-11-09"]);
    expect(
      seoRunCountDays([day("2026-11-13", 3), day("2026-11-12", 3)]).size,
    ).toBe(2);
    expect(seoRunCountDays([day("2026-11-13", 3)]).size).toBe(1);
  });

  it("computes non-zero signed deltas, with the day they count from, only where a count changed from the prior stop", () => {
    expect(
      seoRunDayDeltas([
        day("2026-11-13", 2),
        day("2026-11-12", 5),
        day("2026-11-11", 5),
        day("2026-11-10", 7),
      ]),
    ).toEqual({
      "2026-11-11": { delta: -2, since: "2026-11-10" },
      "2026-11-13": { delta: -3, since: "2026-11-12" },
    });
  });

  it("keeps inline batch alerts strictly for needsAttention, multi-site running, late, or failed/partial batches", () => {
    const base = {
      id: "b1",
      startedAt: new Date("2026-12-04T10:00:00Z"),
      day: "2026-12-04",
      days: ["2026-12-04"],
      failed: 0,
      pageCheck: null,
    };
    const audit = (overrides: Record<string, unknown> = {}) => ({
      analysisId: "a1",
      taskId: "t1",
      status: "completed" as const,
      needsAttention: false,
      late: false,
      site: "battery-sensei.app",
      pageUrls: ["https://battery-sensei.app/"],
      issues: 2,
      report: null,
      ...overrides,
    });
    const completedSingle = {
      ...base,
      id: "done-1",
      state: "completed" as const,
      audits: [audit()],
    };
    const queuedSingle = {
      ...base,
      id: "queued-1",
      state: "running" as const,
      audits: [audit({ status: "requested" as const, issues: null })],
    };
    const runningMulti = {
      ...base,
      id: "multi-1",
      state: "running" as const,
      audits: [
        audit({ analysisId: "a1", status: "running" as const, issues: null }),
        audit({
          analysisId: "a2",
          site: "shop.example.com",
          status: "requested" as const,
          issues: null,
        }),
      ],
    };
    const partial = {
      ...base,
      id: "partial-1",
      state: "partial" as const,
      failed: 1,
      audits: [audit({ status: "failed" as const, issues: null })],
    };
    expect(
      seoRunInlineAlerts([
        completedSingle,
        queuedSingle,
        runningMulti,
        partial,
      ]).map((b) => b.id),
    ).toEqual(["multi-1", "partial-1"]);
  });

  it("prefers a full audit over a standalone page_check later on the same UTC day", () => {
    const { days } = seoRunDays(
      {
        runs: [
          {
            observationId: "check-later",
            kind: "page_check",
            observedAt: new Date("2026-12-05T14:00:00Z"),
            issues: 0,
            seconds: 30,
          },
          {
            observationId: "audit-earlier",
            kind: "audit_full",
            observedAt: new Date("2026-12-05T10:00:00Z"),
            issues: 2,
            seconds: 600,
          },
        ],
      },
      { from: null, to: null },
    );
    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({
      day: "2026-12-05",
      check: "audit-earlier",
      kind: "audit_full",
      issues: 2,
      pageCheckOnly: false,
    });
  });
});

describe("seoRunBatches", () => {
  // Within the stale cutoff of the batch: a check still open is still running.
  const NOW = new Date("2026-11-21T01:00:00Z");
  function batchWorkspace() {
    const workspace = seoTestWorkspace();
    const [home] = workspace.pages;
    workspace.pages = [
      { ...home, id: "a", url: "https://a.example.com/" },
      { ...home, id: "a-pricing", url: "https://a.example.com/pricing" },
      { ...home, id: "b", url: "https://b.example.com/" },
      { ...home, id: "c", url: "https://c.example.com/" },
    ];
    const analysis = (
      id: string,
      kind: "audit_full" | "page_check",
      pageIds: string[],
      status: "requested" | "running" | "completed" | "failed",
      primaryPageId?: string,
    ) => ({
      id,
      kind,
      status,
      taskId: `task-${id}`,
      pageIds,
      scopeVersion: 1,
      createdAt: new Date("2026-11-20T23:50:00Z"),
      batchId: "batch-1",
      ...(primaryPageId && { primaryPageId }),
    });
    workspace.analyses = [
      analysis("full-b", "audit_full", ["b"], "completed", "b"),
      analysis("full-a", "audit_full", ["a", "a-pricing"], "completed", "a"),
      analysis("check", "page_check", ["c"], "completed"),
      // A single analysis outside the batch stays out of the list.
      {
        ...analysis("single", "audit_full", ["a"], "completed"),
        batchId: undefined,
      },
    ];
    const observation = (taskId: string, issues: number, at: string) => ({
      ...seoTestObservation(workspace),
      id: `observation-${taskId}`,
      kind: taskId === "task-check" ? "page_check" : "audit_full",
      sourceTaskId: taskId,
      issues,
      observedAt: new Date(at),
    });
    workspace.observations = [
      observation("task-full-a", 7, "2026-11-21T00:20:00Z"),
      observation("task-full-b", 3, "2026-11-21T00:10:00Z"),
      observation("task-check", 1, "2026-11-20T23:55:00Z"),
    ];
    // The runs row counts index issues too, and reads only the filtered pages: the summary takes Core's count.
    workspace.runs = [
      {
        observationId: "observation-task-full-a",
        kind: "audit_full",
        observedAt: new Date("2026-11-21T00:20:00Z"),
        issues: null,
        seconds: null,
      },
    ];
    const check = (
      id: string,
      kind: "audit_full" | "page_check",
      pageIds: string[],
      savedAt: string,
      issues: number,
      focusPageId: string | null = null,
    ) => ({
      analysisId: id,
      kind,
      status: "completed" as const,
      taskId: `task-${id}`,
      needsAttention: false,
      pageIds,
      focusPageId,
      savedAt: new Date(savedAt),
      issues,
    });
    workspace.analysisBatches = [
      {
        id: "batch-1",
        state: "completed",
        startedAt: new Date("2026-11-20T23:50:00Z"),
        checks: [
          check("full-b", "audit_full", ["b"], "2026-11-21T00:10:00Z", 3, "b"),
          check(
            "full-a",
            "audit_full",
            ["a", "a-pricing"],
            "2026-11-21T00:20:00Z",
            7,
            "a",
          ),
          check("check", "page_check", ["c"], "2026-11-20T23:55:00Z", 1),
        ],
      },
    ];
    return workspace;
  }
  type Workspace = ReturnType<typeof batchWorkspace>;
  type Check = NonNullable<
    Workspace["analysisBatches"]
  >[number]["checks"][number];
  /** The workspace with each check of batch-1 changed by `change`. */
  const changed = (
    workspace: Workspace,
    change: (check: Check) => Partial<Check>,
    batch: Partial<NonNullable<Workspace["analysisBatches"]>[number]> = {},
  ): Workspace => ({
    ...workspace,
    analysisBatches: workspace.analysisBatches?.map((item) => ({
      ...item,
      ...batch,
      checks: item.checks.map((check) => ({ ...check, ...change(check) })),
    })),
  });

  it("builds one entry per batch, with a row per site and the page check", () => {
    const [batch, ...rest] = seoRunBatches(batchWorkspace(), NOW);
    expect(rest).toEqual([]);
    expect(batch).toEqual({
      id: "batch-1",
      startedAt: new Date("2026-11-20T23:50:00Z"),
      // The newest result is past midnight UTC: the runs row shows the batch on that day.
      day: "2026-11-21",
      // The page check saved before midnight: the batch shows on both days.
      days: ["2026-11-21", "2026-11-20"],
      state: "completed",
      failed: 0,
      audits: [
        {
          analysisId: "full-a",
          taskId: "task-full-a",
          status: "completed",
          needsAttention: false,
          late: false,
          site: "a.example.com",
          pageUrls: ["https://a.example.com/", "https://a.example.com/pricing"],
          // Core's count, although the filtered runs row has none for the check.
          issues: 7,
          report: {
            taskId: "task-full-a",
            at: new Date("2026-11-21T00:20:00Z"),
            kind: "audit_full",
            canRecover: false,
          },
        },
        {
          analysisId: "full-b",
          taskId: "task-full-b",
          status: "completed",
          needsAttention: false,
          late: false,
          site: "b.example.com",
          pageUrls: ["https://b.example.com/"],
          issues: 3,
          report: {
            taskId: "task-full-b",
            at: new Date("2026-11-21T00:10:00Z"),
            kind: "audit_full",
            canRecover: false,
          },
        },
      ],
      pageCheck: {
        analysisId: "check",
        taskId: "task-check",
        status: "completed",
        needsAttention: false,
        late: false,
        site: "https://c.example.com/",
        pageUrls: ["https://c.example.com/"],
        issues: 1,
        report: {
          taskId: "task-check",
          at: new Date("2026-11-20T23:55:00Z"),
          kind: "page_check",
          canRecover: false,
        },
      },
    });
  });

  it("distinguishes batch audits of pages with different query strings", () => {
    const workspace = batchWorkspace();
    workspace.pages = workspace.pages.map((page) => {
      if (page.id === "a")
        return { ...page, url: "https://example.com/?lang=en" };
      if (page.id === "b")
        return { ...page, url: "https://example.com/?lang=de" };
      return page;
    });

    expect(
      seoRunBatches(workspace, NOW)[0].audits.map((audit) => audit.site),
    ).toEqual(["example.com/?lang=de", "example.com/?lang=en"]);
  });

  it("distinguishes batch audits of one page under two protocols", () => {
    const workspace = batchWorkspace();
    workspace.pages = workspace.pages.map((page) => {
      if (page.id === "a") return { ...page, url: "http://example.com/" };
      if (page.id === "b") return { ...page, url: "https://example.com/" };
      return page;
    });

    expect(
      seoRunBatches(workspace, NOW)[0].audits.map((audit) => audit.site),
    ).toEqual(["http://example.com/", "https://example.com/"]);
  });

  it("sums up every batch of the day in view, newest first, and a batch that still runs", () => {
    const [first] = seoRunBatches(batchWorkspace(), NOW);
    const second = { ...first, id: "batch-2" };
    const older = (day: string) => ({ day, latest: false });
    const ids = (
      batches: Parameters<typeof seoRunBatchesInView>[0],
      view: Parameters<typeof seoRunBatchesInView>[1],
    ) => seoRunBatchesInView(batches, view).map((batch) => batch.id);
    expect(ids([second, first], older("2026-11-21"))).toEqual([
      "batch-2",
      "batch-1",
    ]);
    // A batch past midnight UTC is on the day before too.
    expect(ids([first], older("2026-11-20"))).toEqual(["batch-1"]);
    expect(ids([first], older("2026-11-19"))).toEqual([]);
    const running = { ...first, id: "batch-3", state: "running" as const };
    expect(ids([running, first], older("2026-11-19"))).toEqual(["batch-3"]);
    // A failed check whose Task holds the slot waits for its owner: its batch stays in view.
    const waiting = {
      ...first,
      id: "batch-4",
      state: "failed" as const,
      pageCheck: first.pageCheck && {
        ...first.pageCheck,
        needsAttention: true,
      },
    };
    expect(ids([waiting, first], older("2026-11-19"))).toEqual(["batch-4"]);
    // A range of dates has no one day in view: it shows each batch with a day inside it.
    const range = (from: string, to: string | null) => ({
      day: undefined,
      latest: false,
      from,
      to,
    });
    expect(ids([first], range("2026-11-19", "2026-11-20"))).toEqual([
      "batch-1",
    ]);
    expect(ids([first], range("2026-11-21", null))).toEqual(["batch-1"]);
    expect(ids([first], range("2026-11-22", null))).toEqual([]);
    expect(ids([first], range("2026-11-10", "2026-11-19"))).toEqual([]);
  });

  it("shows a failed batch without a result on the newest view, also before the first run and after older runs", () => {
    const workspace = changed(
      batchWorkspace(),
      () => ({ status: "failed", savedAt: null, issues: null }),
      { state: "failed" },
    );
    workspace.observations = [];
    workspace.runs = [];
    const batches = seoRunBatches(workspace, NOW);
    expect(batches[0]).toMatchObject({
      day: "2026-11-20",
      days: ["2026-11-20"],
      state: "failed",
      failed: 3,
    });
    const { days } = seoRunDays(workspace, none);
    expect(days).toEqual([]);
    const shown = (day: string | undefined) =>
      seoRunBatchesInView(batches, { day, latest: true }).map(
        (batch) => batch.id,
      );
    expect(shown(undefined)).toEqual(["batch-1"]);
    // An older run on an earlier day: the newest view still sums up the batch.
    expect(shown("2026-11-19")).toEqual(["batch-1"]);
    // A run after the batch is the newer news.
    expect(shown("2026-11-22")).toEqual([]);
  });

  it("keeps a late check running and says it takes long, without hiding a newer batch", () => {
    const late = changed(
      batchWorkspace(),
      (check) =>
        check.analysisId === "full-b"
          ? { status: "running", savedAt: null, issues: null }
          : {},
      { state: "running" },
    );
    const LATER = new Date("2026-11-22T03:00:00Z");
    expect(
      seoRunBatches(late, NOW)[0]?.audits.find(
        (audit) => audit.analysisId === "full-b",
      ),
    ).toMatchObject({ status: "running", late: false });
    const [batch] = seoRunBatches(late, LATER);
    expect(batch).toMatchObject({ state: "running", failed: 0 });
    expect(
      batch?.audits.find((audit) => audit.analysisId === "full-b"),
    ).toMatchObject({ status: "running", late: true });
    const newer = {
      ...seoRunBatches(batchWorkspace(), NOW)[0],
      id: "newer",
      day: "2026-11-22",
      days: ["2026-11-22"],
    };
    expect(
      seoRunBatchesInView([newer, batch], {
        day: "2026-11-22",
        latest: true,
      }).map((item) => item.id),
    ).toEqual(["newer"]);
  });

  it("names audits of one host by host and path, in a fixed order", () => {
    const workspace = changed(batchWorkspace(), (check) =>
      check.analysisId === "full-b"
        ? { analysisId: "full-0", focusPageId: "a-pricing" }
        : {},
    );
    const sites = (batch = seoRunBatches(workspace, NOW)[0]) =>
      batch?.audits.map((audit) => [audit.analysisId, audit.site]);
    expect(sites()).toEqual([
      ["full-a", "a.example.com/"],
      ["full-0", "a.example.com/pricing"],
    ]);
    // Two audits of one focus page keep the order of their ids, whatever order Core sends.
    const samePage = changed(workspace, (check) =>
      check.analysisId === "full-0" ? { focusPageId: "a" } : {},
    );
    const order = sites(seoRunBatches(samePage, NOW)[0]);
    const reversed = changed(samePage, () => ({}));
    for (const item of reversed.analysisBatches ?? [])
      item.checks = item.checks.toReversed();
    expect(sites(seoRunBatches(reversed, NOW)[0])).toEqual(order);
    expect(order?.map(([id]) => id)).toEqual(["full-0", "full-a"]);
  });

  it("marks each day of a batch partly done by the newest batch on that day", () => {
    const [batch] = seoRunBatches(batchWorkspace(), NOW);
    const partial = { ...batch, id: "older", state: "partial" as const };
    expect(seoRunBatchPartialDays([batch, partial])).toEqual(new Set());
    expect(seoRunBatchPartialDays([partial, batch])).toEqual(
      new Set(["2026-11-21", "2026-11-20"]),
    );
    // A newer batch on the later day only: the day before still ended partly done.
    const newer = { ...batch, id: "newer", days: ["2026-11-21"] };
    expect(seoRunBatchPartialDays([newer, partial])).toEqual(
      new Set(["2026-11-20"]),
    );
  });

  it("keeps the count of a day on its full audits when the batch's page check saved later", () => {
    const workspace = batchWorkspace();
    // A date filter can cut the saved results: Core marks the page check's run.
    workspace.observations = [];
    const row = (id: string, kind: string, at: string, issues: number) => ({
      observationId: id,
      kind,
      observedAt: new Date(at),
      issues,
      seconds: null,
    });
    workspace.runs = [
      row("observation-task-full-a", "audit_full", "2026-11-21T00:20:00Z", 9),
      {
        ...row(
          "observation-task-check",
          "page_check",
          "2026-11-21T00:30:00Z",
          1,
        ),
        batchPageCheck: true as const,
      },
    ];
    const [day] = seoRunDays(workspace, none).days;
    expect(day).toMatchObject({
      issues: 9,
      check: "observation-task-full-a",
    });
    // A day the page check alone saved on keeps its count.
    workspace.runs = [workspace.runs[1]];
    expect(seoRunDays(workspace, none).days[0]).toMatchObject({
      issues: 1,
      check: "observation-task-check",
    });
  });

  it("uses positive actionsCount from Core runs for unloaded full audits and normalizes 0/null/undefined/page_check to null", () => {
    const { days } = seoRunDays(
      {
        runs: [
          {
            ...run("2026-12-05T12:00:00Z", 4, "audit_full"),
            actionsCount: 7,
          },
          {
            ...run("2026-12-03T12:00:00Z", 2, "audit_full"),
            actionsCount: 0,
          },
          {
            ...run("2026-12-02T12:00:00Z", 1, "page_check"),
            actionsCount: 0,
          },
          {
            ...run("2026-12-01T12:00:00Z", 6, "audit_full"),
            actionsCount: null,
          },
          run("2026-11-30T12:00:00Z", 3, "audit_full"),
        ],
        observations: [],
      },
      none,
    );
    expect(
      days.map(({ day, actions, issues, pageCheckOnly }) => ({
        day,
        actions,
        issues,
        pageCheckOnly,
      })),
    ).toEqual([
      { day: "2026-12-05", actions: 7, issues: 4, pageCheckOnly: false },
      { day: "2026-12-03", actions: null, issues: 2, pageCheckOnly: false },
      { day: "2026-12-02", actions: null, issues: 1, pageCheckOnly: true },
      { day: "2026-12-01", actions: null, issues: 6, pageCheckOnly: false },
      { day: "2026-11-30", actions: null, issues: 3, pageCheckOnly: false },
    ]);
  });

  it("keeps Core run actionsCount on loaded audits so moved workspace actions do not create false deltas", () => {
    const obsNew = {
      id: "obs-dec-19",
      kind: "audit_full",
      observedAt: new Date("2026-12-19T12:00:00Z"),
      issues: 21,
      auditPlan: {
        summary: "Summary",
        strategy: "Strategy",
        steps: [
          {
            pageUrl: "https://example.com/",
            kind: "fix",
            priority: "high",
            action: "Fix title",
            why: "Why",
            nextCheck: "Check",
            actionIds: ["a1"],
          },
          {
            pageUrl: "https://example.com/",
            kind: "content",
            priority: "medium",
            action: "Add FAQ",
            why: "Why",
            nextCheck: "Check",
            actionIds: [],
          },
        ],
      },
    };
    const obsPrev = {
      id: "obs-dec-18",
      kind: "audit_full",
      observedAt: new Date("2026-12-18T12:00:00Z"),
      issues: 18,
      auditPlan: {
        summary: "Summary",
        strategy: "Strategy",
        steps: [
          {
            pageUrl: "https://example.com/",
            kind: "fix",
            priority: "high",
            action: "Fix title",
            why: "Why",
            nextCheck: "Check",
            actionIds: [],
          },
        ],
      },
    };
    const obsLegacy = {
      id: "obs-dec-15",
      kind: "audit_full",
      observedAt: new Date("2026-12-15T12:00:00Z"),
      issues: 18,
      auditPlan: null,
    };
    const { days } = seoRunDays(
      {
        runs: [
          {
            ...run("2026-12-19T12:00:00Z", 21, "audit_full"),
            observationId: "obs-dec-19",
            actionsCount: 21,
          },
          {
            ...run("2026-12-18T12:00:00Z", 18, "audit_full"),
            observationId: "obs-dec-18",
            actionsCount: 17,
          },
          {
            ...run("2026-12-15T12:00:00Z", 18, "audit_full"),
            observationId: "obs-dec-15",
            actionsCount: null,
          },
        ],
        observations: [obsNew, obsPrev, obsLegacy] as never,
        // Recurring open actions moved forward to obs-dec-19, leaving obs-dec-18 with only 1 row.
        actions: [
          ...Array.from({ length: 22 }, (_, index) => ({
            id: `a${index + 1}`,
            observationId: "obs-dec-19",
            status: "recommended",
            dismissed: false,
            pageUrl: "https://example.com/",
          })),
          {
            id: "old-only",
            observationId: "obs-dec-18",
            status: "recommended",
            dismissed: false,
            pageUrl: "https://example.com/",
          },
          {
            id: "legacy-only",
            observationId: "obs-dec-15",
            status: "recommended",
            dismissed: false,
            pageUrl: "https://example.com/",
          },
        ] as never,
      },
      none,
    );
    expect(days.map(({ day, actions }) => ({ day, actions }))).toEqual([
      { day: "2026-12-19", actions: 21 },
      { day: "2026-12-18", actions: 17 },
      { day: "2026-12-15", actions: 1 },
    ]);
    expect(seoRunDayDeltas(days)["2026-12-19"]).toEqual({
      delta: 4,
      since: "2026-12-18",
    });
  });
});
