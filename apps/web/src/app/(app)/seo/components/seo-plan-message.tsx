"use client";

import { ArrowRight } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { type ReactNode, type RefObject, useId } from "react";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { Label } from "@/components/ui/label";
import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { SEO_INLINE_CHAT_INPUT_ID, SeoInlineChat } from "./seo-chat-panel";
import { SeoAgentOrb } from "./seo-chat-turn";
import { SeoSelect } from "./seo-form-fields";
import { SeoPlanInsights } from "./seo-plan-brief";
import {
  type SeoPlanLeverSummary,
  type SeoPlanMessageModel,
  seoPlanLead,
} from "./seo-plan-message-model";
import { SeoPlanDemandSample, SeoPlanPosture } from "./seo-plan-posture";
import { seoKeywordDemand, seoSummary } from "./seo-summary-model";
import type { useSelectedSeoPlan } from "./use-selected-seo-plan";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const TOP_DEMAND_ROWS = 5;

/**
 * Unified Strategy & Conversation card on the Agent tab:
 * 1. Sokosumi SEO's Strategy brief as Message #1 (with one concise audit-scope evidence line under the byline,
 *    thesis, situation/direction prose, trade-offs, demand sample, and 5-lever posture table) plus a handoff banner to Actions.
 * 2. Seamless inline continuation of the shared SEO agent conversation inside the exact same white card.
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
  /** Focus goes to the strategy headline when a prior control leaves the page. */
  titleRef: RefObject<HTMLHeadingElement | null>;
  /** The link to the audit's PDF. */
  pdf?: ReactNode;
  /** Statistics refresh status (or check status when the Checks timeline is hidden). */
  status?: ReactNode;
}) {
  const ui = useTranslations("App.Seo");
  const format = useFormatter();
  const reportText = useSeoResultTranslations("App.Seo");
  const reportFormat = useSeoResultFormatter();
  const regionTitleId = useId();
  const selector = useId();
  const { options, report, setPicked } = selected;
  const numbers = seoSummary(model.data);
  const pageCount = report?.pageIds.length || model.data.scope.pageIds.length;
  const checkCount = report
    ? report.coverage.checked + report.coverage.skipped + report.coverage.failed
    : (numbers.tests?.total ?? 0);
  const competitorCount = model.data.competitors.length;
  const evidenceParts = [
    options.length <= 1 && report
      ? ui("planMessage.evidence.basedOn", {
          day: format.dateTime(new Date(report.observedAt), {
            dateStyle: "medium",
            timeZone: "UTC",
          }),
        })
      : null,
    pageCount > 0
      ? ui("planMessage.evidence.pages", { count: pageCount })
      : null,
    checkCount > 0
      ? ui("planMessage.evidence.tests", { count: checkCount })
      : null,
    competitorCount > 0
      ? ui("planMessage.evidence.competitors", { count: competitorCount })
      : null,
  ].filter((part): part is string => part !== null);
  const {
    lead: planLead,
    summaryRest,
    directionRest,
  } = seoPlanLead(message.summary, message.strategy, message.thesis);
  const headline = planLead || message.steps[0]?.action || "";
  const hasDemandSample =
    seoKeywordDemand(model.data, TOP_DEMAND_ROWS).rows.length > 0;
  const totalActionCount = message.steps.length + message.remaining.length;
  const planChatContext =
    report && report.auditPlanChatAvailable !== false
      ? {
          observationId: report.id,
          audience: report.auditPlanAudience ?? ("public" as const),
        }
      : undefined;

  const focusInlineChat = () => {
    requestAnimationFrame(() => {
      const field = document.getElementById(SEO_INLINE_CHAT_INPUT_ID);
      if (field instanceof HTMLTextAreaElement) {
        field.focus();
        field.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    });
  };

  const askAboutLever =
    model.data.auditId && planChatContext
      ? (lever: SeoPlanLeverSummary) => {
          const leverName = ui(`planMessage.levers.${lever.lever}`);
          const draft =
            report?.auditPlanAudience === "task"
              ? ui("planMessage.discuss")
              : ui("planMessage.posture.askLeverDraft", { lever: leverName });
          model.openChat(draft, planChatContext, { openSheet: false });
          focusInlineChat();
        }
      : undefined;

  const remainingSeverityText = message.remainingSeverity.length
    ? reportFormat.list(
        message.remainingSeverity.map((part) =>
          reportText("summary.severityCount", {
            count: part.count,
            severity: part.severity,
          }),
        ),
      )
    : null;

  const handoffDetails: string[] = [];
  if (message.steps.length > 0) {
    handoffDetails.push(
      ui("planMessage.handoff.progress", {
        done: message.doneStepCount,
        total: message.steps.length,
      }),
    );
  }
  if (remainingSeverityText) {
    handoffDetails.push(
      ui("planMessage.handoff.waitingOutside", {
        breakdown: remainingSeverityText,
      }),
    );
  }

  return (
    <section
      aria-labelledby={regionTitleId}
      data-testid="seo-plan-message"
      className={cn(HOLDER_ITEM_CLASS, "content-rise min-w-0 overflow-hidden")}
    >
      <h2 id={regionTitleId} className="sr-only">
        {ui("planMessage.title")}
      </h2>

      {/* Message #1: Sokosumi SEO authors the Strategy brief */}
      <div className="space-y-4 p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0 space-y-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <SeoAgentOrb className="size-7" />
              <span className="text-foreground text-sm font-semibold">
                {ui("planMessage.authorName")}
              </span>
              <span className="text-muted-foreground text-xs">
                {"· "}
                {ui("planMessage.briefLabel")}
              </span>
            </div>
            {evidenceParts.length > 0 ? (
              <p
                data-testid="seo-plan-evidence"
                className="text-muted-foreground text-xs tabular-nums"
              >
                {evidenceParts.join(" · ")}
              </p>
            ) : null}
          </div>
          <div className="flex max-w-full flex-wrap items-center gap-2">
            {options.length > 1 ? (
              <div className="min-w-0 max-w-full">
                <Label htmlFor={selector} className="sr-only">
                  {ui("reportFiles.run")}
                </Label>
                <SeoSelect
                  lang="en"
                  id={selector}
                  size="sm"
                  triggerClassName="py-1 *:data-[slot=select-value]:line-clamp-none *:data-[slot=select-value]:block *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:truncate"
                  options={options}
                  value={selected.report?.id ?? ""}
                  onValueChange={setPicked}
                />
              </div>
            ) : null}
            {pdf ? <div className="min-w-0 max-w-full">{pdf}</div> : null}
          </div>
        </div>

        <div
          className={cn(
            "grid gap-5",
            hasDemandSample &&
              "md:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] md:items-start",
          )}
        >
          <div className="min-w-0 space-y-2.5">
            <h3
              lang="en"
              ref={titleRef}
              tabIndex={-1}
              className="text-foreground focus-visible:outline-ring rounded-sm text-lg leading-snug font-semibold tracking-tight break-words focus-visible:outline-2 sm:text-xl"
            >
              {headline}
            </h3>
            {summaryRest ? (
              <p
                lang="en"
                className="text-muted-foreground max-w-prose text-sm leading-relaxed break-words"
              >
                {summaryRest}
              </p>
            ) : null}
            {directionRest ? (
              <p
                lang="en"
                className="text-muted-foreground max-w-prose text-sm leading-relaxed break-words"
              >
                {directionRest}
              </p>
            ) : null}
            {message.alternative || message.revisit ? (
              <div className="border-border text-muted-foreground space-y-1 border-t pt-2.5 text-xs leading-relaxed">
                {message.alternative ? (
                  <p>
                    <span className="text-foreground font-medium">
                      {ui("planMessage.skippedForNow")}
                    </span>{" "}
                    <span lang="en">{message.alternative.option}</span>
                    {message.alternative.whyNot ? (
                      <>
                        {" — "}
                        <span lang="en">{message.alternative.whyNot}</span>
                      </>
                    ) : null}
                  </p>
                ) : null}
                {message.revisit ? (
                  <p>
                    <span className="text-foreground font-medium">
                      {ui("planMessage.revisitWhen")}
                    </span>{" "}
                    <span lang="en">{message.revisit}</span>
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
          {hasDemandSample ? <SeoPlanDemandSample model={model} /> : null}
        </div>

        <SeoPlanInsights insights={message.insights} />

        <SeoPlanPosture
          levers={message.levers}
          onOpenActions={model.showActions}
          onAskLever={askAboutLever}
        />

        {totalActionCount > 0 ? (
          <div
            data-testid={
              message.remaining.length > 0
                ? "seo-plan-remaining"
                : "seo-plan-handoff"
            }
            className="bg-senary border-border flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3"
          >
            <div className="min-w-0 space-y-0.5">
              <p className="text-foreground text-sm font-semibold">
                {message.remaining.length > 0
                  ? ui("planMessage.handoff.titleWithMore", {
                      firstWave: message.steps.length,
                      more: message.remaining.length,
                    })
                  : ui("planMessage.handoff.title", {
                      firstWave: message.steps.length,
                    })}
              </p>
              {handoffDetails.length > 0 ? (
                <p className="text-muted-foreground text-xs">
                  {handoffDetails.join(" · ")}
                </p>
              ) : null}
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={model.showActions}
              className="h-auto min-h-8 max-w-full shrink-0 py-1 whitespace-normal"
            >
              {ui("planMessage.handoff.openActions", {
                count: totalActionCount,
              })}
              <ArrowRight aria-hidden className="size-4" />
            </Button>
          </div>
        ) : null}

        {status ? (
          <div className="border-border border-t pt-3 empty:hidden">
            {status}
          </div>
        ) : null}
      </div>

      {/* Seamless A1 follow-up discussion inside the exact same white card */}
      {model.data.auditId ? (
        <div data-testid="seo-plan-inline-chat">
          <div className="text-muted-foreground flex items-center gap-3 px-5 text-xs sm:px-6">
            <span aria-hidden className="bg-border h-px flex-1" />
            <span>{ui("planMessage.followUpDiscussion")}</span>
            <span aria-hidden className="bg-border h-px flex-1" />
          </div>
          <SeoInlineChat model={model} plan={planChatContext} />
        </div>
      ) : null}
    </section>
  );
}
