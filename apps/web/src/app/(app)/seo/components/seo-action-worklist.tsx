"use client";

import type { ProjectSeoAction } from "@sokosumi/core-client";
import { ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import {
  SEGMENTED_CONTROL_CLASS_NAME,
  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
} from "@/components/ui/segmented-control-classes";
import { useSeoWorklistFocus } from "@/hooks/effects/use-seo-worklist-focus";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { SeoActionDialog } from "./seo-agent-steps";
import { SeoDismissalReason } from "./seo-dismissal-reason";
import {
  SEO_LABEL_ITEM_CLASS,
  SEO_LABEL_LINE_CLASS,
  SeoLabelDot,
} from "./seo-label-line";
import {
  SEO_ACTION_FILTER_LABEL,
  type SeoActionBucket,
  type SeoActionFilter,
  type SeoIssueSeverity,
  seoActionBucket,
  seoActionWorklist,
} from "./seo-overview-model";
import { type SeoPlanPriority } from "./seo-plan-message-model";
import { SeoPropertyPageFacts } from "./seo-property-page-discovery";
import { seoActionPlanPriority } from "./seo-report-plan-model";
import { seoReviewDismissals } from "./seo-review-dismissals";
import {
  SEO_ROW_ARROW_CLASS,
  SEO_ROW_BUTTON_CLASS,
  SEO_ROW_LIST_CLASS,
  SEO_SEVERITY_MARK_CLASS,
  SeoFoldSummary,
  SeoPageLink,
  SeoPriority,
  SeoSeverity,
  SeoShowMore,
  SeoTooltip,
  seoPageLabel,
  seoPageName,
  seoSiteUrl,
} from "./seo-shared";
import { StrategyActionCard } from "./seo-strategy";
import type { SeoEvidenceAction } from "./seo-worklist-evidence";
import { type SeoWorkspaceModel, seoActionKey } from "./use-seo-workspace";

type WorklistItem = ProjectSeoAction | SeoEvidenceAction;
const VISIBLE_ACTIONS = 6;
const ORDER = { high: 0, low: 2, suggestions: 3 };
const TEST_IDEA_ORDER = 1;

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

/** The rail of a row has the color of the severity mark; a suggestion has the grey of a quiet line. */
const RAIL: Record<SeoActionBucket, string> = {
  high: SEO_SEVERITY_MARK_CLASS.major,
  low: SEO_SEVERITY_MARK_CLASS.minor,
  suggestions: "bg-border",
};

/**
 * The actions of the Actions tab as one worklist: a filter over slim rows, and a press on a row opens the
 * action in the dialog of the Agent tab, where its reasons and its Task button are. Dismissed actions stand
 * apart in a fold that opens only when it has rows.
 */
export function SeoActionWorklist({
  actions,
  dialogActions,
  dismissed = [],
  dismissedEvidence = [],
  evidence = [],
  externalFilter,
  hideFilterBar = false,
  severity,
  isExperiment = (action) => Boolean(action.decision),
  model,
}: {
  actions: ProjectSeoAction[];
  /** Full action pool for deep-linked dialogs when first-wave actions are pinned above the worklist. */
  dialogActions?: ProjectSeoAction[];
  dismissed?: ProjectSeoAction[];
  /** The recommendations this reader dismissed, from the same rows the list reads. */
  dismissedEvidence?: SeoEvidenceAction[];
  evidence?: SeoEvidenceAction[];
  externalFilter?: SeoActionFilter | null;
  hideFilterBar?: boolean;
  isExperiment?: (action: ProjectSeoAction) => boolean;
  severity: (action: ProjectSeoAction) => SeoIssueSeverity | null;
  model: SeoWorkspaceModel;
}) {
  const t = useTranslations("App.Seo");
  const [filter, setFilter] = useState<SeoActionFilter>("all");
  // Counts the reader's filter presses: each brings its rows in anew. A new check that changes the filter keeps
  // the rows, and the focus on one of them.
  const [presses, setPresses] = useState(0);
  const [openKey, setOpenKey] = useState<string | null>(null);
  // The action whose row gets the focus when its dialog closes: the row may be new by then.
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [consumedShownAction, setConsumedShownAction] = useState<string | null>(
    null,
  );
  const [consumedHighlightedAction, setConsumedHighlightedAction] = useState<
    string | null
  >(null);
  const list = useRef<HTMLUListElement>(null);
  const bucket = (action: WorklistItem) =>
    action.kind === "evidence"
      ? action.bucket
      : seoActionBucket(action, severity(action));
  // An idea with evidence to test stands after the major fixes and before the minor cleanup.
  const order = (action: WorklistItem) =>
    action.kind !== "evidence" &&
    action.status === "recommended" &&
    isExperiment(action) &&
    bucket(action) !== "high"
      ? TEST_IDEA_ORDER
      : ORDER[bucket(action)];
  const ordered = [...actions, ...evidence].sort((a, b) => order(a) - order(b));
  const { counts, filters, rows: rowsFor } = seoActionWorklist(ordered, bucket);
  const [expanded, setExpanded] = useState(false);
  const [led, setLed] = useState<false | "strategy" | "list">(false);
  const { shownStrategy, setShownStrategy } = model;
  if (shownStrategy && !led) {
    setFilter("all");
    setExpanded(true);
    setLed(shownStrategy);
  }
  const filterLine = useRef<HTMLFieldSetElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const dismissedFold = useRef<HTMLDetailsElement>(null);
  const [dismissedOpen, setDismissedOpen] = useState(false);
  // A restored row comes back to the list: the focus follows it there, once the read shows it.
  const [restoreFocusKey, setRestoreFocusKey] = useState<string | null>(null);
  const [highlightFocusKey, setHighlightFocusKey] = useState<string | null>(
    null,
  );
  async function restore(action: ProjectSeoAction) {
    setFocusKey(seoActionKey(action));
    setRestoreFocusKey(seoActionKey(action));
    // A refusal leaves the row, and the focus on its Restore, in the fold.
    if (!(await model.setActionDismissed(action, false)))
      setRestoreFocusKey(null);
  }
  // A filter whose rows left (a new check) goes back to all rows, and stays there when they come back.
  if (externalFilter == null && !filters.includes(filter)) setFilter("all");
  const shown = externalFilter ?? (filters.includes(filter) ? filter : "all");
  useSeoWorklistFocus(
    root,
    filterLine,
    list,
    led ? shownStrategy : false,
    () => setShownStrategy(false),
    {
      key: restoreFocusKey,
      handled: () => setRestoreFocusKey(null),
    },
    {
      key: highlightFocusKey,
      handled: () => setHighlightFocusKey(null),
    },
  );
  const rows = rowsFor(shown);
  const firstStrategy = evidence.find((action) => action.strategy);
  const dismissedCount = dismissed.length + dismissedEvidence.length;
  // The lead of the Agent tab sent the reader here for one action: the tab mounts the list with all rows, and
  // the action opens in its dialog. One that left the list in the meantime closes at once, below.
  const {
    shownAction,
    setShownAction,
    highlightedAction,
    setHighlightedAction,
  } = model;
  let effectiveOpenKey = openKey;
  if (shownAction && shownAction !== consumedShownAction) {
    setFilter("all");
    setExpanded(true);
    setConsumedShownAction(shownAction);
    setFocusKey(shownAction);
    setOpenKey(shownAction);
    effectiveOpenKey = shownAction;
  } else if (!shownAction && consumedShownAction !== null) {
    setConsumedShownAction(null);
  }
  if (highlightedAction && highlightedAction !== consumedHighlightedAction) {
    const inActive = actions.some(
      (action) => seoActionKey(action) === highlightedAction,
    );
    const inDismissed = dismissed.some(
      (action) => seoActionKey(action) === highlightedAction,
    );
    setConsumedHighlightedAction(highlightedAction);
    if (inActive) {
      setFilter("all");
      setExpanded(true);
      setFocusKey(highlightedAction);
      setHighlightFocusKey(highlightedAction);
    } else if (inDismissed) {
      setDismissedOpen(true);
      setFocusKey(highlightedAction);
      setHighlightFocusKey(highlightedAction);
    }
  } else if (!highlightedAction && consumedHighlightedAction !== null) {
    setConsumedHighlightedAction(null);
  }
  // The dialog holds its action by key: a Task for it changes the action, and the dialog shows the new state.
  // An action that left the list closes its dialog, and the dialog does not open again when it comes back.
  // A dismissed action moves to its fold: its dialog stays open on the new state, with its Restore.
  const opened = [...(dialogActions ?? actions), ...dismissed].find(
    (action) => seoActionKey(action) === effectiveOpenKey,
  );
  if (effectiveOpenKey && !opened) setOpenKey(null);
  return (
    <div ref={root} className="space-y-2">
      {!hideFilterBar && filters.length > 1 ? (
        // One control with its parts: the app's segmented look, buttons with a pressed state.
        // On a phone the parts keep one line and the track scrolls: wrapped, the pills broke into uneven rows.
        // A faded edge says the track goes on, where a count cut at the edge looked broken.
        // min-w-0: a fieldset is at least as wide as its content by default, and would not scroll.
        <div className="flex px-2">
          <fieldset
            ref={filterLine}
            className={cn(
              SEGMENTED_CONTROL_CLASS_NAME,
              "scroll-edge-x min-w-0 overflow-x-auto",
            )}
          >
            <legend className="sr-only">{t("actions.filter.label")}</legend>
            {filters.map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={shown === key}
                data-state={shown === key ? "on" : "off"}
                // 40 px for a finger on a phone, as the other controls of the workspace.
                className={cn(
                  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
                  "flex-none max-sm:h-10",
                )}
                onClick={() => {
                  if (key === shown) return;
                  setFilter(key);
                  setExpanded(false);
                  setPresses((count) => count + 1);
                  if (highlightedAction) setHighlightedAction?.(null);
                }}
              >
                {key === "all" || key === "reviews" ? null : (
                  <span
                    aria-hidden
                    className={cn("size-1.5 rounded-full", RAIL[key])}
                  />
                )}
                {t(SEO_ACTION_FILTER_LABEL[key])}
                <span className="tabular-nums">{counts[key]}</span>
              </button>
            ))}
          </fieldset>
        </div>
      ) : null}
      {/* Suggestions alone keep the line that says they are no errors; the dialog of each one says it too. */}
      {rows.length > 0 &&
      rows.every((action) => action.kind === "opportunity") ? (
        <p className="text-muted-foreground px-2 text-sm">
          {t("actions.opportunitiesHelp")}
        </p>
      ) : null}
      {rows.length > 0 && (
        <ul
          // A pressed filter brings its rows in one after the other, as the first paint does.
          key={presses}
          ref={list}
          role="list"
          aria-label={t("actions.title")}
          className={cn(SEO_ROW_LIST_CLASS, "stagger [--stagger-step:30ms]")}
        >
          {(expanded ? rows : rows.slice(0, VISIBLE_ACTIONS)).map((action) =>
            action.kind === "evidence" ? (
              <EvidenceRow
                key={action.key}
                action={action}
                model={model}
                startOpen={
                  ordered.length === 1 ||
                  (led === "strategy" && action === firstStrategy)
                }
              />
            ) : (
              <SeoWorklistRow
                key={seoActionKey(action)}
                action={action}
                highlighted={seoActionKey(action) === highlightedAction}
                recommendedTest={isExperiment(action)}
                priority={seoActionPlanPriority(model.data, action)}
                severity={severity(action)}
                rail={RAIL[bucket(action)]}
                model={model}
                onOpen={() => {
                  const key = seoActionKey(action);
                  setFocusKey(key);
                  setOpenKey(key);
                  if (shownAction) setShownAction?.(null);
                  if (highlightedAction) setHighlightedAction?.(null);
                }}
              />
            ),
          )}
        </ul>
      )}
      {rows.length > VISIBLE_ACTIONS && (
        <SeoShowMore
          expanded={expanded}
          more={t("strategy.actions.more", {
            count: rows.length - VISIBLE_ACTIONS,
          })}
          onToggle={() => setExpanded(!expanded)}
        />
      )}
      {/* Dismissed actions and recommendations stay reachable for a Restore; the fold counts them and opens only on request. */}
      {dismissedCount > 0 && (
        <details
          ref={dismissedFold}
          open={dismissedOpen}
          onToggle={(event) => setDismissedOpen(event.currentTarget.open)}
          className={HOLDER_ITEM_CLASS}
        >
          <SeoFoldSummary className="min-h-11 justify-between px-4 py-2 text-sm font-medium">
            {t("actions.dismissed.title", { count: dismissedCount })}
          </SeoFoldSummary>
          <div className="border-t p-2">
            <ul
              role="list"
              aria-label={t("actions.dismissed.title", {
                count: dismissedCount,
              })}
              className={SEO_ROW_LIST_CLASS}
            >
              {dismissed.map((action) => (
                <SeoWorklistRow
                  key={seoActionKey(action)}
                  action={action}
                  dismissed
                  highlighted={seoActionKey(action) === highlightedAction}
                  aside={
                    model.data.availableActions.canEdit && (
                      <Button
                        type="button"
                        size="sm"
                        variant="link"
                        className="text-muted-foreground shrink-0 pe-3"
                        loading={model.pending}
                        onClick={() => void restore(action)}
                      >
                        {t("actions.dismissed.restore")}
                      </Button>
                    )
                  }
                  severity={severity(action)}
                  rail={RAIL.suggestions}
                  model={model}
                  onOpen={() => {
                    const key = seoActionKey(action);
                    setFocusKey(key);
                    setOpenKey(key);
                    if (shownAction) setShownAction?.(null);
                    if (highlightedAction) setHighlightedAction?.(null);
                  }}
                />
              ))}
              {dismissedEvidence.map((action) => (
                <DismissedEvidenceRow
                  key={action.key}
                  action={action}
                  model={model}
                />
              ))}
            </ul>
          </div>
        </details>
      )}
      <SeoActionDialog
        action={opened}
        severity={opened ? severity(opened) : null}
        model={model}
        onClose={() => {
          setOpenKey(null);
          if (shownAction) setShownAction?.(null);
        }}
        onCloseAutoFocus={(event) => {
          // Focus goes back to the row; a row that a new check took away gives it to the first row. A row that
          // moved into the dismissed fold opens the fold and gives the focus to its title.
          event.preventDefault();
          const row = root.current?.querySelector<HTMLElement>(
            `[data-action-key="${focusKey}"]`,
          );
          if (row?.closest("details:not([open])")) {
            setDismissedOpen(true);
            dismissedFold.current?.querySelector("summary")?.focus();
            return;
          }
          (
            row ??
            list.current?.querySelector<HTMLElement>("button, summary") ??
            dismissedFold.current?.querySelector("summary")
          )?.focus();
        }}
      />
    </div>
  );
}

