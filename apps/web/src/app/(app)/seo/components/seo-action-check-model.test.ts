import type {
  ProjectSeoAction,
  ProjectSeoRun,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";
import {
  seoFixCheckOutcome,
  seoFixCheckReceipt,
  seoFixCheckTarget,
} from "./seo-action-check-model";
import { seoTestObservation, seoTestWorkspace } from "./seo-test-fixture";

const OBSERVATION = "5b0f4c1e-4a55-4a43-9a41-0f2f4f7f2b10";
const FINDING = `${OBSERVATION}:f1`;

function fix(patch: Partial<ProjectSeoAction> = {}): ProjectSeoAction {
  return {
    id: "a1",
    observationId: OBSERVATION,
    pageUrl: "https://example.com/",
    findingIds: [FINDING],
    title: "Add a title",
    why: "The page has no title.",
    effort: "low",
    expectedEffect: "Search results name the page.",
    edit: null,
    taskId: null,
    status: "recommended",
    kind: "fix",
    evidence: [],
    ...patch,
  };
}

/** A workspace with one finding of a rule on the page, read by the check that proposed the fix. */
function checked(rowId: string, patch: Partial<ProjectSeoWorkspace> = {}) {
  const workspace = seoTestWorkspace();
  const observation = seoTestObservation(workspace);
  workspace.observations = [observation];
  workspace.findings = [
    {
      id: FINDING,
      observationId: OBSERVATION,
      pageUrl: "https://example.com/",
      device: null,
      rowId,
      title: "Missing title",
      severity: "major",
      evidence: [],
      sourceRef: "",
      observedAt: observation.observedAt,
    },
  ];
  return Object.assign(workspace, patch);
}

describe("seoFixCheckTarget", () => {
  it("names the page and the market of the check that found a fix the free HTML check can read", () => {
    const workspace = checked("O-02");
    workspace.observations[0].countryCode = "DE";
    workspace.observations[0].languageCode = "de";
    const target = seoFixCheckTarget(fix(), workspace);
    expect(target).toEqual({
      ok: true,
      page: workspace.pages[0],
      countryCode: "DE",
      languageCode: "de",
    });
  });

  it("reads every rule the free check covers", () => {
    for (const row of [
      "AC-01",
      "AC-05",
      "AC-07",
      "AC-08",
      "AC-09",
      "AC-10",
      "AC-11",
      "AC-12",
      "O-06",
      "O-07",
      "O-09",
      "O-10",
      "O-15",
      "SD-01",
    ])
      expect(seoFixCheckTarget(fix(), checked(row)).ok, row).toBe(true);
  });

  it("refuses a fix whose rule needs a rendered or a paid check", () => {
    expect(seoFixCheckTarget(fix(), checked("P-06"))).toEqual({
      ok: false,
      reason: "rules",
    });
  });

  it("refuses a fix with one finding the free check cannot read", () => {
    const workspace = checked("O-02");
    workspace.actions = [fix()];
    workspace.findings.push({
      ...workspace.findings[0],
      id: `${OBSERVATION}:f2`,
      rowId: "P-06",
    });
    expect(
      seoFixCheckTarget(
        fix({ findingIds: [FINDING, `${OBSERVATION}:f2`] }),
        workspace,
      ),
    ).toEqual({ ok: false, reason: "rules" });
  });

  it("refuses a finding of another page, another check, or none at all", () => {
    const otherPage = checked("O-02");
    otherPage.findings[0].pageUrl = "https://example.com/other/";
    expect(seoFixCheckTarget(fix(), otherPage)).toEqual({
      ok: false,
      reason: "rules",
    });
    const otherCheck = checked("O-02");
    otherCheck.findings[0].observationId = "another-check";
    expect(seoFixCheckTarget(fix(), otherCheck)).toEqual({
      ok: false,
      reason: "rules",
    });
    expect(seoFixCheckTarget(fix({ findingIds: [] }), checked("O-02"))).toEqual(
      {
        ok: false,
        reason: "rules",
      },
    );
  });

  it("requires evidence for every finding and a usable language for the recheck", () => {
    const workspace = checked("O-02");
    const action = fix();
    expect(
      seoFixCheckTarget(
        { ...action, findingIds: [...action.findingIds, "unavailable"] },
        workspace,
      ),
    ).toEqual({
      ok: false,
      reason: "rules",
    });
    workspace.observations[0].languageCode = "en-US";
    expect(seoFixCheckTarget(action, workspace)).toEqual({
      ok: false,
      reason: "market",
    });
  });

  it("refuses without the market of the check that found the fix: Core keys the issue by it", () => {
    expect(
      seoFixCheckTarget(fix(), checked("O-02", { observations: [] })),
    ).toEqual({
      ok: false,
      reason: "market",
    });
    const unpriced = checked("O-02");
    unpriced.observations[0].countryCode = null;
    expect(seoFixCheckTarget(fix(), unpriced)).toEqual({
      ok: false,
      reason: "market",
    });
    const unknown = checked("O-02");
    unknown.observations[0].countryCode = "XX";
    expect(seoFixCheckTarget(fix(), unknown)).toEqual({
      ok: false,
      reason: "market",
    });
  });

  it("refuses a page the workspace no longer holds, a closed fix, and a suggestion", () => {
    expect(seoFixCheckTarget(fix(), checked("O-02", { pages: [] }))).toEqual({
      ok: false,
      reason: "page",
    });
    for (const status of ["canceled", "failed"] as const)
      expect(seoFixCheckTarget(fix({ status }), checked("O-02"))).toEqual({
        ok: false,
        reason: "closed",
      });
    expect(
      seoFixCheckTarget(fix({ kind: "opportunity" }), checked("O-02")),
    ).toEqual({ ok: false, reason: "kind" });
  });

  it("keeps a fix with a Task: a fix in place needs no Task to be checked", () => {
    for (const status of ["task_created", "implemented", "verified"] as const)
      expect(
        seoFixCheckTarget(fix({ status, taskId: "task-1" }), checked("O-02"))
          .ok,
        status,
      ).toBe(true);
  });
});

describe("check fix receipt", () => {
  function receiptFixture() {
    const before = checked("O-02");
    const action = fix();
    const target = seoFixCheckTarget(action, before);
    if (!target.ok) throw new Error("Expected a recheck target");
    const taskId = "recheck-task";
    const observation = {
      ...before.observations[0],
      id: "recheck-observation",
      sourceTaskId: taskId,
      observedAt: new Date("2026-01-04T12:00:00Z"),
    };
    const after: ProjectSeoWorkspace = {
      ...before,
      observations: [observation, ...before.observations],
      analyses: [
        {
          id: "recheck-analysis",
          kind: "page_check",
          status: "completed",
          taskId,
          pageIds: [target.page.id],
          scopeVersion: before.scope.version,
          createdAt: new Date("2026-01-04T11:59:00Z"),
        },
      ],
    };
    const receipt = () =>
      seoFixCheckReceipt(action, target, before, after.analyses);
    return { action, after, before, observation, receipt };
  }

  it("reports a completed page check when the action disappears without an explicit result", () => {
    const { after, receipt } = receiptFixture();
    const json = JSON.parse(JSON.stringify(after));
    expect(seoFixCheckOutcome(receipt()!, json)).toBe("completed");
  });

  it("reports the tracked completion when the historical range hides the report", () => {
    const { after, before, receipt } = receiptFixture();
    before.scope = { ...before.scope, to: "2026-01-03" };
    const tracked = receipt()!;
    const historical = {
      ...after,
      scope: before.scope,
      observations: before.observations,
    };
    expect(seoFixCheckOutcome(tracked, historical)).toBe("completed");
    expect(
      seoFixCheckOutcome(tracked, {
        ...historical,
        analyses: [{ ...after.analyses[0], status: "running" }],
      }),
    ).toBe("waiting");
    expect(
      seoFixCheckOutcome(tracked, {
        ...historical,
        analyses: [{ ...after.analyses[0], status: "failed" }],
      }),
    ).toBe("gone");
    expect(
      seoFixCheckOutcome(tracked, {
        ...historical,
        analyses: [{ ...after.analyses[0], taskId: "another-task" }],
      }),
    ).toBe("waiting");
  });

  it("does not pick a task when the mutation response contains two new page checks", () => {
    const { action, after, before } = receiptFixture();
    const target = seoFixCheckTarget(action, before);
    if (!target.ok) throw new Error("Expected a recheck target");
    expect(
      seoFixCheckReceipt(action, target, before, [
        ...after.analyses,
        {
          ...after.analyses[0],
          id: "another-analysis",
          taskId: "another-task",
        },
      ]),
    ).toBeNull();
  });

  it("does not treat another Task's report or another selection as the recheck", () => {
    const { after, observation, receipt } = receiptFixture();
    const tracked = receipt()!;
    const otherReport = [{ ...observation, sourceTaskId: "another-task" }];
    expect(
      seoFixCheckOutcome(tracked, { ...after, observations: otherReport }),
    ).toBe("completed");
    expect(
      seoFixCheckOutcome(tracked, {
        ...after,
        observations: otherReport,
        analyses: [{ ...after.analyses[0], status: "running" }],
      }),
    ).toBe("waiting");
    expect(
      seoFixCheckOutcome(tracked, {
        ...after,
        scope: { ...after.scope, version: after.scope.version + 1 },
      }),
    ).toBe("gone");
  });

  it("reports a fix only when Core identifies the exact issue and original run", () => {
    const { after, before, observation, receipt } = receiptFixture();
    const tracked = receipt()!;
    const diff: NonNullable<ProjectSeoRun["runDiff"]> = {
      from: before.observations[0].observedAt,
      to: observation.observedAt,
      comparable: true,
      new: [],
      newCount: 0,
      fixed: [
        {
          rowId: "O-02",
          title: "Missing title",
          pageUrl: "https://example.com/",
          device: null,
          severity: "major",
        },
      ],
      fixedCount: 1,
      stillOpen: [],
      stillOpenCount: 0,
      notCheckedAgain: 0,
      notCheckedBefore: 0,
      numbers: {
        issues: { from: 1, to: 0 },
        moves: [],
        moveCount: 0,
        pageLinks: [],
      },
    };
    after.runs = [
      {
        observationId: observation.id,
        kind: observation.kind,
        observedAt: observation.observedAt,
        issues: 0,
        seconds: 60,
        runDiff: diff,
      },
    ];
    expect(seoFixCheckOutcome(tracked, after)).toBe("fixed");
    diff.fixed[0].device = "desktop";
    expect(seoFixCheckOutcome(tracked, after)).toBe("completed");
    diff.fixed[0].device = null;
    diff.from = new Date("2026-01-02T12:00:00Z");
    expect(seoFixCheckOutcome(tracked, after)).toBe("completed");
  });

  it("uses the action's explicit result only when the linked check decided it", () => {
    const { action, after, before, observation, receipt } = receiptFixture();
    after.actions = [
      {
        ...action,
        lastCheckResult: "failing",
        lastCheckAt: before.observations[0].observedAt,
      },
    ];
    const tracked = receipt()!;
    expect(seoFixCheckOutcome(tracked, after)).toBe("completed");
    after.actions[0].lastCheckAt = observation.observedAt;
    expect(seoFixCheckOutcome(tracked, after)).toBe("failing");
  });
});
