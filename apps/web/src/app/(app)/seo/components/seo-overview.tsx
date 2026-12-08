"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { seoIssueKey } from "@sokosumi/utils";

import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { SeoDismissalReason } from "./seo-dismissal-reason";
import {
  checkName,
  seoCheckedAt,
  seoOverviewModel,
} from "./seo-overview-model";
import { SeoPages } from "./seo-pages";
import {
  seoFindingDismissalReason,
  seoReviewDismissals,
  seoReviewTargetId,
} from "./seo-review-dismissals";
import {
  SeoDate,
  SeoFoldSummary,
  SeoPageLink,
  SeoSection,
  SeoSeverity,
  SeoSource,
  seoPageLabel,
  seoPageName,
  seoSiteUrl,
} from "./seo-shared";
import { SeoSiteSpeed } from "./seo-site-speed";
import { seoIssueScope } from "./seo-summary-model";
import { useSeoTileDay } from "./seo-summary-tiles";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/** The words that start every row of a list ("Issue:"): quiet, so the part that differs leads. */
const quietPrefix = (chunks: ReactNode) => (
  <span className="text-muted-foreground font-normal">{chunks}</span>
);

/**
 * One row per issue, each opening its evidence: on the Overview tab, and in an action's dialog for the issues
 * the action fixes. A row dismisses its own findings only: the action that fixes them stays.
 */
