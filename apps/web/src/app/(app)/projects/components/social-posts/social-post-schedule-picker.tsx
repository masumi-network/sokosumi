"use client";

import {
  addDays,
  addMinutes,
  format,
  isBefore,
  nextMonday,
  setHours,
  startOfDay,
  startOfMinute,
} from "date-fns";
import { CalendarIcon, Clock, Zap } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { type KeyboardEvent, useId, useRef, useState } from "react";

import { scheduleChipClass } from "@/app/tasks/components/task-schedule-when";
import { Calendar } from "@/components/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { POPOVER_ROW_CLASS } from "@/components/ui/popover-row-classes";
import { cn } from "@/lib/utils";

/** Local date/time format shared by the composer and picker. */
const LOCAL_FORMAT = "yyyy-MM-dd'T'HH:mm";
const SLOT_MINUTES = 15;
const MORNING_HOUR = 9;

export function toScheduleValue(date: Date): string {
  return format(date, LOCAL_FORMAT);
}

function parseScheduleValue(value: string | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** The first slot boundary at or after `date`. */
function ceilToSlot(date: Date): Date {
  const minute = startOfMinute(date);
  const over = minute.getMinutes() % SLOT_MINUTES;
  const rounded = over === 0 ? minute : addMinutes(minute, SLOT_MINUTES - over);
  return rounded < date ? addMinutes(rounded, SLOT_MINUTES) : rounded;
}

function atMorning(day: Date): Date {
  return setHours(startOfDay(day), MORNING_HOUR);
}

export type ScheduleQuickPick = "inAnHour" | "tomorrowMorning" | "nextMonday";

/**
 * The quick picks, from `now`: an hour out (on the next slot), tomorrow
 * morning, and next Monday morning. Each is a slot the time list offers too.
 * On a Sunday, Monday is tomorrow, so that pick is left out.
 */
export function scheduleQuickPicks(now: Date): {
  inAnHour: Date;
  tomorrowMorning: Date;
  nextMonday?: Date;
} {
  const tomorrowMorning = atMorning(addDays(now, 1));
  const monday = atMorning(nextMonday(now));
  return {
    inAnHour: ceilToSlot(addMinutes(now, 60)),
    tomorrowMorning,
    ...(monday.getTime() === tomorrowMorning.getTime()
      ? {}
      : { nextMonday: monday }),
  };
}

/**
 * The next local HH:00 for each suggested hour. Today's slot if it is still
 * open; otherwise tomorrow.
 */
export function scheduleSuggestedSlots(
  hours: number[],
  earliest: Date,
): Date[] {
  return hours.map((hour) => {
    const today = atWallClock(earliest, hour, 0);
    if (!isBefore(today, earliest) && today.getHours() === hour) return today;
    return atWallClock(addDays(startOfDay(earliest), 1), hour, 0);
  });
}

/**
 * The day's 15-minute slots by wall clock, not by elapsed minutes, so a
 * daylight-saving day still runs 00:00 to 23:45: the hour that never
 * happens is skipped and the repeated one is listed once.
 */
export function scheduleSlotsOf(day: Date): Date[] {
  const slots: Date[] = [];
  for (
    let minuteOfDay = 0;
    minuteOfDay < 24 * 60;
    minuteOfDay += SLOT_MINUTES
  ) {
    const hours = Math.floor(minuteOfDay / 60);
    const minutes = minuteOfDay % 60;
    const slot = atWallClock(day, hours, minutes);
    // A time in the skipped hour rolls forward into the next one.
    if (slot.getHours() !== hours) continue;
    slots.push(slot);
  }
  return slots;
}

/** `day` at a wall-clock time, however long that day is. */
function atWallClock(day: Date, hours: number, minutes: number): Date {
  return new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
    hours,
    minutes,
  );
}

/** The chip the schedule dialog's When section uses, so both read alike. */
function chipClass(active: boolean, invalid?: boolean): string {
  return cn(
    scheduleChipClass,
    "disabled:pointer-events-none disabled:opacity-50",
    active
      ? "bg-foreground text-background border-transparent"
      : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
    invalid && "border-destructive",
  );
}

