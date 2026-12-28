import type {
  ProjectSeoAction,
  ProjectSeoFinding,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import {
  SEO_ISSUE_SEVERITY_NAMES,
  type SeoIssueSeverity,
} from "./seo-overview-model";
import {
  type SeoReviewTarget,
  seoActionFindingsDismissed,
  seoReviewDismissals,
  seoReviewTargetId,
} from "./seo-review-dismissals";
import type { SeoEvidenceAction } from "./seo-worklist-evidence";
import { seoActionKey } from "./use-seo-workspace";

type Report = ProjectSeoWorkspace["observations"][number];
type PlanStep = NonNullable<Report["auditPlan"]>["steps"][number];
type PlanLever = NonNullable<
  NonNullable<Report["auditPlan"]>["levers"]
>[number];
type PlanStepKind = NonNullable<PlanStep["kind"]>;
type Status = ProjectSeoAction["status"];
/** The worker's rating of a step; absent on plans written before it rated steps. */
export type SeoPlanPriority = NonNullable<
  NonNullable<Report["auditPlan"]>["steps"][number]["priority"]
>;

/** Ordered list of strategic focus levers used for both Strategy brief and Actions category filters. */
export const SEO_PLAN_LEVERS = [
  "foundations",
  "content",
  "internal_links",
  "authority",
  "measurement",
] as const;

export type SeoPlanLeverKey = PlanLever["lever"];

/** Maps each strategic lever to the plan step kinds it covers. */
export const SEO_LEVER_STEP_KINDS: Record<
  SeoPlanLeverKey,
  readonly PlanStepKind[]
> = {
  foundations: ["access", "fix"],
  content: ["content"],
  internal_links: ["links"],
  authority: ["offsite"],
  measurement: ["measure"],
};

const CONTENT_ROW_PREFIXES = new Set(["C", "O", "K", "MC", "VA"]);

/** True for a check about the page's content (its text, its topic, its proof), by the prefix of the check's row. */
export function seoIsContentRow(rowId: string): boolean {
  return CONTENT_ROW_PREFIXES.has(rowId.split("-")[0]?.toUpperCase() ?? "");
}
const INTERNAL_LINK_ROW_PREFIXES = new Set(["IL"]);
const AUTHORITY_ROW_PREFIXES = new Set(["BL", "OF", "AU"]);
const MEASUREMENT_ROW_PREFIXES = new Set(["ME", "GA", "SC"]);
const AUTHORITY_STRATEGY_KIND =
  /offsite|promote|outreach|director|list|backlink/i;

/** The strategic focus lever of a plan step: the SEO worker's, else the one owning its kind. */
export function seoPlanStepLever(
  step: Pick<PlanStep, "kind" | "lever">,
): SeoPlanLeverKey | null {
  if (step.lever) return step.lever;
  // Legacy: reports from before seo-bot lever (masumi-network/seo-bot#675). Remove when no shown report predates it.
  const kind = step.kind;
  if (!kind) return null;
  return (
    SEO_PLAN_LEVERS.find((lever) =>
      SEO_LEVER_STEP_KINDS[lever].includes(kind),
    ) ?? null
  );
}

/**
 * Classifies a saved action into one of the 5 strategic focus levers: the SEO worker's lever when the action has
 * one, else its plan-step link (when present), decision kind, linked finding rule prefix, and action kind.
 */
export function seoActionLever(
  action: ProjectSeoAction,
  findings: readonly ProjectSeoFinding[],
  stepLeverByActionKey?: ReadonlyMap<string, SeoPlanLeverKey>,
): SeoPlanLeverKey {
  if (action.lever) return action.lever;
  // Legacy: reports from before seo-bot lever (masumi-network/seo-bot#675). Remove when no shown report predates it.
  const fromPlan = stepLeverByActionKey?.get(seoActionKey(action));
  if (fromPlan) return fromPlan;
  if (action.decision?.kind === "content_opportunity") return "content";
  if (action.decision?.kind === "internal_link_opportunity")
    return "internal_links";
  if (action.decision?.kind === "offer_availability") return "foundations";
  if (action.decision?.kind === "open_strategy_opportunity") return "content";
  if (action.findingIds.length > 0) {
    const linkedIds = new Set(action.findingIds);
    for (const finding of findings) {
      if (
        finding.observationId !== action.observationId ||
        !linkedIds.has(finding.id)
      ) {
        continue;
      }
      const prefix = finding.rowId.split("-")[0]?.toUpperCase() ?? "";
      if (INTERNAL_LINK_ROW_PREFIXES.has(prefix)) return "internal_links";
      if (AUTHORITY_ROW_PREFIXES.has(prefix)) return "authority";
      if (MEASUREMENT_ROW_PREFIXES.has(prefix)) return "measurement";
      if (CONTENT_ROW_PREFIXES.has(prefix)) return "content";
    }
  }
  return action.kind === "fix" ? "foundations" : "content";
}

/** Classifies a worklist evidence recommendation into one of the 5 strategic focus levers. */
export function seoEvidenceLever(action: SeoEvidenceAction): SeoPlanLeverKey {
  if (action.strategy?.lever) return action.strategy.lever;
  // Legacy: reports from before seo-bot lever (masumi-network/seo-bot#675). Remove when no shown report predates it.
  if (
    action.place ||
    action.strategy?.place ||
    AUTHORITY_STRATEGY_KIND.test(action.strategy?.kind ?? "")
  ) {
    return "authority";
  }
  if (action.review?.kind === "page_speed") return "foundations";
  if (action.review?.kind === "site_target") return "internal_links";
  if (
    action.review?.kind === "discovery_action" ||
    action.review?.kind === "property_suggestion"
  ) {
    return "content";
  }
  return action.bucket === "high" ? "foundations" : "content";
}

/** Builds a lookup from action key -> strategic lever for actions already linked to a plan step. */
export function seoStepLeverMap(
  planMessage: SeoPlanMessageModel | null,
): Map<string, SeoPlanLeverKey> {
  const map = new Map<string, SeoPlanLeverKey>();
  if (!planMessage) return map;
  for (const step of [...planMessage.steps, ...planMessage.dismissedSteps]) {
    const lever = seoPlanStepLever(step);
    if (!lever) continue;
    for (const action of step.actions) {
      map.set(seoActionKey(action), lever);
    }
    if (step.review.kind === "action") {
      map.set(seoActionKey(step.review.action), lever);
    }
  }
  return map;
}

export interface SeoPlanLeverSummary extends PlanLever {
  /** Number of active priority steps in this plan that belong to this lever. */
  stepCount: number;
  /** Active priority steps in this plan belonging to this lever, for inline disclosure. */
  steps: SeoPlanMessageStep[];
  /** True when this lever had priority steps in the plan and the user dismissed or settled all of them. */
  allStepsDismissed?: boolean;
}

/**
 * How a reader dismisses a step: a measurement, a step without an action, or one that stands on several
 * actions, as a plan step; a step that stands on exactly one action through that action, so the Actions tab
 * and the plan agree on one decision.
 */
export type SeoPlanStepReview =
  | { kind: "plan_step"; target: SeoReviewTarget }
  | { kind: "action"; action: ProjectSeoAction };

/** An action the reader still has to decide on. */
const WAITING: ReadonlySet<Status> = new Set(["recommended", "needs_review"]);
/** An action whose change is on the page. */
const DONE: ReadonlySet<Status> = new Set(["implemented", "verified"]);

/**
 * The plan the SEO worker wrote for a report, with the actions of the same report each step stands for. A step
 * holds the actions it names, and only those on its own page where it names a page: an older plan named the
 * actions of every page a finding touched under one step, and a guide's fix must not read as part of the home
 * page's. Such an action stays on the Actions tab unless the step for its own page names it too. Null for a
 * report without a written plan: a plan needs its summary or its thesis to read as one text.
 */
export function seoPlanMessage(
  workspace: Pick<ProjectSeoWorkspace, "actions" | "reviewDismissals">,
  report: Report | undefined,
  severity: (action: ProjectSeoAction) => SeoIssueSeverity | null,
) {
  const plan = report?.auditPlan;
  if (
    !report ||
    !(plan?.summary || plan?.thesis?.trim()) ||
    !plan.steps?.length
  )
    return null;
  const dismissed = seoReviewDismissals(workspace);
  const byId = new Map(
    workspace.actions
      .filter((action) => action.observationId === report.id)
      .map((action) => [action.id, action]),
  );
  // Every finding the fix is for was dismissed by the owner, also one carried from an earlier check with the same
  // evidence: it is no recommendation, whatever the plan's writer proposed. A fix with an open finding stays, and
  // so does one with a Task: its work is progress, not a recommendation.
  const settled = (action: ProjectSeoAction) =>
    seoActionFindingsDismissed(action, dismissed);
  const linked = new Set<ProjectSeoAction>();
  // Steps that stand only on such fixes. They leave the plan with their findings, and come back on their Restore.
  const settledSteps = new Set<number>();
  const steps = plan.steps.map((step, index): SeoPlanMessageStep => {
    // Linked fixes can be verified before the requested measurement has taken place.
    const backing = (
      step.kind === "measure" ? [] : [...new Set(step.actionIds)]
    ).flatMap((id) => {
      // A later check can replace an action. Its step then stays as text.
      const action = byId.get(id);
      if (!action || (step.pageUrl && action.pageUrl !== step.pageUrl))
        return [];
      return [action];
    });
    // A dismissed action is no recommendation: its step stays as text, as for an action a later check replaced.
    const actions = backing.filter(
      (action) => action.dismissed !== true && !settled(action),
    );
    const single =
      step.kind !== "measure" && backing.length === 1 ? backing[0] : null;
    const planTarget = seoPlanStepTarget(report, index);
    const review: SeoPlanStepReview = single
      ? { kind: "action", action: single }
      : { kind: "plan_step", target: planTarget };
    const stepDismissed = single
      ? single.dismissed === true
      : dismissed.has(planTarget);
    if (!stepDismissed) for (const action of backing) linked.add(action);
    if (!stepDismissed && backing.length && backing.every(settled))
      settledSteps.add(index);
    const severities = new Set(actions.map(severity));
    return {
      ...step,
      index,
      actions,
      review,
      dismissed: stepDismissed,
      // The worst issue an action of the step fixes.
      severity:
        SEO_ISSUE_SEVERITY_NAMES.find((name) => severities.has(name)) ?? null,
      state:
        actions.length && actions.every((action) => DONE.has(action.status))
          ? ("done" as const)
          : actions.some((action) => action.status === "task_created")
            ? ("started" as const)
            : ("open" as const),
    };
  });
  // The actions of this report that wait for the reader and that no step of the plan names: the Actions tab lists them.
  const remaining = workspace.actions.filter(
    (action) =>
      action.observationId === report.id &&
      WAITING.has(action.status) &&
      action.dismissed !== true &&
      !settled(action) &&
      !linked.has(action),
  );
  const visibleSteps = steps.filter(
    (step) => !step.dismissed && !settledSteps.has(step.index),
  );
  const linkedActionKeys = new Set(
    visibleSteps.flatMap((step) =>
      step.actions.map((action) => seoActionKey(action)),
    ),
  );
  const doneStepCount = visibleSteps.filter(
    (step) => step.state === "done",
  ).length;
  const remainingSeverity = SEO_ISSUE_SEVERITY_NAMES.map((name) => ({
    severity: name,
    count: remaining.filter((action) => severity(action) === name).length,
  })).filter((part) => part.count > 0);
  const rawLevers = plan.levers ?? [];
  const levers: SeoPlanLeverSummary[] = [
    ...rawLevers.filter((lever) => lever.status === "in_plan"),
    ...rawLevers.filter((lever) => lever.status === "not_now"),
  ].map((lever) => {
    const kinds = SEO_LEVER_STEP_KINDS[lever.lever];
    const allLeverSteps = steps.filter(
      (step) => step.kind !== undefined && kinds.includes(step.kind),
    );
    const leverSteps = visibleSteps.filter(
      (step) => step.kind !== undefined && kinds.includes(step.kind),
    );
    // If the user dismissed some steps in an active focus area, keep the area summary grounded in what remains.
    const someDismissed =
      lever.status === "in_plan" && leverSteps.length < allLeverSteps.length;
    const allStepsDismissed =
      lever.status === "in_plan" &&
      allLeverSteps.length > 0 &&
      leverSteps.length === 0;
    const why = allStepsDismissed
      ? ""
      : someDismissed && leverSteps.length > 0
        ? seoPlanExcerpt(leverSteps[0].why).lead || leverSteps[0].action
        : lever.why;
    return {
      ...lever,
      why,
      stepCount: leverSteps.length,
      steps: leverSteps,
      allStepsDismissed,
    };
  });
  // The writer explained the original first move. If step 0 was dismissed or its findings settled, lead with the next active step.
  const leadSettled = settledSteps.has(0) || Boolean(steps[0]?.dismissed);
  return {
    summary: leadSettled ? (visibleSteps[0]?.why ?? "") : (plan.summary ?? ""),
    strategy: leadSettled ? undefined : plan.strategy,
    thesis: leadSettled ? undefined : plan.thesis,
    // A fact the worker repeats under a second source reads once.
    insights: (plan.insights ?? []).filter(
      (insight, index, all) =>
        all.findIndex((other) => other.fact === insight.fact) === index,
    ),
    /** Every lever the worker weighed, active levers first, with active first-wave step counts. */
    levers,
    /** The levers the worker weighed and left out for now, with its reason. */
    leftOut: rawLevers.filter((lever) => lever.status === "not_now"),
    ...seoPlanReasoning(leadSettled ? {} : plan),
    steps: visibleSteps,
    dismissedSteps: steps.filter((step) => step.dismissed),
    remaining,
    linkedActionKeys,
    doneStepCount,
    remainingSeverity,
  };
}

/**
 * The worker's reasoning beyond its summary and strategy: the option it weighed and turned down, and what to
 * look at again later. A blank text, or one the summary or strategy already says, is left out.
 */
export function seoPlanReasoning(
  plan: Pick<
    NonNullable<Report["auditPlan"]>,
    "summary" | "strategy" | "alternative" | "revisit"
  >,
) {
  const said = new Set([plan.summary?.trim(), plan.strategy?.trim()]);
  const own = (text: string | undefined) => {
    const trimmed = text?.trim();
    return trimmed && !said.has(trimmed) ? trimmed : undefined;
  };
  const option = plan.alternative?.option.trim();
  const whyNot = plan.alternative?.whyNot.trim();
  return {
    alternative: option
      ? { option, whyNot: whyNot && whyNot !== option ? whyNot : "" }
      : undefined,
    revisit: own(plan.revisit),
  };
}

export type SeoPlanMessageModel = NonNullable<
  ReturnType<typeof seoPlanMessage>
>;
/** One step of the plan with the actions it stands for, and how the reader dismisses it. */
export interface SeoPlanMessageStep extends PlanStep {
  index: number;
  actions: ProjectSeoAction[];
  review: SeoPlanStepReview;
  dismissed: boolean;
  /** The worst issue an action of the step fixes. */
  severity: SeoIssueSeverity | null;
  state: "done" | "started" | "open";
}

/**
 * Why a step is in the plan, as short tags: the worker rated it high, or every action behind it is low effort.
 * Both come from the audit's own data; a step with neither shows no tag.
 */
export function seoPlanStepReasons(
  step: Pick<SeoPlanMessageStep, "priority" | "actions">,
): ("highPriority" | "quickFix")[] {
  return [
    step.priority === "high" ? ("highPriority" as const) : null,
    step.actions.length > 0 &&
    step.actions.every((action) => action.effort === "low")
      ? ("quickFix" as const)
      : null,
  ].filter((reason) => reason !== null);
}

/**
 * Why an action is outside the plan, where the worker said so: the plan left the action's focus area out for
 * now. The text is the worker's own reason for the area. Null for an action a plan step names, and for an
 * area the plan holds or did not weigh.
 *
 * An action whose area the plan does hold is later work: the plan's steps come first. It gets the step count.
 */
export function seoActionHeldReason(
  data: Pick<ProjectSeoWorkspace, "observations" | "findings">,
  action: ProjectSeoAction,
): { kind: "area"; why: string } | { kind: "later"; steps: number } | null {
  const plan = data.observations.find(
    (row) => row.id === action.observationId,
  )?.auditPlan;
  if (!plan || plan.steps.some((step) => step.actionIds.includes(action.id)))
    return null;
  const lever = seoActionLever(action, data.findings);
  const weighed = plan.levers?.find((row) => row.lever === lever);
  if (!weighed) return null;
  return weighed.status === "not_now"
    ? { kind: "area", why: weighed.why }
    : { kind: "later", steps: plan.steps.length };
}

function seoPlanStepTarget(
  report: Pick<Report, "id" | "auditPlanAudience">,
  stepIndex: number,
): SeoReviewTarget {
  return {
    kind: "plan_step",
    observationId: report.id,
    targetId: seoReviewTargetId.planStep(stepIndex, report.auditPlanAudience),
  };
}

/** The lead of a plan text: its first sentences whole, the rest for the fold. */
export function seoPlanSentences(text: string, count: number) {
  const full = text.trim();
  const parts = Array.from(
    new Intl.Segmenter("en", { granularity: "sentence" }).segment(full),
    (part) => part.segment,
  );
  const lead = parts.slice(0, count).join("").trimEnd();
  return { lead, rest: full.slice(lead.length).trimStart() };
}

const CALIBRATION_TELEMETRY =
  /\s*The audit found matching monthly search history for \d+ of \d+ strategy rows?\.?/gi;
const MECHANICAL_SUMMARY = /^The audit checked \d+ pages?\.$/i;
const MECHANICAL_STRATEGY = /^Follow these \d+ steps? in order\.$/i;

/** Removes internal strategy-row calibration telemetry from legacy saved plan copy. */
export function seoPlanCleanText(text: string | undefined): string {
  if (!text) return "";
  return text
    .replace(CALIBRATION_TELEMETRY, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * True when the stored plan only contains the worker's mechanical code opening
 * ("The audit checked N pages." / "Follow these N steps in order.") without a real thesis.
 */
export function seoPlanIsMechanicalFallback(
  summary: string,
  strategy: string | undefined,
  thesis?: string,
): boolean {
  if (thesis?.trim()) return false;
  const cleanSummary = seoPlanCleanText(summary);
  const cleanStrategy = seoPlanCleanText(strategy);
  const summaryMechanical =
    !cleanSummary || MECHANICAL_SUMMARY.test(cleanSummary);
  const strategyMechanical =
    !cleanStrategy || MECHANICAL_STRATEGY.test(cleanStrategy);
  return summaryMechanical && strategyMechanical;
}

/**
 * What the plan leads with: two sentences, the evidence first and the direction it points, each from its own
 * text. A text alone leads with two of its own sentences. The rest of both goes under the fold.
 * A thesis leads alone: then the summary and the strategy go under the fold whole, unless one says the same.
 */
export function seoPlanLead(
  summary: string,
  strategy: string | undefined,
  thesis?: string,
) {
  const cleanSummary = seoPlanCleanText(summary);
  const cleanStrategy = seoPlanCleanText(strategy);
  const brief = thesis?.trim();
  if (brief) {
    const own = (text: string) => (text && text !== brief ? text : "");
    // The worker's code openings ("The audit checked N pages." / "Follow these N steps in order.") say nothing
    // about the thesis above them, so under a thesis they are left out.
    return {
      lead: brief,
      summaryRest: MECHANICAL_SUMMARY.test(cleanSummary)
        ? ""
        : own(cleanSummary),
      directionRest: MECHANICAL_STRATEGY.test(cleanStrategy)
        ? ""
        : own(cleanStrategy),
    };
  }
  const evidence = seoPlanSentences(cleanSummary, 1);
  const direction = seoPlanSentences(cleanStrategy, 1);
  if (!direction.lead) {
    const own = seoPlanSentences(cleanSummary, 2);
    return { lead: own.lead, summaryRest: own.rest, directionRest: "" };
  }
  if (!evidence.lead) {
    const own = seoPlanSentences(cleanStrategy, 2);
    return { lead: own.lead, summaryRest: "", directionRest: own.rest };
  }
  return {
    lead: `${evidence.lead} ${direction.lead}`,
    summaryRest: evidence.rest,
    directionRest: direction.rest,
  };
}

// Keep whole sentences together, especially two measurements that explain one discrepancy.
const PLAN_LEAD_CHARACTERS = 180;
const sentenceSegments = new Intl.Segmenter("en", { granularity: "sentence" });

export function seoPlanExcerpt(text: string) {
  const full = text.trim();
  if (full.length <= PLAN_LEAD_CHARACTERS) return { lead: full, rest: "" };
  let end = 0;
  for (const { index, segment } of sentenceSegments.segment(full)) {
    const next = index + segment.length;
    if (next > PLAN_LEAD_CHARACTERS) break;
    end = next;
  }
  return {
    lead: full.slice(0, end).trimEnd(),
    rest: full.slice(end).trimStart(),
  };
}

export type SeoPlanStepDiffStatus = "new" | "carried";

export interface SeoPlanComparison {
  statusByIndex: Map<number, SeoPlanStepDiffStatus>;
  added: number;
  carried: number;
  resolved: number;
}

/** Finds the most recent earlier report with a written plan relative to `current` (reports are newest-first). */
export function seoPreviousPlanReport(
  reports: readonly Report[],
  current: Report | undefined,
): Report | undefined {
  if (!current) return undefined;
  const currentIndex = reports.findIndex((row) => row.id === current.id);
  if (currentIndex === -1) return undefined;
  return reports
    .slice(currentIndex + 1)
    .find(
      (row) =>
        Boolean(row.auditPlan?.summary || row.auditPlan?.thesis?.trim()) &&
        Boolean(row.auditPlan?.steps?.length),
    );
}

function normalizeCompareText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function normalizeCompareUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    const path = parsed.pathname.replace(/\/+$/u, "") || "/";
    return `${parsed.hostname.replace(/^www\./i, "").toLowerCase()}${path}${parsed.search}`;
  } catch {
    return value.trim().toLowerCase();
  }
}

/**
 * Compares active priority steps in the current plan against the previous audit's written plan
 * in three precedence passes so weaker fallbacks never steal stronger matches:
 * 1. Shared actionIds, 2. Exact normalized action text, 3. Same (kind, pageUrl) when at least one side lacks actionIds.
 */
export function seoComparePlanSteps(
  currentSteps: readonly SeoPlanMessageStep[],
  previousSteps: readonly SeoPlanMessageStep[],
): SeoPlanComparison {
  const statusByIndex = new Map<number, SeoPlanStepDiffStatus>();
  const matchedCurrent = new Set<number>();
  const matchedPrevious = new Set<number>();

  const claimMatch = (
    predicate: (step: SeoPlanMessageStep, prev: SeoPlanMessageStep) => boolean,
  ) => {
    for (const step of currentSteps) {
      if (matchedCurrent.has(step.index)) continue;
      const matchIdx = previousSteps.findIndex(
        (prev, idx) => !matchedPrevious.has(idx) && predicate(step, prev),
      );
      if (matchIdx !== -1) {
        matchedCurrent.add(step.index);
        matchedPrevious.add(matchIdx);
        statusByIndex.set(step.index, "carried");
      }
    }
  };

  // Pass 1: shared action IDs.
  claimMatch((step, prev) => {
    if (!step.actionIds.length || !prev.actionIds.length) return false;
    const stepActionIds = new Set(step.actionIds);
    return prev.actionIds.some((id) => stepActionIds.has(id));
  });

  // Pass 2: exact normalized action title.
  claimMatch(
    (step, prev) =>
      normalizeCompareText(step.action) === normalizeCompareText(prev.action),
  );

  // Pass 3: same kind + pageUrl only when at least one side has no actionIds (avoids matching disjoint fixes on one URL).
  claimMatch((step, prev) => {
    if (step.actionIds.length > 0 && prev.actionIds.length > 0) return false;
    const stepUrl = normalizeCompareUrl(step.pageUrl);
    return Boolean(
      step.kind &&
        prev.kind === step.kind &&
        stepUrl &&
        normalizeCompareUrl(prev.pageUrl) === stepUrl,
    );
  });

  let added = 0;
  let carried = 0;
  for (const step of currentSteps) {
    if (matchedCurrent.has(step.index)) {
      carried += 1;
    } else {
      statusByIndex.set(step.index, "new");
      added += 1;
    }
  }

  const resolved = Math.max(0, previousSteps.length - matchedPrevious.size);
  return { statusByIndex, added, carried, resolved };
}