export function SeoFindingList({
  model,
  findings,
  showPage = true,
  badgeLabel,
  embedded = false,
}: {
  model: SeoWorkspaceModel;
  findings: ReturnType<typeof seoOverviewModel>["issues"];
  /** False where the surface around the list already names the page, as an action's dialog does. */
  showPage?: boolean;
  /** Optional quiet badge rendered on each row summary (e.g. "Still open" for earlier-check findings). */
  badgeLabel?: string;
  /** Omit outer holder frame when embedded inside a shared unified queue card. */
  embedded?: boolean;
}) {
  const result = useSeoResultTranslations("App.Seo");
  const { data } = model;
  const reviewDismissals = seoReviewDismissals(data);
  const sameDayAsTile = useSeoTileDay(data);
  const { canEdit } = data.availableActions;
  // The check's own time; its rows may carry later times per device.
  const checkedAt = (finding: Parameters<typeof seoCheckedAt>[1]) =>
    seoCheckedAt(data, finding);
  // Every device of the row dismissed: the row says so, and offers its Restore.
  const gone = (finding: SeoFinding) =>
    finding.findingIds.every((id) =>
      reviewDismissals.has({
        kind: "finding",
        observationId: finding.observationId,
        targetId: id,
      }),
    );
  const dismissalReason = (finding: SeoFinding) =>
    seoFindingDismissalReason(reviewDismissals, finding);
  function dismiss(finding: SeoFinding) {
    return model.setReviewDismissed(
      findingReviewTargets(finding),
      !gone(finding),
    );
  }
  return (
    <ul
      className={cn(
        !embedded && HOLDER_ITEM_CLASS,
        "stagger divide-y [--stagger-step:40ms]",
      )}
    >
      {findings.map((finding) => {
        const affectedUrl = finding.relatedPageUrl ?? finding.pageUrl;
        // A test name alone reads like a pass, so the row says it is an issue.
        return (
          <li key={seoIssueKey(finding)}>
            <details className="group text-sm">
              <summary className="focus-visible:ring-ring grid cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto] items-start sm:grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3 gap-y-0.5 rounded-sm px-4 py-2.5 group-open:pb-1 focus-visible:ring-2 focus-visible:outline-none [&::-webkit-details-marker]:hidden">
                {/* Plain wrap, as an action title: balanced lines ended the first line at half the row. */}
                <h3 className="font-medium text-wrap break-words">
                  {/* The same words start every row: they are quiet, the name of the check is the bright part. */}
                  {result.rich("overview.failedCheck", {
                    name: checkName(finding.title),
                    prefix: quietPrefix,
                  })}
                </h3>
                {/* On a phone the impact label is the row's last line: beside the title it broke the title
                          into three lines. The open row has it under its page link there, so the lines keep the
                          order of the closed row: title, page, impact. */}
                <span className="flex flex-wrap items-center gap-1.5 max-sm:col-start-1 max-sm:row-start-3 max-sm:group-open:hidden">
                  {badgeLabel ? (
                    <Badge variant="outline" className="text-xs font-normal">
                      {badgeLabel}
                    </Badge>
                  ) : null}
                  <SeoSeverity severity={finding.severity} />
                </span>
                <ChevronDown
                  aria-hidden
                  className="text-muted-foreground mt-0.5 size-4 shrink-0 transition-transform duration-150 ease-out group-open:rotate-180 motion-reduce:transition-none"
                />
                <span className="text-muted-foreground col-span-2 text-xs [overflow-wrap:anywhere] max-sm:truncate sm:col-span-3">
                  {/* Both devices is the usual case and says nothing; one device does. */}
                  {finding.devices.length === 1
                    ? result(`analysis.${finding.devices[0]}`)
                    : null}
                  {/* The open row has the link to the page. */}
                  <span className="group-open:hidden">
                    {finding.devices.length === 1 ? " · " : null}
                    {seoPageLabel(data, affectedUrl) ??
                      seoPageName(
                        affectedUrl,
                        seoSiteUrl(data),
                        result("pages.home"),
                      )}
                  </span>
                </span>
              </summary>
              <div className="text-muted-foreground space-y-3 px-4 pb-3">
                {/* The page keeps its place under the title, as in an open action card: there it is the link. */}
                <div className="flex flex-col items-start gap-0.5">
                  {showPage ? (
                    <SeoPageLink
                      url={finding.pageUrl}
                      site={seoSiteUrl(data)}
                      label={seoPageLabel(data, finding.pageUrl)}
                      quiet
                    />
                  ) : null}
                  <span className="flex flex-wrap items-center gap-1.5 sm:hidden">
                    {badgeLabel ? (
                      <Badge variant="outline" className="text-xs font-normal">
                        {badgeLabel}
                      </Badge>
                    ) : null}
                    <SeoSeverity severity={finding.severity} />
                  </span>
                </div>
                {finding.relatedPageUrl ? (
                  <div className="space-y-1">
                    <p className="text-xs">
                      {result("overview.relatedFindingPage")}
                    </p>
                    <SeoPageLink url={finding.relatedPageUrl} />
                  </div>
                ) : null}
                {finding.visibility === "PRIVATE" ? (
                  <p className="text-xs">{result("overview.privateFinding")}</p>
                ) : null}
                <ul className="list-disc space-y-1 ps-4">
                  {finding.evidence.map((evidence, index) => (
                    <li key={`${index}:${evidence}`} className="break-words">
                      {evidence}
                    </li>
                  ))}
                </ul>
                {finding.suggestedFix ? (
                  <div className="space-y-1">
                    <p className="text-foreground font-medium">
                      {result("overview.suggestedFix")}
                    </p>
                    <p className="break-words">{finding.suggestedFix}</p>
                  </div>
                ) : null}
                {/* The tests tile at the top of the tab dates the last check: a finding of that day repeats no date
                          (the date of the tile opens the results of that check). An older finding has its date,
                          with a word, and the date is the link to its check. */}
                {sameDayAsTile(checkedAt(finding)) ? null : (
                  <p className="text-xs">
                    <SeoSource
                      observationId={finding.observationId}
                      workspace={data}
                    >
                      {result("overview.checkedOn")}{" "}
                      <SeoDate report value={checkedAt(finding)} day />
                    </SeoSource>
                  </p>
                )}
                {gone(finding) ? (
                  <p className="text-xs">{result("actions.dismissed.chip")}</p>
                ) : null}
                {gone(finding) ? (
                  <SeoDismissalReason
                    reason={dismissalReason(finding)}
                    canEdit={canEdit}
                    pending={model.pending}
                    onSave={(reason) =>
                      model.setReviewDismissed(
                        findingReviewTargets(finding),
                        true,
                        result("actions.dismissed.reasonSaved"),
                        reason,
                      )
                    }
                  />
                ) : null}
                {canEdit ? (
                  // A quiet word under the evidence: the open row's own content is what the check found.
                  <Button
                    size="sm"
                    variant="link"
                    className="text-muted-foreground px-0"
                    loading={model.pending}
                    onClick={() => void dismiss(finding)}
                  >
                    {gone(finding)
                      ? result("actions.dismissed.restore")
                      : result("actions.dismiss")}
                  </Button>
                ) : null}
              </div>
            </details>
          </li>
        );
      })}
    </ul>
  );
}

/** The findings behind one issue row, as the dismissals that hide them name each. */
function findingReviewTargets(finding: SeoFinding) {
  const additionalFindingIds = finding.findingIds.filter(
    (id) => id !== finding.id,
  );
  return {
    kind: "finding" as const,
    observationId: finding.observationId,
    targetId: seoReviewTargetId.finding(finding),
    ...(additionalFindingIds.length > 0 && { additionalFindingIds }),
  };
}

type SeoFinding = ReturnType<typeof seoOverviewModel>["issues"][number];

