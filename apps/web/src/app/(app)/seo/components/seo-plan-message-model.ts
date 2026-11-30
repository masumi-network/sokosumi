import type {
  ProjectSeoAction,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import {
  SEO_ISSUE_SEVERITY_NAMES,
  type SeoIssueSeverity,
} from "./seo-overview-model";
import {
  type SeoReviewTarget,
  seoReviewKey,
  seoReviewTargetId,
} from "./seo-review-dismissals";

type Report = ProjectSeoWorkspace["observations"][number];
type PlanStep = NonNullable<Report["auditPlan"]>["steps"][number];
type Status = ProjectSeoAction["status"];
/** The worker's rating of a step; absent on plans written before it rated steps. */
export type SeoPlanPriority = NonNullable<
  NonNullable<Report["auditPlan"]>["steps"][number]["priority"]
>;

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
 * report without a written plan: a plan needs its summary to read as one text.
 */
export function seoPlanMessage(
  workspace: Pick<ProjectSeoWorkspace, "actions" | "reviewDismissals">,
  report: Report | undefined,
  severity: (action: ProjectSeoAction) => SeoIssueSeverity | null,
) {
  const plan = report?.auditPlan;
  if (!report || !plan?.summary || !plan.steps?.length) return null;
  const dismissed = new Set(
    (workspace.reviewDismissals ?? []).map(seoReviewKey),
  );
  const byId = new Map(
    workspace.actions
      .filter((action) => action.observationId === report.id)
      .map((action) => [action.id, action]),
  );
  const linked = new Set<ProjectSeoAction>();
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
    const actions = backing.filter((action) => action.dismissed !== true);
    const single =
      step.kind !== "measure" && backing.length === 1 ? backing[0] : null;
    const planTarget = seoPlanStepTarget(report, index);
    const review: SeoPlanStepReview = single
      ? { kind: "action", action: single }
      : { kind: "plan_step", target: planTarget };
    const stepDismissed = single
      ? single.dismissed === true
      : dismissed.has(seoReviewKey(planTarget));
    if (!stepDismissed) for (const action of backing) linked.add(action);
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
  // The actions of this report that wait for the reader and that no step of the plan names, worst issue first.
  const remaining = workspace.actions
    .filter(
      (action) =>
        action.observationId === report.id &&
        WAITING.has(action.status) &&
        action.dismissed !== true &&
        !linked.has(action),
    )
    .map((action) => ({ action, severity: severity(action) }))
    .toSorted(
      (a, b) => actionSeverityRank(b.severity) - actionSeverityRank(a.severity),
    );
  return {
    summary: plan.summary,
    strategy: plan.strategy,
    steps: steps.filter((step) => !step.dismissed),
    dismissedSteps: steps.filter((step) => step.dismissed),
    remaining,
  };
}

/** The worst issue first, as the Actions tab orders its rows; an action from search data alone counts last. */
function actionSeverityRank(severity: SeoIssueSeverity | null) {
  return severity
    ? SEO_ISSUE_SEVERITY_NAMES.length -
        SEO_ISSUE_SEVERITY_NAMES.indexOf(severity)
    : 0;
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

/**
 * What the plan leads with: two sentences, the evidence first and the direction it points, each from its own
 * text. A text alone leads with two of its own sentences. The rest of both goes under the fold.
 */
export function seoPlanLead(summary: string, strategy: string | undefined) {
  const evidence = seoPlanSentences(summary, 1);
  const direction = seoPlanSentences(strategy ?? "", 1);
  if (!direction.lead) {
    const own = seoPlanSentences(summary, 2);
    return { lead: own.lead, summaryRest: own.rest, directionRest: "" };
  }
  if (!evidence.lead) {
    const own = seoPlanSentences(strategy ?? "", 2);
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
