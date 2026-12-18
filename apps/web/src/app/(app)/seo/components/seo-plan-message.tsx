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
import {
  SEO_INLINE_CHAT_INPUT_ID,
  type SeoChatThreadMessage,
  SeoInlineChat,
} from "./seo-chat-panel";
import { seoRankingSiteCount } from "./seo-competitors-model";
import { seoOverviewModel } from "./seo-overview-model";
import { SeoPlanBriefBubble } from "./seo-plan-brief-bubble";
import {
  type SeoPlanLeverSummary,
  type SeoPlanMessageModel,
  seoPlanMessage,
  seoPreviousPlanReport,
} from "./seo-plan-message-model";
import { seoSummary } from "./seo-summary-model";
import type { useSelectedSeoPlan } from "./use-selected-seo-plan";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * Unified Strategy & Conversation thread on the Agent tab:
 * 1. Sokosumi SEO's Strategy brief framed as an incoming agent report bubble. Its kicker row carries what the plan
 *    rests on, the plan's report picker and PDF. The picker is not the header timeline: it lists every report with a
 *    plan, while the timeline shows five days, one check a day, and moves the period of the whole page.
 * 2. The shared SEO agent conversation around it, in time order, in one bounded chat window with the composer
 *    pinned below. Every report with a written plan is a message: a report made after a question is a new message
 *    under it, and older reports scroll out above.
 */
export function SeoPlanMessage({
  model,
  selected,
  message,
  titleRef,
  pdf,
  status,
  searchFigures,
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
  /** How the property does in search: a section of the plan, before the keyword demand. */
  searchFigures?: ReactNode;
}) {
  const ui = useTranslations("App.Seo");
  const reportText = useSeoResultTranslations("App.Seo");
  const reportFormat = useSeoResultFormatter();
  const regionTitleId = useId();
  const selector = useId();
  const { options, report, setPicked } = selected;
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
  const competitorCount = seoRankingSiteCount(model.data.competitors);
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
        field.scrollIntoView({
          behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)")
            .matches
            ? "auto"
            : "smooth",
          block: "nearest",
        });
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

  const picker =
    options.length > 1 ? (
      <div className="min-w-0 max-w-full">
        <Label htmlFor={selector} className="sr-only">
          {ui("reportFiles.run")}
        </Label>
        <Select
          value={selected.report?.id ?? ""}
          onValueChange={(id) => {
            setPicked(id);
            // The bubble remounts per report, so the picker inside it is new: give it focus back.
            requestAnimationFrame(() =>
              document.getElementById(selector)?.focus(),
            );
          }}
        >
          <SelectTrigger
            id={selector}
            lang="en"
            size="sm"
            // A text trigger in the kicker line: no box until hover, and a finger-sized target on a phone.
            className="text-foreground hover:bg-accent dark:hover:bg-accent h-7 w-auto max-w-52 gap-1 rounded-md border-0 bg-transparent px-1.5 py-0 font-medium shadow-none max-sm:h-auto max-sm:min-h-11 dark:bg-transparent [&_svg]:size-3.5 *:data-[slot=select-value]:block *:data-[slot=select-value]:line-clamp-none *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:truncate *:data-[slot=select-value]:text-xs"
          >
            <SelectValue>
              {compactReportLabel ? <bdi>{compactReportLabel}</bdi> : null}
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
    ) : null;

  const brief = (
    <SeoPlanBriefBubble
      key={report?.id ?? "default"}
      model={model}
      message={message}
      previousReport={seoPreviousPlanReport(selected.reports, report)}
      titleRef={titleRef}
      searchFigures={searchFigures}
      onAskQuestion={askQuestion}
      onAskLever={askAboutLever}
      planControls={{
        evidence: evidenceParts.length > 0 ? evidenceParts.join(" · ") : null,
        picker,
        pdf,
      }}
    />
  );
  const statusLine = status ? (
    <div className="px-1 sm:ps-12">{status}</div>
  ) : null;

  // Every report with a written plan is a message of the thread, in time
  // order. The report in view carries the plan's controls; earlier and later
  // ones read as compact briefs.
  const { actionSeverity } = seoOverviewModel(model.data);
  const selectedMessage: SeoChatThreadMessage = {
    key: report?.id ?? "default",
    at: report?.observedAt,
    node: brief,
    selected: true,
  };
  // Oldest first, so reports of the same time keep one order whichever is picked.
  const messages: SeoChatThreadMessage[] = selected.reports
    .toReversed()
    .flatMap((other): SeoChatThreadMessage[] => {
      if (other.id === report?.id) return [selectedMessage];
      const otherMessage = seoPlanMessage(model.data, other, actionSeverity);
      return otherMessage
        ? [
            {
              key: other.id,
              at: other.observedAt,
              node: (
                <SeoPlanBriefBubble
                  model={model}
                  message={otherMessage}
                  previousReport={seoPreviousPlanReport(
                    selected.reports,
                    other,
                  )}
                  compact
                  // Actions build from the picked report: open them for this one.
                  onNavigateToActions={() => setPicked(other.id)}
                />
              ),
            },
          ]
        : [];
    });
  if (!messages.includes(selectedMessage)) messages.push(selectedMessage);

  return (
    <section
      aria-labelledby={regionTitleId}
      data-testid="seo-plan-message"
      className="content-rise min-w-0 space-y-5"
    >
      <h2 id={regionTitleId} className="sr-only">
        {ui("planMessage.title")}
      </h2>

      {/* The brief is a message of the chat: a window whose older messages scroll out above. */}
      {model.data.auditId ? (
        <div data-testid="seo-plan-inline-chat">
          <SeoInlineChat
            model={model}
            plan={planChatContext}
            messages={messages}
            footer={statusLine}
          />
        </div>
      ) : (
        <>
          {brief}
          {statusLine}
        </>
      )}
    </section>
  );
}
