"use client";

import { useLocale, useTranslations } from "next-intl";
import type { ReactElement, ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import type { SeoPlanPriority } from "./seo-plan-message-model";

/** Delay before showing an SEO tooltip so moving the pointer across controls never flashes hints. */
const SEO_TOOLTIP_DELAY_MS = 300;

/**
 * Calm, non-blocking hover/focus explanation for SEO badges, pills, rank numbers, and compact labels.
 * Passes children through unchanged when `content` is empty.
 */
export function SeoTooltip({
  content,
  children,
  side = "top",
  align = "center",
  lang,
}: {
  content: ReactNode | null | undefined;
  children: ReactElement;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  lang?: string;
}) {
  if (!content) return children;
  return (
    <Tooltip delayDuration={SEO_TOOLTIP_DELAY_MS} disableHoverableContent>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent
        side={side}
        align={align}
        sideOffset={6}
        hideArrow
        lang={lang}
        className="bg-popover text-popover-foreground border-border pointer-events-none max-w-60 border px-2.5 py-1 font-normal leading-snug shadow-sm"
      >
        {content}
      </TooltipContent>
    </Tooltip>
  );
}

/** Orange marks what hurts search most (critical and high), grey marks low; the text beside the mark carries the name. */
export const SEO_SEVERITY_MARK_CLASS: Record<
  "critical" | "major" | "minor",
  string
> = {
  critical: "bg-chart-2",
  major: "bg-chart-2",
  minor: "bg-chart-5",
};

/**
 * How much an issue affects search: a dot and a quiet line of text. The title
 * and the action of a row stay its loudest marks. The hint says what the level means.
 * Labelled, the line says that the level is the severity of the issue the check found: beside the plan's own
 * rating of a step, a bare level read as that rating. The severity is a result of the check, so it is English
 * in every workspace.
 */
export function SeoSeverity({
  severity,
  labelled = false,
}: {
  severity: "critical" | "major" | "minor";
  labelled?: boolean;
}) {
  const t = useSeoResultTranslations("App.Seo");
  const hint = t(`severityHint.${severity}`);
  return (
    <SeoTooltip content={hint} lang="en">
      <span
        lang="en"
        className={cn(
          "inline-flex shrink-0 items-center gap-1.5 text-xs whitespace-nowrap",
          severity === "critical"
            ? "text-foreground font-medium"
            : "text-muted-foreground",
        )}
      >
        <span
          aria-hidden
          className={cn(
            "size-1.5 rounded-full",
            SEO_SEVERITY_MARK_CLASS[severity],
          )}
        />
        {labelled
          ? `${t("issueSeverity.label")}: ${t(`issueSeverity.${severity}`)}`
          : t(`severity.${severity}`)}
      </span>
    </SeoTooltip>
  );
}

/** A quiet state label; the numbers and the next action stay the loudest marks. */
export function SeoState({
  children,
  tooltip,
}: {
  children: ReactNode;
  tooltip?: ReactNode;
}) {
  const badge = (
    <Badge
      data-slot="badge"
      variant="outline"
      className="text-muted-foreground whitespace-normal font-normal"
    >
      {children}
    </Badge>
  );
  return tooltip ? <SeoTooltip content={tooltip}>{badge}</SeoTooltip> : badge;
}

/**
 * The worker's rating of a plan step: a quiet line of text, high in the foreground weight. Only a plan that
 * rated its steps shows one; an unrated step shows no rating, and never reads as low.
 * Labelled, the line says that the rating is the plan's: beside the severity of the issue the step fixes, a bare
 * level read as that severity. The rating is a label of the app, so it is in the reader's language.
 */
export function SeoPriority({
  priority,
  labelled = false,
}: {
  priority: SeoPlanPriority;
  labelled?: boolean;
}) {
  const t = useTranslations("App.Seo");
  const locale = useLocale();
  const hint = t(`planMessage.priorityHint.${priority}`);
  return (
    <SeoTooltip content={hint} lang={locale}>
      <span
        lang={locale}
        className={cn(
          "shrink-0 whitespace-nowrap",
          priority === "high" ? "font-medium" : "text-muted-foreground",
        )}
      >
        {labelled
          ? `${t("planMessage.priorityName")}: ${t(`planMessage.priority.${priority}`)}`
          : t(`planMessage.priority.${priority}`)}
      </span>
    </SeoTooltip>
  );
}
