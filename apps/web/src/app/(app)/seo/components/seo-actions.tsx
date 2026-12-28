"use client";

import { useTranslations } from "next-intl";
import { useRef } from "react";
import {
  SEGMENTED_CONTROL_CLASS_NAME,
  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
} from "@/components/ui/segmented-control-classes";
import { cn } from "@/lib/utils";
import { useSeoFixesQueue } from "./seo-action-counts";
import type { SeoSiteHealthJumpTarget } from "./seo-actions-queue-model";
import { SeoActionsUnified } from "./seo-actions-unified";
import { SeoExportMenu } from "./seo-export-menu";
import { seoActionsExport } from "./seo-export-model";
import { SeoPlanFocusAreas } from "./seo-plan-focus-areas";
import {
  SEO_PLAN_LEVERS,
  seoActionLever,
  seoEvidenceLever,
  seoStepLeverMap,
} from "./seo-plan-message-model";
import {
  partitionPromotionPlaces,
  SeoPromotionPlaces,
} from "./seo-promotion-places";
import type { SeoActionSection } from "./seo-shared";
import { seoDismissedEvidence } from "./seo-worklist-evidence";
import { useSelectedSeoPlan } from "./use-selected-seo-plan";
import { type SeoWorkspaceModel, seoActionKey } from "./use-seo-workspace";

