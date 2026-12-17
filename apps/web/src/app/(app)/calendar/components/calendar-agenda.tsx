"use client";

import type { WorkspaceCalendarEntry } from "@sokosumi/core-client";
import { useFormatter, useTranslations } from "next-intl";
import {
  awayOn,
  blockStyle,
  dayKeyOf,
  entryDetail,
  entryStatus,
  entryTitle,
  firstName,
  isAllDay,
  isBusy,
  isMarker,
  isOutOfOffice,
  joinLink,
  runCount,
} from "@/app/calendar/calendar-model";
import { Button } from "@/components/ui/button";
import { UserProfileAvatar } from "@/components/user/user-profile-avatar";
import { cn } from "@/lib/utils";
import { StatusDot, useEntryTime } from "./calendar-entry-block";

/**
 * Plans and meetings by day for the next two weeks: what someone might act
 * on. Never a busy block, a working location or a loop; one muted line at
 * the end says how many loops it left out.
 */
export function CalendarAgenda({
  entries,
  todayKey,
  timeZone,
  viewerId,
  selectedId,
  onSelect,
  loops,
  empty,
}: {
  entries: readonly WorkspaceCalendarEntry[];
  todayKey: string;
  timeZone: string;
  viewerId: string | null;
  selectedId: string | null;
  onSelect: (entry: WorkspaceCalendarEntry, from?: Element | null) => void;
  loops: ReadonlySet<string>;
  empty: React.ReactNode;
}) {
  const t = useTranslations("App.Calendar");
  const format = useFormatter();
  const time = useEntryTime(timeZone);
  const leftOut = entries
    .filter((entry) => loops.has(entry.id))
    .reduce((sum, entry) => sum + runCount(entry), 0);
  const plans = entries
    .filter(
      (entry) =>
        !loops.has(entry.id) &&
        entry.kind !== "companyLeave" &&
        !isBusy(entry) &&
        !isMarker(entry) &&
        !isOutOfOffice(entry),
    )
    .map((entry) => {
      // An all-day event that began before today still runs today.
      const day = dayKeyOf(entry.scheduledAt, timeZone);
      return { entry, day: day < todayKey ? todayKey : day };
    })
    .sort(
      (a, b) =>
        a.day.localeCompare(b.day) ||
        Number(isAllDay(b.entry)) - Number(isAllDay(a.entry)) ||
        a.entry.scheduledAt.getTime() - b.entry.scheduledAt.getTime(),
    );
  const days = Map.groupBy(plans, (item) => item.day);
  return (
    <div
      className="app-scrollbar flex-1 overflow-auto px-4 pt-2 pb-10"
      data-testid="calendar-agenda"
    >
      <div className="mx-auto max-w-3xl">
        {plans.length === 0 ? (
          <div className="text-muted-foreground p-10 text-center text-sm text-pretty">
            {empty}
          </div>
        ) : null}
        {Array.from(days, ([day, items]) => {
          const away = awayOn(entries, day, timeZone);
          const date = new Date(`${day}T12:00:00Z`);
          return (
            <section
              className="border-border grid grid-cols-[64px_1fr] gap-3 border-b py-3 md:grid-cols-[88px_1fr]"
              key={day}
            >
              <h2 className="text-sm font-medium tabular-nums">
                <span className={cn(day === todayKey && "font-medium")}>
                  {format.dateTime(date, { weekday: "short", timeZone: "UTC" })}{" "}
                  {Number(day.slice(8, 10))}
                </span>
                <small className="text-muted-foreground mt-0.5 block text-xs font-normal">
                  {format.dateTime(date, { month: "short", timeZone: "UTC" })}
                  {away.length > 0
                    ? ` · ${away.map((item) => firstName(item.name)).join(", ")} ${t("rail.away")}`
                    : ""}
                </small>
              </h2>
              <ul className="flex min-w-0 flex-col gap-0.5">
                {items.map(({ entry }) => {
                  const person = entry.person;
                  const own = !person || person.id === viewerId;
                  const status = entryStatus(entry);
                  const link = joinLink(entry);
                  const detail = [
                    entryDetail(entry),
                    !own && person ? firstName(person.name) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <li
                      className={cn(
                        "hover:bg-muted flex min-w-0 items-center gap-2 rounded-md pe-2 md:gap-3",
                        entry.id === selectedId && "bg-muted",
                      )}
                      key={entry.id}
                      style={blockStyle(entry, viewerId)}
                    >
                      <button
                        aria-pressed={entry.id === selectedId}
                        className="grid min-w-0 flex-1 grid-cols-[3.75rem_1fr] items-start gap-2 rounded-md px-2 py-1.5 text-start md:grid-cols-[4rem_1fr] md:items-center md:gap-3"
                        data-testid="calendar-agenda-row"
                        onClick={() => onSelect(entry)}
                        type="button"
                      >
                        <span className="text-muted-foreground pt-0.5 text-xs whitespace-nowrap tabular-nums md:pt-0">
                          {isAllDay(entry)
                            ? t("week.allDay")
                            : time(entry.scheduledAt)}
                        </span>
                        <span className="min-w-0">
                          <span className="flex items-start gap-2 text-sm font-medium md:items-center">
                            <i
                              aria-hidden
                              className="calendar-swatch mt-1.5 inline-block size-2 shrink-0 rounded-xs md:mt-0"
                            />
                            <span className="min-w-0 break-words max-md:line-clamp-2 md:truncate">
                              {entryTitle(entry)}
                            </span>
                          </span>
                          {detail ? (
                            <span className="text-muted-foreground block truncate ps-4 text-xs">
                              {detail}
                            </span>
                          ) : null}
                        </span>
                      </button>
                      <span className="text-muted-foreground hidden items-center gap-1.5 text-xs md:flex">
                        {link ? (
                          <Button asChild size="sm" variant="secondary">
                            <a href={link} rel="noreferrer" target="_blank">
                              {t("detail.join")}
                            </a>
                          </Button>
                        ) : (
                          <>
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
                          </>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
        {leftOut > 0 ? (
          <p
            className="text-muted-foreground px-2 py-3 text-xs"
            data-testid="calendar-agenda-left-out"
          >
            {t("agenda.leftOut", { count: leftOut })}
          </p>
        ) : null}
      </div>
    </div>
  );
}
