"use client";

import type { ProjectSeoAction } from "@sokosumi/core-client";
import { Check, Copy } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { useClipboard } from "@/hooks/use-clipboard";
import { cn } from "@/lib/utils";
import type { SeoPlanMessageModel } from "./seo-plan-message-model";

/** A button that copies one text, and says so for a moment. */
export function SeoCopyButton({
  text,
  label,
  ariaLabel,
  className,
}: {
  text: string;
  label: string;
  /** Names the action the instructions are for where one plan holds a copy button per step. */
  ariaLabel?: string;
  className?: string;
}) {
  const t = useTranslations("App.Seo");
  const { copied, copy } = useClipboard({
    copySuccessMessage: t("actions.copied"),
    copyErrorMessage: t("actions.copyFailed"),
  });
  return (
    <Button
      size="sm"
      variant="outline"
      className={cn(
        "h-auto min-h-8 max-w-full py-1.5 whitespace-normal wrap-anywhere",
        className,
      )}
      aria-label={ariaLabel}
      onClick={() => {
        void copy(text);
      }}
    >
      {copied ? <Check className="check-pop" /> : <Copy />}
      {copied ? t("actions.copied") : label}
    </Button>
  );
}

/**
 * The action as plain text for a coding agent: what to do first, then what to change, where, why, and the
 * change itself when the check has one.
 */
export function useSeoActionInstructions(
  action: ProjectSeoAction,
  finding: string,
): string {
  const t = useTranslations("App.Seo");
  return [
    t(
      action.id.startsWith("gsc:query:")
        ? "actions.queryAgentLead"
        : action.edit || (action.bodyDraft && "after" in action.bodyDraft)
          ? "actions.copyAgentLead"
          : "actions.inspectAgentLead",
    ),
    seoActionDetails(t, action, finding),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * The ranked step as plain text, with its target, reason and verification. Linked findings may describe an older fix.
 */
export function useSeoPlanStepInstructions(
  step: Pick<
    SeoPlanMessageModel["steps"][number],
    | "action"
    | "pageUrl"
    | "why"
    | "order"
    | "window"
    | "queries"
    | "ideas"
    | "wording"
    | "nextCheck"
  >,
): string {
  const t = useTranslations("App.Seo");
  const format = useFormatter();
  return [
    step.action,
    step.pageUrl ? `${t("actions.copyPage")}: ${step.pageUrl}` : null,
    step.why,
    step.order ? `${t("planMessage.order")} ${step.order}` : null,
    step.window
      ? t("planMessage.window", {
          month: format.dateTime(new Date(`${step.window}-01T00:00:00Z`), {
            month: "long",
            year: "numeric",
            timeZone: "UTC",
          }),
        })
      : null,
    step.queries?.length
      ? t("reportPlan.queries", { queries: step.queries.join(", ") })
      : null,
    step.ideas?.length
      ? `${t("planMessage.ideas")}:\n${step.ideas.join("\n")}`
      : null,
    step.wording ? `${t("planMessage.wording")}: ${step.wording}` : null,
    step.nextCheck ? `${t("planMessage.check")}: ${step.nextCheck}` : null,
  ]
    .filter(Boolean)
    .join("\n\n");
}

type ReportTranslator = ReturnType<typeof useTranslations<"App.Seo">>;

export function seoActionDetails(
  t: ReportTranslator,
  action: ProjectSeoAction,
  finding: string,
): string {
  // Match the decision panel. Reference keys are not instructions, but the
  // observations alongside them still explain why a change was suggested.
  const evidence = action.decision
    ? action.evidence.flatMap((line) => {
        if (line === "rankingData.page.ranked")
          return [t("actions.rankingEvidence")];
        return /^[a-f0-9]{64}$/u.test(line) ? [] : [line];
      })
    : action.evidence;
  return [
    action.title,
    `${t("actions.copyPage")}: ${action.pageUrl}`,
    finding,
    // Without an issue behind it the finding line is the effect: it is not said twice.
    action.decision || finding === action.expectedEffect
      ? null
      : `${t("actions.effect")}: ${action.expectedEffect}`,
    finding === action.why ? null : action.why,
    action.decision
      ? `${t("actions.alternative")}: ${action.decision.alternative}`
      : null,
    action.decision
      ? `${t("actions.nextCheck")}: ${action.decision.nextCheck}`
      : null,
    evidence.length ? evidence.map((line) => `- ${line}`).join("\n") : null,
    action.edit?.target.trim()
      ? `${t("actions.copyTarget")}: ${action.edit.target}`
      : null,
    action.edit
      ? `${t("actions.before")}:\n${action.edit.before?.trim() ? action.edit.before : t("actions.noBefore")}`
      : null,
    action.edit ? `${t("actions.after")}:\n${action.edit.after}` : null,
    // Only a checked draft goes to the agent; a held-back one has no text to use.
    action.bodyDraft && "after" in action.bodyDraft
      ? [
          action.bodyDraft.devices.length === 1
            ? t("actions.draftDevice", { device: action.bodyDraft.devices[0] })
            : null,
          `${t("actions.draftBefore")}:\n${action.bodyDraft.before}\n\n${t("actions.draftAfter")}:\n${action.bodyDraft.after}\n\n${t("actions.draftNote")}`,
        ]
          .filter(Boolean)
          .join("\n\n")
      : null,
  ]
    .filter(Boolean)
    .join("\n\n");
}
