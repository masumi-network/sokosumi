"use client";

import { useTranslations } from "next-intl";
import { type ReactNode, type RefObject, useId } from "react";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";
import { SEO_INLINE_CHAT_INPUT_ID, SeoInlineChat } from "./seo-chat-panel";
import {
  SeoAuditFavicon,
  SeoPlanBriefBubble,
  useSeoPlanChatTitle,
} from "./seo-plan-brief-bubble";
import {
  type SeoPlanLeverSummary,
  type SeoPlanMessageModel,
  seoPreviousPlanReport,
} from "./seo-plan-message-model";
import { seoSiteUrl } from "./seo-shared";
import { seoSummary } from "./seo-summary-model";
import type { useSelectedSeoPlan } from "./use-selected-seo-plan";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * Unified Strategy & Conversation thread on the Agent tab:
 * 1. Sticky audit header with the audited site's favicon, page/audit name + date, and compact report controls.
 * 2. Sokosumi SEO's Strategy brief framed as an incoming agent report bubble.
 * 3. Natural continuation of the shared SEO agent conversation and compact follow-up composer below.
 */
export function SeoPlanMessage({
  model,
  selected,
  message,
  titleRef,
  pdf,
  status,
  showDemand = true,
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
  /** Set false when the Search performance hero card directly above already plots keyword demand. */
  showDemand?: boolean;
}) {
  const ui = useTranslations("App.Seo");
  const reportText = useSeoResultTranslations("App.Seo");
  const reportFormat = useSeoResultFormatter();
  const regionTitleId = useId();
  const selector = useId();
  const { options, report, setPicked } = selected;
  const { title: chatTitle } = useSeoPlanChatTitle(model, report);
  const selectedKind = report
    ? reportText.has(`analysis.${report.kind}`)
      ? reportText(`analysis.${report.kind}`)
      : reportText("timeline.checkRun")
    : null;
  const selectedShortDate = report
    ? reportFormat.dateTime(new Date(report.observedAt), {
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      })
    : null;
  const compactReportLabel =
    selectedKind && selectedShortDate
      ? reportText("reportFiles.version", {
          checkType: selectedKind,
          date: selectedShortDate,
        })
      : null;
  const numbers = seoSummary(model.data);
  const pageCount = report?.pageIds.length || model.data.scope.pageIds.length;
  const checkCount = report
    ? report.coverage.checked + report.coverage.skipped + report.coverage.failed
    : (numbers.tests?.total ?? 0);
  const competitorCount = model.data.competitors.length;
  const evidenceParts = [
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

  const askQuestion =
    model.data.auditId &&
    planChatContext &&
    report?.auditPlanAudience !== "task"
      ? (question: string) => {
          model.openChat(question, planChatContext, { openSheet: false });
          focusInlineChat();
        }
      : undefined;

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

  return (
    <section
      aria-labelledby={regionTitleId}
      data-testid="seo-plan-message"
      className="content-rise min-w-0 space-y-5"
    >
      <h2 id={regionTitleId} className="sr-only">
        {ui("planMessage.title")}
      </h2>

      {/* Sticky single-row audit conversation header. `-top-4` cancels `main[data-app-main]`'s 1rem top padding so the opaque holder-matched mask sits flush against the scrollport top (and mobile header) with zero bleed gap. */}
      <div
        data-testid="seo-plan-chat-header"
        className="bg-card-background sticky -top-4 z-10 -mx-2 px-2 pt-2 pb-1"
      >
        <div className="bg-background border-border flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg border px-3 py-2 md:flex-nowrap">
          <div className="flex min-w-0 items-center gap-3">
            <SeoAuditFavicon
              siteUrl={seoSiteUrl(model.data)}
              alt=""
              className="size-8"
            />
            <div className="min-w-0 space-y-0.5">
              <p
                data-testid="seo-plan-chat-title"
                className="text-foreground truncate text-sm font-semibold"
              >
                {chatTitle}
              </p>
              <p
                data-testid="seo-plan-evidence"
                className="text-muted-foreground truncate text-xs tabular-nums"
              >
                {evidenceParts.length > 0
                  ? evidenceParts.join(" · ")
                  : ui("planMessage.authorName")}
              </p>
            </div>
          </div>
          {options.length > 1 || pdf ? (
            <div className="flex max-w-full shrink-0 flex-wrap items-center gap-1.5">
              {options.length > 1 ? (
                <div className="min-w-0 max-w-full">
                  <Label htmlFor={selector} className="sr-only">
                    {ui("reportFiles.run")}
                  </Label>
                  <Select
                    value={selected.report?.id ?? ""}
                    onValueChange={setPicked}
                  >
                    <SelectTrigger
                      id={selector}
                      lang="en"
                      size="sm"
                      className="h-8 w-auto max-w-44 gap-1.5 px-2.5 py-1 sm:max-w-52 *:data-[slot=select-value]:line-clamp-none *:data-[slot=select-value]:block *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:truncate *:data-[slot=select-value]:text-xs"
                    >
                      <SelectValue>
                        {compactReportLabel ? (
                          <bdi>{compactReportLabel}</bdi>
                        ) : null}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent lang="en" align="end">
                      {options.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          <bdi>{option.label}</bdi>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
              {pdf ? <div className="min-w-0 max-w-full">{pdf}</div> : null}
            </div>
          ) : null}
        </div>
      </div>

      <SeoPlanBriefBubble
        key={report?.id ?? "default"}
        model={model}
        message={message}
        previousReport={seoPreviousPlanReport(selected.reports, report)}
        titleRef={titleRef}
        showDemand={showDemand}
        onAskQuestion={askQuestion}
        onAskLever={askAboutLever}
      />

      {status ? <div className="px-1 sm:ps-12">{status}</div> : null}

      {/* Seamless continuation of the shared chat thread & compact composer */}
      {model.data.auditId ? (
        <div data-testid="seo-plan-inline-chat">
          <SeoInlineChat model={model} plan={planChatContext} />
        </div>
      ) : null}
    </section>
  );
}
