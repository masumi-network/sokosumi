"use client";

import type { ProjectSeoAction } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { Fragment, type ReactNode, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import {
  SEGMENTED_CONTROL_CLASS_NAME,
  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
} from "@/components/ui/segmented-control-classes";
import { useSeoWorklistFocus } from "@/hooks/effects/use-seo-worklist-focus";
import { cn } from "@/lib/utils";
import {
  DismissedEvidenceRow,
  EvidenceRow,
  SeoWorklistRow,
  WORKLIST_RAIL,
} from "./seo-action-worklist-rows";
import { SeoActionDialog } from "./seo-agent-steps";
import { SeoFindingRow, type SeoOverviewFinding } from "./seo-overview";
import {
  SEO_ACTION_FILTER_LABEL,
  type SeoActionBucket,
  type SeoActionFilter,
  type SeoIssueSeverity,
  seoActionBucket,
  seoActionWorklist,
} from "./seo-overview-model";
import { seoActionPlanPriority } from "./seo-report-plan-model";
import { SEO_ROW_LIST_CLASS, SeoFoldSummary, SeoShowMore } from "./seo-shared";
import type { SeoEvidenceAction } from "./seo-worklist-evidence";
import { type SeoWorkspaceModel, seoActionKey } from "./use-seo-workspace";

export interface SeoWorklistFindingItem {
  kind: "finding";
  key: string;
  finding: SeoOverviewFinding;
  badgeLabel?: string;
  isEarlier?: boolean;
}

/** A row of another source (a content idea, a site crawl problem) that sorts into the list by its impact group. */
export interface SeoWorklistOtherRow {
  kind: "row";
  key: string;
  bucket: SeoActionBucket;
  node: ReactNode;
}

type WorklistItem =
  | ProjectSeoAction
  | SeoEvidenceAction
  | SeoWorklistFindingItem
  | SeoWorklistOtherRow;

const VISIBLE_ACTIONS = 6;
const ORDER = { high: 0, low: 3, suggestions: 5 };
const STILL_OPEN_HIGH_ORDER = 1;
const TEST_IDEA_ORDER = 2;
const STILL_OPEN_LOW_ORDER = 4;

/**
 * The actions and rule findings of the Actions tab as one unified worklist: one sorted list with a single
 * Show more control at the bottom. Clicking an action row opens its dialog; clicking a finding row expands
 * its evidence inline. Dismissed actions stand apart in a collapsed fold at the bottom.
 */
export function SeoActionWorklist({
  actions,
  dialogActions,
  dismissed = [],
  dismissedEvidence = [],
  evidence = [],
  findings = [],
  otherRows = [],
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
  /** Unplanned and earlier ("Still open") findings merged into the same priority-ordered list. */
  findings?: SeoWorklistFindingItem[];
  /** Rows of the other queue sources, rendered by their owner, in the same impact order. */
  otherRows?: SeoWorklistOtherRow[];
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
  const bucket = (action: WorklistItem): SeoActionBucket => {
    if (action.kind === "evidence" || action.kind === "row")
      return action.bucket;
    if (action.kind === "finding") {
      return action.finding.severity === "critical" ||
        action.finding.severity === "major"
        ? "high"
        : "low";
    }
    return seoActionBucket(action, severity(action));
  };
  // Current high-impact fixes lead, followed by high-impact Still open findings, test ideas,
  // current low-impact fixes, minor Still open findings, and suggestions.
  const order = (action: WorklistItem) => {
    const itemBucket = bucket(action);
    if (action.kind === "finding") {
      if (action.isEarlier) {
        return itemBucket === "high"
          ? STILL_OPEN_HIGH_ORDER
          : STILL_OPEN_LOW_ORDER;
      }
      return ORDER[itemBucket];
    }
    if (
      action.kind !== "evidence" &&
      action.kind !== "row" &&
      action.status === "recommended" &&
      isExperiment(action) &&
      itemBucket !== "high"
    ) {
      return TEST_IDEA_ORDER;
    }
    return ORDER[itemBucket];
  };
  const ordered: WorklistItem[] = [
    ...actions,
    ...evidence,
    ...findings,
    ...otherRows,
  ].sort((a, b) => order(a) - order(b));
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
                    className={cn("size-1.5 rounded-full", WORKLIST_RAIL[key])}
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
            action.kind === "row" ? (
              <Fragment key={action.key}>{action.node}</Fragment>
            ) : action.kind === "evidence" ? (
              <EvidenceRow
                key={action.key}
                action={action}
                model={model}
                // No row opens by itself; only a jump to the strategy from the Agent tab opens its first card.
                startOpen={led === "strategy" && action === firstStrategy}
              />
            ) : action.kind === "finding" ? (
              <SeoFindingRow
                key={action.key}
                model={model}
                finding={action.finding}
                badgeLabel={action.badgeLabel}
                rail={WORKLIST_RAIL[bucket(action)]}
              />
            ) : (
              <SeoWorklistRow
                key={seoActionKey(action)}
                action={action}
                highlighted={seoActionKey(action) === highlightedAction}
                recommendedTest={isExperiment(action)}
                priority={seoActionPlanPriority(model.data, action)}
                severity={severity(action)}
                rail={WORKLIST_RAIL[bucket(action)]}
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
                  rail={WORKLIST_RAIL.suggestions}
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
