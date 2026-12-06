"use client";

import {
  ArrowRight,
  Compass,
  ListChecks,
  PauseCircle,
  RefreshCw,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { type ReactNode, type RefObject, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { Label } from "@/components/ui/label";
import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { SeoActionDialog } from "./seo-agent-steps";
import { SEO_INLINE_CHAT_INPUT_ID, SeoInlineChat } from "./seo-chat-panel";
import { SeoAgentOrb } from "./seo-chat-turn";
import { SeoSelect } from "./seo-form-fields";
import { seoOverviewModel } from "./seo-overview-model";
import { SeoPlanInsights } from "./seo-plan-brief";
import {
  type SeoPlanLeverSummary,
  type SeoPlanMessageModel,
  seoPlanIsMechanicalFallback,
  seoPlanLead,
} from "./seo-plan-message-model";
import { SeoPlanPosture } from "./seo-plan-posture";
import { seoSiteUrl } from "./seo-shared";
import { seoSummary } from "./seo-summary-model";
import type { useSelectedSeoPlan } from "./use-selected-seo-plan";
import { type SeoWorkspaceModel, seoActionKey } from "./use-seo-workspace";

/**
 * Unified Strategy & Conversation thread on the Agent tab:
 * 1. Sokosumi SEO's Strategy brief framed as an incoming agent report bubble (left avatar rail,
 *    airier hierarchy, clickable expandable focus areas, and clear handoff to Actions).
 * 2. Natural continuation of the shared SEO agent conversation and compact follow-up composer below.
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
  const [inspectedActionKey, setInspectedActionKey] = useState<string | null>(
    null,
  );
  const dialogTriggerRef = useRef<HTMLElement | null>(null);
  const jumpingToActionsRef = useRef(false);
  const overview = seoOverviewModel(model.data);
  const inspectedAction = inspectedActionKey
    ? model.data.actions.find(
        (action) => seoActionKey(action) === inspectedActionKey,
      )
    : undefined;
  if (inspectedActionKey && !inspectedAction) setInspectedActionKey(null);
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

  const mechanicalFallback = seoPlanIsMechanicalFallback(
    message.summary,
    message.strategy,
    message.thesis,
  );
  const {
    lead: planLead,
    summaryRest,
    directionRest,
  } = seoPlanLead(message.summary, message.strategy, message.thesis);
  const topStep = message.steps[0];
  const activeLevers = message.levers.filter(
    (lever) => lever.status === "in_plan",
  );
  const activeLeverNames = activeLevers.map((lever) =>
    ui(`planMessage.levers.${lever.lever}`),
  );
  const fallbackHeadline =
    activeLeverNames.length > 3
      ? ui("planMessage.fallbackHeadlineLeversMore", {
          levers: activeLeverNames.slice(0, 2).join(", "),
          more: activeLeverNames.length - 2,
        })
      : activeLeverNames.length > 0
        ? ui("planMessage.fallbackHeadlineLevers", {
            levers: format.list(activeLeverNames),
          })
        : message.steps.length > 0
          ? ui("planMessage.fallbackHeadlineSteps", {
              steps: message.steps.length,
            })
          : planLead;
  const usesLocalizedFallbackHeadline =
    mechanicalFallback &&
    (activeLeverNames.length > 0 || message.steps.length > 0);
  const fallbackLead =
    activeLevers.length > 0 && message.steps.length > 0
      ? message.remaining.length > 0
        ? ui("planMessage.fallbackSummaryWithMore", {
            levers: activeLevers.length,
            steps: message.steps.length,
            more: message.remaining.length,
          })
        : ui("planMessage.fallbackSummary", {
            levers: activeLevers.length,
            steps: message.steps.length,
          })
      : null;
  const headline = mechanicalFallback
    ? fallbackHeadline
    : planLead || topStep?.action || "";
  const supportingLead = mechanicalFallback ? fallbackLead : null;
  const kickerText = message.thesis?.trim()
    ? ui("planMessage.thesisKicker")
    : mechanicalFallback
      ? ui("planMessage.strategyOverviewKicker")
      : null;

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
              : lever.status === "in_plan"
                ? ui("planMessage.posture.askActiveLeverDraft", {
                    lever: leverName,
                  })
                : ui("planMessage.posture.askLeverDraft", {
                    lever: leverName,
                  });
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
      className="content-rise min-w-0 space-y-6"
    >
      <h2 id={regionTitleId} className="sr-only">
        {ui("planMessage.title")}
      </h2>

      {/* Sticky conversation header: stays visible while reading the brief and follow-up turns */}
      <div
        data-testid="seo-plan-chat-header"
        className="bg-card-background border-border sticky top-0 z-10 flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 rounded-t-lg border-b px-3 py-3"
      >
        <div className="flex min-w-0 items-center gap-3">
          <SeoAgentOrb className="size-8" />
          <div className="min-w-0 space-y-0.5">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="text-foreground text-sm font-semibold">
                {ui("planMessage.authorName")}
              </span>
              <span className="bg-background border-border text-muted-foreground inline-flex items-center rounded-full border px-2 py-0.5 text-2xs font-medium">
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

      {/* Incoming agent report bubble ("other party" chat style: left-aligned with avatar rail, speech tail, and right gutter) */}
      <div className="sm:pe-12 lg:pe-20">
        <div className="flex items-start gap-3.5">
          <SeoAgentOrb className="mt-1 hidden size-8 sm:block" />
          <div
            className={cn(
              HOLDER_ITEM_CLASS,
              "relative min-w-0 flex-1 rounded-3xl rounded-tl-xs shadow-xs",
            )}
          >
            <span
              aria-hidden
              className="bg-background border-border pointer-events-none absolute top-4 -left-1.5 hidden size-3 rotate-45 border-b border-l sm:block"
            />
            <div className="min-w-0 space-y-8 overflow-hidden rounded-3xl rounded-tl-xs p-6 sm:p-8">
              <div className="min-w-0 space-y-3.5">
                {kickerText ? (
                  <p className="text-muted-foreground flex items-center gap-2 text-xs font-medium">
                    <Compass
                      aria-hidden
                      className="text-status-info size-4 shrink-0"
                    />
                    <span>{kickerText}</span>
                  </p>
                ) : null}
                <h3
                  lang={usesLocalizedFallbackHeadline ? undefined : "en"}
                  ref={titleRef}
                  tabIndex={-1}
                  className="text-foreground focus-visible:outline-ring rounded-sm text-xl leading-snug font-semibold tracking-tight break-words focus-visible:outline-2 sm:text-2xl"
                >
                  {headline}
                </h3>
                {supportingLead ? (
                  <p className="text-muted-foreground max-w-prose text-sm leading-relaxed break-words">
                    {supportingLead}
                  </p>
                ) : (
                  <>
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
                  </>
                )}
                {message.alternative || message.revisit ? (
                  <div className="border-border text-muted-foreground mt-4 space-y-2.5 border-t pt-4 text-xs leading-relaxed">
                    {message.alternative ? (
                      <p className="flex items-start gap-2">
                        <PauseCircle
                          aria-hidden
                          className="text-muted-foreground mt-0.5 size-3.5 shrink-0"
                        />
                        <span className="min-w-0">
                          <span className="text-foreground font-medium">
                            {ui("planMessage.skippedForNow")}
                          </span>{" "}
                          <span lang="en">{message.alternative.option}</span>
                          {message.alternative.whyNot ? (
                            <>
                              {" — "}
                              <span lang="en">
                                {message.alternative.whyNot}
                              </span>
                            </>
                          ) : null}
                        </span>
                      </p>
                    ) : null}
                    {message.revisit ? (
                      <p className="flex items-start gap-2">
                        <RefreshCw
                          aria-hidden
                          className="text-status-info mt-0.5 size-3.5 shrink-0"
                        />
                        <span className="min-w-0">
                          <span className="text-foreground font-medium">
                            {ui("planMessage.revisitWhen")}
                          </span>{" "}
                          <span lang="en">{message.revisit}</span>
                        </span>
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>

              <SeoPlanInsights insights={message.insights} />

              <SeoPlanPosture
                levers={message.levers}
                siteUrl={seoSiteUrl(model.data)}
                onOpenActions={model.showActions}
                onInspectAction={(action, trigger) => {
                  dialogTriggerRef.current = trigger;
                  jumpingToActionsRef.current = false;
                  setInspectedActionKey(seoActionKey(action));
                }}
                onAskLever={askAboutLever}
              />

              {totalActionCount > 0 ? (
                <div
                  data-testid={
                    message.remaining.length > 0
                      ? "seo-plan-remaining"
                      : "seo-plan-handoff"
                  }
                  className="bg-chart-5-quinary border-border flex flex-wrap items-center justify-between gap-4 rounded-xl border px-5 py-4"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <ListChecks
                      aria-hidden
                      className="text-status-success mt-0.5 size-4 shrink-0"
                    />
                    <div className="min-w-0 space-y-1">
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
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={model.showActions}
                    className="h-auto min-h-9 max-w-full shrink-0 py-1.5 whitespace-normal"
                  >
                    {ui("planMessage.handoff.openActions", {
                      count: totalActionCount,
                    })}
                    <ArrowRight aria-hidden className="size-4" />
                  </Button>
                </div>
              ) : null}

              {status ? (
                <div className="border-border border-t pt-5 empty:hidden">
                  {status}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {/* Seamless continuation of the shared chat thread & compact composer */}
      {model.data.auditId ? (
        <div data-testid="seo-plan-inline-chat">
          <SeoInlineChat model={model} plan={planChatContext} />
        </div>
      ) : null}

      <SeoActionDialog
        action={inspectedAction}
        severity={
          inspectedAction ? overview.actionSeverity(inspectedAction) : null
        }
        model={model}
        onClose={() => setInspectedActionKey(null)}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (jumpingToActionsRef.current) {
            jumpingToActionsRef.current = false;
            return;
          }
          const trigger = dialogTriggerRef.current;
          if (trigger?.isConnected) {
            trigger.focus();
          } else {
            titleRef.current?.focus();
          }
        }}
        onShowInActions={
          inspectedAction
            ? () => {
                const key = seoActionKey(inspectedAction);
                jumpingToActionsRef.current = true;
                setInspectedActionKey(null);
                model.highlightAction(key);
              }
            : undefined
        }
      />
    </section>
  );
}
