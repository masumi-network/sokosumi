"use client";

import { CALENDAR_MAX_PAGE_LIMIT } from "@sokosumi/utils";
import { CalendarClock } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import { addDays, dayKeyOf, hourOf } from "@/app/calendar/calendar-model";
import { BASE_TYPES, calendarTypesQuery } from "@/app/calendar/calendar-types";
import { freeRanges } from "@/app/calendar/find-a-time";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { copyTextWithToast } from "@/hooks/use-clipboard";
import { coreClient } from "@/lib/clients/core.browser.client";
import { zonedDateTimeLocalToUtc } from "@/lib/schedules/zoned-datetime";
import { cn } from "@/lib/utils";
import { collectCursorPages } from "@/lib/utils/collect-cursor-pages";

const LENGTHS = [30, 60] as const;
/** Two weeks always hold five weekdays, even around a weekend. */
const READ_DAYS = 14;
/** Core answers before a connected calendar is read; ask again this often, this many times. */
const MEETINGS_RETRY_MS = 1_000;
const MEETINGS_TRIES = 10;

/**
 * Your meetings and days away for the next two weeks, fresh from Core. It
 * waits for connected calendars still loading and fails on one that cannot
 * be read: a calendar not read would look free.
 */
async function readOwnWeeks(timeZone: string) {
  const today = dayKeyOf(new Date(), timeZone);
  const toDay = addDays(today, READ_DAYS);
  const from = zonedDateTimeLocalToUtc(`${today}T00:00`, timeZone);
  const to = zonedDateTimeLocalToUtc(`${toDay}T00:00`, timeZone);
  if (!from || !to) throw new Error("Free time range could not be placed");
  const read = (cursor?: string) =>
    coreClient.getWorkspaceCalendar({
      from,
      to,
      types: calendarTypesQuery(BASE_TYPES),
      timeZone,
      limit: CALENDAR_MAX_PAGE_LIMIT,
      ...(cursor && { cursor }),
    });
  // Every page reports its connected calendars; one gap on any page means
  // the whole read is not yet complete, so it is read again from the start.
  for (let tries = 1; ; tries++) {
    let loading = false;
    const note = (page: Awaited<ReturnType<typeof read>>) => {
      const missing = page.meta?.pagination?.connectedCalendars;
      if (missing?.unreadable.length)
        throw new Error("A connected calendar could not be read");
      if (missing?.loading.length) loading = true;
      return page;
    };
    const first = note(await read());
    const entries = await collectCursorPages(
      first.data,
      first.meta?.pagination?.nextCursor,
      async (cursor) => {
        const page = note(await read(cursor));
        return {
          items: page.data,
          nextCursor: page.meta?.pagination?.nextCursor,
        };
      },
    );
    if (!loading) return { entries, range: { fromDay: today, toDay } };
    if (tries >= MEETINGS_TRIES)
      throw new Error("A connected calendar is still loading");
    await new Promise((resolve) => setTimeout(resolve, MEETINGS_RETRY_MS));
  }
}

/** Copies your own free time on the first five weekdays that have some, as text to paste anywhere. */
export function CalendarCopyFreeTimes({
  className,
  timeZone,
  viewerId,
}: {
  className?: string;
  timeZone: string;
  viewerId: string;
}) {
  const t = useTranslations("App.Calendar.freeTimes");
  const format = useFormatter();
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState<Awaited<
    ReturnType<typeof readOwnWeeks>
  > | null>(null);
  // Each opening reads again; an answer for an earlier opening is dropped.
  const opening = useRef(0);

  function handleOpenChange(next: boolean) {
    setOpen(next);
    setRead(null);
    const id = ++opening.current;
    if (!next) return;
    readOwnWeeks(timeZone).then(
      (result) => {
        if (opening.current === id) setRead(result);
      },
      () => {
        if (opening.current !== id) return;
        toast.error(t("readFailed"));
        setOpen(false);
      },
    );
  }

  async function copy(minutes: number) {
    if (!read) return;
    // One clock for the day and the hour: a Calendar left open overnight copies from now.
    const now = new Date();
    const ranges = freeRanges({
      entries: read.entries,
      personIds: [viewerId],
      range: read.range,
      today: dayKeyOf(now, timeZone),
      nowHour: hourOf(now, timeZone),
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
    if (copied) handleOpenChange(false);
  }

  return (
    <Popover onOpenChange={handleOpenChange} open={open}>
      <PopoverTrigger asChild>
        <Button
          aria-label={t("title")}
          className={cn(
            "data-[state=open]:bg-accent max-md:size-11",
            className,
          )}
          data-testid="calendar-copy-free-times"
          size="icon"
          variant="ghost"
        >
          <CalendarClock aria-hidden className="size-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-labelledby={titleId}
        className="calendar-popover w-72 p-4"
      >
        <h3 className="text-sm font-medium" id={titleId}>
          {t("title")}
        </h3>
        <p className="text-muted-foreground pt-1 text-xs">
          {t("hint", {
            from: format.dateTime(new Date("2000-01-01T08:00:00Z"), "time", {
              timeZone: "UTC",
            }),
            to: format.dateTime(new Date("2000-01-01T18:00:00Z"), "time", {
              timeZone: "UTC",
            }),
          })}
        </p>
        <div className="flex gap-2 pt-3">
          {LENGTHS.map((minutes) => (
            <Button
              className="flex-1 max-md:h-11"
              key={minutes}
              loading={!read}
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