export function SeoActions({
  model,
  onOpenSiteHealth,
}: {
  model: SeoWorkspaceModel;
  /** Switches to the top-level Advanced tab, opens the sub tab of the target and scrolls to it. */
  onOpenSiteHealth?: (target: SeoSiteHealthJumpTarget) => void;
}) {
  const fixesButton = useRef<HTMLButtonElement>(null);
  const promotionButton = useRef<HTMLButtonElement>(null);
  const t = useTranslations("App.Seo");
  const selectedPlan = useSelectedSeoPlan(model);
  const activeFocus =
    model.filters.focus ??
    SEO_PLAN_LEVERS.find((lever) => lever === model.filters.category) ??
    null;
  const queue = useSeoFixesQueue(model, selectedPlan.report);
  const { overview, planMessage, hasFirstWave, evidence, searchResult } = queue;
  const stepLeverByActionKey = seoStepLeverMap(planMessage);
  const searchLoaded = model.data.searchQueries !== null;
  // The recheck rule matters only once a Task exists for an action.
  const tracked = overview.actions.some((action) => Boolean(action.taskId));
  const dismissals = model.reviewDismissals;
  const allDismissedEvidence = seoDismissedEvidence(
    model.data,
    searchResult,
    overview.actions,
    t,
    dismissals,
    { includePlaces: false },
  );
  // Actions already represented inside First wave's Dismissed fold stay there so they never appear twice.
  const dismissedFirstWaveActionKeys = new Set(
    hasFirstWave && planMessage && model.data.availableActions.canEdit
      ? planMessage.dismissedSteps.flatMap((step) =>
          step.review.kind === "action"
            ? [seoActionKey(step.review.action)]
            : [],
        )
      : [],
  );
  const unfilteredDismissedActions = overview.dismissedActions.filter(
    (action) => !dismissedFirstWaveActionKeys.has(seoActionKey(action)),
  );
  const dismissedActions = activeFocus
    ? unfilteredDismissedActions.filter(
        (action) =>
          seoActionLever(action, model.data.findings, stepLeverByActionKey) ===
          activeFocus,
      )
    : unfilteredDismissedActions;
  const dismissedEvidence = activeFocus
    ? allDismissedEvidence.filter(
        (item) => seoEvidenceLever(item) === activeFocus,
      )
    : allDismissedEvidence;
  const csv = (
    <SeoExportMenu
      name="actions"
      label={
        evidence.length > 0
          ? t("planning.exportActions", { count: overview.actions.length })
          : undefined
      }
      titleKey={evidence.length ? "planning.savedActions" : "actions.title"}
      workspace={model.data}
      table={(report) => seoActionsExport(overview.actions, report)}
    />
  );

  const promotionPlaces = partitionPromotionPlaces(
    model.data.strategy,
    dismissals,
  );

  // A stale Promotion URL must not hide a requested action.
  const activeSection: SeoActionSection = model.filters.focus
    ? "fixes"
    : model.shownAction || model.highlightedAction
      ? "fixes"
      : model.filters.actions
        ? model.filters.actions
        : model.shownStrategy === "strategy" &&
            (promotionPlaces.active.length ||
              model.data.strategy?.placesNotes?.length)
          ? "promotion"
          : "fixes";

  const sections: {
    id: SeoActionSection;
    label: string;
    count: number;
  }[] = [
    {
      id: "fixes",
      label: t("actions.sections.fixes"),
      // The same count as the Actions tab badge and the queue's All chip without a focus.
      count: queue.total,
    },
    {
      id: "promotion",
      label: t("actions.sections.promotion"),
      count: promotionPlaces.active.length,
    },
  ];

  function selectSection(id: SeoActionSection) {
    if (model.shownStrategy) model.setShownStrategy?.(false);
    if (model.shownAction) model.setShownAction?.(null);
    if (model.highlightedAction) model.setHighlightedAction?.(null);
    void model.setFilters?.({
      tab: "actions",
      actions: id,
      ...(id !== "fixes" && model.filters.focus ? { focus: null } : {}),
    });
  }

  function handleOpenSiteHealth(target: SeoSiteHealthJumpTarget) {
    if (onOpenSiteHealth) {
      onOpenSiteHealth(target);
      return;
    }
    void model.setFilters?.({ tab: "health" });
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <fieldset
          className={cn(
            SEGMENTED_CONTROL_CLASS_NAME,
            "scroll-edge-x min-w-0 overflow-x-auto max-sm:flex max-sm:w-full",
          )}
        >
          <legend className="sr-only">{t("actions.sections.label")}</legend>
          {sections.map(({ id, label, count }) => (
            <button
              key={id}
              ref={
                id === "promotion"
                  ? (button) => {
                      promotionButton.current = button;
                      if (
                        button &&
                        activeSection === "promotion" &&
                        model.requestedSection?.current === "promotion"
                      ) {
                        model.requestedSection.current = null;
                        button.focus();
                      }
                    }
                  : fixesButton
              }
              type="button"
              aria-pressed={activeSection === id}
              data-state={activeSection === id ? "on" : "off"}
              className={cn(
                SEGMENTED_CONTROL_ITEM_CLASS_NAME,
                "max-sm:h-auto max-sm:min-h-10 max-sm:gap-1 max-sm:px-2 max-sm:whitespace-normal sm:flex-none sm:px-4",
              )}
              onClick={() => selectSection(id)}
            >
              <span className="min-w-0 wrap-anywhere">{label}</span>
              {count > 0 ? (
                <span className="text-muted-foreground text-xs tabular-nums">
                  {count}
                </span>
              ) : null}
            </button>
          ))}
        </fieldset>
      </div>

      {activeSection === "fixes" ? (
        <SeoActionsUnified
          model={model}
          queue={queue}
          reportId={selectedPlan.report?.id}
          activeFocus={activeFocus}
          // The plan's reasoning, folded under the filters: it follows the focus area they pick.
          planContext={
            planMessage
              ? (embedded) => (
                  <SeoPlanFocusAreas
                    key={activeFocus ?? "all"}
                    model={model}
                    message={planMessage}
                    report={selectedPlan.report}
                    focus={activeFocus}
                    embedded={embedded}
                  />
                )
              : undefined
          }
          dismissedActions={dismissedActions}
          dismissedEvidence={dismissedEvidence}
          tracked={tracked}
          searchLoaded={searchLoaded}
          csv={csv}
          category={model.filters.category}
          pageId={model.filters.actionsPage}
          onShowAll={() => fixesButton.current?.focus()}
          onCategoryChange={(category) => {
            void model.setFilters?.(
              { category, focus: null, actions: "fixes" },
              { history: "replace" },
            );
          }}
          onPageChange={(actionsPage) =>
            void model.setFilters?.({ actionsPage }, { history: "replace" })
          }
          onOpenSiteHealth={handleOpenSiteHealth}
          promotionCount={promotionPlaces.active.length}
          onOpenPromotion={() => {
            promotionButton.current?.focus();
            selectSection("promotion");
          }}
        />
      ) : null}

      {activeSection === "promotion" ? (
        <SeoPromotionPlaces model={model} />
      ) : null}
    </div>
  );
}