/** Splits current unplanned findings, earlier-check findings, and dismissed rows for Site health and Actions. */
export function seoHealthFindings(
  data: ProjectSeoWorkspace,
  overview: ReturnType<typeof seoOverviewModel> = seoOverviewModel(data),
) {
  const reviewDismissals = seoReviewDismissals(data);
  const { current, earlier } = seoIssueScope(data, overview.issues);
  const currentIds = new Set(current.map(seoIssueKey));
  // A dismissed issue left the lists; one of its devices dismissed alone keeps the row, for the others.
  const dismissed = (finding: SeoFinding) =>
    finding.findingIds.every((id) =>
      reviewDismissals.has({
        kind: "finding",
        observationId: finding.observationId,
        targetId: id,
      }),
    );
  const unplannedAll = overview.unplanned.filter((finding) =>
    currentIds.has(seoIssueKey(finding)),
  );
  const unplanned = unplannedAll.filter((finding) => !dismissed(finding));
  const earlierShown = earlier.filter((finding) => !dismissed(finding));
  // Only an issue the lists showed stands in the fold: one an action fixes is the action's to dismiss.
  const dismissedRows = [...unplannedAll, ...earlier].filter(dismissed);
  return {
    unplanned,
    earlierShown,
    dismissedRows,
    hasFailedChecks: overview.hasFailedChecks,
  };
}

/** Reusable fold of dismissed findings with Restore and dismissal reason editing. */
export function SeoDismissedFindings({
  model,
  dismissedRows,
}: {
  model: SeoWorkspaceModel;
  dismissedRows: SeoFinding[];
}) {
  const t = useTranslations("App.Seo");
  const { data } = model;
  if (!dismissedRows.length || !data.availableActions.canEdit) return null;
  const reviewDismissals = seoReviewDismissals(data);
  const dismissalReason = (finding: SeoFinding) =>
    seoFindingDismissalReason(reviewDismissals, finding);
  function restore(finding: SeoFinding) {
    return model.setReviewDismissed(findingReviewTargets(finding), false);
  }
  return (
    // The issues the reader dismissed stay here for their Restore, apart from the ones the checks still list.
    <details className={HOLDER_ITEM_CLASS} data-testid="seo-dismissed-findings">
      <SeoFoldSummary className="min-h-11 justify-between px-4 py-2 text-sm font-medium">
        {t("actions.dismissed.title", { count: dismissedRows.length })}
      </SeoFoldSummary>
      <ul
        className="border-t"
        aria-label={t("actions.dismissed.title", {
          count: dismissedRows.length,
        })}
      >
        {dismissedRows.map((finding) => (
          <li
            key={seoIssueKey(finding)}
            className="flex items-start gap-3 px-4 py-2.5"
          >
            <div className="min-w-0 flex-1 text-sm break-words">
              <span lang="en">{checkName(finding.title)}</span>
              <SeoDismissalReason
                reason={dismissalReason(finding)}
                canEdit={data.availableActions.canEdit}
                pending={model.pending}
                onSave={(reason) =>
                  model.setReviewDismissed(
                    findingReviewTargets(finding),
                    true,
                    t("actions.dismissed.reasonSaved"),
                    reason,
                  )
                }
              />
            </div>
            <Button
              size="sm"
              variant="link"
              className="text-muted-foreground shrink-0"
              loading={model.pending}
              onClick={() => void restore(finding)}
            >
              {t("actions.dismissed.restore")}
            </Button>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Site health: what the checks found, page by page and over time. */
export function SeoHealth({ model }: { model: SeoWorkspaceModel }) {
  const t = useTranslations("App.Seo");
  const result = useSeoResultTranslations("App.Seo");
  const { data } = model;
  const overview = seoOverviewModel(data);
  const { unplanned, earlierShown, dismissedRows, hasFailedChecks } =
    seoHealthFindings(data, overview);
  return (
    <div className="space-y-5">
      {unplanned.length ? (
        <SeoSection title={t("overview.findings")}>
          {/* One list, one row per issue that no action fixes: the row opens its evidence. */}
          <SeoFindingList model={model} findings={unplanned} />
        </SeoSection>
      ) : null}
      {earlierShown.length ? (
        <SeoSection
          lang="en"
          title={result("overview.earlierFindings", {
            count: earlierShown.length,
          })}
        >
          <SeoFindingList model={model} findings={earlierShown} />
        </SeoSection>
      ) : null}
      <SeoDismissedFindings model={model} dismissedRows={dismissedRows} />
      {/* The empty Actions list above says it already: only there, with no action and no strategy step. */}
      {hasFailedChecks &&
      !(
        overview.emptyState === "incomplete" &&
        !overview.actions.length &&
        !data.strategy?.actions.length
      ) ? (
        <p className="text-muted-foreground px-2 text-sm">
          {result("actions.checksIncompleteBody")}
        </p>
      ) : null}
      <SeoSiteSpeed workspace={data} />
      <SeoPages model={model} />
    </div>
  );
}
