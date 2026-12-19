"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import {
  type SeoUnifiedQueueCategory,
  seoCrawlActionItems,
  seoMatchesPageFilter,
  seoResearchActionItems,
} from "./seo-actions-queue-model";
import { currentDiscoveryResult } from "./seo-audit-discovery";
import { contentPlanningIdeas } from "./seo-content-planning-model";
import { workspaceKeywordGroups } from "./seo-keyword-rows-model";
import { seoHealthFindings } from "./seo-overview";
import { seoOverviewModel } from "./seo-overview-model";
import {
  type SeoPlanLeverKey,
  type SeoPlanMessageModel,
  seoActionLever,
  seoEvidenceLever,
  seoIsContentRow,
  seoPlanMessage,
  seoPlanStepLever,
  seoStepLeverMap,
} from "./seo-plan-message-model";
import { type SeoReviewDismissals } from "./seo-review-dismissals";
import {
  type SeoEvidenceAction,
  seoWorklistEvidence,
} from "./seo-worklist-evidence";
import { type SeoWorkspaceModel, seoActionKey } from "./use-seo-workspace";

type PlanReport = Parameters<typeof seoPlanMessage>[1];

/**
 * Every source of the Fixes & actions queue, built once so the Actions tab badge, the Fixes & actions
 * sub-tab and the All filter count the same rows. Filter the rows after collecting them.
 */
export function seoFixesQueue({
  data,
  report,
  result,
  dismissals,
  pageScoped,
  message,
}: {
  data: ProjectSeoWorkspace;
  report: PlanReport;
  result: Parameters<typeof seoWorklistEvidence>[3];
  dismissals: SeoReviewDismissals;
  pageScoped: boolean;
  /** The plan already built from the report, when the caller holds it. */
  message?: SeoPlanMessageModel | null;
}) {
  const overview = seoOverviewModel(data);
  const planMessage =
    message === undefined
      ? seoPlanMessage(data, report, overview.actionSeverity)
      : message;
  const canEdit = data.availableActions.canEdit;
  const stepLeverByActionKey = seoStepLeverMap(planMessage);
  const planSteps = planMessage?.steps ?? [];
  const planDismissed = planMessage?.dismissedSteps ?? [];
  const hasFirstWave =
    planSteps.length > 0 || (canEdit && planDismissed.length > 0);
  const planHoldsActions = Boolean(
    planMessage &&
      (planMessage.steps.length > 0 ||
        (canEdit && planMessage.dismissedSteps.length > 0)),
  );
  // Deduplicate actions already pinned inside First wave so each move lives in one place on the Actions tab.
  const remainingActions =
    planHoldsActions && planMessage
      ? overview.actions.filter(
          (action) => !planMessage.linkedActionKeys.has(seoActionKey(action)),
        )
      : overview.actions;
  const searchResult = currentDiscoveryResult(data, pageScoped);
  const evidence = seoWorklistEvidence(
    data,
    searchResult,
    overview.actions,
    result,
    dismissals,
    { includePlaces: false },
  );
  const health = seoHealthFindings(data, overview);
  const keywordIdeas = workspaceKeywordGroups(data);
  const queue = {
    overview,
    planMessage,
    searchResult,
    health,
    hasFirstWave,
    planSteps: hasFirstWave ? planSteps : [],
    planDismissed: hasFirstWave ? planDismissed : [],
    remainingActions,
    actionLevers: new Map(
      remainingActions.map((action) => [
        seoActionKey(action),
        seoActionLever(action, data.findings, stepLeverByActionKey),
      ]),
    ),
    evidence,
    unplanned: health.unplanned,
    earlier: health.earlierShown,
    contentPlans: contentPlanningIdeas(
      keywordIdeas.ideas,
      keywordIdeas.planIdeas,
    ),
    seasonalIdeas: data.seasonalIdeas ?? [],
    crawlItems: seoCrawlActionItems(data),
    researchItems: seoResearchActionItems(data, searchResult?.discovery),
  };
  return { ...queue, count: seoFixesQueueCount(queue) };
}

export type SeoFixesQueue = ReturnType<typeof seoFixesQueue>;

/**
 * The open actions outside the plan's own steps, counted per focus area: the saved actions that are not done and
 * not a plan step, and the worklist evidence. The Actions tab and the executive summary show the same numbers.
 */
