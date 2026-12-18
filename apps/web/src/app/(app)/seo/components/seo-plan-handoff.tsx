"use client";

import { ArrowRight, Check, ListChecks } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  type SeoPlanLeverKey,
  type SeoPlanMessageModel,
  type SeoPlanStepDiffStatus,
  seoPlanStepReasons,
} from "./seo-plan-message-model";
import { STATE_KEY } from "./seo-plan-step";

const BUBBLE_STEP_LIMIT = 7;

type SeoPlanStepItem = SeoPlanMessageModel["steps"][number];

/**
 * The plan's top seven priority steps in the bubble, each with why it is in the plan, with their progress and the one way to the Actions tab. Each step opens
 * its details. The narrow chat sheet keeps the summary row only: its steps live on the Actions tab.
 */
export function SeoPlanHandoff({
  message,
  compact,
  leadCountsSteps,
  canEdit,
  stepComparison,
  onOpenActions,
  onInspectStep,
}: {
  message: SeoPlanMessageModel;
  compact: boolean;
  /** The summary line above already says the step count, so the title says it only when no summary shows. */
  leadCountsSteps: boolean;
  canEdit: boolean;
  /** While the reader compares with the previous audit: "new" or "carried" per step index. */
  stepComparison?: ReadonlyMap<number, SeoPlanStepDiffStatus> | null;
  onOpenActions: () => void;
  onInspectStep: (
    step: SeoPlanStepItem,
    lever: SeoPlanLeverKey | null,
    trigger: HTMLElement,
  ) => void;
}) {
  const ui = useTranslations("App.Seo");
  const listId = useId();
  const totalActionCount = message.steps.length + message.remaining.length;
  if (
    totalActionCount === 0 &&
    !(canEdit && message.dismissedSteps.length > 0)
  ) {
    return null;
  }
  const openStepCount = Math.max(
    0,
    message.steps.length - message.doneStepCount,
  );
  // The handoff speaks about this plan only; the Actions tab badge owns the count of every open action.
  const title =
    message.steps.length > 0
      ? leadCountsSteps
        ? null
        : ui("planMessage.handoff.title", {
            firstWave: openStepCount > 0 ? openStepCount : message.steps.length,
          })
      : totalActionCount > 0
        ? null
        : ui("actions.dismissed.title", {
            count: message.dismissedSteps.length,
          });
  const progress =
    message.steps.length > 0
      ? ui("planMessage.handoff.progress", {
          done: message.doneStepCount,
          total: message.steps.length,
        })
      : null;
  const leverByStep = new Map<number, SeoPlanLeverKey>();
  for (const lever of message.levers) {
    for (const step of lever.steps) leverByStep.set(step.index, lever.lever);
  }
  const showSteps = !compact && message.steps.length > 0;
  // The chat bubble is an executive summary: the top steps only, the rest wait on the Actions tab.
  const shownSteps = message.steps.slice(0, BUBBLE_STEP_LIMIT);
  const hiddenStepCount = message.steps.length - shownSteps.length;
  const moreStepsLink = showSteps && hiddenStepCount > 0;

  return (
    <div
      data-testid={
        compact
          ? undefined
          : message.remaining.length > 0
            ? "seo-plan-remaining"
            : "seo-plan-handoff"
      }
      className="min-w-0 space-y-2 pt-1"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div id={listId} className="min-w-0 space-y-0.5">
          {title ? (
            <p className="text-foreground text-sm font-medium">{title}</p>
          ) : null}
          {progress ? (
            <p className="text-muted-foreground text-xs tabular-nums">
              {progress}
            </p>
          ) : null}
        </div>
        {/* One way to the Actions tab: where more steps wait, the link under the list is it. */}
        {moreStepsLink ? null : (
          <Button
            size="sm"
            variant="primary"
            onClick={onOpenActions}
            className="max-w-full shrink-0 max-sm:min-h-10"
          >
            <ListChecks aria-hidden className="size-3.5" />
            {ui("planMessage.handoff.openActions")}
            <ArrowRight aria-hidden className="size-3.5" />
          </Button>
        )}
      </div>
      {showSteps ? (
        <ol
          aria-label={ui("planMessage.steps")}
          aria-describedby={progress ? listId : undefined}
          data-testid="seo-plan-bubble-steps"
          className="divide-border divide-y"
        >
          {shownSteps.map((step, position) => {
            const done = step.state === "done";
            const diffStatus = stepComparison?.get(step.index);
            const tags = [
              diffStatus
                ? ui(
                    diffStatus === "new"
                      ? "planMessage.posture.stepStatusNew"
                      : "planMessage.posture.stepStatusCarried",
                  )
                : null,
              step.state === "open"
                ? null
                : ui(`actions.${STATE_KEY[step.state]}`),
            ].filter((tag): tag is string => tag !== null);
            const reasons = done ? [] : seoPlanStepReasons(step);
            return (
              <li key={step.index}>
                <button
                  type="button"
                  onClick={(event) =>
                    onInspectStep(
                      step,
                      leverByStep.get(step.index) ?? null,
                      event.currentTarget,
                    )
                  }
                  className="hover:bg-accent focus-visible:ring-ring -mx-2 grid w-[calc(100%+1rem)] grid-cols-[1.25rem_minmax(0,1fr)] items-start gap-x-2.5 gap-y-0.5 rounded-md px-2 py-2.5 text-left text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset max-sm:min-h-11 sm:grid-cols-[1.25rem_minmax(0,1fr)_auto]"
                >
                  <span
                    aria-hidden
                    className="text-muted-foreground pt-px text-xs font-semibold tabular-nums"
                  >
                    {done ? <Check className="size-4" /> : position + 1}
                  </span>
                  <span
                    lang="en"
                    className={cn(
                      "min-w-0 leading-snug break-words",
                      done
                        ? "text-muted-foreground"
                        : "text-foreground font-medium",
                    )}
                  >
                    {step.action}
                    {reasons.length > 0 ? (
                      <span
                        lang={undefined}
                        className="mt-1.5 flex flex-wrap gap-1.5"
                      >
                        {reasons.map((reason) => (
                          <span
                            key={reason}
                            className="bg-muted text-muted-foreground rounded-full px-2 py-0.5 text-xs font-normal whitespace-nowrap"
                          >
                            {ui(`planMessage.stepReasons.${reason}`)}
                          </span>
                        ))}
                      </span>
                    ) : null}
                  </span>
                  {tags.length > 0 ? (
                    <span
                      data-testid={
                        diffStatus
                          ? `seo-plan-step-diff-${diffStatus}`
                          : undefined
                      }
                      className="text-muted-foreground col-start-2 text-xs whitespace-nowrap sm:col-start-3 sm:row-start-1 sm:pt-px"
                    >
                      {tags.join(" · ")}
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ol>
      ) : null}
      {moreStepsLink ? (
        <Button
          variant="primary"
          onClick={onOpenActions}
          data-testid="seo-plan-more-steps"
          // A long label wraps on a narrow screen instead of widening the page.
          className="group/more mt-4 h-auto min-h-10 max-w-full gap-2.5 px-4 py-2 text-start whitespace-normal has-[>svg]:px-4 max-sm:min-h-11"
        >
          <ListChecks aria-hidden className="size-4" />
          {ui("planMessage.handoff.moreSteps", { count: hiddenStepCount })}
          <ArrowRight
            aria-hidden
            className="size-4 transition-transform duration-150 group-hover/more:translate-x-0.5 motion-reduce:transition-none rtl:rotate-180"
          />
        </Button>
      ) : null}
    </div>
  );
}
