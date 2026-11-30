"use client";

import { ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, type RefObject, useId } from "react";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import { SeoField, SeoSelect } from "./seo-form-fields";
import { SeoPlanDiscussButton } from "./seo-plan-discuss-button";
import {
  type SeoPlanMessageModel,
  seoPlanLead,
} from "./seo-plan-message-model";
import { SeoPlanReasoning } from "./seo-plan-reasoning";
import { SeoPlanRemaining } from "./seo-plan-remaining";
import { SeoPlanStep } from "./seo-plan-step";
import { SeoFoldSummary } from "./seo-shared";
import type { useSelectedSeoPlan } from "./use-selected-seo-plan";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/** The steps the plan shows open; the rest wait one fold away. */
const PLAN_LEAD_STEPS = 3;

/** A fold under the overview's introduction, in the weight of the body text. */
const OVERVIEW_FOLD_CLASS =
  "text-muted-foreground hover:text-foreground -ms-1.5 inline-flex min-h-11 items-center gap-1.5 rounded-md px-1.5 text-xs font-medium";
/** A label in front of the worker's text, in the reader's language. */
const LABEL_CLASS = "text-foreground font-medium";
/**
 * The SEO worker's plan as one text: a concise TLDR, numbered independent step disclosures that each hold their
 * own details and agent instructions, and supporting context tucked under quiet folds. Every text of the plan is
 * the worker's own English text and shows as plain text. The search figures sit above it, not in it.
 */