export function seoMoreActionsByLever(
  model: Pick<SeoWorkspaceModel, "data" | "filters" | "reviewDismissals">,
  message: SeoPlanMessageModel,
  reportText: ReturnType<typeof useSeoResultTranslations>,
): Partial<Record<SeoPlanLeverKey, number>> {
  const overview = seoOverviewModel(model.data);
  const stepLeverByActionKey = seoStepLeverMap(message);
  const searchResult = currentDiscoveryResult(
    model.data,
    Boolean(model.filters.pageId || model.filters.scopeId),
  );
  const worklistEvidence = seoWorklistEvidence(
    model.data,
    searchResult,
    overview.actions,
    reportText,
    model.reviewDismissals,
  );
  const moreActionsByLever: Partial<Record<SeoPlanLeverKey, number>> = {};
  for (const action of overview.actions) {
    if (
      action.status === "implemented" ||
      action.status === "verified" ||
      message.linkedActionKeys.has(seoActionKey(action))
    ) {
      continue;
    }
    const lever = seoActionLever(
      action,
      model.data.findings,
      stepLeverByActionKey,
    );
    moreActionsByLever[lever] = (moreActionsByLever[lever] ?? 0) + 1;
  }
  for (const item of worklistEvidence) {
    const lever = seoEvidenceLever(item);
    moreActionsByLever[lever] = (moreActionsByLever[lever] ?? 0) + 1;
  }
  return moreActionsByLever;
}

/**
 * The open rows of the Fixes & actions queue per focus area: the number a focus area shows in the executive
 * summary matches the number of rows shown when that topic is selected.
 */
export function seoActionsByLever(
  model: Pick<SeoWorkspaceModel, "data" | "filters" | "reviewDismissals">,
  message: SeoPlanMessageModel | null,
  result: ReturnType<typeof useSeoResultTranslations>,
): Record<SeoPlanLeverKey, number> {
  const queue = seoFixesQueue({
    data: model.data,
    report: undefined,
    result,
    dismissals: model.reviewDismissals,
    pageScoped: Boolean(model.filters.pageId || model.filters.scopeId),
    message,
  });
  const count = (focus: SeoPlanLeverKey) =>
    seoFixesQueueCount(seoQueueForCategory(queue, focus));
  return {
    foundations: count("foundations"),
    content: count("content"),
    internal_links: count("internal_links"),
    authority: count("authority"),
    measurement: count("measurement"),
  };
}

/** The open rows of the queue: dismissed plan steps sit in their fold and do not count. */
export function seoFixesQueueCount(
  queue: Record<
    | "planSteps"
    | "remainingActions"
    | "evidence"
    | "unplanned"
    | "earlier"
    | "contentPlans"
    | "seasonalIdeas"
    | "crawlItems"
    | "researchItems",
    readonly unknown[]
  >,
): number {
  return (
    queue.planSteps.length +
    queue.remainingActions.length +
    queue.evidence.length +
    queue.unplanned.length +
    queue.earlier.length +
    queue.contentPlans.length +
    queue.seasonalIdeas.length +
    queue.crawlItems.length +
    queue.researchItems.length
  );
}

type QueueRows = Pick<
  SeoFixesQueue,
  | "planSteps"
  | "planDismissed"
  | "remainingActions"
  | "actionLevers"
  | "evidence"
  | "unplanned"
  | "earlier"
  | "contentPlans"
  | "seasonalIdeas"
  | "crawlItems"
  | "researchItems"
>;

function planStepUrls(step: SeoPlanMessageModel["steps"][number]) {
  return [step.pageUrl, ...step.actions.map((action) => action.pageUrl)];
}

function evidenceUrls(item: SeoEvidenceAction) {
  return [item.url, item.place?.page];
}

function findingUrls(finding: SeoFixesQueue["unplanned"][number]) {
  return [finding.pageUrl, finding.relatedPageUrl];
}

