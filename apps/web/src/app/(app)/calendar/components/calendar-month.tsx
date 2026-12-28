"use client";

import type { WorkspaceCalendarEntry } from "@sokosumi/core-client";
import { useFormatter, useTranslations } from "next-intl";
import {
  awayOn,
  dayKeyOf,
  foldCounts,
  isFolded,
  isMarker,
  isOutOfOffice,
  recurringMeetingIds,
} from "@/app/calendar/calendar-model";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { UserProfileAvatar } from "@/components/user/user-profile-avatar";
import { cn } from "@/lib/utils";
import { EntryBlock } from "./calendar-entry-block";
import type { GridViewProps } from "./calendar-week";

const CHIPS_PER_DAY = 2;

/**
 * Seven columns, two title-only chips a day and "+n", one small dot at the
 * foot of a day with folded automation. A click on a day opens it.
 */
export function CalendarMonth({
  entries,
  days,
  month,
  todayKey,
  timeZone,
  viewerId,
  selectedId,
  onSelect,
  onOpenDay,
  loops,
  folded,
  compact,
}: GridViewProps & {
  /** `yyyy-MM` the grid is of; other months' days are faded. */
  month: string;
  onOpenDay: (dayKey: string) => void;
  /** The phone: a 5px bar per entry, no words. */
  compact: boolean;
}) {
  const format = useFormatter();
  const t = useTranslations("App.Calendar");
  const byDay = new Map<string, WorkspaceCalendarEntry[]>();
  const recurring = recurringMeetingIds(entries, timeZone);
  for (const entry of entries) {
    if (recurring.has(entry.id)) {
      continue;
    }
    if (entry.kind === "companyLeave") continue;
    if (isMarker(entry) || isOutOfOffice(entry)) continue;
    if (isFolded(entry, loops, folded)) continue;
    const key = dayKeyOf(entry.scheduledAt, timeZone);
    byDay.set(key, [...(byDay.get(key) ?? []), entry]);
  }
  // Drop a trailing week that holds none of the month's days.
  const shown =
    days.length === 42 && days.slice(35).every((day) => !day.startsWith(month))
      ? days.slice(0, 35)
      : days;
  const weekdays = shown.slice(0, 7);

  return (
    <div
      className="app-scrollbar flex-1 overflow-auto"
      data-testid="calendar-month"
    >
      <div className="grid min-h-full grid-cols-7 grid-rows-[auto] auto-rows-fr">
        {weekdays.map((day) => (
          <div
            className="bg-background border-border text-muted-foreground sticky top-0 z-10 border-b ps-2 pe-3 pt-2 pb-1 text-end text-xs font-medium md:pe-3.5"
            key={day}
          >
            {format.dateTime(new Date(`${day}T12:00:00Z`), {
              weekday: "short",
              timeZone: "UTC",
            })}
          </div>
        ))}
        {shown.map((day) => {
          const today = day === todayKey;
          const dayEntries = (byDay.get(day) ?? []).sort(
            (a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime(),
          );
          const away = awayOn(entries, day, timeZone);
          const visible = compact
            ? dayEntries
            : dayEntries.slice(0, CHIPS_PER_DAY);
          const hasAutomation =
            foldCounts(entries, loops, folded, day, timeZone).length > 0;
          return (
            <div
              className={cn(
                "border-border hover:bg-muted flex min-h-16 min-w-0 cursor-pointer flex-col gap-0.5 border-b p-1 md:min-h-24 md:p-1.5",
                // Fade what the day holds, not the cell: its bottom border
                // is the grid line, and a faded number failed contrast.
                !day.startsWith(month) && "*:opacity-60",
              )}
              data-day={day}
              key={day}
              onClick={() => onOpenDay(day)}
            >
              <div className="mb-0.5 flex flex-row-reverse items-center justify-between pe-0.5 text-xs tabular-nums">
                <button
                  aria-label={format.dateTime(new Date(`${day}T12:00:00Z`), {
                    weekday: "long",
                    month: "long",
                    day: "numeric",
                    timeZone: "UTC",
                  })}
                  className={cn(
                    "hit-area hover:bg-quinary focus-visible:ring-ring inline-grid size-5 place-items-center rounded-full outline-hidden focus-visible:ring-2",
                    today &&
                      "bg-primary text-primary-foreground hover:bg-primary font-medium",
                  )}
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenDay(day);
                  }}
                  type="button"
                >
                  {Number(day.slice(8, 10))}
                </button>
                {!compact && away.length > 0 ? (
                  <span className="flex gap-0.5">
                    {away.map((item) => (
                      <UserProfileAvatar
                        className="size-3.5"
                        image={item.person?.image ?? undefined}
                        key={item.entry.id}
                        name={item.name}
                      />
                    ))}
                  </span>
                ) : null}
              </div>
              {visible.map((entry) => (
                <EntryBlock
                  compact={compact}
                  entry={entry}
                  key={entry.id}
                  onSelect={onSelect}
                  selected={entry.id === selectedId}
                  timeZone={timeZone}
                  variant="dot"
                  viewerId={viewerId}
                />
              ))}
              {!compact && dayEntries.length > CHIPS_PER_DAY ? (
                <Popover>
                  <PopoverTrigger asChild>
                    <button
                      aria-label={t("month.moreAria", {
                        count: dayEntries.length - CHIPS_PER_DAY,
                      })}
                      className="text-muted-foreground hover:text-foreground hover:bg-quinary w-fit rounded-md px-1.5 text-xs"
                      onClick={(event) => event.stopPropagation()}
                      type="button"
                    >
                      +{dayEntries.length - CHIPS_PER_DAY}
                    </button>
                  </PopoverTrigger>
                  <PopoverContent
                    align="start"
                    className="flex w-64 flex-col gap-1 p-2"
                    onClick={(event) => event.stopPropagation()}
                  >
                    {dayEntries.map((entry) => (
                      <EntryBlock
                        entry={entry}
                        key={entry.id}
                        onSelect={onSelect}
                        selected={entry.id === selectedId}
                        timeZone={timeZone}
                        variant="dot"
                        viewerId={viewerId}
                      />
                    ))}
                  </PopoverContent>
                </Popover>
              ) : null}
              {hasAutomation ? (
                <i
                  aria-hidden
                  className="bg-muted-foreground mt-auto opacity-60 ms-1.5 size-1 rounded-full"
                  data-testid="calendar-fold-dot"
                />
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
