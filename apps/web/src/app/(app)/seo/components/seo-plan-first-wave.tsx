"use client";

import { useTranslations } from "next-intl";
import { type ReactNode, useId } from "react";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import {
  type SeoPlanMessageModel,
  seoPlanLead,
} from "./seo-plan-message-model";
import { SeoPlanStep } from "./seo-plan-step";
import { SeoFoldSummary } from "./seo-shared";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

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
  actions,
}: {
  model: SeoWorkspaceModel;
  message: SeoPlanMessageModel;
  reportId?: string;
  /** Optional header action (e.g. CSV export) when no secondary worklist section renders below. */
  actions?: ReactNode;
}) {
  const ui = useTranslations("App.Seo");
  const headingId = useId();
  const { canEdit } = model.data.availableActions;
  const { lead } = seoPlanLead(
    message.summary,
    message.strategy,
    message.thesis,
  );
  const effectiveLead = lead || message.steps[0]?.action || "";

  if (!message.steps.length && !(canEdit && message.dismissedSteps.length)) {
    return null;
  }

  return (
    <section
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
          {message.steps.length > 0 ? (
            <p className="text-muted-foreground text-xs font-medium tabular-nums">
              {ui("actions.firstWave.progress", {
                done: message.doneStepCount,
                total: message.steps.length,
              })}
            </p>
          ) : null}
          {actions}
        </div>
      </div>
      <div
        key={reportId ?? "first-wave"}
        className="min-w-0 text-sm leading-relaxed break-words"
      >
        {message.steps.length > 0 ? (
          <ol
            role="list"
            aria-label={ui("planMessage.steps")}
            className="border-border border-t"
          >
            {message.steps.map((step, index) => (
              <SeoPlanStep
                key={step.index}
                step={step}
                index={index}
                defaultOpen={index === 0}
                lead={effectiveLead}
                model={model}
              />
            ))}
          </ol>
        ) : null}
        {canEdit && message.dismissedSteps.length > 0 ? (
          <details
            className="border-border border-b"
            data-testid="seo-plan-dismissed"
          >
            <SeoFoldSummary className={DISMISSED_FOLD_CLASS}>
              {ui("actions.dismissed.title", {
                count: message.dismissedSteps.length,
              })}
            </SeoFoldSummary>
            <ul
              role="list"
              aria-label={ui("actions.dismissed.title", {
                count: message.dismissedSteps.length,
              })}
              className="space-y-2 py-3"
            >
              {message.dismissedSteps.map((step) => (
                <li key={step.index} className="flex items-start gap-3">
                  <span lang="en" className="min-w-0 flex-1 break-words">
                    {step.action}
                  </span>
                  <Button
                    size="sm"
                    variant="link"
                    className="text-muted-foreground shrink-0"
                    loading={model.pending}
                    onClick={() =>
                      step.review.kind === "action"
                        ? void model.setActionDismissed(
                            step.review.action,
                            false,
                          )
                        : void model.setReviewDismissed(
                            step.review.target,
                            false,
                          )
                    }
                  >
                    {ui("actions.dismissed.restore")}
                  </Button>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>
    </section>
  );
}
