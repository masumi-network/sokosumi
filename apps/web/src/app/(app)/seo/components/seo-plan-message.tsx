"use client";

import type { ProjectSeoAction } from "@sokosumi/core-client";
import { ArrowRight, Bot } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, type RefObject, useId } from "react";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import { SeoField, SeoSelect } from "./seo-form-fields";
import { SeoPlanHandoff } from "./seo-plan-handoff";
import {
  type SeoPlanMessageModel,
  seoPlanExcerpt,
} from "./seo-plan-message-model";
import { SeoPlanStep } from "./seo-plan-step";
import { SeoFoldSummary } from "./seo-shared";
import type { useSelectedSeoPlan } from "./use-selected-seo-plan";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/** A fold under the overview's introduction, in the weight of the body text. */
const OVERVIEW_FOLD_CLASS =
  "text-muted-foreground hover:text-foreground -ms-1.5 inline-flex min-h-11 items-center gap-1.5 rounded-md px-1.5 text-xs font-medium";
/** A label in front of the worker's text, in the reader's language. */
const LABEL_CLASS = "text-foreground font-medium";
/**
 * The SEO worker's plan as one text: the audit overview in the worker's own introduction, a central agent handoff,
 * numbered independent step disclosures, and the worker's reasoning and figures tucked under quiet folds. Every text
 * of the plan is the worker's own English text and shows as plain text, whole: nothing is cut, repeated or replaced.
 */
export function SeoPlanMessage({
  model,
  selected,
  message,
  onOpen,
  titleRef,
  pdf,
  status,
  figures,
}: {
  model: SeoWorkspaceModel;
  selected: ReturnType<typeof useSelectedSeoPlan>;
  message: SeoPlanMessageModel;
  onOpen: (action: ProjectSeoAction, button: HTMLButtonElement) => void;
  /** Focus goes to the title when the control that had it leaves the page. */
  titleRef: RefObject<HTMLHeadingElement | null>;
  /** The link to the audit's PDF. */
  pdf?: ReactNode;
  /** A check that runs, or statistics that refresh. */
  status?: ReactNode;
  /** The search numbers of the audit: each opens its tab. */
  figures?: ReactNode;
}) {
  const ui = useTranslations("App.Seo");
  const titleId = useId();
  const selector = useId();
  const { options, setPicked } = selected;
  const reportLabel =
    options.find((o) => o.value === selected.report?.id)?.label ?? "";
  const first = message.steps[0];
  const summary = seoPlanExcerpt(message.summary);
  const direction = seoPlanExcerpt(message.strategy ?? "");
  const useDirection = !summary.lead && Boolean(direction.lead);
  const introduction = summary.lead || direction.lead || first.action;
  const strategy = useDirection ? direction.rest : message.strategy;
  const hasReasoning = Boolean(
    summary.rest || strategy || message.alternative || message.revisit,
  );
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
          {introduction}
        </p>
        {hasReasoning ? (
          <details key={selected.report?.id} className="min-w-0">
            <SeoFoldSummary className={OVERVIEW_FOLD_CLASS}>
              {ui("planMessage.reasoning")}
            </SeoFoldSummary>
            <div className="max-w-prose space-y-4 pt-2 pb-3 text-sm leading-relaxed">
              {summary.rest ? <p lang="en">{summary.rest}</p> : null}
              {strategy ? (
                <p className="border-control-border text-muted-foreground border-s-2 ps-3">
                  <span className={LABEL_CLASS}>
                    {ui("planMessage.direction")}
                  </span>{" "}
                  <span lang="en">{strategy}</span>
                </p>
              ) : null}
              {message.alternative ? (
                <div className="space-y-1.5">
                  <p className={LABEL_CLASS}>{ui("planMessage.later")}</p>
                  <p lang="en" className="text-muted-foreground">
                    <span className={LABEL_CLASS}>
                      {message.alternative.option}
                    </span>
                    <br />
                    {message.alternative.whyNot}
                  </p>
                </div>
              ) : null}
              {message.revisit ? (
                <div className="space-y-1.5">
                  <p className={LABEL_CLASS}>{ui("planMessage.revisit")}</p>
                  <p lang="en" className="text-muted-foreground">
                    {message.revisit}
                  </p>
                </div>
              ) : null}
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
          {message.steps.map((step, index) => (
            <SeoPlanStep
              key={index}
              step={step}
              index={index}
              defaultOpen={index === 0}
              workspace={model.data}
              onOpen={onOpen}
            />
          ))}
        </ol>
        {status ? (
          <div className="border-border border-b py-3 empty:hidden">
            {status}
          </div>
        ) : null}
        <div className="space-y-4 pt-5">
          {figures ? (
            <details className="min-w-0">
              <SeoFoldSummary className={OVERVIEW_FOLD_CLASS}>
                {ui("agent.figures.label")}
              </SeoFoldSummary>
              <div className="max-w-prose space-y-3 pt-2 pb-3">{figures}</div>
            </details>
          ) : null}
          <SeoPlanHandoff
            message={message}
            reportLabel={reportLabel}
            websiteUrl={model.data.websiteUrl}
          />

          {/* Without an Audit there is no agent to write to. The question goes into the chat field: the reader sends it. */}
          {model.data.auditId && first ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground text-xs">
                {ui("planMessage.ask.title")}
              </span>
              {(["how", "why"] as const).map((key) => (
                <Button
                  key={key}
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    model.openChat(
                      ui(`planMessage.ask.${key}Question`, {
                        step: first.action,
                      }),
                    )
                  }
                >
                  <Bot aria-hidden />
                  {ui(`planMessage.ask.${key}`)}
                </Button>
              ))}
            </div>
          ) : null}
          <nav
            aria-label={ui("planMessage.more")}
            className="border-border flex flex-wrap gap-1 border-t pt-4"
          >
            <Button size="sm" variant="ghost" onClick={open("actions")}>
              {message.rest
                ? ui("planMessage.rest", { count: message.rest })
                : ui("tabs.actions")}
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
