"use client";

import type {
  CalendarPerson,
  WorkspaceCalendarEntry,
} from "@sokosumi/core-client";
import { Plus } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import {
  awayOn,
  dayKeyOf,
  entryEnd,
  hourOf,
  isMarker,
  isOutOfOffice,
  isWeekend,
} from "@/app/calendar/calendar-model";
import { UserProfileAvatar } from "@/components/user/user-profile-avatar";
import { cn } from "@/lib/utils";

/** The working day a density bar measures: 08:00 to 18:00. */
const DAY_FROM = 8;
const DAY_TO = 18;

/** Hours of the working day the entries cover, overlaps counted once. */
function busyHours(
  entries: readonly WorkspaceCalendarEntry[],
  timeZone: string,
): number {
  const spans = entries
    .map((entry) => [
      Math.max(DAY_FROM, hourOf(entry.scheduledAt, timeZone)),
      Math.min(DAY_TO, hourOf(entryEnd(entry), timeZone) || 24),
    ])
    .filter(([start, end]) => end! > start!)
    .sort((a, b) => a[0]! - b[0]!);
  let total = 0;
  let reach = DAY_FROM;
  for (const [start, end] of spans) {
    const from = Math.max(start!, reach);
    if (end! > from) total += end! - from;
    reach = Math.max(reach, end!);
  }
  return total;
}

/**
 * People in rows across the weekdays of two weeks. A cell is a thin bar of
 * the working day that is busy and, when anything is there, one number; a
 * day away is hatched with the first letter of its kind. People with
 * nothing in range wait behind "Show all". A click opens that person's Day;
 * the cell's + hands that member a new Task due that day.
 */