export function SeoPlanMessage({
  model,
  selected,
  message,
  titleRef,
  pdf,
  status,
}: {
  model: SeoWorkspaceModel;
  selected: ReturnType<typeof useSelectedSeoPlan>;
  message: SeoPlanMessageModel;
  /** Focus goes to the title when the control that had it leaves the page. */
  titleRef: RefObject<HTMLHeadingElement | null>;
  /** The link to the audit's PDF. */
  pdf?: ReactNode;
  /** A check that runs, or statistics that refresh. */
  status?: ReactNode;
}) {
  const ui = useTranslations("App.Seo");
  const titleId = useId();
  const selector = useId();
  const { options, report, setPicked } = selected;
  const reportLabel =
    options.find((o) => o.value === selected.report?.id)?.label ?? "";
  const first = message.steps[0];
  // The plan leads with two sentences, the evidence and the direction; the rest of both texts sits under the fold.
  const {
    lead: planLead,
    summaryRest,
    directionRest,
  } = seoPlanLead(message.summary, message.strategy);
  const lead = planLead || first?.action;
  const hasOverview = Boolean(
    summaryRest || directionRest || message.alternative || message.revisit,
  );
  // The first steps lead; the rest stay one fold away, in the plan's order.
  const shown = message.steps.slice(0, PLAN_LEAD_STEPS);
  const more = message.steps.slice(PLAN_LEAD_STEPS);
  const { canEdit } = model.data.availableActions;
  const open = (tab: "actions" | "traffic" | "rankings") => () =>
    void model.setFilters({ tab });

  return (
    <section
      aria-labelledby={titleId}
      data-testid="seo-plan-message"
      className={cn(HOLDER_ITEM_CLASS, "content-rise min-w-0 p-5 sm:p-6")}
    >
      <header className="space-y-2 pb-4">
        <h3
          id={titleId}
          ref={titleRef}
          tabIndex={-1}
          className="focus-visible:outline-ring rounded-sm text-lg font-semibold tracking-tight focus-visible:outline-2"
        >
          {ui("planMessage.title")}
        </h3>
        <p
          lang="en"
          className="text-foreground max-w-prose break-words text-sm leading-relaxed sm:text-base"
        >
          {lead}
        </p>
        {hasOverview ? (
          <details key={selected.report?.id} className="min-w-0">
            <SeoFoldSummary className={OVERVIEW_FOLD_CLASS}>
              {ui("planMessage.reasoning")}
            </SeoFoldSummary>
            <div className="max-w-prose space-y-4 pt-2 pb-3 text-sm leading-relaxed">
              {summaryRest ? <p lang="en">{summaryRest}</p> : null}
              {directionRest ? (
                <p className="border-control-border text-muted-foreground border-s-2 ps-3">
                  <span className={LABEL_CLASS}>
                    {ui("planMessage.direction")}
                  </span>{" "}
                  <span lang="en">{directionRest}</span>
                </p>
              ) : null}
              <SeoPlanReasoning
                alternative={message.alternative}
                revisit={message.revisit}
              />
            </div>
          </details>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            {options.length > 1 ? (
              <SeoField id={selector} label={ui("reportFiles.run")}>
                <SeoSelect
                  lang="en"
                  id={selector}
                  options={options}
                  value={selected.report?.id ?? ""}
                  onValueChange={setPicked}
                />
              </SeoField>
            ) : reportLabel ? (
              <p
                lang="en"
                className="text-muted-foreground text-xs tabular-nums"
              >
                {reportLabel}
              </p>
            ) : null}
          </div>
          {pdf ? <div className="shrink-0">{pdf}</div> : null}
        </div>
      </header>
      {/* Keyed by selected report so step disclosures and the overview folds reset cleanly on report switch. */}
      <div
        key={selected.report?.id ?? "plan"}
        className="min-w-0 text-sm leading-relaxed break-words"
      >
        <ol
          role="list"
          aria-label={ui("planMessage.steps")}
          className="border-border border-t"
        >
          {shown.map((step, index) => (
            <SeoPlanStep
              key={step.index}
              step={step}
              index={index}
              defaultOpen={index === 0}
              lead={lead}
              model={model}
            />
          ))}
        </ol>
        {more.length > 0 && (
          // The steps after the first ones stay reachable without pushing the ways forward down the page.
          <details
            className="border-border border-b"
            data-testid="seo-plan-more-steps"
          >
            <SeoFoldSummary className={OVERVIEW_FOLD_CLASS}>
              {ui("planMessage.moreSteps", { count: more.length })}
            </SeoFoldSummary>
            <ol role="list" aria-label={ui("planMessage.moreStepsLabel")}>
              {more.map((step, at) => (
                <SeoPlanStep
                  key={step.index}
                  step={step}
                  index={shown.length + at}
                  defaultOpen={false}
                  lead={lead}
                  model={model}
                />
              ))}
            </ol>
          </details>
        )}
        {canEdit && message.dismissedSteps.length > 0 && (
          // A dismissed step leaves the plan and stays here for its Restore; the plan's own words name it.
          <details
            className="border-border border-b"
            data-testid="seo-plan-dismissed"
          >
            <SeoFoldSummary className={OVERVIEW_FOLD_CLASS}>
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
        )}
        <SeoPlanRemaining message={message} model={model} />
        {status ? (
          <div className="border-border border-b py-3 empty:hidden">
            {status}
          </div>
        ) : null}
        <div className="space-y-4 pt-5">
          {/* Without an Audit there is no agent to write to. The question goes into the chat field: the reader sends it. */}
          {model.data.auditId && report && first ? (
            // One way in: the draft names the plan by its first visible step, and the reader edits it before sending.
            <SeoPlanDiscussButton
              model={model}
              report={report}
              firstStep={first.action}
            />
          ) : null}
          <nav
            aria-label={ui("planMessage.more")}
            className="border-border flex flex-wrap gap-1 border-t pt-4"
          >
            <Button size="sm" variant="ghost" onClick={open("actions")}>
              {ui("tabs.actions")}
              <ArrowRight aria-hidden />
            </Button>
            {(["traffic", "rankings"] as const).map((tab) => (
              <Button key={tab} size="sm" variant="ghost" onClick={open(tab)}>
                {ui(`tabs.${tab}`)}
                <ArrowRight aria-hidden />
              </Button>
            ))}
          </nav>
        </div>
      </div>
    </section>
  );
}
