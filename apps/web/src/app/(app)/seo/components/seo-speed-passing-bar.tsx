"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import type { SeoVitalStatus } from "./seo-speed-model";
import { SeoSpeedMark } from "./seo-speed-status";

/** Site speed in one line: the count of pages that pass, or of pages that miss Google's limits, and one button to the pages. */
export function SeoSpeedPassingBar({
  count,
  total,
  action,
  footer = false,
  failing = false,
  status,
}: {
  count: number;
  /** Every page of the speed report, also those Google has no data for. */
  total: number;
  action: ReactNode;
  /** A quiet line at the foot of a section, not a card of its own: there it is a note, not a finding. */
  footer?: boolean;
  /** The count is of pages that miss Google's limits, not of pages that pass. */
  failing?: boolean;
  /** The worst vital status across failing pages so "poor" shows its own mark instead of "needs_improvement". */
  status?: SeoVitalStatus;
}) {
  const t = useTranslations("App.Seo");
  const markStatus: SeoVitalStatus =
    status ?? (failing ? "needs_improvement" : "good");
  return (
    <div
      data-testid="seo-speed-passing-bar"
      className={cn(
        "flex flex-wrap items-center gap-2 tabular-nums",
        footer
          ? "text-muted-foreground gap-x-3 px-2 text-xs"
          : cn(HOLDER_ITEM_CLASS, "justify-between px-4 py-2.5 text-sm"),
      )}
    >
      <SeoSpeedMark status={markStatus} announceStatus={false}>
        {t(
          failing ? "actions.queue.speedFailing" : "actions.queue.speedPassing",
          { count, total, rest: total - count },
        )}
      </SeoSpeedMark>
      {action}
    </div>
  );
}