function SeoWorklistRow({
  action,
  dismissed = false,
  highlighted = false,
  aside,
  severity,
  priority = null,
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
  recommendedTest?: boolean;
  rail: string;
  model: SeoWorkspaceModel;
  onOpen: () => void;
}) {
  const t = useSeoResultTranslations("App.Seo");
  const tooltips = useTranslations("App.Seo.tooltips");
  const effortKey = effortTooltipKey(action.effort);
  const statusKey = statusTooltipKey(action.status);
  const tip = (text: string, hint: string | undefined) => (
    <SeoTooltip content={hint}>
      <span>{text}</span>
    </SeoTooltip>
  );
  const page =
    seoPageLabel(model.data, action.pageUrl) ??
    seoPageName(action.pageUrl, seoSiteUrl(model.data), t("pages.home"));
  const titleId = useId();
  const factsId = useId();
  const labelsId = useId();
  const reasonId = useId();
  return (
    <li className={aside ? "flex items-center" : undefined}>
      <button
        type="button"
        data-action-key={seoActionKey(action)}
        data-highlighted={highlighted ? "true" : undefined}
        // The title names the row; the page and the finding, then the labels, describe it in the order on screen.
        aria-labelledby={titleId}
        aria-describedby={`${factsId} ${labelsId}${dismissed && action.dismissedReason ? ` ${reasonId}` : ""}`}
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
        <span className="min-w-0 flex-1 gap-3 self-center sm:flex sm:items-center">
          <span className="block min-w-0 sm:flex-1">
            <span
              id={titleId}
              className="block text-sm font-medium break-words"
            >
              {action.title}
            </span>
            {/* The page and what the check found, in two quiet lines at most: the dialog has all of it. */}
            <span
              id={factsId}
              className="text-muted-foreground line-clamp-2 block text-xs break-words"
            >
              {page}
            </span>
            {/* A saved reason shows in the folded list too, so the owner need not open each row to read it. */}
            {dismissed && action.dismissedReason ? (
              <span
                id={reasonId}
                lang="en"
                className="text-muted-foreground line-clamp-2 block text-xs break-words"
              >
                {t("actions.dismissed.reasonPrefix")} {action.dismissedReason}
              </span>
            ) : null}
          </span>
          {/* The severity, the plan's rating, the state and the effort describe the title in one quiet line: the
              title and its page lead. A dot between two labels never ends or starts a line. */}
          <span
            id={labelsId}
            lang="en"
            className={cn(
              SEO_LABEL_LINE_CLASS,
              "text-muted-foreground gap-y-1 text-xs max-sm:mt-1",
            )}
          >
            {[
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
              // The severity of the issue the check found stays on the row where the plan rated its step: the two
              // are named apart, so neither reads as the other.
              severity ? (
                <SeoSeverity severity={severity} labelled />
              ) : (
                tip(
                  t(`actions.kind.${action.kind}`),
                  action.kind === "fix"
                    ? tooltips("actionKindFix")
                    : action.kind === "opportunity"
                      ? tooltips("actionKindOpportunity")
                      : undefined,
                )
              ),
              // The plan's own rating of the step this action belongs to, where it gave one.
              priority ? <SeoPriority priority={priority} labelled /> : null,
              // Once a Task exists its state counts more than the effort.
              !dismissed &&
                (action.status === "recommended" && action.effort !== "unknown"
                  ? tip(
                      `${t("actions.effort")}: ${t(`priority.${action.effort}`)}`,
                      effortKey ? tooltips(effortKey) : undefined,
                    )
                  : tip(
                      t(`actions.${action.status}`),
                      statusKey ? tooltips(statusKey) : undefined,
                    )),
            ]
              .filter(Boolean)
              .map((label, at) => (
                <span key={at} className={SEO_LABEL_ITEM_CLASS}>
                  {at > 0 ? <SeoLabelDot /> : null}
                  {label}
                </span>
              ))}
          </span>
        </span>
        <ChevronRight className={cn(SEO_ROW_ARROW_CLASS, "self-center")} />
      </button>
      {aside}
    </li>
  );
}

