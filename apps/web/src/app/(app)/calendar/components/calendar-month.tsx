"use client";

import type { WorkspaceCalendarEntry } from "@sokosumi/core-client";
import { useFormatter, useTranslations } from "next-intl";
import { dayKeyOf, leaveOn } from "@/app/calendar/calendar-model";
import { UserProfileAvatar } from "@/components/user/user-profile-avatar";
import { cn } from "@/lib/utils";
import { EntryBlock } from "./calendar-entry-block";
import type { GridViewProps } from "./calendar-week";

const CHIPS_PER_DAY = 4;

/** Seven columns, a chip per plan, a schedule's runs folded to one with `×n`, "+n more" past four. */
export function CalendarMonth({
  entries,
  days,
  month,
  todayKey,
  timeZone,
  selectedId,
  onSelect,
  onCreateAt,
  onMore,
  compact,
}: GridViewProps & {
  /** `yyyy-MM` the grid is of; other months' days are faded. */
  month: string;
  onMore: (dayKey: string) => void;
  /** The phone: a 5px bar per entry, no words. */
  compact: boolean;
}) {
  const t = useTranslations("App.Calendar");
  const format = useFormatter();
  const byDay = new Map<string, WorkspaceCalendarEntry[]>();
  for (const entry of entries) {
    if (entry.kind === "companyLeave") continue;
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
            className="bg-background border-border text-muted-foreground sticky top-0 z-10 border-b px-2 pt-2 pb-1 text-2xs font-medium tracking-wide uppercase"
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
          const away = leaveOn(entries, day);
          const visible = compact
            ? dayEntries
            : dayEntries.slice(0, CHIPS_PER_DAY);
          return (
            <div
              className={cn(
                "border-border hover:bg-muted flex min-h-16 min-w-0 cursor-pointer flex-col gap-0.5 border-e border-b p-1 [&:nth-child(7n+7)]:border-e-0 md:min-h-28 md:p-1.5",
                !day.startsWith(month) && "text-muted-foreground",
                today && "bg-calendar-today",
              )}
              data-day={day}
              key={day}
              onClick={() => onCreateAt(day, null)}
            >
              <div className="mb-0.5 flex items-center justify-between ps-0.5 text-xs font-medium tabular-nums">
                <span
                  className={cn(
                    today &&
                      "bg-foreground text-background -ms-0.5 inline-grid size-5 place-items-center rounded-full font-semibold",
                  )}
                >
                  {Number(day.slice(8, 10))}
                </span>
                {!compact && away.length > 0 ? (
                  <span className="flex gap-0.5">
                    {away.map((leave) => (
                      <UserProfileAvatar
                        className="size-3.5"
                        image={leave.person?.image ?? undefined}
                        key={leave.id}
                        name={leave.personName}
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
                  variant="chip"
                />
              ))}
              {!compact && dayEntries.length > CHIPS_PER_DAY ? (
                <button
                  className="text-muted-foreground hover:text-foreground ps-1.5 text-start text-2xs"
                  onClick={(event) => {
                    event.stopPropagation();
                    onMore(day);
                  }}
                  type="button"
                >
                  {t("month.more", {
                    count: dayEntries.length - CHIPS_PER_DAY,
                  })}
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
