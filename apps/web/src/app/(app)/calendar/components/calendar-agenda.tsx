"use client";

import type { WorkspaceCalendarEntry } from "@sokosumi/core-client";
import { useFormatter, useTranslations } from "next-intl";
import {
  dayKeyOf,
  entryDetail,
  entryStatus,
  entryTitle,
  firstName,
  isAllDay,
  isBusy,
  isLoop,
  layerStyle,
  leaveOn,
  runCount,
} from "@/app/calendar/calendar-model";
import { calendarTypeOf } from "@/app/calendar/calendar-types";
import { UserProfileAvatar } from "@/components/user/user-profile-avatar";
import { cn } from "@/lib/utils";
import { StatusDot, useEntryTime } from "./calendar-entry-block";

/** Plans by day for the next two weeks; a schedule's loops are folded away and counted. */
export function CalendarAgenda({
  entries,
  todayKey,
  timeZone,
  selectedId,
  onSelect,
  empty,
}: {
  entries: readonly WorkspaceCalendarEntry[];
  todayKey: string;
  timeZone: string;
  selectedId: string | null;
  onSelect: (entry: WorkspaceCalendarEntry) => void;
  empty: React.ReactNode;
}) {
  const t = useTranslations("App.Calendar");
  const format = useFormatter();
  const time = useEntryTime(timeZone);
  const folded = entries
    .filter(isLoop)
    .reduce((sum, entry) => sum + runCount(entry), 0);
  const plans = entries
    .filter((entry) => !isLoop(entry) && entry.kind !== "companyLeave")
    .sort(
      (a, b) =>
        Number(isAllDay(b)) - Number(isAllDay(a)) ||
        a.scheduledAt.getTime() - b.scheduledAt.getTime(),
    );
  // An all-day event that began before today still runs today.
  const days = Map.groupBy(plans, (entry) => {
    const day = dayKeyOf(entry.scheduledAt, timeZone);
    return day < todayKey ? todayKey : day;
  });
  return (
    <div
      className="app-scrollbar flex-1 overflow-auto px-4 pt-2 pb-10"
      data-testid="calendar-agenda"
    >
      {folded > 0 ? (
        <p className="text-muted-foreground px-2 py-2 text-2xs">
          {t("agenda.folded", { count: folded })}
        </p>
      ) : null}
      {plans.length === 0 ? (
        <div className="text-muted-foreground p-10 text-center text-sm">
          {empty}
        </div>
      ) : null}
      {Array.from(days, ([day, items]) => {
        const away = leaveOn(entries, day);
        const date = new Date(`${day}T12:00:00Z`);
        return (
          <section
            className="border-border grid grid-cols-[64px_1fr] gap-3 border-b py-3 md:grid-cols-[88px_1fr]"
            key={day}
          >
            <h3 className="text-sm font-medium tabular-nums">
              <span className={cn(day === todayKey && "font-semibold")}>
                {format.dateTime(date, { weekday: "short", timeZone: "UTC" })}{" "}
                {Number(day.slice(8, 10))}
              </span>
              <small className="text-muted-foreground mt-0.5 block text-2xs font-normal">
                {format.dateTime(date, { month: "short", timeZone: "UTC" })}
                {away.length > 0
                  ? ` · ${away.map((leave) => firstName(leave.personName)).join(", ")} ${t("rail.away")}`
                  : ""}
              </small>
            </h3>
            <ul className="flex min-w-0 flex-col gap-0.5">
              {items.map((entry) => {
                const person = entry.person;
                const status = entryStatus(entry);
                return (
                  <li key={entry.id}>
                    <button
                      aria-pressed={entry.id === selectedId}
                      className={cn(
                        "hover:bg-muted grid w-full min-w-0 grid-cols-[44px_1fr] items-center gap-2 rounded-md px-2 py-1.5 text-start md:grid-cols-[52px_1fr_auto] md:gap-3",
                        entry.id === selectedId && "bg-muted",
                      )}
                      data-testid="calendar-agenda-row"
                      onClick={() => onSelect(entry)}
                      style={layerStyle(calendarTypeOf(entry))}
                      type="button"
                    >
                      <span className="text-muted-foreground text-2xs tabular-nums">
                        {isAllDay(entry)
                          ? t("week.allDay")
                          : time(entry.scheduledAt)}
                      </span>
                      <span className="min-w-0">
                        <span className="flex items-center gap-2 text-sm font-medium">
                          <i
                            aria-hidden
                            className="calendar-swatch inline-block size-2 shrink-0 rounded-xs"
                          />
                          <span className="truncate">
                            {isBusy(entry)
                              ? t("meeting.busy")
                              : entryTitle(entry)}
                          </span>
                        </span>
                        {entryDetail(entry) && !isBusy(entry) ? (
                          <span className="text-muted-foreground block truncate ps-4 text-2xs">
                            {entryDetail(entry)}
                          </span>
                        ) : null}
                      </span>
                      <span className="text-muted-foreground hidden items-center gap-1.5 text-2xs md:flex">
                        {person ? (
                          <UserProfileAvatar
                            image={person.image ?? undefined}
                            name={person.name}
                          />
                        ) : null}
                        {status && entry.kind !== "meeting" ? (
                          <>
                            <StatusDot status={status} />
                            <span>{status.toLowerCase()}</span>
                          </>
                        ) : null}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