function EvidenceRow({
  action,
  model,
  startOpen,
}: {
  action: SeoEvidenceAction;
  model: SeoWorkspaceModel;
  startOpen: boolean;
}) {
  const t = useSeoResultTranslations("App.Seo");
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
    <li lang="en">
      <details>
        <SeoFoldSummary className="min-h-12 gap-3 px-3 py-3 text-sm">
          <span
            aria-hidden
            className={cn(
              "w-1 self-stretch shrink-0 rounded-full",
              RAIL[action.bucket],
            )}
          />
          <span className="min-w-0 flex-1 font-medium break-words">
            {action.title}
          </span>
          <span className="text-xs text-muted-foreground">
            {t(SEO_ACTION_FILTER_LABEL[action.bucket])}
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
              loading={model.pending}
              onClick={() => void model.setReviewDismissed(review, true)}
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
function DismissedEvidenceRow({
  action,
  model,
}: {
  action: SeoEvidenceAction;
  model: SeoWorkspaceModel;
}) {
  const t = useSeoResultTranslations("App.Seo");
  const tooltips = useTranslations("App.Seo.tooltips");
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
          lang="en"
          className={cn(
            SEO_LABEL_LINE_CLASS,
            "text-muted-foreground gap-y-1 text-xs max-sm:mt-1",
          )}
        >
          {[
            <SeoTooltip
              key="dismissed"
              content={tooltips("actionStatusDismissed")}
            >
              <span>{t("actions.dismissed.chip")}</span>
            </SeoTooltip>,
            t(SEO_ACTION_FILTER_LABEL[action.bucket]),
          ].map((label, at) => (
            <span key={at} className={SEO_LABEL_ITEM_CLASS}>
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
          loading={model.pending}
          onClick={() => void model.setReviewDismissed(review, false)}
        >
          {t("actions.dismissed.restore")}
        </Button>
      )}
    </li>
  );
}
