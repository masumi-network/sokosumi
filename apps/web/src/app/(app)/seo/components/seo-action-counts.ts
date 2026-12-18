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
 * sub-tab and the queue's All chip count the same rows. A focus lever narrows each source the way the
 * queue does; the counts on the tabs use the unfocused queue.
 */
export function seoFixesQueue({
  data,
  report,
  result,
  dismissals,
  pageScoped,
  focus = null,
  message,
}: {
  data: ProjectSeoWorkspace;
  report: PlanReport;
  result: Parameters<typeof seoWorklistEvidence>[3];
  dismissals: SeoReviewDismissals;
  pageScoped: boolean;
  focus?: SeoPlanLeverKey | null;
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
  const onFocus = <T>(rows: T[], lever: (row: T) => SeoPlanLeverKey | null) =>
    focus ? rows.filter((row) => lever(row) === focus) : rows;
  const stepLever = (step: SeoPlanMessageModel["steps"][number]) =>
    seoPlanStepLever(step);
  const planSteps = planMessage ? onFocus(planMessage.steps, stepLever) : [];
  const planDismissed = planMessage
    ? onFocus(planMessage.dismissedSteps, stepLever)
    : [];
  const hasFirstWave =
    planSteps.length > 0 || (canEdit && planDismissed.length > 0);
  const planHoldsActions = Boolean(
    planMessage &&
      (planMessage.steps.length > 0 ||
        (canEdit && planMessage.dismissedSteps.length > 0)),
  );
  // Deduplicate actions already pinned inside First wave so each move lives in one place on the Actions tab.
  const remainingActions = onFocus(
    planHoldsActions && planMessage
      ? overview.actions.filter(
          (action) => !planMessage.linkedActionKeys.has(seoActionKey(action)),
        )
      : overview.actions,
    (action) => seoActionLever(action, data.findings, stepLeverByActionKey),
  );
  const searchResult = currentDiscoveryResult(data, pageScoped);
  const evidence = onFocus(
    seoWorklistEvidence(
      data,
      searchResult,
      overview.actions,
      result,
      dismissals,
      { includePlaces: false },
    ),
    seoEvidenceLever,
  );
  const health = seoHealthFindings(data, overview);
  const leverOpen = (lever: SeoPlanLeverKey) => !focus || focus === lever;
  const keywordIdeas = leverOpen("content")
    ? workspaceKeywordGroups(data)
    : null;
  const queue = {
    overview,
    planMessage,
    searchResult,
    health,
    hasFirstWave,
    planSteps: hasFirstWave ? planSteps : [],
    planDismissed: hasFirstWave ? planDismissed : [],
    remainingActions,
    // The saved actions that are content work: the Content chip lists them, beside the content ideas.
    contentActionKeys: new Set(
      remainingActions
        .filter(
          (action) =>
            seoActionLever(action, data.findings, stepLeverByActionKey) ===
            "content",
        )
        .map(seoActionKey),
    ),
    evidence,
    unplanned: focus ? [] : health.unplanned,
    earlier: focus ? [] : health.earlierShown,
    contentPlans: keywordIdeas
      ? contentPlanningIdeas(keywordIdeas.ideas, keywordIdeas.planIdeas)
      : [],
    // Passed seasonal ideas stay listed with their passed label, so they count too.
    seasonalIdeas: leverOpen("content") ? (data.seasonalIdeas ?? []) : [],
    crawlItems: leverOpen("foundations") ? seoCrawlActionItems(data) : [],
    researchItems: leverOpen("measurement")
      ? seoResearchActionItems(data, searchResult?.discovery)
      : [],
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
 * summary and in the queue's focus filter is the number of rows the queue lists under that focus.
 */
export function seoActionsByLever(
  model: Pick<SeoWorkspaceModel, "data" | "filters" | "reviewDismissals">,
  message: SeoPlanMessageModel | null,
  result: ReturnType<typeof useSeoResultTranslations>,
): Record<SeoPlanLeverKey, number> {
  const count = (focus: SeoPlanLeverKey) =>
    seoFixesQueue({
      data: model.data,
      report: undefined,
      result,
      dismissals: model.reviewDismissals,
      pageScoped: Boolean(model.filters.pageId || model.filters.scopeId),
      focus,
      message,
    }).count;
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
  | "contentActionKeys"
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

/** A saved recommendation for the page's content (a related search, a page suggestion) is content work, not a page fix. */
export function seoIsContentEvidence(item: SeoEvidenceAction) {
  return seoEvidenceLever(item) === "content";
}

/** A saved action for the page's content sits under Content, like a content idea; the other saved actions are page fixes. */
export function seoIsContentAction(
  queue: Pick<QueueRows, "contentActionKeys">,
  action: QueueRows["remainingActions"][number],
) {
  return queue.contentActionKeys.has(seoActionKey(action));
}

/** An open issue from a content check (generic text, no first-hand proof) is content work too. */
export function seoIsContentFinding(finding: QueueRows["unplanned"][number]) {
  return seoIsContentRow(finding.rowId);
}

/** Each row lands in exactly one category, so the categories add up to All. Severity is sort order only. */
export function seoQueueCategoryCounts(
  queue: QueueRows,
): Record<SeoUnifiedQueueCategory, number> {
  const contentEvidence = queue.evidence.filter(seoIsContentEvidence).length;
  const contentActions = queue.remainingActions.filter((action) =>
    seoIsContentAction(queue, action),
  ).length;
  const contentFindings = queue.unplanned.filter(seoIsContentFinding).length;
  return {
    all: seoFixesQueueCount(queue),
    plan: queue.planSteps.length,
    content:
      queue.contentPlans.length +
      queue.seasonalIdeas.length +
      contentEvidence +
      contentActions +
      contentFindings,
    site: queue.crawlItems.length + queue.researchItems.length,
    earlier: queue.earlier.length,
    other:
      queue.remainingActions.length -
      contentActions +
      queue.evidence.length -
      contentEvidence +
      queue.unplanned.length -
      contentFindings,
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
    contentActionKeys: queue.contentActionKeys,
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
export function useSeoFixesQueue(
  model: SeoWorkspaceModel,
  report: PlanReport,
  focus: SeoPlanLeverKey | null = null,
) {
  const result = useSeoResultTranslations("App.Seo");
  const input = {
    data: model.data,
    report,
    result,
    dismissals: model.reviewDismissals,
    pageScoped: Boolean(model.filters.pageId || model.filters.scopeId),
  };
  const queue = seoFixesQueue({ ...input, focus });
  // The tabs count the whole queue: a focus lever narrows the list, not the count on the tab.
  return { ...queue, total: focus ? seoFixesQueue(input).count : queue.count };
}
