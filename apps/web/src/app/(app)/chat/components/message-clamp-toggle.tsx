"use client";

import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";

// min-h-6: the 24px target (WCAG 2.5.8); the text alone was 16px. Shared
// with the quote's toggle so the two cannot drift apart again.
export const MESSAGE_CLAMP_TOGGLE_CLASS =
  "text-foreground press inline-flex min-h-6 items-center underline underline-offset-4 text-xs font-medium rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** Show more / Show less under a collapsed message body or brief card. */
export function MessageClampToggle({
  expanded,
  onToggle,
  className,
}: {
  expanded: boolean;
  onToggle: () => void;
  className?: string;
}) {
  const t = useTranslations("App.Channels.Message");
  return (
    <button
      type="button"
      className={cn(MESSAGE_CLAMP_TOGGLE_CLASS, className)}
      onClick={onToggle}
    >
      {expanded ? t("showLess") : t("showMore")}
    </button>
  );
}