export function CalendarTeam({
  entries,
  days: allDays,
  people,
  currentUserId,
  todayKey,
  timeZone,
  selectedId: _selectedId,
  onSelect,
  onOpenDay,
  onNewTask,
  compact,
}: {
  entries: readonly WorkspaceCalendarEntry[];
  days: readonly string[];
  people: readonly CalendarPerson[];
  currentUserId: string | null;
  todayKey: string;
  timeZone: string;
  selectedId: string | null;
  onSelect: (entry: WorkspaceCalendarEntry, from?: Element | null) => void;
  onOpenDay: (day: string, personId: string) => void;
  /** Only members: a Company team row without an account cannot hold a Task. */
  onNewTask: (day: string, userId: string, from: HTMLElement) => void;
  compact: boolean;
}) {
  const t = useTranslations("App.Calendar");
  const format = useFormatter();
  const days = allDays.filter((day) => !isWeekend(day));
  // Everyone the viewer added is a row, busy or not.
  const listed = people;

  return (
    <div
      aria-label={t("view.team")}
      className={cn(
        "app-scrollbar min-w-0 flex-1 overflow-auto",
        compact && "scroll-ps-28",
      )}
      data-testid="calendar-team"
      role="region"
      tabIndex={compact ? 0 : undefined}
    >
      <table className="w-full table-fixed border-separate border-spacing-0">
        <colgroup>
          <col className={compact ? "w-28" : "w-48"} />
          {days.map((day) => (
            <col key={day} className={compact ? "w-10" : undefined} />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th
              className="bg-background border-border sticky start-0 top-0 z-20 border-b"
              scope="col"
            >
              <span className="sr-only">{t("team.person")}</span>
            </th>
            {days.map((day) => (
              <th
                className="bg-background border-border text-muted-foreground sticky top-0 z-10 border-b px-1 py-2 text-center text-xs font-medium"
                key={day}
                scope="col"
              >
                <div className="flex flex-col items-center gap-0.5">
                  {format.dateTime(new Date(`${day}T12:00:00Z`), {
                    weekday: compact ? "narrow" : "short",
                    timeZone: "UTC",
                  })}
                  <b
                    className={cn(
                      "text-foreground grid size-5 min-w-5 place-items-center text-sm font-medium tabular-nums",
                      day === todayKey &&
                        "bg-primary text-primary-foreground rounded-full",
                    )}
                  >
                    {Number(day.slice(8, 10))}
                  </b>
                </div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {listed.map((person) => {
            const mine = entries.filter(
              (entry) =>
                entry.person?.id === person.id &&
                entry.kind !== "companyLeave" &&
                !isMarker(entry) &&
                !isOutOfOffice(entry) &&
                !("automation" in entry && entry.automation),
            );
            return (
              <tr key={person.id}>
                <td
                  className={cn(
                    "bg-background border-border sticky start-0 z-10 border-b",
                    compact ? "px-2 py-2" : "px-3 py-2.5",
                  )}
                >
                  <div className="flex items-center gap-2 text-sm">
                    <UserProfileAvatar
                      image={person.image ?? undefined}
                      name={person.name}
                    />
                    <span className="min-w-0 truncate">
                      {person.name}
                      {person.id === currentUserId ? (
                        <span className="text-muted-foreground ms-1 text-xs">
                          {t("rail.you")}
                        </span>
                      ) : null}
                    </span>
                  </div>
                </td>
                {days.map((day) => {
                  const away = awayOn(entries, day, timeZone).find(
                    (item) => item.person?.id === person.id,
                  );
                  const cell = mine.filter(
                    (entry) =>
                      dayKeyOf(entry.scheduledAt, timeZone) === day &&
                      !(entry.kind === "meeting" && entry.allDay),
                  );
                  const share = Math.min(
                    1,
                    busyHours(
                      cell.filter((entry) => entry.kind === "meeting"),
                      timeZone,
                    ) /
                      (DAY_TO - DAY_FROM),
                  );
                  const label = away
                    ? away.kind === "outOfOffice"
                      ? t("header.outOfOffice")
                      : t(`leaveKind.${away.kind}`)
                    : null;
                  // ponytail: no + on a phone, where a tap opens the Day.
                  const canHandOut =
                    !compact && !person.id.startsWith("person:");
                  const date = format.dateTime(new Date(`${day}T12:00:00Z`), {
                    weekday: "short",
                    month: "short",
                    day: "numeric",
                    timeZone: "UTC",
                  });
                  return (
                    <td
                      className={cn(
                        "group border-border hover:bg-quinary relative h-12 cursor-pointer border-b p-1.5 align-middle",
                        away && "calendar-hatched",
                      )}
                      data-day={day}
                      data-person={person.id}
                      key={day}
                      onClick={() => onOpenDay(day, person.id)}
                    >
                      {away ? (
                        <button
                          aria-label={label ?? undefined}
                          className={cn(
                            "text-muted-foreground absolute inset-0 text-center text-xs font-medium",
                            canHandOut && "pe-7",
                          )}
                          onClick={(event) => {
                            event.stopPropagation();
                            onSelect(away.entry);
                          }}
                          type="button"
                        >
                          {label?.charAt(0)}
                        </button>
                      ) : (
                        // The cell's own click for a keyboard: open that person's Day.
                        <button
                          aria-label={t("team.openDay", {
                            name: person.name,
                            date,
                          })}
                          // The whole cell is the target, including the space around the bar.
                          className={cn(
                            "absolute inset-0 flex flex-col justify-center p-1.5",
                            canHandOut && "pe-8",
                          )}
                          onClick={(event) => {
                            event.stopPropagation();
                            onOpenDay(day, person.id);
                          }}
                          type="button"
                        >
                          <div
                            aria-hidden
                            className="bg-quinary h-1 overflow-hidden rounded-full"
                            data-testid="calendar-team-bar"
                          >
                            <i
                              className="calendar-slot-meeting block h-full"
                              style={{ width: `${share * 100}%` }}
                            />
                          </div>
                          {cell.length > 0 ? (
                            <span className="text-muted-foreground mt-1 block text-center text-xs tabular-nums">
                              {cell.length}
                            </span>
                          ) : null}
                        </button>
                      )}
                      {canHandOut ? (
                        <button
                          aria-label={t("team.newTask", {
                            name: person.name,
                            date,
                          })}
                          className="bg-background border-border text-muted-foreground hover:text-foreground absolute end-1 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-md border opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:border-transparent pointer-coarse:bg-transparent pointer-coarse:opacity-100"
                          onClick={(event) => {
                            event.stopPropagation();
                            onNewTask(day, person.id, event.currentTarget);
                          }}
                          type="button"
                        >
                          <Plus aria-hidden className="size-3.5" />
                        </button>
                      ) : null}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