interface SocialPostSchedulePickerProps {
  /** Offers "Now" first: no time, so the post goes out at once. */
  allowNow?: boolean;
  /** Why the value is invalid, for `aria-describedby`. */
  describedBy?: string;
  disabled?: boolean;
  /** The earliest time a post may go out. */
  earliest: Date;
  invalid?: boolean;
  /** The visible label's id; the picker is one group under it. */
  labelledBy: string;
  onChange: (value: string) => void;
  /** Hours 0–23 from this account's Performance history. Hidden when empty. */
  suggestedHours?: number[];
  /** `null` leaves When unchosen; "" explicitly selects Now. */
  value: string | null;
}

/**
 * When a post goes out, as one row of chips: "Now" where it applies, quick
 * picks for the common times, then a date and a time, each with a picker.
 * The time list runs in 15-minute slots; times before `earliest` are off.
 */
export function SocialPostSchedulePicker({
  allowNow,
  describedBy,
  disabled,
  earliest,
  invalid,
  labelledBy,
  onChange,
  suggestedHours,
  value,
}: SocialPostSchedulePickerProps) {
  const t = useTranslations("App.Projects.SocialPosts.composer.schedulePicker");
  const formatter = useFormatter();
  const quickPicksLabelId = useId();
  const suggestedTimesLabelId = useId();
  const [dateOpen, setDateOpen] = useState(false);
  const [timeOpen, setTimeOpen] = useState(false);
  const selected = parseScheduleValue(value);
  const quickPicks = scheduleQuickPicks(new Date());
  const suggestedSlots = suggestedHours?.length
    ? scheduleSuggestedSlots(suggestedHours, earliest)
    : [];
  const earliestDay = startOfDay(earliest);

  function pickDate(day: Date | undefined): void {
    setDateOpen(false);
    if (!day) return;
    const hours = selected?.getHours() ?? MORNING_HOUR;
    const minutes = selected?.getMinutes() ?? 0;
    const next = atWallClock(day, hours, minutes);
    // A time already gone on that day moves to the first slot still open.
    onChange(
      toScheduleValue(isBefore(next, earliest) ? ceilToSlot(earliest) : next),
    );
  }

  function pickTime(slot: Date): void {
    setTimeOpen(false);
    onChange(toScheduleValue(slot));
  }

  // The time list is for the chosen day, or the earliest one.
  const timeOptionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const slots = scheduleSlotsOf(selected ?? earliest);
  if (
    selected &&
    !slots.some((slot) => slot.getTime() === selected.getTime())
  ) {
    slots.push(selected);
    slots.sort((a, b) => a.getTime() - b.getTime());
  }
  const enabledSlotIndexes = slots.flatMap((slot, index) =>
    isBefore(slot, earliest) ? [] : [index],
  );
  const selectedIndex = selected
    ? slots.findIndex((slot) => slot.getTime() === selected.getTime())
    : -1;
  const timeTabStop =
    selectedIndex !== -1 && enabledSlotIndexes.includes(selectedIndex)
      ? selectedIndex
      : (enabledSlotIndexes[0] ?? -1);

  function focusTimeOption(index: number): void {
    timeOptionRefs.current[index]?.focus();
  }

  function handleTimeListKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (enabledSlotIndexes.length === 0) return;
    const activeIndex = timeOptionRefs.current.findIndex(
      (node) => node === event.target,
    );
    const from = Math.max(0, enabledSlotIndexes.indexOf(activeIndex));
    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusTimeOption(
        enabledSlotIndexes[(from + 1) % enabledSlotIndexes.length] ??
          enabledSlotIndexes[0],
      );
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      focusTimeOption(
        enabledSlotIndexes[
          (from - 1 + enabledSlotIndexes.length) % enabledSlotIndexes.length
        ] ?? enabledSlotIndexes[0],
      );
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      focusTimeOption(enabledSlotIndexes[0] ?? 0);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      focusTimeOption(enabledSlotIndexes.at(-1) ?? 0);
    }
  }

  return (
    <div
      aria-describedby={describedBy}
      aria-labelledby={labelledBy}
      className="flex flex-wrap items-center gap-2"
      role="group"
    >
      {allowNow ? (
        <button
          aria-pressed={value === ""}
          className={chipClass(value === "")}
          disabled={disabled}
          onClick={() => onChange("")}
          type="button"
        >
          <Zap className="size-3.5" aria-hidden />
          {t("now")}
        </button>
      ) : null}
      <span className="sr-only" id={quickPicksLabelId}>
        {t("quickPicks")}
      </span>
      {(Object.entries(quickPicks) as [ScheduleQuickPick, Date][]).map(
        ([pick, date]) => {
          const active = selected?.getTime() === date.getTime();
          return (
            <button
              aria-describedby={quickPicksLabelId}
              aria-pressed={active}
              className={chipClass(active)}
              disabled={disabled || isBefore(date, earliest)}
              key={pick}
              onClick={() => onChange(toScheduleValue(date))}
              type="button"
            >
              {t(`quick.${pick}`, {
                time: formatter.dateTime(date, "time"),
              })}
            </button>
          );
        },
      )}
      {suggestedSlots.length > 0 ? (
        <>
          <span className="sr-only" id={suggestedTimesLabelId}>
            {t("suggestedTimes")}
          </span>
          {suggestedSlots.map((date) => {
            const active = selected?.getTime() === date.getTime();
            return (
              <button
                aria-describedby={suggestedTimesLabelId}
                aria-pressed={active}
                className={chipClass(active)}
                disabled={disabled || isBefore(date, earliest)}
                key={date.getTime()}
                onClick={() => onChange(toScheduleValue(date))}
                type="button"
              >
                {t("suggested", {
                  time: formatter.dateTime(date, "time"),
                })}
              </button>
            );
          })}
        </>
      ) : null}

      <span aria-hidden className="bg-border mx-1 h-4 w-px" />

      <Popover open={dateOpen} onOpenChange={setDateOpen}>
        <PopoverTrigger asChild>
          <button
            aria-invalid={invalid || undefined}
            aria-label={
              selected
                ? t("dateSelected", {
                    date: formatter.dateTime(selected, { dateStyle: "full" }),
                  })
                : t("pickDate")
            }
            className={chipClass(false, invalid)}
            disabled={disabled}
            type="button"
          >
            <CalendarIcon className="size-3.5" aria-hidden />
            <span className={cn(selected && "text-foreground")}>
              {selected
                ? formatter.dateTime(selected, {
                    weekday: "short",
                    month: "short",
                    day: "numeric",
                  })
                : t("pickDate")}
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-auto p-0">
          <Calendar
            autoFocus
            defaultMonth={selected ?? earliest}
            disabled={{ before: earliestDay }}
            mode="single"
            onSelect={pickDate}
            selected={selected ?? undefined}
          />
        </PopoverContent>
      </Popover>

      <Popover open={timeOpen} onOpenChange={setTimeOpen}>
        <PopoverTrigger asChild>
          <button
            aria-invalid={invalid || undefined}
            aria-label={
              selected
                ? t("timeSelected", {
                    time: formatter.dateTime(selected, "time"),
                  })
                : t("pickTime")
            }
            className={chipClass(false, invalid)}
            disabled={disabled}
            type="button"
          >
            <Clock className="size-3.5" aria-hidden />
            <span className={cn("tabular-nums", selected && "text-foreground")}>
              {selected ? formatter.dateTime(selected, "time") : t("pickTime")}
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-44 p-1"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            if (timeTabStop >= 0) focusTimeOption(timeTabStop);
          }}
        >
          <div
            aria-label={t("times")}
            className="app-scrollbar flex max-h-64 flex-col overflow-y-auto"
            onKeyDown={handleTimeListKeyDown}
            role="listbox"
          >
            {slots.map((slot, index) => {
              const isSelected = selected?.getTime() === slot.getTime();
              const tooSoon = isBefore(slot, earliest);
              return (
                <button
                  aria-disabled={tooSoon || undefined}
                  aria-selected={isSelected}
                  className={cn(
                    POPOVER_ROW_CLASS,
                    "px-2 py-1.5 text-start text-sm tabular-nums",
                    isSelected && "bg-muted font-medium",
                    tooSoon &&
                      "text-muted-foreground pointer-events-none opacity-50",
                  )}
                  disabled={tooSoon}
                  key={slot.getTime()}
                  onClick={() => pickTime(slot)}
                  // Open on the chosen time, or the first one still open.
                  ref={(node) => {
                    timeOptionRefs.current[index] = node;
                    if (
                      node &&
                      (isSelected ||
                        (!selected &&
                          slot.getTime() === ceilToSlot(earliest).getTime()))
                    ) {
                      node.scrollIntoView?.({ block: "center" });
                    }
                  }}
                  role="option"
                  tabIndex={index === timeTabStop ? 0 : -1}
                  type="button"
                >
                  {formatter.dateTime(slot, "time")}
                </button>
              );
            })}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