/** The page addresses of each open row, for the page filter's counts. */
export function seoFixesQueueUrlGroups(
  queue: QueueRows,
): (readonly (string | null | undefined)[])[] {
  return [
    ...queue.planSteps.map(planStepUrls),
    ...queue.remainingActions.map((action) => [action.pageUrl]),
    ...queue.evidence.map(evidenceUrls),
    ...queue.unplanned.map(findingUrls),
    ...queue.earlier.map(findingUrls),
    ...queue.contentPlans.map((plan) => [plan.idea.pageUrl]),
    ...queue.seasonalIdeas.map((idea) => [idea.url]),
    ...queue.crawlItems.map((item) => item.urls),
    ...queue.researchItems.map((item) => item.urls),
  ];
}

/** Source and topic filters are alternatives. A content step belongs in both views but occurs only once under All. */
export function seoQueueForCategory(
  queue: QueueRows,
  category: SeoUnifiedQueueCategory,
): QueueRows {
  if (category === "all") return queue;
  const content = category === "content";
  const matches = (lever: SeoPlanLeverKey | null) =>
    category === "other" ? lever !== "content" : lever === category;
  const plan = category === "plan";
  const stepMatches = (step: QueueRows["planSteps"][number]) =>
    plan || seoPlanStepLever(step) === category;
  return {
    ...queue,
    planSteps: queue.planSteps.filter(stepMatches),
    planDismissed: queue.planDismissed.filter(stepMatches),
    remainingActions: queue.remainingActions.filter((action) =>
      matches(queue.actionLevers.get(seoActionKey(action)) ?? null),
    ),
    evidence: queue.evidence.filter((item) => matches(seoEvidenceLever(item))),
    unplanned: queue.unplanned.filter((item) =>
      content
        ? seoIsContentRow(item.rowId)
        : category === "other" && !seoIsContentRow(item.rowId),
    ),
    earlier:
      category === "earlier"
        ? queue.earlier
        : content
          ? queue.earlier.filter((item) => seoIsContentRow(item.rowId))
          : [],
    contentPlans: content ? queue.contentPlans : [],
    seasonalIdeas: content ? queue.seasonalIdeas : [],
    crawlItems:
      category === "site" || category === "foundations" ? queue.crawlItems : [],
    researchItems:
      category === "site" || category === "measurement"
        ? queue.researchItems
        : [],
  };
}

export function seoQueueCategoryCounts(
  queue: QueueRows,
): Record<SeoUnifiedQueueCategory, number> {
  const count = (category: SeoUnifiedQueueCategory) =>
    seoFixesQueueCount(seoQueueForCategory(queue, category));
  return {
    all: count("all"),
    plan: count("plan"),
    content: count("content"),
    site: count("site"),
    earlier: count("earlier"),
    other: count("other"),
    foundations: count("foundations"),
    internal_links: count("internal_links"),
    authority: count("authority"),
    measurement: count("measurement"),
  };
}

/** The queue rows on one page, or every row when no page is chosen. */
export function seoFixesQueueOnPage(
  queue: QueueRows,
  pageUrl: string | null,
): QueueRows {
  const on = (urls: readonly (string | null | undefined)[]) =>
    seoMatchesPageFilter(urls, pageUrl);
  return {
    planSteps: queue.planSteps.filter((step) => on(planStepUrls(step))),
    planDismissed: queue.planDismissed.filter((step) => on(planStepUrls(step))),
    remainingActions: queue.remainingActions.filter((action) =>
      on([action.pageUrl]),
    ),
    actionLevers: queue.actionLevers,
    evidence: queue.evidence.filter((item) => on(evidenceUrls(item))),
    unplanned: queue.unplanned.filter((finding) => on(findingUrls(finding))),
    earlier: queue.earlier.filter((finding) => on(findingUrls(finding))),
    contentPlans: queue.contentPlans.filter((plan) => on([plan.idea.pageUrl])),
    seasonalIdeas: queue.seasonalIdeas.filter((idea) => on([idea.url])),
    crawlItems: queue.crawlItems.filter((item) => on(item.urls)),
    researchItems: queue.researchItems.filter((item) => on(item.urls)),
  };
}

/** The queue of the selected plan report, for the tab badge and the Actions tab. */
export function useSeoFixesQueue(model: SeoWorkspaceModel, report: PlanReport) {
  const result = useSeoResultTranslations("App.Seo");
  const input = {
    data: model.data,
    report,
    result,
    dismissals: model.reviewDismissals,
    pageScoped: Boolean(model.filters.pageId || model.filters.scopeId),
  };
  const queue = seoFixesQueue(input);
  return { ...queue, total: queue.count };
}
