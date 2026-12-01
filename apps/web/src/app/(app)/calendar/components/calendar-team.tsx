"use client";

import type {
  CalendarPerson,
  WorkspaceCalendarEntry,
} from "@sokosumi/core-client";
import { useFormatter, useTranslations } from "next-intl";
import {
  awayOn,
  dayKeyOf,
  entryEnd,
  hourOf,
  isLoop,
  isMarker,
  isOutOfOffice,
  isWeekend,
  runCount,
} from "@/app/calendar/calendar-model";
import { UserProfileAvatar } from "@/components/user/user-profile-avatar";
import { cn } from "@/lib/utils";

/** Ten slots, 08:00 to 18:00, one an hour. */
const SLOT_FROM = 8;
const SLOT_COUNT = 10;

/**
 * People in rows across two weeks. A cell is the person's working day: a
 * ten-slot bar for 08:00 to 18:00 (a meeting fills a slot, busy time half
 * fills it) and a count line; a day away is hatched with its kind; a
 * weekend is muted. The last row counts who is in. A click opens that
 * person's Day.
 */
export function CalendarTeam({
  entries,
  days,
  people,
  currentUserId,
  todayKey,
  timeZone,
  selectedId: _selectedId,
  onSelect,
  onOpenDay,
  compact,
}: {
  entries: readonly WorkspaceCalendarEntry[];
  days: readonly string[];
  people: readonly CalendarPerson[];
  currentUserId: string | null;
  todayKey: string;
  timeZone: string;
  selectedId: string | null;
  onSelect: (entry: WorkspaceCalendarEntry) => void;
  onOpenDay: (day: string, personId: string) => void;
  compact: boolean;
}) {
  const t = useTranslations("App.Calendar");
  const format = useFormatter();
  const members = people.length;
  const rows = people.map((person) => {
    const mine = entries.filter(
      (entry) =>
        entry.person?.id === person.id &&
        entry.kind !== "companyLeave" &&
        !isMarker(entry) &&
        !isOutOfOffice(entry),
    );
    const meetings = mine.filter((entry) => entry.kind === "meeting");
    const visibility =
      person.id === currentUserId
        ? null
        : meetings.some((entry) => entry.kind === "meeting" && entry.busy)
          ? t("visibility.BUSY")
          : meetings.length > 0
            ? t("visibility.SHARED")
            : null;
    return { person, mine, visibility };
  });
  const inOn = new Map<string, number>();
  for (const day of days) {
    if (isWeekend(day)) continue;
    const away = awayOn(entries, day, timeZone);
    inOn.set(
      day,
      rows.filter(
        (row) => !away.some((item) => item.person?.id === row.person.id),
      ).length,
    );
  }

  return (
    <div
      className="app-scrollbar flex-1 overflow-auto"
      data-testid="calendar-team"
    >
      <table className="w-full table-fixed border-separate border-spacing-0">
        <colgroup>
          <col className={compact ? "w-28" : "w-52"} />
          {days.map((day) => (
            <col key={day} />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th
              className="bg-background border-border text-muted-foreground sticky start-0 top-0 z-20 border-b px-3 py-2 text-start text-2xs font-medium tracking-wide uppercase"
              scope="col"
            >
              {t("team.person")}
            </th>
            {days.map((day) => (
              <th
                className="bg-background border-border text-muted-foreground sticky top-0 z-10 border-b px-1 py-2 text-center text-2xs font-medium tracking-wide uppercase"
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
          {rows.map(({ person, mine, visibility }) => (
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
                  <span className="min-w-0">
                    <span className="block truncate">
                      {person.name}
                      {person.id === currentUserId ? (
                        <span className="text-muted-foreground ms-1 text-2xs">
                          {t("rail.you")}
                        </span>
                      ) : null}
                    </span>
                    {!compact && visibility ? (
                      <span className="text-muted-foreground block truncate text-2xs">
                        {visibility}
                      </span>
                    ) : null}
                  </span>
                </div>
              </td>
              {days.map((day) => {
                const away = awayOn(entries, day, timeZone).find(
                  (item) => item.person?.id === person.id,
                );
                const weekend = isWeekend(day);
                const cell = mine.filter(
                  (entry) => dayKeyOf(entry.scheduledAt, timeZone) === day,
                );
                const meetings = cell.filter(
                  (entry) => entry.kind === "meeting" && !entry.allDay,
                );
                const plans = cell.filter(
                  (entry) => entry.kind !== "meeting" && !isLoop(entry),
                ).length;
                const runs = cell
                  .filter(isLoop)
                  .reduce((sum, entry) => sum + runCount(entry), 0);
                const slots = Array.from({ length: SLOT_COUNT }, (_, index) => {
                  const hour = SLOT_FROM + index;
                  const hit = meetings.find(
                    (entry) =>
                      hourOf(entry.scheduledAt, timeZone) < hour + 1 &&
                      hourOf(entryEnd(entry), timeZone) > hour,
                  );
                  const fill = hit
                    ? hit.kind === "meeting" && hit.busy
                      ? "busy"
                      : "meeting"
                    : "free";
                  return { hour, fill };
                });
                const counts = [
                  meetings.length > 0
                    ? t("team.meetings", { count: meetings.length })
                    : null,
                  plans > 0 ? t("team.plans", { count: plans }) : null,
                  runs > 0 ? t("fold.runs", { count: runs }) : null,
                ].filter(Boolean);
                return (
                  <td
                    className={cn(
                      "border-border overflow-hidden border-s border-b p-1 align-top",
                      compact ? "h-11" : "h-16",
                      weekend && "bg-muted",
                      day === todayKey && "bg-calendar-today",
                      away && "calendar-hatched",
                      !weekend && "hover:bg-quinary cursor-pointer",
                    )}
                    data-day={day}
                    data-person={person.id}
                    key={day}
                    onClick={() => {
                      if (!weekend) onOpenDay(day, person.id);
                    }}
                  >
                    {away ? (
                      <button
                        className="text-muted-foreground px-1 text-2xs font-medium"
                        onClick={(event) => {
                          event.stopPropagation();
                          onSelect(away.entry);
                        }}
                        type="button"
                      >
                        {away.kind === "outOfOffice"
                          ? t("header.outOfOffice")
                          : t(`leaveKind.${away.kind}`)}
                      </button>
                    ) : weekend ? null : (
                      <>
                        <div
                          aria-hidden
                          className="mt-0.5 mb-1 flex h-1.5 gap-0.5"
                          data-testid="calendar-team-bar"
                        >
                          {slots.map((slot) => (
                            <i
                              className={cn(
                                "flex-1 rounded-xs",
                                slot.fill === "meeting"
                                  ? "calendar-slot-meeting"
                                  : slot.fill === "busy"
                                    ? "calendar-slot-busy"
                                    : "bg-quinary",
                              )}
                              key={slot.hour}
                            />
                          ))}
                        </div>
                        {!compact ? (
                          <span className="text-muted-foreground block truncate px-0.5 text-2xs">
                            {counts.length > 0
                              ? counts.join(" · ")
                              : t("team.free")}
                          </span>
                        ) : null}
                      </>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
          <tr>
            <td className="bg-background text-muted-foreground sticky start-0 px-3 py-1.5 text-2xs font-medium">
              {t("team.inOffice")}
            </td>
            {days.map((day) => (
              <td
                className={cn(
                  "text-muted-foreground px-1 py-1.5 text-center text-2xs tabular-nums",
                  isWeekend(day) && "bg-muted",
                )}
                key={day}
              >
                {isWeekend(day)
                  ? ""
                  : t("team.ofN", {
                      count: inOn.get(day) ?? 0,
                      total: members,
                    })}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}
