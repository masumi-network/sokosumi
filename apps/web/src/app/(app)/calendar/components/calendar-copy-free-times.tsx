"use client";

import type { WorkspaceCalendarEntry } from "@sokosumi/core-client";
import { CalendarClock } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { hourOf } from "@/app/calendar/calendar-model";
import { freeRanges } from "@/app/calendar/find-a-time";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { copyTextWithToast } from "@/hooks/use-clipboard";

const LENGTHS = [30, 60] as const;

/** Copies your own free time in the days shown, as text to paste anywhere. */
export function CalendarCopyFreeTimes({
  entries,
  range,
  today,
  timeZone,
  viewerId,
}: {
  entries: readonly WorkspaceCalendarEntry[];
  range: { fromDay: string; toDay: string };
  today: string;
  timeZone: string;
  viewerId: string;
}) {
  const t = useTranslations("App.Calendar.freeTimes");
  const format = useFormatter();
  const [open, setOpen] = useState(false);

  async function copy(minutes: number) {
    const ranges = freeRanges({
      entries,
      personIds: [viewerId],
      range,
      today,
      nowHour: hourOf(new Date(), timeZone),
      minutes,
      timeZone,
    });
    if (ranges.length === 0) {
      toast.info(t("none"));
      return;
    }
    const days = Map.groupBy(ranges, (slot) => slot.date);
    const lines = [...days].map(([date, slots]) => {
      const day = format.dateTime(new Date(`${date}T12:00:00Z`), {
        weekday: "short",
        day: "numeric",
        month: "short",
        timeZone: "UTC",
      });
      const clock = (time: string) =>
        format.dateTime(new Date(`${date}T${time}:00Z`), "time", {
          timeZone: "UTC",
        });
      return `${day}: ${slots.map((slot) => `${clock(slot.start)}–${clock(slot.end)}`).join(", ")}`;
    });
    const copied = await copyTextWithToast(
      [...lines, t("zone", { zone: timeZone })].join("\n"),
      { copySuccessMessage: t("copied"), copyErrorMessage: t("copyFailed") },
    );
    if (copied) setOpen(false);
  }

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button
          aria-label={t("title")}
          className="max-md:size-11"
          data-testid="calendar-copy-free-times"
          size="icon"
          variant="ghost"
        >
          <CalendarClock aria-hidden className="size-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="calendar-popover w-72 p-4">
        <h3 className="text-sm font-medium">{t("title")}</h3>
        <p className="text-muted-foreground pt-1 text-xs">{t("hint")}</p>
        <div className="flex gap-2 pt-3">
          {LENGTHS.map((minutes) => (
            <Button
              className="flex-1"
              key={minutes}
              onClick={() => void copy(minutes)}
              size="sm"
              variant="outline"
            >
              {t("length", { minutes })}
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
