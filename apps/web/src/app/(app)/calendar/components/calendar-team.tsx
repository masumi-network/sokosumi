"use client";

import type {
  CalendarPerson,
  WorkspaceCalendarEntry,
} from "@sokosumi/core-client";
import { useFormatter, useTranslations } from "next-intl";
import {
  dayKeyOf,
  isLoop,
  isWeekend,
  leaveOn,
} from "@/app/calendar/calendar-model";
import { UserProfileAvatar } from "@/components/user/user-profile-avatar";
import { cn } from "@/lib/utils";
import { EntryBlock } from "./calendar-entry-block";
import type { GridViewProps } from "./calendar-week";

const CHIPS_PER_CELL = 2;

/**
 * People in rows across two weeks: days away hatched, each person's entries
 * on their days (a schedule's runs folded), busy blocks from their calendar,
 * a capacity bar, and an "in · entries" line underneath.
 */
export function CalendarTeam({
  entries,
  days,
  people,
  currentUserId,
  todayKey,
  timeZone,
  selectedId,
  onSelect,
  onCreateAt,
  onSelectLeave,
  compact,
}: GridViewProps & {
  people: readonly CalendarPerson[];
  currentUserId: string | null;
  onSelectLeave: (entry: WorkspaceCalendarEntry) => void;
  compact: boolean;
}) {
  const t = useTranslations("App.Calendar");
  const format = useFormatter();
  const workDays = days.filter((day) => !isWeekend(day));
  const perDay = new Map<string, number>();
  const rows = people.map((person) => {
    const mine = entries.filter(
      (entry) =>
        entry.person?.id === person.id && entry.kind !== "companyLeave",
    );
    const awayDays = days.filter(
      (day) =>
        !isWeekend(day) &&
        leaveOn(entries, day).some((leave) => leave.person?.id === person.id),
    );
    const working = Math.max(1, workDays.length - awayDays.length);
    const plans = mine.filter((entry) => !isLoop(entry)).length;
    return { person, mine, awayDays, working, plans };
  });
  for (const day of days) {
    let count = 0;
    for (const row of rows) {
      if (row.awayDays.includes(day)) continue;
      count += row.mine.filter(
        (entry) => dayKeyOf(entry.scheduledAt, timeZone) === day,
      ).length;
    }
    perDay.set(day, count);
  }
  const inOn = (day: string) =>
    rows.filter((row) => !row.awayDays.includes(day)).length;

  return (
    <div
      className="app-scrollbar flex-1 overflow-auto"
      data-testid="calendar-team"
    >
      <table className="w-max min-w-full table-fixed border-separate border-spacing-0">
        <thead>
          <tr>
            <th
              className={cn(
                "bg-background border-border text-muted-foreground sticky start-0 top-0 z-20 border-b px-3 py-2 text-start text-2xs font-medium tracking-wide uppercase",
                compact ? "w-28" : "w-48",
              )}
              scope="col"
            >
              {t("team.person")}
            </th>
            {days.map((day) => (
              <th
                className={cn(
                  "bg-background border-border text-muted-foreground sticky top-0 z-10 border-b px-1 py-2 text-center text-2xs font-medium tracking-wide uppercase",
                  compact ? "w-12" : "w-24",
                )}
                key={day}
                scope="col"
              >
                {format.dateTime(new Date(`${day}T12:00:00Z`), {
                  weekday: compact ? "narrow" : "short",
                  timeZone: "UTC",
                })}
                <b
                  className={cn(
                    "text-foreground mt-0.5 block text-sm font-medium tabular-nums",
                    day === todayKey &&
                      "bg-foreground text-background mx-auto inline-grid size-5 place-items-center rounded-full",
                  )}
                >
                  {Number(day.slice(8, 10))}
                </b>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ person, mine, awayDays, working, plans }) => (
            <tr key={person.id}>
              <td
                className={cn(
                  "bg-background border-border sticky start-0 z-10 border-b align-top",
                  compact ? "px-2 py-1.5" : "px-3 py-2",
                )}
              >
                <div className="flex items-center gap-2 text-xs">
                  <UserProfileAvatar
                    image={person.image ?? undefined}
                    name={person.name}
                  />
                  <span className="min-w-0 truncate">
                    {person.name}
                    {person.id === currentUserId ? (
                      <span className="text-muted-foreground ms-1 text-2xs">
                        {t("rail.you")}
                      </span>
                    ) : null}
                  </span>
                </div>
                {!compact ? (
                  <>
                    <div className="bg-quinary mt-1.5 h-1 overflow-hidden rounded-sm">
                      <div
                        className="bg-foreground h-full rounded-sm"
                        style={{
                          width: `${Math.min(100, Math.round((plans / working) * 50))}%`,
                        }}
                      />
                    </div>
                    <div className="text-muted-foreground mt-1 text-2xs tabular-nums">
                      {t("team.entries", { count: plans })} ·{" "}
                      {awayDays.length > 0
                        ? t("team.daysAway", { count: awayDays.length })
                        : t("team.inAll", { count: working })}
                    </div>
                  </>
                ) : null}
              </td>
              {days.map((day) => {
                const leave = leaveOn(entries, day).find(
                  (item) => item.person?.id === person.id,
                );
                const cell = mine
                  .filter(
                    (entry) => dayKeyOf(entry.scheduledAt, timeZone) === day,
                  )
                  .sort(
                    (a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime(),
                  );
                const shown = compact ? cell : cell.slice(0, CHIPS_PER_CELL);
                return (
                  <td
                    className={cn(
                      "border-border overflow-hidden border-s border-b p-0.5 align-top",
                      compact ? "h-11" : "h-16",
                      isWeekend(day) && "bg-muted",
                      day === todayKey && "bg-calendar-today",
                      leave && "calendar-hatched",
                    )}
                    data-day={day}
                    data-person={person.id}
                    key={day}
                    onClick={() => onCreateAt(day, null)}
                  >
                    {leave ? (
                      <button
                        className="text-muted-foreground px-1 text-2xs font-medium"
                        onClick={(event) => {
                          event.stopPropagation();
                          onSelectLeave(leave);
                        }}
                        type="button"
                      >
                        {t(`leaveKind.${leave.leaveKind}`)}
                      </button>
                    ) : null}
                    <div className="flex flex-col gap-0.5">
                      {shown.map((entry) => (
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
                      {!compact && cell.length > CHIPS_PER_CELL ? (
                        <span className="text-muted-foreground ps-1 text-2xs">
                          {t("team.more", {
                            count: cell.length - CHIPS_PER_CELL,
                          })}
                        </span>
                      ) : null}
                    </div>
                  </td>
                );
              })}
            </tr>
          ))}
          <tr>
            <td className="bg-background text-muted-foreground sticky start-0 px-3 py-1.5 text-2xs font-medium">
              {t("team.inEntries")}
            </td>
            {days.map((day) => (
              <td
                className={cn(
                  "text-muted-foreground px-1 py-1.5 text-center text-2xs tabular-nums",
                  isWeekend(day) && "bg-muted",
                )}
                key={day}
              >
                {isWeekend(day) ? "" : `${inOn(day)} · ${perDay.get(day) ?? 0}`}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}
