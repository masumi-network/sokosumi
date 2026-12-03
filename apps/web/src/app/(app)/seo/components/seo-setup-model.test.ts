import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  seoRunAction,
  seoRunningCheck,
  seoRunProgress,
  seoSetup,
  seoWorkspacePolls,
} from "./seo-setup-model";
import { seoTestWorkspace } from "./seo-test-fixture";

describe("SEO header run action", () => {
  it("opens on a full audit where paid data allows one, also for pages on several hosts", () => {
    const workspace = seoTestWorkspace();
    expect(seoRunAction(workspace)).toMatchObject({
      kind: "audit_full",
      label: "runFullAudit",
      ready: true,
    });
    const other = "0c9c0f5e-2f0b-4d0e-9a57-3a4b1f6d2c11";
    workspace.pages.push({
      ...workspace.pages[0],
      id: other,
      url: "https://shop.example.com/",
    });
    // A page outside the selection does not count.
    expect(seoRunAction(workspace)?.kind).toBe("audit_full");
    workspace.scope.pageIds.push(other);
    // Pages on several hosts with paid data: one full audit per focus page is the run.
    expect(seoRunAction(workspace)).toMatchObject({
      kind: "audit_full",
      label: "runFullAudit",
    });
    workspace.availableActions.canUsePaidSearchData = false;
    expect(seoRunAction(workspace)).toMatchObject({
      kind: "page_check",
      label: "runPageCheck",
    });
    workspace.scope.pageIds = [];
    expect(seoRunAction(workspace)).toBeNull();
  });

  it("offers only the checks the run is not: the Light audit and the custom check with paid data", () => {
    // Beside the full audit: the Light audit and the custom check.
    expect(seoRunAction(seoTestWorkspace())?.kinds).toEqual([
      "audit_light",
      "audit_lite",
    ]);
    // Pages on several hosts: the run is still the full audit, so the menu holds both other checks.
    const hosts = seoTestWorkspace();
    const other = "0c9c0f5e-2f0b-4d0e-9a57-3a4b1f6d2c11";
    hosts.pages.push({
      ...hosts.pages[0],
      id: other,
      url: "https://shop.example.com/",
    });
    hosts.scope.pageIds.push(other);
    expect(seoRunAction(hosts)).toMatchObject({
      kind: "audit_full",
      kinds: ["audit_light", "audit_lite"],
    });
    // Without paid search data the custom check has no keyword or backlink to choose: it would repeat the run.
    const free = seoTestWorkspace();
    free.availableActions.canUsePaidSearchData = false;
    expect(seoRunAction(free)).toMatchObject({
      kind: "page_check",
      kinds: [],
    });
  });
});

describe("SEO run action after a failed free first check", () => {
  const failedFirst = (kind: "page_check" | "audit_full") => ({
    id: "a1",
    kind,
    status: "failed" as const,
    taskId: null,
    pageIds: [] as string[],
    scopeVersion: 2,
    createdAt: new Date("2026-01-02T12:00:00Z"),
  });

  it("keeps the full audit as the primary action and offers a free retry", () => {
    const workspace = seoTestWorkspace();
    expect(seoRunAction(workspace)?.kind).toBe("audit_full");
    workspace.analyses = [failedFirst("page_check")];
    expect(seoRunAction(workspace)).toMatchObject({
      kind: "audit_full",
      label: "runFullAudit",
      retriesFreeFirstCheck: true,
      kinds: ["audit_light", "audit_lite"],
    });
  });

  it("keeps the full audit after the free retry failed too", () => {
    const workspace = seoTestWorkspace();
    workspace.analyses = [
      failedFirst("page_check"),
      {
        ...failedFirst("page_check"),
        id: "a2",
        createdAt: new Date("2026-01-02T13:00:00Z"),
      },
    ];
    expect(seoRunAction(workspace)).toMatchObject({
      kind: "audit_full",
      label: "runFullAudit",
      retriesFreeFirstCheck: false,
    });
  });

  it("keeps the full audit after a failed full audit, and once a check saved a result", () => {
    const workspace = seoTestWorkspace();
    workspace.analyses = [failedFirst("audit_full")];
    expect(seoRunAction(workspace)?.kind).toBe("audit_full");
    workspace.analyses = [failedFirst("page_check")];
    workspace.runs = [{ kind: "page_check", seconds: 30 } as never];
    expect(seoRunAction(workspace)?.kind).toBe("audit_full");
  });
});

