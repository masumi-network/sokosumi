"use client";

import type { ProjectSeoAction } from "@sokosumi/core-client";
import { ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { SeoDismissalReason } from "./seo-dismissal-reason";
import {
  SEO_LABEL_ITEM_CLASS,
  SEO_LABEL_LINE_CLASS,
  SeoLabelDot,
} from "./seo-label-line";
import {
  SEO_ACTION_FILTER_LABEL,
  type SeoActionBucket,
  type SeoIssueSeverity,
} from "./seo-overview-model";
import type {
  SeoPlanPriority,
  seoActionHeldReason,
} from "./seo-plan-message-model";
import { SeoPropertyPageFacts } from "./seo-property-page-discovery";
import { seoReviewDismissals } from "./seo-review-dismissals";
import {
  SEO_ROW_ARROW_CLASS,
  SEO_ROW_BUTTON_CLASS,
  SEO_SEVERITY_MARK_CLASS,
  SeoFoldSummary,
  SeoPageLink,
  SeoPriority,
  SeoSeverity,
  SeoTooltip,
  seoPageLabel,
  seoPageName,
  seoSiteUrl,
} from "./seo-shared";
import { StrategyActionCard } from "./seo-strategy";
import type { SeoEvidenceAction } from "./seo-worklist-evidence";
import { type SeoWorkspaceModel, seoActionKey } from "./use-seo-workspace";

/** The rail of a row has the color of the severity mark; a suggestion has the grey of a quiet line. */
export const WORKLIST_RAIL: Record<SeoActionBucket, string> = {
  high: SEO_SEVERITY_MARK_CLASS.major,
  low: SEO_SEVERITY_MARK_CLASS.minor,
  suggestions: "bg-border",
};

function effortTooltipKey(effort: ProjectSeoAction["effort"]) {
  if (effort === "low") return "actionEffortLow" as const;
  if (effort === "medium") return "actionEffortMedium" as const;
  if (effort === "high") return "actionEffortHigh" as const;
  return null;
}

function statusTooltipKey(status: ProjectSeoAction["status"]) {
  if (status === "recommended") return "actionStatusRecommended" as const;
  if (status === "task_created") return "actionStatusTaskCreated" as const;
  if (status === "implemented") return "actionStatusImplemented" as const;
  if (status === "verified") return "actionStatusVerified" as const;
  return null;
}

export function SeoWorklistRow({
  action,
  dismissed = false,
  highlighted = false,
  aside,
  severity,
  priority = null,
  heldReason = null,
  recommendedTest = false,
  rail,
  model,
  onOpen,
}: {
  action: ProjectSeoAction;
  /** A dismissed row says so first; its state and effort no longer lead. */
  dismissed?: boolean;
  /** Highlighted when jumped to from an action popup in the Agent/Chat tab. */
  highlighted?: boolean;
  /** A control beside the row, outside its button: the row itself still opens the action. */
  aside?: ReactNode;
  severity: SeoIssueSeverity | null;
  /** The worker's rating of the plan step the action belongs to; null where the plan rated none. */
  priority?: SeoPlanPriority | null;
  /** The worker's reason for leaving the action's focus area out of the plan for now; null where it gave none. */
  heldReason?: ReturnType<typeof seoActionHeldReason>;
  recommendedTest?: boolean;
  rail: string;
  model: SeoWorkspaceModel;
  onOpen: () => void;
}) {
  const t = useTranslations("App.Seo");
  const tooltips = useTranslations("App.Seo.tooltips");
  const effortKey = effortTooltipKey(action.effort);
  const statusKey = statusTooltipKey(action.status);
  const tip = (text: string, hint: string | undefined) => (
    <SeoTooltip content={hint} nested>
      <span>{text}</span>
    </SeoTooltip>
  );
  const page =
    seoPageLabel(model.data, action.pageUrl) ??
    seoPageName(action.pageUrl, seoSiteUrl(model.data), t("pages.home"));
  const titleId = useId();
  const labelsId = useId();
  const reasonId = useId();
  return (
    <li className={aside ? "flex items-center" : undefined}>
      <button
        type="button"
        data-action-key={seoActionKey(action)}
        data-highlighted={highlighted ? "true" : undefined}
        // The title names the row; the page and the labels describe it in the order on screen.
        aria-labelledby={titleId}
        aria-describedby={`${labelsId}${dismissed && action.dismissedReason ? ` ${reasonId}` : ""}`}
        className={cn(
          SEO_ROW_BUTTON_CLASS,
          "items-stretch px-3 py-2.5",
          highlighted && "bg-senary ring-ring ring-2 ring-inset",
        )}
        onClick={onOpen}
      >
        <span
          aria-hidden
          className={cn(
            "w-1 shrink-0 rounded-full forced-colors:bg-[CanvasText]",
            rail,
          )}
        />
        {/* One shape for every row of the list: the title, then one quiet line with the page and the labels. */}
        <span className="min-w-0 flex-1 space-y-0.5 self-center">
          <span
            id={titleId}
            lang="en"
            className="block text-sm font-medium break-words"
          >
            {action.title}
          </span>
          {/* The page, the severity or the plan's rating, the state and the effort describe the title. A dot
              between two labels never ends or starts a line. */}
          <span
            id={labelsId}
            className={cn(
              SEO_LABEL_LINE_CLASS,
              "text-muted-foreground gap-y-1 text-xs",
            )}
          >
            {[
              <span key="page" className="wrap-anywhere">
                {page}
              </span>,
              // Dismissed is not verified: the words stand apart from the state a check confirms.
              dismissed
                ? tip(
                    t("actions.dismissed.chip"),
                    tooltips("actionStatusDismissed"),
                  )
                : null,
              !dismissed && recommendedTest && action.status === "recommended"
                ? t("actions.testRecommendation")
                : null,
              !dismissed &&
              action.followUpReview &&
              action.status !== "needs_review"
                ? t("actions.reviewAgain")
                : null,
              // One priority label per row: the plan's own rating of the step where it gave one, else the severity
              // of the issue the check found, else the kind of action.
              priority ? (
                <SeoPriority priority={priority} nested />
              ) : severity ? (
                <SeoSeverity severity={severity} labelled nested />
              ) : (
                tip(
                  t(
                    action.id.startsWith("gsc:query:")
                      ? "actions.querySuggestion"
                      : `actions.kind.${action.kind}`,
                  ),
                  action.kind === "fix"
                    ? tooltips("actionKindFix")
                    : action.kind === "opportunity"
                      ? tooltips("actionKindOpportunity")
                      : undefined,
                )
              ),
              // Why the plan does not hold the action: the worker's own reason opens on the label.
              !dismissed && heldReason
                ? heldReason.kind === "area"
                  ? tip(t("actions.heldArea"), heldReason.why)
                  : tip(
                      t("actions.heldLater"),
                      t("actions.heldLaterHint", { count: heldReason.steps }),
                    )
                : null,
              // Once a Task exists its state counts more than the effort.
              !dismissed &&
                (action.status === "recommended" && action.effort !== "unknown"
                  ? tip(
                      `${t("actions.effort")}: ${t(`actions.effortLevel.${action.effort}`)}`,
                      effortKey ? tooltips(effortKey) : undefined,
                    )
                  : tip(
                      t(`actions.${action.status}`),
                      statusKey ? tooltips(statusKey) : undefined,
                    )),
            ]
              .filter(Boolean)
              .map((label, at) => (
                <span
                  key={at}
                  className={cn(SEO_LABEL_ITEM_CLASS, "min-w-0 wrap-anywhere")}
                >
                  {at > 0 ? <SeoLabelDot /> : null}
                  {label}
                </span>
              ))}
          </span>
          {/* A saved reason shows in the folded list too, so the owner need not open each row to read it. */}
          {dismissed && action.dismissedReason ? (
            <span
              id={reasonId}
              className="text-muted-foreground line-clamp-2 block text-xs break-words"
            >
              {t("actions.dismissed.reasonPrefix")} {action.dismissedReason}
            </span>
          ) : null}
        </span>
        <ChevronRight className={cn(SEO_ROW_ARROW_CLASS, "self-center")} />
      </button>
      {aside}
    </li>
  );
}

export function EvidenceRow({
  action,
  model,
  startOpen,
}: {
  action: SeoEvidenceAction;
  model: SeoWorkspaceModel;
  startOpen: boolean;
}) {
  const t = useTranslations("App.Seo");
  const [dismissing, setDismissing] = useState(false);
  const place = action.place;
  const { review } = action;
  const { canEdit } = model.data.availableActions;
  if (action.strategy)
    return (
      <li data-strategy-row>
        <StrategyActionCard
          title={action.title}
          action={action.strategy}
          review={action.review}
          model={model}
          startOpen={startOpen}
          rail={WORKLIST_RAIL[action.bucket]}
          page={place?.page}
          meta={
            place &&
            [
              t(`strategy.links.ease.${place.ease}`),
              place.reads && t("strategy.links.reach", place.reads),
            ]
              .filter(Boolean)
              .join(" · ")
          }
          note={place && t(`strategy.links.reason.${place.reason}`)}
        />
      </li>
    );
  return (
    <li>
      <details open={startOpen}>
        {/* The same shape as every other row: the title, then its label on a quiet line under it. */}
        <SeoFoldSummary className="min-h-12 gap-3 px-3 py-2.5 text-sm [&>svg]:self-center">
          <span
            aria-hidden
            className={cn(
              "w-1 self-stretch shrink-0 rounded-full",
              WORKLIST_RAIL[action.bucket],
            )}
          />
          <span className="min-w-0 flex-1 space-y-0.5 self-center">
            <span lang="en" className="block font-medium break-words">
              {action.title}
            </span>
            <span className="text-muted-foreground block text-xs">
              {t(SEO_ACTION_FILTER_LABEL[action.bucket])}
            </span>
          </span>
        </SeoFoldSummary>
        <div className="space-y-2 ps-7 pe-4 pb-4 text-sm">
          {action.property && <SeoPropertyPageFacts {...action.property} />}
          {action.url && !action.property && <SeoPageLink url={action.url} />}
          {action.facts.map((fact, i) => (
            <p key={i} className="max-w-prose break-words">
              {fact}
            </p>
          ))}
          {review && canEdit ? (
            // A quiet word under the facts: the row's own controls are for the evidence it opens.
            <Button
              size="sm"
              variant="link"
              className="text-muted-foreground px-0"
              loading={dismissing}
              disabled={model.pending && !dismissing}
              onClick={() => {
                setDismissing(true);
                void Promise.resolve(
                  model.setReviewDismissed(review, true),
                ).finally(() => setDismissing(false));
              }}
            >
              {t("actions.dismiss")}
            </Button>
          ) : null}
        </div>
      </details>
    </li>
  );
}

/** A dismissed recommendation: its words and its group, with the Restore that brings it back to the list. */
export function DismissedEvidenceRow({
  action,
  model,
}: {
  action: SeoEvidenceAction;
  model: SeoWorkspaceModel;
}) {
  const t = useTranslations("App.Seo");
  const tooltips = useTranslations("App.Seo.tooltips");
  const [restoring, setRestoring] = useState(false);
  const { review } = action;
  const { canEdit } = model.data.availableActions;
  return (
    <li className="flex items-center gap-3 px-3 py-2.5">
      <span className="min-w-0 flex-1 gap-3 self-center sm:flex sm:items-center">
        <span className="block min-w-0 sm:flex-1">
          <span
            lang="en"
            className="text-muted-foreground block text-sm break-words"
          >
            {action.title}
          </span>
          {review && (
            <SeoDismissalReason
              reason={seoReviewDismissals(model.data).reason(review)}
              canEdit={canEdit}
              pending={model.pending}
              onSave={(reason) =>
                model.setReviewDismissed(
                  review,
                  true,
                  t("actions.dismissed.reasonSaved"),
                  reason,
                )
              }
            />
          )}
        </span>
        <span
          className={cn(
            SEO_LABEL_LINE_CLASS,
            "text-muted-foreground gap-y-1 text-xs max-sm:mt-1",
          )}
        >
          {[
            <SeoTooltip
              key="dismissed"
              content={tooltips("actionStatusDismissed")}
              nested
            >
              <span>{t("actions.dismissed.chip")}</span>
            </SeoTooltip>,
            t(SEO_ACTION_FILTER_LABEL[action.bucket]),
          ].map((label, at) => (
            <span
              key={at}
              className={cn(SEO_LABEL_ITEM_CLASS, "min-w-0 wrap-anywhere")}
            >
              {at > 0 ? <SeoLabelDot /> : null}
              {label}
            </span>
          ))}
        </span>
      </span>
      {canEdit && review && (
        <Button
          type="button"
          size="sm"
          variant="link"
          className="text-muted-foreground shrink-0 pe-3"
          loading={restoring}
          disabled={model.pending && !restoring}
          onClick={() => {
            setRestoring(true);
            void Promise.resolve(
              model.setReviewDismissed(review, false),
            ).finally(() => setRestoring(false));
          }}
        >
          {t("actions.dismissed.restore")}
        </Button>
      )}
    </li>
  );
}
