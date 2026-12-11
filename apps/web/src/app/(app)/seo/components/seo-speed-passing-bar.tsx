"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import { SeoSpeedMark } from "./seo-speed-status";

/** Site speed in one line: the count of pages that pass, or of pages that miss Google's limits, and one button to the pages. */
export function SeoSpeedPassingBar({
  count,
  action,
  footer = false,
  failing = false,
}: {
  count: number;
  action: ReactNode;
  /** A quiet line at the foot of a section, not a card of its own: there it is a note, not a finding. */
  footer?: boolean;
  /** The count is of pages that miss Google's limits, not of pages that pass. */
  failing?: boolean;
}) {
  const t = useTranslations("App.Seo");
  return (
    <div
      data-testid="seo-speed-passing-bar"
      className={cn(
        "flex flex-wrap items-center gap-2",
        footer
          ? "text-muted-foreground gap-x-3 px-2 text-xs"
          : cn(HOLDER_ITEM_CLASS, "justify-between px-4 py-2.5 text-sm"),
      )}
    >
      <SeoSpeedMark status={failing ? "needs_improvement" : "good"}>
        {t(
          failing ? "actions.queue.speedFailing" : "actions.queue.speedPassing",
          { count },
        )}
      </SeoSpeedMark>
      {action}
    </div>
  );
}
