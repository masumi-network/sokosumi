import { describe, expect, it } from "vitest";
import {
  seoNextScheduledCheck,
  seoRunBatches,
  seoRunBatchInView,
  seoRunBatchPartialDays,
  seoRunCountDays,
  seoRunDays,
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

  it("takes the count of a day from its newest rule check, also where that check read only some pages", () => {
    const partial = {
      ...run("2026-11-12T15:00:00Z", 0, "page_check"),
      issues: null,
    };
    const { days } = seoRunDays(
      { runs: [partial, run("2026-11-12T10:00:00Z", 5)] },
      none,
    );
    // The full check of the morning says less about the page of that day than the later check of one page.
    expect(days.map((entry) => entry.issues)).toEqual([null]);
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

describe("seoRunCountDays", () => {
  const day = (date: string, issues: number | null) => ({ day: date, issues });

  it("shows the oldest count and each count that changed, newest first in", () => {
    expect([
      ...seoRunCountDays([
        day("2026-11-13", 4),
        day("2026-11-12", 4),
        day("2026-11-11", null),
        day("2026-11-10", 6),
        day("2026-11-09", 6),
      ]),
    ]).toEqual(["2026-11-09", "2026-11-12"]);
  });

  it("shows no count where every day has the same one", () => {
    expect(
      seoRunCountDays([day("2026-11-13", 3), day("2026-11-12", 3)]).size,
    ).toBe(0);
    expect(seoRunCountDays([day("2026-11-13", 3)]).size).toBe(0);
  });

  it("shows a count that comes back after a change", () => {
    expect([
      ...seoRunCountDays([
        day("2026-11-13", 2),
        day("2026-11-12", 5),
        day("2026-11-11", 2),
      ]),
    ]).toEqual(["2026-11-11", "2026-11-12", "2026-11-13"]);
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
    // The runs row counts index issues too: the summary takes its count.
    workspace.runs = [
      {
        observationId: "observation-task-full-a",
        kind: "audit_full",
        observedAt: new Date("2026-11-21T00:20:00Z"),
        issues: 9,
        seconds: null,
      },
    ];
    return workspace;
  }

  it("groups the analyses of one request into one entry, with a row per site and the page check", () => {
    const [batch, ...rest] = seoRunBatches(batchWorkspace(), NOW);
    expect(rest).toEqual([]);
    expect(batch).toEqual({
      id: "batch-1",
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
          site: "a.example.com",
          pageUrls: ["https://a.example.com/", "https://a.example.com/pricing"],
          issues: 9,
        },
        {
          analysisId: "full-b",
          taskId: "task-full-b",
          status: "completed",
          site: "b.example.com",
          pageUrls: ["https://b.example.com/"],
          issues: 3,
        },
      ],
      pageCheck: {
        analysisId: "check",
        taskId: "task-check",
        status: "completed",
        site: "https://c.example.com/",
        pageUrls: ["https://c.example.com/"],
        issues: 1,
      },
    });
  });

  it("marks a batch partial when one check failed and the others finished, and running while one runs", () => {
    const workspace = batchWorkspace();
    const withStatus = (id: string, status: "running" | "failed") =>
      workspace.analyses.map((analysis) =>
        analysis.id === id ? { ...analysis, status } : analysis,
      );
    workspace.analyses = withStatus("full-b", "failed");
    expect(seoRunBatches(workspace, NOW)[0]?.state).toBe("partial");
    workspace.analyses = withStatus("check", "running");
    expect(seoRunBatches(workspace, NOW)[0]?.state).toBe("running");
    workspace.analyses = workspace.analyses.map((analysis) => ({
      ...analysis,
      status: "failed" as const,
    }));
    expect(seoRunBatches(workspace, NOW)[0]?.state).toBe("failed");
  });

  it("sums up a running batch first, else the batch of the day in view", () => {
    const batches = seoRunBatches(batchWorkspace(), NOW);
    const older = (day: string) => ({ day, latest: false });
    expect(seoRunBatchInView(batches, older("2026-11-21"))?.id).toBe("batch-1");
    // A batch past midnight UTC is on the day before too.
    expect(seoRunBatchInView(batches, older("2026-11-20"))?.id).toBe("batch-1");
    expect(seoRunBatchInView(batches, older("2026-11-19"))).toBeNull();
    const running = [
      { ...batches[0], id: "batch-2", state: "running" as const },
    ];
    expect(
      seoRunBatchInView([...batches, ...running], older("2026-11-19"))?.id,
    ).toBe("batch-2");
  });

  it("shows a failed batch without a result on the newest view, also before the first run and after older runs", () => {
    const workspace = batchWorkspace();
    workspace.analyses = workspace.analyses.map((analysis) => ({
      ...analysis,
      status: "failed" as const,
    }));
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
    expect(
      seoRunBatchInView(batches, { day: undefined, latest: true })?.state,
    ).toBe("failed");
    // An older run on an earlier day: the newest view still sums up the batch.
    expect(
      seoRunBatchInView(batches, { day: "2026-11-19", latest: true })?.id,
    ).toBe("batch-1");
    // A run after the batch is the newer news.
    expect(
      seoRunBatchInView(batches, { day: "2026-11-22", latest: true }),
    ).toBeNull();
  });

  it("counts a check open past the stale cutoff as failed", () => {
    const workspace = batchWorkspace();
    workspace.analyses = workspace.analyses.map((analysis) =>
      analysis.id === "full-b"
        ? { ...analysis, status: "running" as const }
        : analysis,
    );
    expect(seoRunBatches(workspace, NOW)[0]?.state).toBe("running");
    const [batch] = seoRunBatches(workspace, new Date("2026-11-21T03:00:00Z"));
    expect(batch?.state).toBe("partial");
    expect(batch?.failed).toBe(1);
    expect(
      batch?.audits.find((audit) => audit.site === "b.example.com"),
    ).toMatchObject({ status: "failed" });
  });

  it("names audits of one host by host and path, in a fixed order", () => {
    const workspace = batchWorkspace();
    workspace.analyses = workspace.analyses.map((analysis) =>
      analysis.id === "full-b"
        ? { ...analysis, id: "full-0", primaryPageId: "a-pricing" }
        : analysis,
    );
    const sites = (batch = seoRunBatches(workspace, NOW)[0]) =>
      batch?.audits.map((audit) => [audit.analysisId, audit.site]);
    expect(sites()).toEqual([
      ["full-a", "a.example.com/"],
      ["full-0", "a.example.com/pricing"],
    ]);
    // Two audits of one focus page keep the order of their ids, whatever order Core sends.
    workspace.analyses = workspace.analyses.map((analysis) =>
      analysis.id === "full-0" ? { ...analysis, primaryPageId: "a" } : analysis,
    );
    const order = sites();
    workspace.analyses = workspace.analyses.toReversed();
    expect(sites()).toEqual(order);
    expect(order?.map(([id]) => id)).toEqual(["full-0", "full-a"]);
  });

  it("shows no count where the runs row has none for the check", () => {
    const workspace = batchWorkspace();
    workspace.runs = workspace.runs?.map((row) => ({ ...row, issues: null }));
    const [batch] = seoRunBatches(workspace, NOW);
    expect(
      batch?.audits.find((audit) => audit.analysisId === "full-a")?.issues,
    ).toBeNull();
  });

  it("marks a day partly done by its newest batch", () => {
    const [batch] = seoRunBatches(batchWorkspace(), NOW);
    const partial = { ...batch, id: "older", state: "partial" as const };
    expect(seoRunBatchPartialDays([batch, partial])).toEqual(new Set());
    expect(seoRunBatchPartialDays([partial, batch])).toEqual(
      new Set(["2026-11-21"]),
    );
  });

  it("keeps the count of a day on its full audits when the batch's page check saved later", () => {
    const workspace = batchWorkspace();
    const row = (id: string, kind: string, at: string, issues: number) => ({
      observationId: id,
      kind,
      observedAt: new Date(at),
      issues,
      seconds: null,
    });
    workspace.runs = [
      row("observation-task-full-a", "audit_full", "2026-11-21T00:20:00Z", 9),
      row("observation-task-check", "page_check", "2026-11-21T00:30:00Z", 1),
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
});