describe("SEO first-run setup", () => {
  // The checks of these cases start on 2026-01-02 at 12:00: an hour later they are in flight.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-02T13:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("has three steps: a page and the Google choice before the first check", () => {
    const workspace = seoTestWorkspace();
    expect(seoSetup(workspace, undefined, true)).toEqual({
      page: "done",
      connection: "done",
      check: "next",
      next: "check",
      failed: false,
    });
    workspace.scope.pageIds = [];
    // Core reports no check right for an empty selection: the check waits, it is not gone.
    workspace.availableActions.canRequestAnalysis = false;
    expect(seoSetup(workspace, undefined, true)).toEqual({
      page: "next",
      connection: "done",
      check: "waiting",
      next: "page",
      failed: false,
    });
  });

  it("waits for an explicit Google choice before the first check", () => {
    const workspace = seoTestWorkspace();
    expect(seoSetup(workspace, undefined, false)).toMatchObject({
      connection: "next",
      check: "waiting",
      next: "connection",
    });
    expect(seoSetup(workspace, undefined, true)).toMatchObject({
      connection: "done",
      check: "next",
      next: "check",
    });
  });

  it("keeps setup when dispatch is unavailable and still shows an in-flight check", () => {
    const workspace = seoTestWorkspace();
    workspace.availableActions.canRequestAnalysis = false;
    expect(seoSetup(workspace, undefined, false)).toMatchObject({
      connection: "next",
      check: "waiting",
    });
    workspace.analyses = [
      {
        id: "a1",
        kind: "page_check",
        status: "running",
        taskId: null,
        pageIds: workspace.scope.pageIds,
        scopeVersion: 2,
        createdAt: new Date("2026-01-02T12:00:00Z"),
      },
    ];
    expect(seoSetup(workspace, undefined, true)).toMatchObject({
      check: "running",
      next: null,
    });
    // The free check of a new audit runs before the reader made a Google choice: the step stays open.
    expect(seoSetup(workspace, undefined, false)).toMatchObject({
      connection: "next",
      check: "running",
      next: null,
    });
  });

  it("estimates a check in flight from the middle time of the earlier runs of its kind", () => {
    const workspace = seoTestWorkspace();
    const now = new Date("2026-01-02T12:10:00Z");
    expect(seoRunProgress(workspace, now)).toBeNull();
    workspace.analyses = [
      {
        id: "a1",
        kind: "page_check",
        status: "running",
        taskId: null,
        pageIds: workspace.scope.pageIds,
        scopeVersion: 2,
        createdAt: new Date("2026-01-02T12:00:00Z"),
      },
    ];
    const run = (kind: string, seconds: number | null) => ({
      observationId: `${kind}:${seconds}`,
      kind,
      observedAt: new Date("2026-01-01T12:00:00Z"),
      issues: 0,
      seconds,
    });
    // Runs of another kind and runs without a request say nothing about this check.
    workspace.runs = [run("audit_full", 3000), run("page_check", null)];
    expect(seoRunProgress(workspace, now)).toEqual({
      queued: false,
      needsAttention: false,
      taskId: null,
      share: null,
      minutesLeft: null,
      late: false,
    });
    // One slow run does not move the middle: 20 minutes is the usual time, and 10 minutes are gone.
    workspace.runs.push(
      run("page_check", 600),
      run("page_check", 1200),
      run("page_check", 9000),
    );
    expect(seoRunProgress(workspace, now)).toEqual({
      queued: false,
      needsAttention: false,
      taskId: null,
      share: 0.5,
      minutesLeft: 10,
      late: false,
    });
    // A clock behind Core's gives no negative share.
    expect(
      seoRunProgress(workspace, new Date("2026-01-02T11:59:00Z")),
    ).toMatchObject({ share: 0, minutesLeft: 20 });
    // A check whose Task has not started is queued: the time until its start is unknown, so it has no estimate.
    workspace.analyses[0].status = "requested";
    expect(seoRunProgress(workspace, now)).toEqual({
      queued: true,
      needsAttention: false,
      taskId: null,
      share: null,
      minutesLeft: null,
      late: false,
    });
    // A check whose Task waits for its owner goes on only when the owner answers: it has no estimate either.
    workspace.activeCheck = {
      analysisId: "a1",
      kind: "page_check",
      status: "running",
      pageIds: workspace.scope.pageIds,
      createdAt: new Date("2026-01-02T12:00:00Z"),
      taskId: "task-1",
      needsAttention: true,
    };
    expect(seoRunProgress(workspace, now)).toEqual({
      queued: false,
      needsAttention: true,
      taskId: "task-1",
      share: null,
      minutesLeft: null,
      late: false,
    });
    expect(seoRunAction(workspace)).toMatchObject({
      // The run names the check a press starts; the status says the other one waits.
      label: "runFullAudit",
      needsAttention: true,
      running: true,
    });
    // A Task that waits for its owner before it started is not queued: the card offers its Task at full strength.
    workspace.activeCheck.status = "requested";
    expect(seoRunProgress(workspace, now)).toMatchObject({
      queued: false,
      needsAttention: true,
    });
    expect(seoRunAction(workspace)).toMatchObject({
      queued: false,
      needsAttention: true,
    });
    // Nor is it late: it waits for the owner, so "longer than usual" would blame the agent.
    expect(
      seoRunProgress(workspace, new Date("2026-01-02T16:00:00Z")),
    ).toMatchObject({ needsAttention: true, late: false });
  });

  it("estimates a full audit from its selected pages and the pages it adds, also after shorter earlier audits", () => {
    const workspace = seoTestWorkspace();
    workspace.analyses = [
      {
        id: "a1",
        kind: "audit_full",
        status: "running",
        taskId: null,
        pageIds: workspace.scope.pageIds,
        scopeVersion: 2,
        createdAt: new Date("2026-01-02T12:00:00Z"),
      },
    ];
    const now = new Date("2026-01-02T12:10:00Z");
    const run = (seconds: number) => ({
      observationId: `audit_full:${seconds}`,
      kind: "audit_full",
      observedAt: new Date("2026-01-01T12:00:00Z"),
      issues: 0,
      seconds,
    });
    // One selected page and four added pages: 50 minutes. 10 minutes are gone.
    const first = {
      queued: false,
      needsAttention: false,
      taskId: null,
      share: 0.2,
      minutesLeft: 40,
      late: false,
    };
    expect(seoRunProgress(workspace, now)).toEqual(first);
    // An audit from before the added pages was shorter. It does not shorten the estimate.
    workspace.runs = [run(300), run(400), run(2900)];
    expect(seoRunProgress(workspace, now)).toEqual(first);
    // Audits that usually take longer than the estimate of the pages do lengthen it.
    workspace.runs = [run(3600), run(3600), run(300)];
    expect(seoRunProgress(workspace, now)).toMatchObject({ minutesLeft: 50 });
    // Ten selected pages leave no room for an added page: 2850 seconds for the pages, 1200 after them.
    workspace.runs = [];
    workspace.analyses[0].pageIds = Array.from(
      { length: 10 },
      () => workspace.scope.pageIds[0],
    );
    expect(seoRunProgress(workspace, now)).toMatchObject({ minutesLeft: 58 });
  });

  it.each(["requested", "running"] as const)(
    "keeps polling a %s check after three hours and lets a new check start, without estimating progress",
    (status) => {
      const workspace = seoTestWorkspace();
      const started = new Date("2026-01-02T12:00:00Z");
      const check = {
        kind: "audit_full" as const,
        status,
        pageIds: workspace.scope.pageIds,
        createdAt: started,
      };
      workspace.analyses = [
        { ...check, id: "a1", taskId: null, scopeVersion: 2 },
      ];
      workspace.activeCheck = {
        ...check,
        analysisId: "a1",
        taskId: null,
        needsAttention: false,
      };
      const now = new Date(started.getTime() + 180 * 60_000);
      vi.setSystemTime(now);

      expect(seoRunningCheck(workspace) !== null).toBe(true);
      // A check in flight does not hold back a check the reader starts.
      expect(seoRunAction(workspace)?.ready).toBe(true);
      expect(seoRunProgress(workspace, now)).toEqual({
        queued: status === "requested",
        needsAttention: false,
        taskId: null,
        share: null,
        minutesLeft: null,
        late: true,
      });
      // An authoritative open slot overrides a stale projected analysis.
      workspace.activeCheck = null;
      expect(seoRunningCheck(workspace) !== null).toBe(false);
      expect(seoRunAction(workspace)?.ready).toBe(true);
    },
  );

  it("keeps reading while a completed Task's report is still on its way", () => {
    const workspace = seoTestWorkspace();
    const started = new Date("2026-01-02T12:00:00Z");
    const now = new Date(started.getTime() + 30 * 60_000);
    // Core frees the slot when the Task completes; the check runs until its report is imported.
    workspace.activeCheck = null;
    workspace.analyses = [
      {
        id: "a1",
        kind: "audit_full",
        status: "running",
        taskId: "task-1",
        pageIds: workspace.scope.pageIds,
        scopeVersion: 2,
        createdAt: started,
      },
    ];
    expect(seoRunningCheck(workspace) !== null).toBe(false);
    expect(seoWorkspacePolls(workspace, now)).toBe(true);

    workspace.analyses = [];
    workspace.analysisBatches = [
      {
        id: "batch-1",
        state: "running",
        startedAt: started,
        checks: [
          {
            analysisId: "b1",
            kind: "audit_full",
            status: "running",
            taskId: "task-2",
            needsAttention: false,
            pageIds: ["page-b"],
            focusPageId: "page-b",
            savedAt: null,
            issues: null,
          },
        ],
      },
    ];
    expect(seoWorkspacePolls(workspace, now)).toBe(true);
    // A report that never arrives stops the reads after three hours.
    expect(
      seoWorkspacePolls(workspace, new Date(started.getTime() + 180 * 60_000)),
    ).toBe(false);
    workspace.analysisBatches[0].checks[0].status = "completed";
    expect(seoWorkspacePolls(workspace, now)).toBe(false);
  });

  it("waits for the owner's check when the filter hides the entire batch", () => {
    const workspace = seoTestWorkspace();
    workspace.activeCheck = {
      analysisId: "b",
      kind: "page_check",
      status: "running",
      pageIds: ["page-b"],
      createdAt: new Date("2026-01-02T12:00:00Z"),
      taskId: null,
      needsAttention: false,
    };

    expect(seoRunningCheck(workspace) !== null).toBe(true);
    // A check in flight does not hold back a check the reader starts.
    expect(seoRunAction(workspace)?.ready).toBe(true);
    expect(seoRunningCheck(workspace)).toMatchObject({
      id: "b",
      status: "running",
      pageIds: ["page-b"],
    });
  });

  it("keeps a check whose Task waits for the reader in the slot, with its Task", () => {
    const workspace = seoTestWorkspace();
    workspace.activeCheck = {
      analysisId: "b",
      kind: "audit_full",
      status: "requested",
      pageIds: ["page-b"],
      createdAt: new Date("2026-01-02T12:00:00Z"),
      taskId: "task-b",
      needsAttention: true,
    };
    // A check in flight does not hold back a check the reader starts.
    expect(seoRunAction(workspace)?.ready).toBe(true);
    expect(seoRunningCheck(workspace)).toMatchObject({
      id: "b",
      taskId: "task-b",
      needsAttention: true,
    });
    // An older response without Core's check knows no Task status: no attention.
    workspace.activeCheck = undefined;
    workspace.analyses = [
      {
        id: "a1",
        kind: "page_check",
        status: "requested",
        taskId: "task-a",
        pageIds: workspace.scope.pageIds,
        scopeVersion: 2,
        createdAt: new Date("2026-01-02T12:00:00Z"),
      },
    ];
    expect(seoRunningCheck(workspace)).toMatchObject({
      id: "a1",
      taskId: null,
      needsAttention: false,
    });
  });

  it("never shows a failed check that holds the slot as running", () => {
    const workspace = seoTestWorkspace();
    workspace.activeCheck = {
      analysisId: "b",
      kind: "page_check",
      status: "failed",
      pageIds: ["page-b"],
      createdAt: new Date("2026-01-02T12:00:00Z"),
      taskId: "task-b",
      needsAttention: false,
    };
    expect(seoRunningCheck(workspace)).toMatchObject({ needsAttention: true });
    expect(seoRunAction(workspace)).toMatchObject({
      label: "runFullAudit",
      needsAttention: true,
      ready: true,
    });
    expect(
      seoRunProgress(workspace, new Date("2026-01-02T12:05:00Z")),
    ).toMatchObject({ needsAttention: true, queued: false, share: null });
  });

  it("speaks for the whole Audit, so a page, date or channel filter ends it", () => {
    const none = {
      from: null,
      to: null,
      pageId: null,
      scopeId: null,
      channel: null,
    };
    expect(seoSetup(seoTestWorkspace(), none, true)).not.toBeNull();
    for (const key of ["from", "to", "pageId", "scopeId", "channel"] as const)
      expect(
        seoSetup(seoTestWorkspace(), { ...none, [key]: "x" }, true),
      ).toBeNull();
  });

  it("shows a check in flight, and asks again after the newest check failed", () => {
    const workspace = seoTestWorkspace();
    const analysis = {
      id: "a1",
      kind: "page_check" as const,
      status: "running" as const,
      taskId: null,
      pageIds: workspace.scope.pageIds,
      scopeVersion: 2,
      createdAt: new Date("2026-01-02T12:00:00Z"),
    };
    const failedAt = (date: string) => ({
      ...analysis,
      id: "a2",
      status: "failed" as const,
      createdAt: new Date(date),
    });
    workspace.analyses = [analysis];
    expect(seoSetup(workspace, undefined, true)).toMatchObject({
      check: "running",
      next: null,
      failed: false,
    });
    // A check that Core accepted and has not started is in flight too.
    workspace.analyses = [{ ...analysis, status: "requested" }];
    expect(seoSetup(workspace, undefined, true)?.check).toBe("running");
    // The newest check in flight is the one the card dates.
    workspace.analyses = [
      analysis,
      { ...analysis, id: "a3", createdAt: new Date("2026-01-04T12:00:00Z") },
    ];
    expect(seoRunningCheck(workspace)?.id).toBe("a3");
    // A batch starts several checks: a running full audit leads a newer waiting page check, then the id decides.
    const inBatch = (
      id: string,
      kind: "audit_full" | "page_check",
      status: "requested" | "running",
    ) => ({ ...analysis, id, kind, status });
    const ids = (...analyses: ReturnType<typeof inBatch>[]) => {
      workspace.analyses = analyses;
      const forward = seoRunningCheck(workspace)?.id;
      workspace.analyses = analyses.toReversed();
      expect(seoRunningCheck(workspace)?.id).toBe(forward);
      return forward;
    };
    expect(
      ids(
        {
          ...inBatch("check", "page_check", "requested"),
          createdAt: new Date("2026-01-04T13:00:00Z"),
        },
        inBatch("audit", "audit_full", "running"),
      ),
    ).toBe("audit");
    expect(
      ids(
        inBatch("check", "page_check", "running"),
        inBatch("audit", "audit_full", "running"),
      ),
    ).toBe("audit");
    expect(
      ids(
        inBatch("audit-b", "audit_full", "requested"),
        inBatch("audit-a", "audit_full", "requested"),
      ),
    ).toBe("audit-a");
    // A newer failed check is no news while another check runs.
    workspace.analyses = [failedAt("2026-01-03T12:00:00Z"), analysis];
    expect(seoSetup(workspace, undefined, true)).toMatchObject({
      check: "running",
      failed: false,
    });
    // The newest check decides, in whatever order Core lists them.
    workspace.analyses = [
      failedAt("2026-01-03T12:00:00Z"),
      { ...analysis, status: "completed" },
    ];
    expect(seoSetup(workspace, undefined, true)).toMatchObject({
      check: "next",
      failed: true,
    });
    workspace.analyses = [
      failedAt("2026-01-01T12:00:00Z"),
      { ...analysis, status: "completed" },
    ];
    expect(seoSetup(workspace, undefined, true)).toMatchObject({
      check: "next",
      failed: false,
    });
  });

  it("ends once a check saved a result, and for a reader who cannot edit", () => {
    const readOnly = seoTestWorkspace();
    readOnly.availableActions.canEdit = false;
    expect(seoSetup(readOnly, undefined, true)).toBeNull();
    const checked = seoTestWorkspace();
    checked.observations = [{} as (typeof checked.observations)[number]];
    expect(seoSetup(checked, undefined, true)).toBeNull();
  });
});
