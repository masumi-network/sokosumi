"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { seoIssueKey } from "@sokosumi/utils";

import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { SeoDismissalReason } from "./seo-dismissal-reason";
import {
  SEO_LABEL_ITEM_CLASS,
  SEO_LABEL_LINE_CLASS,
  SeoLabelDot,
} from "./seo-label-line";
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
 * One finding row with expandable evidence, suggested fix, and dismiss/restore controls.
 * Shared by standalone finding lists and the unified Actions worklist (with optional left severity rail).
 */
export function SeoFindingRow({
  model,
  finding,
  showPage = true,
  badgeLabel,
  rail,
}: {
  model: SeoWorkspaceModel;
  finding: SeoOverviewFinding;
  showPage?: boolean;
  badgeLabel?: string;
  rail?: string;
}) {
  const result = useSeoResultTranslations("App.Seo");
  const { data } = model;
  const reviewDismissals = seoReviewDismissals(data);
  const sameDayAsTile = useSeoTileDay(data);
  const { canEdit } = data.availableActions;
  const checkedAt = seoCheckedAt(data, finding);
  const isDismissed = finding.findingIds.every((id) =>
    reviewDismissals.has({
      kind: "finding",
      observationId: finding.observationId,
      targetId: id,
    }),
  );
  const reason = seoFindingDismissalReason(reviewDismissals, finding);
  const affectedUrl = finding.relatedPageUrl ?? finding.pageUrl;
  return (
    <li>
      <details className="group text-sm">
        <summary
          className={cn(
            "focus-visible:ring-ring flex cursor-pointer list-none items-stretch gap-3 rounded-sm py-2.5 group-open:pb-1 focus-visible:ring-2 focus-visible:outline-none [&::-webkit-details-marker]:hidden",
            rail ? "px-3" : "px-4",
          )}
        >
          {rail ? (
            <span
              aria-hidden
              className={cn(
                "w-1 shrink-0 rounded-full forced-colors:bg-[CanvasText]",
                rail,
              )}
            />
          ) : null}
          {/* One shape for every row of the Actions list: the title, then one quiet line of labels under it,
              and the chevron centred at the right. */}
          <span className="min-w-0 flex-1 space-y-0.5 self-center">
            {/* Plain wrap, as an action title: balanced lines ended the first line at half the row. */}
            <h3 className="font-medium text-wrap break-words">
              {/* The same words start every row: they are quiet, the name of the check is the bright part.
                  In the Actions list the rail and the severity already say it is an issue, so the name stands alone. */}
              {rail ? (
                <span lang="en">{checkName(finding.title)}</span>
              ) : (
                result.rich("overview.failedCheck", {
                  name: checkName(finding.title),
                  prefix: quietPrefix,
                })
              )}
            </h3>
            <span
              className={cn(
                SEO_LABEL_LINE_CLASS,
                "text-muted-foreground gap-y-1 text-xs",
              )}
            >
              {/* The order of every row of the Actions list: the page, the severity, then the state. */}
              {[
                // The open row has the link to the page, so the label goes; the next label then starts the
                // line and the line cuts its dot.
                {
                  key: "page",
                  hideOpen: true,
                  node:
                    seoPageLabel(data, affectedUrl) ??
                    seoPageName(
                      affectedUrl,
                      seoSiteUrl(data),
                      result("pages.home"),
                    ),
                },
                {
                  key: "severity",
                  node: <SeoSeverity severity={finding.severity} labelled />,
                },
                // Both devices is the usual case and says nothing; one device does.
                finding.devices.length === 1
                  ? {
                      key: "device",
                      node: result(`analysis.${finding.devices[0]}`),
                    }
                  : null,
                badgeLabel ? { key: "badge", node: badgeLabel } : null,
              ]
                .filter((label) => label !== null)
                .map((label, at) => (
                  <span
                    key={label.key}
                    className={cn(
                      SEO_LABEL_ITEM_CLASS,
                      "[overflow-wrap:anywhere]",
                      "hideOpen" in label && "group-open:hidden",
                    )}
                  >
                    {at > 0 ? <SeoLabelDot /> : null}
                    {label.node}
                  </span>
                ))}
            </span>
          </span>
          <ChevronDown
            aria-hidden
            className="text-muted-foreground size-4 shrink-0 self-center transition-transform duration-150 ease-out group-open:rotate-180 motion-reduce:transition-none"
          />
        </summary>
        <div
          className={cn(
            "text-muted-foreground space-y-3 pb-3",
            rail ? "ps-7 pe-4" : "px-4",
          )}
        >
          {/* The page keeps its place under the title, as in an open action card: there it is the link. */}
          {showPage ? (
            <SeoPageLink
              url={finding.pageUrl}
              site={seoSiteUrl(data)}
              label={seoPageLabel(data, finding.pageUrl)}
              quiet
            />
          ) : null}
          {finding.relatedPageUrl ? (
            <div className="space-y-1">
              <p className="text-xs">{result("overview.relatedFindingPage")}</p>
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
          {sameDayAsTile(checkedAt) ? null : (
            <p className="text-xs">
              <SeoSource observationId={finding.observationId} workspace={data}>
                {result("overview.checkedOn")}{" "}
                <SeoDate report value={checkedAt} day />
              </SeoSource>
            </p>
          )}
          {isDismissed ? (
            <p className="text-xs">{result("actions.dismissed.chip")}</p>
          ) : null}
          {isDismissed ? (
            <SeoDismissalReason
              reason={reason}
              canEdit={canEdit}
              pending={model.pending}
              onSave={(nextReason) =>
                model.setReviewDismissed(
                  findingReviewTargets(finding),
                  true,
                  result("actions.dismissed.reasonSaved"),
                  nextReason,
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
              onClick={() =>
                void model.setReviewDismissed(
                  findingReviewTargets(finding),
                  !isDismissed,
                )
              }
            >
              {isDismissed
                ? result("actions.dismissed.restore")
                : result("actions.dismiss")}
            </Button>
          ) : null}
        </div>
      </details>
    </li>
  );
}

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
  return (
    <ul
      className={cn(
        !embedded && HOLDER_ITEM_CLASS,
        "stagger divide-y [--stagger-step:40ms]",
      )}
    >
      {findings.map((finding) => (
        <SeoFindingRow
          key={seoIssueKey(finding)}
          model={model}
          finding={finding}
          showPage={showPage}
          badgeLabel={badgeLabel}
        />
      ))}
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

export type SeoOverviewFinding = ReturnType<
  typeof seoOverviewModel
>["issues"][number];
type SeoFinding = SeoOverviewFinding;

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
