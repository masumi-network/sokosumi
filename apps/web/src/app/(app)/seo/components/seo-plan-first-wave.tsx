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

type SeoPlanStepItem = SeoPlanMessageModel["steps"][number];

/** Whether the step holds the action a jump from the Agent tab or the chat asked to show. */
export function seoPlanStepHighlighted(
  step: SeoPlanStepItem,
  highlightedKey: string | null | undefined,
) {
  return Boolean(
    highlightedKey &&
      (step.actions.some((action) => seoActionKey(action) === highlightedKey) ||
        (step.review.kind === "action" &&
          seoActionKey(step.review.action) === highlightedKey)),
  );
}

/** The sentences the plan leads with: a step leaves out a reason that only repeats them. */
export function seoPlanStepLead(message: SeoPlanMessageModel) {
  const { lead } = seoPlanLead(
    message.summary,
    message.strategy,
    message.thesis,
  );
  return lead || message.steps[0]?.action || "";
}

/**
 * Pinned "First wave" priority moves on the Actions tab, sourced directly from the active audit plan.
 * Keeps numbered step disclosures, agent instructions, Task creation, and dismissed-step restore together.
 */
export function SeoPlanFirstWave({
  model,
  message,
  reportId,
  focusLever,
  context,
  dismissedOnly = false,
}: {
  model: SeoWorkspaceModel;
  message: SeoPlanMessageModel;
  reportId?: string;
  /** Optional strategic focus filter from the Actions tab; hides steps outside this category. */
  focusLever?: SeoPlanLeverKey | null;
  /** The plan's reasoning, closing the card: it explains the steps above it. */
  context?: ReactNode;
  /** Only the fold of dismissed steps, without the card: the steps themselves lead the queue's one list. */
  dismissedOnly?: boolean;
}) {
  const ui = useTranslations("App.Seo");
  const headingId = useId();
  const rootRef = useRef<HTMLElement>(null);
  const { canEdit } = model.data.availableActions;
  const highlightedKey = model.highlightedAction;
  const visibleSteps = focusLever
    ? message.steps.filter((step) => seoPlanStepLever(step) === focusLever)
    : message.steps;
  const visibleDismissed = focusLever
    ? message.dismissedSteps.filter(
        (step) => seoPlanStepLever(step) === focusLever,
      )
    : message.dismissedSteps;
  const visibleDoneCount = visibleSteps.filter(
    (step) => step.state === "done",
  ).length;
  const stepMatchesHighlight = (step: SeoPlanStepItem) =>
    seoPlanStepHighlighted(step, highlightedKey);
  const hasHighlightedDismissed = visibleDismissed.some(stepMatchesHighlight);
  useSeoHighlightedScroll(rootRef, highlightedKey);
  const effectiveLead = seoPlanStepLead(message);
  const showDismissed = canEdit && visibleDismissed.length > 0;

  if (dismissedOnly ? !showDismissed : !visibleSteps.length && !showDismissed) {
    return null;
  }

  const dismissedFold = showDismissed ? (
    <details
      data-testid="seo-plan-dismissed"
      ref={(fold) => {
        if (
          fold &&
          focusLever &&
          model.requestedSection?.current === "dismissed"
        ) {
          model.requestedSection.current = null;
          fold.open = true;
          fold.querySelector("summary")?.focus();
        }
      }}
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
                    void model.setActionDismissed(step.review.action, false);
                  } else {
                    void model.setReviewDismissed(step.review.target, false);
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
  ) : null;

  if (dismissedOnly) {
    return (
      <section
        ref={rootRef}
        aria-label={ui("actions.firstWave.title")}
        data-testid="seo-first-wave-dismissed"
        className="min-w-0 px-2 text-sm"
      >
        {dismissedFold}
      </section>
    );
  }

  return (
    <section
      ref={rootRef}
      aria-labelledby={headingId}
      data-testid="seo-first-wave"
      className={cn(HOLDER_ITEM_CLASS, "min-w-0 p-4 sm:p-5")}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 pb-3">
        <h3 id={headingId} className="text-base font-semibold">
          {ui("actions.firstWave.title")}
        </h3>
        <div className="flex flex-wrap items-center gap-3">
          {visibleSteps.length > 0 ? (
            <p className="text-muted-foreground text-xs font-medium tabular-nums">
              {ui("actions.firstWave.progress", {
                done: visibleDoneCount,
                total: visibleSteps.length,
              })}
            </p>
          ) : null}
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
            className={cn(
              "border-border border-t",
              // The card's own edge closes the list: a last rule above empty padding reads as a stray line.
              !showDismissed && "[&>li:last-child]:border-b-0",
            )}
          >
            {visibleSteps.map((step, index) => {
              const highlighted = stepMatchesHighlight(step);
              return (
                <SeoPlanStep
                  key={step.index}
                  step={step}
                  index={index}
                  defaultOpen={highlighted}
                  highlighted={highlighted}
                  lead={effectiveLead}
                  model={model}
                />
              );
            })}
          </ol>
        ) : null}
        {dismissedFold}
      </div>
      {context}
    </section>
  );
}
