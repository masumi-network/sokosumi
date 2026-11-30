import type { ProjectSeoWorkspace } from "@/schemas/project-seo.schema";
import type { SeoReviewTarget } from "@/schemas/project-seo-review-dismissal.schema";

export type SeoReviewWorkspace = Pick<
  ProjectSeoWorkspace,
  | "actions"
  | "auditSearchConsole"
  | "findings"
  | "observations"
  | "pages"
  | "scope"
  | "siteEvidence"
  | "strategy"
>;

export type SeoReviewCandidate = {
  target: SeoReviewTarget;
  source:
    | { kind: "public" }
    | { kind: "task_plan"; taskId: string }
    | { kind: "index"; taskId: string; receiptHash: string }
    | { kind: "site"; taskId: string }
    | { kind: "search_console"; taskId: string };
};

const GOOD_LCP_MS = 2_500;

/** Only sources the workspace already made visible can carry a review decision. */
export function seoReviewTargets(workspace: SeoReviewWorkspace) {
  const candidates: SeoReviewCandidate[] = [];
  function add(
    kind: SeoReviewTarget["kind"],
    observationId: string,
    targetId: string,
    source: SeoReviewCandidate["source"] = { kind: "public" },
  ) {
    candidates.push({ target: { kind, observationId, targetId }, source });
  }
  const observations = new Map(
    workspace.observations.map((row) => [row.id, row]),
  );
  for (const finding of workspace.findings) {
    if (finding.visibility === "PRIVATE") {
      const taskId = observations.get(finding.observationId)?.sourceTaskId;
      if (taskId)
        add("finding", finding.observationId, finding.id, {
          kind: "index",
          taskId,
          receiptHash: finding.sourceRef,
        });
    } else add("finding", finding.observationId, finding.id);
  }
  for (const report of workspace.observations) {
    const plan = report.auditPlan;
    if (!plan?.summary) continue;
    const actions = workspace.actions.filter(
      (action) => action.observationId === report.id,
    );
    plan.steps.forEach((step, index) => {
      const backingActions = new Set(
        actions
          .filter(
            (action) =>
              step.actionIds.includes(action.id) &&
              (!step.pageUrl || step.pageUrl === action.pageUrl),
          )
          .map((action) => action.id),
      );
      // scopedAuditPlan keeps or omits the whole plan, so this is the original step index.
      // A step with one backing action uses that action's own dismissal.
      if (step.kind === "measure" || backingActions.size !== 1) {
        if (report.auditPlanAudience === "task" && report.sourceTaskId) {
          add("plan_step", report.id, `task-plan:${index}`, {
            kind: "task_plan",
            taskId: report.sourceTaskId,
          });
        } else add("plan_step", report.id, String(index));
      }
    });
  }
  const speed = workspace.observations.find((row) => row.kind === "audit_full");
  if (speed)
    for (const { pageUrl, device, lab, field } of speed.pageSpeed ?? [])
      if (
        field.status === "not_checked" &&
        lab.status === "measured" &&
        lab.median.lcp != null &&
        lab.median.lcp > GOOD_LCP_MS
      )
        add("page_speed", speed.id, JSON.stringify([pageUrl, device]));

  const selected = new Set(workspace.scope.pageIds);
  const urls = new Set(
    workspace.pages
      .filter((page) => selected.has(page.id))
      .map((page) => page.url),
  );
  const discoveryAudit = workspace.observations.find(
    (row) =>
      row.kind === "audit_full" &&
      row.sourceTaskId &&
      row.pageIds.length &&
      row.pageIds.every((id) => selected.has(id)),
  );
  const discovery = workspace.auditSearchConsole?.find(
    (row) =>
      row.taskId === discoveryAudit?.sourceTaskId &&
      row.pageUrls.every((url) => urls.has(url)),
  );
  if (discovery?.observationId) {
    const source = {
      kind: "search_console",
      taskId: discovery.taskId,
    } as const;
    for (const row of discovery.discovery?.actions ?? [])
      add(
        "discovery_action",
        discovery.observationId,
        JSON.stringify([row.url, row.action]),
        source,
      );
    for (const row of discovery.pageDiscovery?.pages ?? [])
      if (row.suggestion)
        add(
          "property_suggestion",
          discovery.observationId,
          row.pageUrl,
          source,
        );
  }
  const site = workspace.siteEvidence;
  if (site?.observationId)
    for (const target of site.targets)
      if (target.status !== "observed")
        add("site_target", site.observationId, target.targetUrl, {
          kind: "site",
          taskId: site.taskId,
        });
  const strategy = workspace.strategy;
  if (strategy)
    strategy.actions.forEach((action, index) => {
      const targets =
        action.kind === "get listed"
          ? action.targets.filter((target) => target.state !== "links")
          : [];
      if (targets.length)
        for (const target of targets)
          add(
            "strategy_action",
            strategy.observationId,
            JSON.stringify([index, target.url]),
          );
      else add("strategy_action", strategy.observationId, String(index));
    });
  return candidates;
}
