"use client";

import type { WorkspaceCalendarEntry } from "@sokosumi/core-client";
import { useFormatter, useTranslations } from "next-intl";
import { useSyncExternalStore } from "react";
import {
  dayKeyOf,
  entryEnd,
  HOUR_PX,
  hourOf,
  isAllDay,
  isRun,
  isWeekend,
  lanes,
  leaveOn,
} from "@/app/calendar/calendar-model";
import { UserProfileAvatar } from "@/components/user/user-profile-avatar";
import { cn } from "@/lib/utils";
import { EntryBlock } from "./calendar-entry-block";

const noop = () => () => {};
/** True once the browser renders; the server never draws the now-line. */
function useHydrated() {
  return useSyncExternalStore(
    noop,
    () => true,
    () => false,
  );
}

export interface GridViewProps {
  entries: readonly WorkspaceCalendarEntry[];
  days: readonly string[];
  todayKey: string;
  timeZone: string;
  selectedId: string | null;
  onSelect: (entry: WorkspaceCalendarEntry) => void;
  /** A click on empty time or an empty day. */
  onCreateAt: (dayKey: string, hour: number | null) => void;
}

/** Scroll the grid to 06:30 the first time it mounts; later renders keep the reader's place. */
function scrollToMorning(node: HTMLDivElement | null) {
  if (node && node.dataset.scrolled === undefined) {
    node.dataset.scrolled = "";
    node.scrollTop = 6.5 * HOUR_PX;
  }
}

/**
 * The hour grid: a column a day, 48px an hour, an all-day lane above for
 * days away and follow-ups, overlapping entries side by side.
 */
export function CalendarWeek({
  entries,
  days,
  todayKey,
  timeZone,
  selectedId,
  onSelect,
  onCreateAt,
}: GridViewProps) {
  const t = useTranslations("App.Calendar");
  const format = useFormatter();
  const hydrated = useHydrated();
  const now = hydrated ? new Date() : null;
  const nowDay = now ? dayKeyOf(now, timeZone) : null;
  const columns = `48px repeat(${days.length}, minmax(0, 1fr))`;
  const byDay = new Map<string, WorkspaceCalendarEntry[]>();
  for (const entry of entries) {
    const key = dayKeyOf(entry.scheduledAt, timeZone);
    byDay.set(key, [...(byDay.get(key) ?? []), entry]);
  }
  const weekday = (day: string) =>
    format.dateTime(new Date(`${day}T12:00:00Z`), {
      weekday: "short",
      timeZone: "UTC",
    });

  return (
    <div
      className="app-scrollbar relative flex-1 overflow-auto"
      data-testid="calendar-week"
      ref={scrollToMorning}
    >
      <div className="grid min-w-0" style={{ gridTemplateColumns: columns }}>
        <div className="bg-background sticky top-0 z-10" />
        {days.map((day) => {
          const away = leaveOn(entries, day);
          const today = day === todayKey;
          return (
            <div
              className="bg-background border-border sticky top-0 z-10 border-s px-2 pt-2 pb-1"
              key={day}
            >
              <div
                className={cn(
                  "text-2xs font-medium tracking-wide uppercase",
                  today ? "text-foreground" : "text-muted-foreground",
                )}
              >
                {weekday(day)}
                {today ? (
                  <span
                    aria-hidden
                    className="bg-primary ms-1 inline-block size-1.5 rounded-full align-middle"
                  />
                ) : null}
              </div>
              <div
                className={cn(
                  "mt-0.5 inline-grid h-7 min-w-7 place-items-center text-lg leading-7 tabular-nums",
                  today
                    ? "bg-foreground text-background rounded-full px-1 font-semibold"
                    : "font-medium",
                )}
              >
                {Number(day.slice(8, 10))}
              </div>
              <div className="mt-1 flex min-h-4 gap-0.5">
                {away.map((leave) => (
                  <UserProfileAvatar
                    key={leave.id}
                    name={leave.personName}
                    image={leave.person?.image ?? undefined}
                    className="size-4"
                  />
                ))}
              </div>
            </div>
          );
        })}
        <div className="bg-background border-border text-muted-foreground sticky top-16 z-10 border-b pe-2 pt-1 text-end text-2xs">
          {t("week.allDay")}
        </div>
        {days.map((day) => (
          <div
            className="bg-background border-border sticky top-16 z-10 flex min-h-6 flex-col gap-0.5 border-s border-b px-0.5 py-0.5"
            key={day}
          >
            {(byDay.get(day) ?? []).filter(isAllDay).map((entry) => (
              <EntryBlock
                entry={entry}
                key={entry.id}
                onSelect={onSelect}
                selected={entry.id === selectedId}
                timeZone={timeZone}
                variant="strip"
              />
            ))}
          </div>
        ))}
        <div
          className="text-muted-foreground relative text-2xs tabular-nums"
          style={{ height: 24 * HOUR_PX }}
        >
          {Array.from({ length: 24 }, (_, hour) => (
            <div
              className="absolute end-2 -translate-y-1/2"
              key={hour}
              style={{ top: hour * HOUR_PX }}
            >
              {hour === 0 ? "" : `${String(hour).padStart(2, "0")}:00`}
            </div>
          ))}
        </div>
        {days.map((day) => {
          const timed = (byDay.get(day) ?? []).filter(
            (entry) => !isAllDay(entry),
          );
          // Runs share lanes with runs and plans with plans: a morning of
          // loops must not squeeze the one meeting beside them.
          const timedOf = (entries: WorkspaceCalendarEntry[]) =>
            entries.map((entry) => ({
              entry,
              start: entry.scheduledAt.getTime(),
              end: entryEnd(entry).getTime(),
            }));
          const placed = [
            ...lanes(timedOf(timed.filter((entry) => !isRun(entry)))),
            ...lanes(timedOf(timed.filter(isRun))),
          ];
          return (
            <div
              className={cn(
                "calendar-hours border-border relative border-s",
                day === todayKey && "bg-calendar-today",
                isWeekend(day) && day !== todayKey && "bg-muted",
              )}
              data-day={day}
              key={day}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                const hour = Math.max(
                  0,
                  Math.min(
                    23,
                    Math.round((event.clientY - rect.top) / HOUR_PX),
                  ),
                );
                onCreateAt(day, hour);
              }}
              style={{ height: 24 * HOUR_PX }}
            >
              {now && nowDay === day ? (
                <div
                  aria-hidden
                  className="bg-primary pointer-events-none absolute inset-x-0 z-[2] h-0.5 before:absolute before:-start-1 before:-top-0.75 before:size-2 before:rounded-full before:bg-primary"
                  data-testid="calendar-now"
                  style={{ top: hourOf(now, timeZone) * HOUR_PX }}
                />
              ) : null}
              {placed.map(({ entry, lane, lanes: count, start, end }) => {
                const top = hourOf(entry.scheduledAt, timeZone) * HOUR_PX;
                const height = Math.max(
                  isRun(entry) ? 16 : 20,
                  ((end - start) / 3_600_000) * HOUR_PX - 2,
                );
                return (
                  <EntryBlock
                    entry={entry}
                    key={entry.id}
                    onSelect={onSelect}
                    selected={entry.id === selectedId}
                    style={{
                      top,
                      height,
                      insetInlineStart: `calc(${(lane / count) * 100}% + 2px)`,
                      width: `calc(${100 / count}% - ${count > 1 ? 4 : 6}px)`,
                    }}
                    timeZone={timeZone}
                    variant="timed"
                  />
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
