import type {
  ProjectSeoAction,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import {
  SEO_ISSUE_SEVERITY_NAMES,
  type SeoIssueSeverity,
} from "./seo-overview-model";

type Report = ProjectSeoWorkspace["observations"][number];
type Status = ProjectSeoAction["status"];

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
  workspace: Pick<ProjectSeoWorkspace, "actions">,
  report: Report | undefined,
  severity: (action: ProjectSeoAction) => SeoIssueSeverity | null,
) {
  const plan = report?.auditPlan;
  if (!report || !plan?.summary || !plan.steps?.length) return null;
  // A dismissed action is no recommendation: its step stays as text, as for an action a later check replaced.
  const byId = new Map(
    workspace.actions
      .filter(
        (action) =>
          action.observationId === report.id && action.dismissed !== true,
      )
      .map((action) => [action.id, action]),
  );
  const linked = new Set<ProjectSeoAction>();
  const steps = plan.steps.map((step) => {
    // Linked fixes can be verified before the requested measurement has taken place.
    const actions = (step.kind === "measure" ? [] : step.actionIds).flatMap(
      (id) => {
        // A later check can replace an action. Its step then stays as text.
        const action = byId.get(id);
        if (!action || (step.pageUrl && action.pageUrl !== step.pageUrl))
          return [];
        linked.add(action);
        return [action];
      },
    );
    const severities = new Set(actions.map(severity));
    return {
      ...step,
      actions,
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
  return {
    summary: plan.summary,
    strategy: plan.strategy,
    steps,
    /** The actions that wait for the reader and that no step names. */
    rest: workspace.actions.filter(
      (action) =>
        WAITING.has(action.status) &&
        action.dismissed !== true &&
        !linked.has(action),
    ).length,
  };
}
export type SeoPlanMessageModel = NonNullable<
  ReturnType<typeof seoPlanMessage>
>;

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
