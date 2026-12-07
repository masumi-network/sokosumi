"use client";

import { useTranslations } from "next-intl";
import { type ReactNode, useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { useSeoHighlightedScroll } from "@/hooks/effects/use-seo-highlighted-scroll";
import { cn } from "@/lib/utils";
import {
  type SeoPlanLeverKey,
  type SeoPlanMessageModel,
  seoPlanLead,
  seoPlanStepLever,
} from "./seo-plan-message-model";
import { SeoPlanStep } from "./seo-plan-step";
import { SeoFoldSummary } from "./seo-shared";
import { type SeoWorkspaceModel, seoActionKey } from "./use-seo-workspace";

const DISMISSED_FOLD_CLASS =
  "text-muted-foreground hover:text-foreground -ms-1.5 inline-flex min-h-11 items-center gap-1.5 rounded-md px-1.5 text-xs font-medium";

/**
 * Pinned "First wave" priority moves on the Actions tab, sourced directly from the active audit plan.
 * Keeps numbered step disclosures, agent instructions, Task creation, and dismissed-step restore together.
 */
export function SeoPlanFirstWave({
  model,
  message,
  reportId,
  focusLever,
  actions,
}: {
  model: SeoWorkspaceModel;
  message: SeoPlanMessageModel;
  reportId?: string;
  /** Optional strategic focus filter from the Actions tab; hides steps outside this category. */
  focusLever?: SeoPlanLeverKey | null;
  /** Optional header action (e.g. CSV export) when no secondary worklist section renders below. */
  actions?: ReactNode;
}) {
  const ui = useTranslations("App.Seo");
  const headingId = useId();
  const rootRef = useRef<HTMLElement>(null);
  const { canEdit } = model.data.availableActions;
  const highlightedKey = model.highlightedAction;
  const visibleSteps = focusLever
    ? message.steps.filter((step) => seoPlanStepLever(step.kind) === focusLever)
    : message.steps;
  const visibleDismissed = focusLever
    ? message.dismissedSteps.filter(
        (step) => seoPlanStepLever(step.kind) === focusLever,
      )
    : message.dismissedSteps;
  const visibleDoneCount = visibleSteps.filter(
    (step) => step.state === "done",
  ).length;
  const stepMatchesHighlight = (step: SeoPlanMessageModel["steps"][number]) =>
    Boolean(
      highlightedKey &&
        (step.actions.some(
          (action) => seoActionKey(action) === highlightedKey,
        ) ||
          (step.review.kind === "action" &&
            seoActionKey(step.review.action) === highlightedKey)),
    );
  const hasHighlightedDismissed = visibleDismissed.some(stepMatchesHighlight);
  useSeoHighlightedScroll(rootRef, highlightedKey);
  const { lead } = seoPlanLead(
    message.summary,
    message.strategy,
    message.thesis,
  );
  const effectiveLead = lead || message.steps[0]?.action || "";

  if (!visibleSteps.length && !(canEdit && visibleDismissed.length)) {
    return null;
  }

  return (
    <section
      ref={rootRef}
      aria-labelledby={headingId}
      data-testid="seo-first-wave"
      className={cn(HOLDER_ITEM_CLASS, "min-w-0 p-4 sm:p-5")}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 pb-3">
        <div className="space-y-0.5">
          <h3 id={headingId} className="text-base font-semibold">
            {ui("actions.firstWave.title")}
          </h3>
          <p className="text-muted-foreground text-xs">
            {ui("actions.firstWave.subtitle")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {visibleSteps.length > 0 ? (
            <p className="text-muted-foreground text-xs font-medium tabular-nums">
              {ui("actions.firstWave.progress", {
                done: visibleDoneCount,
                total: visibleSteps.length,
              })}
            </p>
          ) : null}
          {actions}
        </div>
      </div>
      <div
        key={`${reportId ?? "first-wave"}:${focusLever ?? "all"}`}
        className="min-w-0 text-sm leading-relaxed break-words"
      >
        {visibleSteps.length > 0 ? (
          <ol
            role="list"
            aria-label={ui("planMessage.steps")}
            className="border-border border-t"
          >
            {visibleSteps.map((step, index) => {
              const highlighted = stepMatchesHighlight(step);
              return (
                <SeoPlanStep
                  key={step.index}
                  step={step}
                  index={index}
                  defaultOpen={highlighted || index === 0}
                  highlighted={highlighted}
                  lead={effectiveLead}
                  model={model}
                />
              );
            })}
          </ol>
        ) : null}
        {canEdit && visibleDismissed.length > 0 ? (
          <details
            className="border-border border-b"
            data-testid="seo-plan-dismissed"
            open={hasHighlightedDismissed || undefined}
            onToggle={(event) => {
              if (hasHighlightedDismissed && !event.currentTarget.open) {
                model.setHighlightedAction?.(null);
              }
            }}
          >
            <SeoFoldSummary className={DISMISSED_FOLD_CLASS}>
              {ui("actions.dismissed.title", {
                count: visibleDismissed.length,
              })}
            </SeoFoldSummary>
            <ul
              role="list"
              aria-label={ui("actions.dismissed.title", {
                count: visibleDismissed.length,
              })}
              className="space-y-2 py-3"
            >
              {visibleDismissed.map((step) => {
                const highlighted = stepMatchesHighlight(step);
                return (
                  <li
                    key={step.index}
                    data-highlighted={highlighted ? "true" : undefined}
                    className={cn(
                      "flex items-start gap-3",
                      highlighted &&
                        "bg-senary ring-ring rounded-lg px-2 py-1 ring-2 ring-inset",
                    )}
                  >
                    <span lang="en" className="min-w-0 flex-1 break-words">
                      {step.action}
                    </span>
                    <Button
                      size="sm"
                      variant="link"
                      className="text-muted-foreground shrink-0"
                      loading={model.pending}
                      onClick={() => {
                        if (highlighted) model.setHighlightedAction?.(null);
                        if (step.review.kind === "action") {
                          void model.setActionDismissed(
                            step.review.action,
                            false,
                          );
                        } else {
                          void model.setReviewDismissed(
                            step.review.target,
                            false,
                          );
                        }
                      }}
                    >
                      {ui("actions.dismissed.restore")}
                    </Button>
                  </li>
                );
              })}
            </ul>
          </details>
        ) : null}
      </div>
    </section>
  );
}
