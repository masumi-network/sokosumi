"use client";

import type { WorkspaceCalendarEntry } from "@sokosumi/core-client";
import { X } from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import {
  entryDetail,
  entryStatus,
  entryTitle,
  layerStyle,
  runCount,
} from "@/app/calendar/calendar-model";
import type { FoldableType } from "@/app/calendar/calendar-types";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { StatusDot, useEntryTime } from "./calendar-entry-block";

/** The panel behind a "12 runs" pill: the day's loops of one layer, and the way to spread them. */
export function CalendarFoldPanel({
  type,
  day,
  entries,
  timeZone,
  onSelect,
  onSpread,
  onClose,
  className,
}: {
  type: FoldableType;
  day: string;
  entries: readonly WorkspaceCalendarEntry[];
  timeZone: string;
  onSelect: (entry: WorkspaceCalendarEntry) => void;
  onSpread: () => void;
  onClose: () => void;
  className?: string;
}) {
  const t = useTranslations("App.Calendar");
  const format = useFormatter();
  const time = useEntryTime(timeZone);
  const total = entries.reduce((sum, entry) => sum + runCount(entry), 0);
  const sorted = [...entries].sort(
    (a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime(),
  );
  return (
    <aside
      aria-label={t("fold.label")}
      className={cn("bg-background flex flex-col overflow-y-auto", className)}
      data-testid="calendar-fold-panel"
      style={layerStyle(type)}
    >
      <div className="border-border flex items-start gap-2 border-b px-3.5 pt-3.5 pb-3">
        <div className="min-w-0 flex-1">
          <div className="text-muted-foreground flex items-center gap-1.5 text-2xs font-medium tracking-wide uppercase">
            <i
              aria-hidden
              className="calendar-swatch inline-block size-2 rounded-xs"
            />
            {t(`layer.${type}`)}
          </div>
          <h2 className="mt-1 text-base leading-5 font-semibold">
            {t("fold.onDay", {
              count: total,
              day: format.dateTime(new Date(`${day}T12:00:00Z`), {
                weekday: "short",
                month: "short",
                day: "numeric",
                timeZone: "UTC",
              }),
            })}
          </h2>
        </div>
        <Button
          aria-label={t("detail.close")}
          onClick={onClose}
          size="icon"
          variant="ghost"
        >
          <X aria-hidden className="size-4" />
        </Button>
      </div>
      <ul className="flex flex-col gap-0.5 px-2.5 py-2">
        {sorted.map((entry) => {
          const status = entryStatus(entry);
          const count = runCount(entry);
          return (
            <li key={entry.id}>
              <button
                className="hover:bg-muted grid w-full grid-cols-[44px_1fr_auto] items-center gap-2 rounded-md px-2 py-1.5 text-start text-xs"
                onClick={() => onSelect(entry)}
                type="button"
              >
                <span className="text-muted-foreground text-2xs tabular-nums">
                  {time(entry.scheduledAt)}
                </span>
                <span className="min-w-0">
                  <span className="block truncate font-medium">
                    {entryTitle(entry)}
                    {count > 1 ? ` ×${count}` : ""}
                  </span>
                  {entryDetail(entry) ? (
                    <span className="text-muted-foreground block truncate text-2xs">
                      {entryDetail(entry)}
                    </span>
                  ) : null}
                </span>
                {status ? (
                  <span className="text-muted-foreground flex items-center gap-1 text-2xs">
                    <StatusDot status={status} />
                    {status.toLowerCase()}
                  </span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap gap-1.5 px-3.5 pb-3.5">
        <Button onClick={onSpread} size="sm" variant="default">
          {t("fold.spread")}
        </Button>
        <Button asChild size="sm" variant="secondary">
          <Link href={type === "social" ? "/social" : "/schedules"}>
            {t(type === "social" ? "fold.openSocial" : "fold.openSchedules")}
          </Link>
        </Button>
      </div>
    </aside>
  );
}
