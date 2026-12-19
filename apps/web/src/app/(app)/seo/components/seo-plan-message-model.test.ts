import type {
  ProjectSeoAction,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import { expect, it } from "vitest";
import {
  seoActionHeldReason,
  seoPlanCleanText,
  seoPlanExcerpt,
  seoPlanIsMechanicalFallback,
  seoPlanLead,
  seoPlanMessage,
  seoPlanReasoning,
} from "./seo-plan-message-model";
import { seoTestObservation, seoTestWorkspace } from "./seo-test-fixture";

type Plan = NonNullable<
  ProjectSeoWorkspace["observations"][number]["auditPlan"]
>;
const data = seoTestWorkspace();
const step = (over: Partial<Plan["steps"][number]> = {}) => ({
  action: "Give the page one price",
  why: "The markup and the page show two prices.",
  nextCheck: "The next audit reads one price.",
  actionIds: [],
  ...over,
});
const report = (plan: Partial<Plan> = {}) => ({
  ...seoTestObservation(data),
  kind: "audit_full",
  auditPlan: {
    summary: "The audit found two prices on the page.",
    steps: [step()],
    ...plan,
  },
});
const action = (
  id: string,
  over: Partial<ProjectSeoAction> = {},
): ProjectSeoAction => ({
  id,
  observationId: seoTestObservation(data).id,
  pageUrl: data.pages[0].url,
  findingIds: [],
  title: `Action ${id}`,
  why: "",
  effort: "low",
  expectedEffect: "",
  edit: null,
  taskId: null,
  status: "recommended",
  kind: "fix",
  evidence: [],
  ...over,
});
const none = () => null;

it("keeps both prices together in a short lead and preserves an unsplittable explanation in the fold", () => {
  const prices = "The markup says $9.99. The page shows $6.49.";
  const explanation =
    "Compare the offer, locale, stock status and billing period on each page before changing "
      .repeat(3)
      .trimEnd() + ".";
  expect(seoPlanExcerpt(prices + " " + explanation)).toEqual({
    lead: prices,
    rest: explanation,
  });
  expect(seoPlanExcerpt(explanation)).toEqual({ lead: "", rest: explanation });
});

it("uses the fallback when a saved plan has a summary but no steps", () => {
  expect(
    seoPlanMessage({ actions: [] }, report({ steps: [] }), none),
  ).toBeNull();
});

it("shows no written plan for a report without one, or without its summary", () => {
  expect(seoPlanMessage({ actions: [] }, undefined, none)).toBeNull();
  expect(
    seoPlanMessage({ actions: [] }, seoTestObservation(data), none),
  ).toBeNull();
  expect(
    seoPlanMessage({ actions: [] }, report({ summary: undefined }), none),
  ).toBeNull();
});

it("reads a plan with a thesis and no summary, and shows a repeated fact once", () => {
  const message = seoPlanMessage(
    { actions: [] },
    report({
      summary: undefined,
      thesis: "One price first, then the guides.",
      insights: [
        { fact: "2 prices on 1 page", source: "crawl" },
        { fact: "2 prices on 1 page", source: "search_console" },
      ],
    }),
    none,
  );
  expect(message).toMatchObject({
    summary: "",
    thesis: "One price first, then the guides.",
    insights: [{ fact: "2 prices on 1 page", source: "crawl" }],
  });
});

it("gives a step the actions of its own report only, and keeps a step whose action is gone", () => {
  const own = action("1");
  const other = action("1", { observationId: "another-report" });
  const message = seoPlanMessage(
    { actions: [other, own] },
    report({
      steps: [
        step({ actionIds: ["1"] }),
        step({ action: "Gone", actionIds: ["9"] }),
      ],
    }),
    none,
  );
  expect(message?.steps[0].actions).toEqual([own]);
  expect(message?.steps[1]).toMatchObject({ action: "Gone", actions: [] });
});

it("keeps a dismissed action out of its step and out of the count of the rest", () => {
  const gone = { ...action("1"), dismissed: true };
  const rest = { ...action("2"), dismissed: true };
  const message = seoPlanMessage(
    { actions: [gone, rest, action("3")] },
    report({ steps: [step({ actionIds: ["1"] })] }),
    none,
  );
  expect(message?.steps).toEqual([]);
  expect(message?.dismissedSteps).toHaveLength(1);
  expect(message?.remaining.length).toBe(1);
});

it("rates a step by the worst issue its actions fix", () => {
  const actions = [action("1"), action("2"), action("3")];
  const message = seoPlanMessage(
    { actions },
    report({
      steps: [step({ actionIds: ["1", "2"] }), step({ actionIds: ["3"] })],
    }),
    (row) => (row.id === "1" ? "minor" : row.id === "2" ? "critical" : null),
  );
  expect(message?.steps.map((row) => row.severity)).toEqual(["critical", null]);
});

it("gives a step only the actions it names that are on its own page", () => {
  const home = action("1", { pageUrl: "https://example.com/" });
  const guide = action("2", {
    pageUrl: "https://example.com/guides/cycle-count",
  });
  const charge = action("3", {
    pageUrl: "https://example.com/features/charge-limit",
  });
  // An older plan named every page's action of one finding under the home step; no other step names them.
  const misplaced = seoPlanMessage(
    { actions: [charge, guide, home] },
    report({
      steps: [
        step({ pageUrl: home.pageUrl, actionIds: ["1", "2", "3"] }),
        step({ pageUrl: guide.pageUrl, actionIds: [] }),
      ],
    }),
    none,
  );
  expect(misplaced?.steps[0].actions).toEqual([home]);
  expect(misplaced?.steps[1].actions).toEqual([]);
  // The wrong-page references stay among the actions no step names.
  expect(misplaced?.remaining.length).toBe(2);
  // The step for the guide's own page places the guide's action where it names it.
  const placed = seoPlanMessage(
    { actions: [charge, guide, home] },
    report({
      steps: [
        step({ pageUrl: home.pageUrl, actionIds: ["1", "2", "3"] }),
        step({ pageUrl: guide.pageUrl, actionIds: ["2"] }),
      ],
    }),
    none,
  );
  expect(placed?.steps[0].actions).toEqual([home]);
  expect(placed?.steps[1].actions).toEqual([guide]);
  expect(placed?.remaining.length).toBe(1);
  // A step that names no page takes every action it names.
  expect(
    seoPlanMessage(
      { actions: [home, guide] },
      report({ steps: [step({ actionIds: ["1", "2"] })] }),
      none,
    )?.steps[0].actions,
  ).toEqual([home, guide]);
});

it("keeps a measurement open when the linked page fix was verified", () => {
  const fix = action("price", { status: "verified" });
  const result = seoPlanMessage(
    { actions: [fix] },
    report({
      steps: [
        step({ kind: "measure", pageUrl: fix.pageUrl, actionIds: [fix.id] }),
      ],
    }),
    () => "critical",
  );
  expect(result?.steps[0]).toMatchObject({
    state: "open",
    severity: null,
    actions: [],
  });
});

it("marks a step done only when each of its actions is on the page, and started once one has a Task", () => {
  const state = (...statuses: ProjectSeoAction["status"][]) =>
    seoPlanMessage(
      { actions: statuses.map((status, i) => action(String(i), { status })) },
      report({
        steps: [step({ actionIds: statuses.map((_, i) => String(i)) })],
      }),
      none,
    )?.steps[0].state;
  expect(state("implemented", "verified")).toBe("done");
  expect(state("implemented", "recommended")).toBe("open");
  expect(state("implemented", "task_created")).toBe("started");
  // A step that names no action is never done.
  expect(state()).toBe("open");
});

it("counts the waiting actions of the report that no step names", () => {
  const actions = [
    action("1"),
    action("2"),
    action("3", { status: "needs_review" }),
    action("4", { status: "implemented" }),
    action("5", { status: "task_created" }),
    // An action of another report is not this plan's to count: the Actions tab lists it on its own.
    action("6", { observationId: "another-report" }),
  ];
  expect(
    seoPlanMessage(
      { actions },
      report({ steps: [step({ actionIds: ["1"] })] }),
      none,
    )?.remaining.length,
  ).toBe(2);
});

it("routes a step's dismissal by what stands behind it", () => {
  const one = action("1");
  const two = action("2");
  const three = action("3");
  const message = seoPlanMessage(
    { actions: [one, two, three] },
    report({
      steps: [
        step({ action: "Measurement", kind: "measure" }),
        step({ actionIds: [] }),
        step({ actionIds: ["1"] }),
        step({ actionIds: ["2", "3"] }),
      ],
    }),
    none,
  );
  expect(message?.steps.map((row) => row.review)).toEqual([
    // A measurement, a step without an action, and one that stands on several actions: a plan step.
    {
      kind: "plan_step",
      target: {
        kind: "plan_step",
        observationId: seoTestObservation(data).id,
        targetId: "0",
      },
    },
    {
      kind: "plan_step",
      target: {
        kind: "plan_step",
        observationId: seoTestObservation(data).id,
        targetId: "1",
      },
    },
    // Exactly one action: the action's own decision, so the Actions tab and the plan agree.
    { kind: "action", action: one },
    {
      kind: "plan_step",
      target: {
        kind: "plan_step",
        observationId: seoTestObservation(data).id,
        targetId: "3",
      },
    },
  ]);
});

it("keeps a Task plan dismissal separate from the public plan for the same report", () => {
  const check = report();
  const workspace = {
    actions: [],
    reviewDismissals: [
      {
        kind: "plan_step" as const,
        observationId: check.id,
        targetId: "task-plan:0",
      },
    ],
  };
  expect(
    seoPlanMessage(workspace, { ...check, auditPlanAudience: "task" }, none)
      ?.dismissedSteps,
  ).toHaveLength(1);
  expect(seoPlanMessage(workspace, check, none)?.dismissedSteps).toHaveLength(
    0,
  );
});

it("moves both dismissed plan steps and dismissed linked actions to the fold", () => {
  const gone = { ...action("1"), dismissed: true };
  const kept = action("2");
  const observationId = seoTestObservation(data).id;
  const message = seoPlanMessage(
    {
      actions: [gone, kept],
      reviewDismissals: [
        { kind: "strategy_action", observationId, targetId: "0" },
        { kind: "plan_step", observationId, targetId: "0" },
      ],
    },
    report({
      steps: [
        step({ action: "Gone", actionIds: [] }),
        step({ action: "Single", actionIds: ["1"] }),
        step({ action: "Kept", actionIds: ["2"] }),
      ],
    }),
    none,
  );
  expect(message?.steps.map((row) => row.action)).toEqual(["Kept"]);
  expect(message?.dismissedSteps[1]).toMatchObject({
    dismissed: true,
    actions: [],
  });
  expect(message?.dismissedSteps.map((row) => row.action)).toEqual([
    "Gone",
    "Single",
  ]);
  // A dismissal of another kind, or of another check, hides nothing.
  expect(
    seoPlanMessage(
      {
        actions: [],
        reviewDismissals: [
          { kind: "plan_step", observationId: "another-check", targetId: "0" },
        ],
      },
      report({ steps: [step({ actionIds: [] })] }),
      none,
    )?.dismissedSteps,
  ).toEqual([]);
});

it("carries the worker's rating, and none for a plan that gave none", () => {
  const message = seoPlanMessage(
    { actions: [] },
    report({
      steps: [
        step({ priority: "high" }),
        step({ priority: "uncertain" }),
        step(),
      ],
    }),
    none,
  );
  expect(message?.steps.map((row) => row.priority)).toEqual([
    "high",
    "uncertain",
    undefined,
  ]);
});

it("keeps for the fold of remaining recommendations the waiting actions no step names, and returns the ones a dismissed compound step stood on", () => {
  const orphanA = action("c1");
  const orphanB = action("c2");
  const linked = action("l");
  const gone = { ...action("g"), dismissed: true };
  const observationId = seoTestObservation(data).id;
  const message = seoPlanMessage(
    {
      actions: [
        orphanA,
        orphanB,
        linked,
        gone,
        action("r"),
        action("x", { status: "task_created" }),
        action("x2", { status: "implemented" }),
        action("x3", { observationId: "another-report" }),
      ],
      reviewDismissals: [{ kind: "plan_step", observationId, targetId: "1" }],
    },
    report({
      steps: [step({ actionIds: ["l"] }), step({ actionIds: ["c1", "c2"] })],
    }),
    (row) => (row.id === "r" ? "critical" : null),
  );
  expect(message?.remaining.map((row) => row.id)).toEqual(["c1", "c2", "r"]);
  expect(message?.remaining.length).toBe(3);
  expect(message?.dismissedSteps.map((row) => row.review)).toEqual([
    {
      kind: "plan_step",
      target: { kind: "plan_step", observationId, targetId: "1" },
    },
  ]);
  // With the compound step in place, the two actions are its and wait nowhere else.
  const kept = seoPlanMessage(
    { actions: [orphanA, orphanB, linked] },
    report({
      steps: [step({ actionIds: ["l"] }), step({ actionIds: ["c1", "c2"] })],
    }),
    none,
  );
  expect(kept?.remaining).toEqual([]);
});

it("leads with the thesis alone and keeps the summary and strategy whole for the fold, without the text the thesis says", () => {
  expect(
    seoPlanLead(
      "The audit found two prices. The page also lacks a title.",
      "Fix the price first.",
      "Fix the price first.",
    ),
  ).toEqual({
    lead: "Fix the price first.",
    summaryRest: "The audit found two prices. The page also lacks a title.",
    directionRest: "",
  });
});

it("leads with the evidence and the direction, one sentence each, and keeps the rest for the fold", () => {
  expect(
    seoPlanLead(
      "The audit found two prices. The page also lacks a title. A third sentence.",
      "Make the page say one thing. Then add the title.",
    ),
  ).toEqual({
    lead: "The audit found two prices. Make the page say one thing.",
    summaryRest: "The page also lacks a title. A third sentence.",
    directionRest: "Then add the title.",
  });
  // A text alone leads with two of its own sentences.
  expect(seoPlanLead("One. Two. Three.", undefined)).toEqual({
    lead: "One. Two.",
    summaryRest: "Three.",
    directionRest: "",
  });
  expect(seoPlanLead("", "One. Two. Three.")).toEqual({
    lead: "One. Two.",
    summaryRest: "",
    directionRest: "Three.",
  });
});

it("keeps the alternative and the revisit note of the plan, and drops a blank or repeated one", () => {
  const alternative = { option: "Rewrite the template", whyNot: "Too wide." };
  const message = seoPlanMessage(
    { actions: [] },
    report({ alternative, revisit: "Look again next month." }),
    none,
  );
  expect(message?.alternative).toEqual(alternative);
  expect(message?.revisit).toBe("Look again next month.");
  expect(seoPlanMessage({ actions: [] }, report(), none)).toMatchObject({
    alternative: undefined,
    revisit: undefined,
  });
  expect(
    seoPlanReasoning({
      summary: "Same words.",
      revisit: " Same words. ",
      alternative: { option: "  ", whyNot: "Too wide." },
    }),
  ).toEqual({ alternative: undefined, revisit: undefined });
  expect(
    seoPlanReasoning({ alternative: { option: "Option", whyNot: " " } })
      .alternative,
  ).toEqual({ option: "Option", whyNot: "" });
});

it("promotes no fix whose only findings the owner dismissed, also when the writer proposes it, and keeps one with other open findings", () => {
  const observationId = seoTestObservation(data).id;
  const favicon = `${observationId}:sn-19`;
  const price = `${observationId}:o-06`;
  const reason = "The favicon is set by the shop platform";
  // The owner dismissed the favicon finding. A dismissal carried from an earlier check reads the same.
  const reviewDismissals = [
    { kind: "finding" as const, observationId, targetId: favicon, reason },
  ];
  const fix = action("fav", { findingIds: [favicon] });
  const both = action("both", { findingIds: [favicon, price] });
  const priced = action("price", { findingIds: [price] });
  // A contrary draft: the writer still names the favicon fix, alone and next to an open one.
  const plan = report({
    strategy: "Fix the favicon first.",
    steps: [
      step({ action: "Add a favicon", actionIds: ["fav"] }),
      step({
        action: "Fix the head",
        why: "The offer markup still needs a price.",
        actionIds: ["fav", "price"],
      }),
      step({ action: "Fix the head and price", actionIds: ["both"] }),
      step({ action: "Recheck", kind: "measure" }),
    ],
  });
  // A fix no step names waits in the fold of the rest only while its finding is open.
  const actions = [
    fix,
    both,
    priced,
    action("orphan", { findingIds: [favicon] }),
  ];
  const message = seoPlanMessage({ actions, reviewDismissals }, plan, none);
  expect(
    message?.steps.map((row) => [row.action, row.actions.map((a) => a.id)]),
  ).toEqual([
    ["Fix the head", ["price"]],
    ["Fix the head and price", ["both"]],
    ["Recheck", []],
  ]);
  expect(message?.summary).toBe("The offer markup still needs a price.");
  expect(message?.strategy).toBeUndefined();
  expect(seoPlanMessage({ actions }, plan, none)?.strategy).toBe(
    "Fix the favicon first.",
  );
  // The step left the plan with its finding: the finding's Restore brings both back, so the plan offers none.
  expect(message?.dismissedSteps).toEqual([]);
  expect(message?.remaining).toEqual([]);
  expect(JSON.stringify(message)).not.toContain(reason);
  // A Task plan for the same report follows the same dismissal.
  const task = {
    ...plan,
    auditPlanAudience: "task" as const,
    sourceTaskId: "task_audit",
  };
  expect(
    seoPlanMessage({ actions, reviewDismissals }, task, none)?.steps.map(
      (row) => row.action,
    ),
  ).toEqual(["Fix the head", "Fix the head and price", "Recheck"]);
  // Restored, or never dismissed (changed evidence carries no dismissal): the fix is a step again.
  const restored = seoPlanMessage({ actions }, plan, none);
  expect(restored?.steps[0]).toMatchObject({
    action: "Add a favicon",
    actions: [fix],
  });
  expect(restored?.remaining.map((row) => row.id)).toEqual(["orphan"]);
  // A fix with a Task stays on its step: the plan shows the work in progress.
  const started = {
    ...fix,
    status: "task_created" as const,
    taskId: "task_fix",
  };
  expect(
    seoPlanMessage({ actions: [started], reviewDismissals }, plan, none)
      ?.steps[0],
  ).toMatchObject({ action: "Add a favicon", state: "started" });
  // A dismissal of another check's finding names another row.
  expect(
    seoPlanMessage(
      {
        actions,
        reviewDismissals: [
          { ...reviewDismissals[0], observationId: "another-report" },
        ],
      },
      plan,
      none,
    )?.steps[0].action,
  ).toBe("Add a favicon");
});

it("orders active levers before held levers, counts active steps per lever, and computes linked keys and remaining severities", () => {
  const fix = action("fix-1", { status: "implemented" });
  const guide = action("guide-1");
  const extraCritical = action("extra-crit");
  const extraMinor = action("extra-min");
  const message = seoPlanMessage(
    { actions: [fix, guide, extraCritical, extraMinor] },
    report({
      levers: [
        { lever: "internal_links", status: "not_now", why: "Already clean." },
        { lever: "foundations", status: "in_plan", why: "Fix offer first." },
        { lever: "content", status: "in_plan", why: "Upgrade cycle guide." },
      ],
      steps: [
        step({ kind: "fix", actionIds: ["fix-1"] }),
        step({ kind: "access", actionIds: [] }),
        step({ kind: "content", actionIds: ["guide-1"] }),
      ],
    }),
    (row) =>
      row.id === "extra-crit"
        ? "critical"
        : row.id === "extra-min"
          ? "minor"
          : null,
  );
  expect(
    message?.levers.map(({ lever, status, why, stepCount, steps }) => ({
      lever,
      status,
      why,
      stepCount,
      stepCountMatches: steps.length === stepCount,
    })),
  ).toEqual([
    {
      lever: "foundations",
      status: "in_plan",
      why: "Fix offer first.",
      stepCount: 2,
      stepCountMatches: true,
    },
    {
      lever: "content",
      status: "in_plan",
      why: "Upgrade cycle guide.",
      stepCount: 1,
      stepCountMatches: true,
    },
    {
      lever: "internal_links",
      status: "not_now",
      why: "Already clean.",
      stepCount: 0,
      stepCountMatches: true,
    },
  ]);
  expect(message?.doneStepCount).toBe(1);
  expect([...(message?.linkedActionKeys ?? [])]).toEqual([
    `${seoTestObservation(data).id}:fix-1`,
    `${seoTestObservation(data).id}:guide-1`,
  ]);
  expect(message?.remainingSeverity).toEqual([
    { severity: "critical", count: 1 },
    { severity: "minor", count: 1 },
  ]);
});

it("strips internal strategy-row telemetry and identifies mechanical fallback openings", () => {
  expect(
    seoPlanCleanText(
      "Follow these 7 steps in order. The audit found matching monthly search history for 14 of 45 strategy rows.",
    ),
  ).toBe("Follow these 7 steps in order.");
  expect(
    seoPlanIsMechanicalFallback(
      "The audit checked 10 pages.",
      "Follow these 7 steps in order. The audit found matching monthly search history for 14 of 45 strategy rows.",
      undefined,
    ),
  ).toBe(true);
  expect(
    seoPlanIsMechanicalFallback(
      "The audit checked 10 pages.",
      "Follow these 7 steps in order.",
      "Fix the download button above the fold first.",
    ),
  ).toBe(false);
  expect(
    seoPlanIsMechanicalFallback(
      "The audit found two prices on the page.",
      "Follow these 2 steps in order.",
      undefined,
    ),
  ).toBe(false);
});

it("gives an action outside the plan the worker's reason for a held area, and the step count for a held one", () => {
  const held = action("links-1", { lever: "internal_links" });
  const inStep = action("links-2", { lever: "internal_links" });
  const active = action("fix-9", { lever: "foundations" });
  const workspace = {
    findings: [],
    observations: [
      report({
        levers: [
          { lever: "internal_links", status: "not_now", why: "Already clean." },
          { lever: "foundations", status: "in_plan", why: "Fix offer first." },
        ],
        steps: [step({ actionIds: ["links-2"] })],
      }),
    ],
  };
  expect(
    [held, inStep, active].map((row) => seoActionHeldReason(workspace, row)),
  ).toEqual([
    { kind: "area", why: "Already clean." },
    null,
    { kind: "later", steps: 1 },
  ]);
});
