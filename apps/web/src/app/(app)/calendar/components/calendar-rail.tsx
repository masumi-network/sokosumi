"use client";

import type {
  CalendarConnection,
  CalendarTeamPerson,
} from "@sokosumi/core-client";
import { ChevronLeft, ChevronRight, Ellipsis, Plus } from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { addDays, weekStartOf } from "@/app/calendar/calendar-model";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { UserProfileAvatar } from "@/components/user/user-profile-avatar";
import { cn } from "@/lib/utils";

/** People shown before "Show all". */
const PEOPLE_SHOWN = 6;

export interface CalendarRailProps {
  people: readonly CalendarTeamPerson[];
  shownPeople: readonly string[];
  /** What each person shares, as a short phrase. */
  hints: Readonly<Record<string, string>>;
  onPeopleChange: (ids: string[]) => void;
  connections: readonly CalendarConnection[];
  hiddenCalendars: readonly string[];
  onHiddenCalendarsChange: (ids: string[]) => void;
  onConnectionVisibility: (
    connection: CalendarConnection,
    visibility: CalendarConnection["calendarVisibility"],
  ) => void;
  currentUserId: string | null;
  cursorDay: string;
  todayKey: string;
  timeZone: string;
  miniMonth: string;
  onMiniMonth: (month: string) => void;
  onPickDay: (day: string) => void;
}

const toggle = <T,>(list: readonly T[], item: T) =>
  list.includes(item)
    ? list.filter((other) => other !== item)
    : [...list, item];

function Heading({ children }: { children: string }) {
  return (
    <h3 className="text-muted-foreground px-2 pb-1 text-xs font-medium">
      {children}
    </h3>
  );
}

/** What the sidebar shows under the Calendar row: a mini month, the viewer's calendars, the people. */
export function CalendarRail({
  people,
  shownPeople,
  hints,
  onPeopleChange,
  connections,
  hiddenCalendars,
  onHiddenCalendarsChange,
  onConnectionVisibility,
  currentUserId,
  cursorDay,
  todayKey,
  timeZone,
  miniMonth,
  onMiniMonth,
  onPickDay,
}: CalendarRailProps) {
  const t = useTranslations("App.Calendar");
  const format = useFormatter();
  const [allPeople, setAllPeople] = useState(false);
  const [filter, setFilter] = useState("");
  const first = `${miniMonth}-01`;
  const miniDays = Array.from({ length: 42 }, (_, index) =>
    addDays(weekStartOf(first), index),
  );
  const monthOf = (month: string, delta: number) => {
    const date = new Date(`${month}-01T12:00:00Z`);
    date.setUTCMonth(date.getUTCMonth() + delta);
    return date.toISOString().slice(0, 7);
  };
  // The viewer first, then the people on screen, then the rest.
  const ordered = [
    ...people.filter((person) => person.id === currentUserId),
    ...people.filter(
      (person) =>
        person.id !== currentUserId && shownPeople.includes(person.id),
    ),
    ...people.filter(
      (person) =>
        person.id !== currentUserId && !shownPeople.includes(person.id),
    ),
  ];
  const needle = filter.trim().toLowerCase();
  const matching = needle
    ? ordered.filter((person) => person.name.toLowerCase().includes(needle))
    : ordered;
  const listed =
    allPeople || needle ? matching : matching.slice(0, PEOPLE_SHOWN);

  return (
    <div
      className="flex flex-col gap-4 px-2 pt-3 pb-2"
      data-testid="calendar-rail"
    >
      <div>
        <div className="flex items-center justify-between px-2 pb-1.5 text-xs font-medium">
          <span>
            {format.dateTime(new Date(`${first}T12:00:00Z`), {
              month: "long",
              year: "numeric",
              timeZone: "UTC",
            })}
          </span>
          <span className="flex gap-1">
            <button
              aria-label={t("rail.previousMonth")}
              className="text-muted-foreground hover:text-foreground hit-area focus-visible:ring-ring inline-grid size-6 place-items-center rounded-sm outline-hidden focus-visible:ring-2"
              onClick={() => onMiniMonth(monthOf(miniMonth, -1))}
              type="button"
            >
              <ChevronLeft aria-hidden className="size-3.5" />
            </button>
            <button
              aria-label={t("rail.nextMonth")}
              className="text-muted-foreground hover:text-foreground hit-area focus-visible:ring-ring inline-grid size-6 place-items-center rounded-sm outline-hidden focus-visible:ring-2"
              onClick={() => onMiniMonth(monthOf(miniMonth, 1))}
              type="button"
            >
              <ChevronRight aria-hidden className="size-3.5" />
            </button>
          </span>
        </div>
        <div className="grid grid-cols-7 text-center text-xs tabular-nums">
          {miniDays.slice(0, 7).map((day) => (
            <span className="text-muted-foreground py-0.5" key={day}>
              {format
                .dateTime(new Date(`${day}T12:00:00Z`), {
                  weekday: "narrow",
                  timeZone: "UTC",
                })
                .slice(0, 1)}
            </span>
          ))}
          {miniDays.map((day) => {
            const out = !day.startsWith(miniMonth);
            const selected = day === cursorDay;
            const today = day === todayKey;
            return (
              <button
                aria-current={today ? "date" : undefined}
                aria-pressed={selected}
                className={cn(
                  "hover:bg-sidebar-hover focus-visible:ring-ring relative h-6 w-full rounded-md text-xs outline-hidden focus-visible:ring-2",
                  out && "text-muted-foreground",
                  today && !selected && "font-medium",
                  selected &&
                    "bg-primary text-primary-foreground hover:bg-primary",
                )}
                key={day}
                onClick={() => onPickDay(day)}
                type="button"
              >
                {Number(day.slice(8, 10))}
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <Heading>{t("rail.calendars")}</Heading>
        {connections.map((connection) => (
          <div
            className="hover:bg-sidebar-hover group flex min-h-8 items-center gap-2 rounded-md px-2 text-sm"
            key={connection.id}
          >
            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
              <Checkbox
                checked={!hiddenCalendars.includes(connection.id)}
                onCheckedChange={() =>
                  onHiddenCalendarsChange(
                    toggle(hiddenCalendars, connection.id),
                  )
                }
              />
              <span className="min-w-0 truncate">{connection.name}</span>
            </label>
            {connection.provider === "sokosumi" ? null : (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    aria-label={t("visibility.title")}
                    className="text-muted-foreground hover:text-foreground hit-area focus-visible:ring-ring pointer-coarse:opacity-100 rounded-sm p-0.5 opacity-0 outline-hidden group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 data-[state=open]:opacity-100"
                    type="button"
                  >
                    <Ellipsis aria-hidden className="size-4" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuRadioGroup
                    onValueChange={(value) =>
                      onConnectionVisibility(
                        connection,
                        value as CalendarConnection["calendarVisibility"],
                      )
                    }
                    value={connection.calendarVisibility}
                  >
                    {(["PRIVATE", "BUSY", "SHARED"] as const).map((value) => (
                      <DropdownMenuRadioItem key={value} value={value}>
                        {t(`visibility.${value}`)}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        ))}
        <Link
          className="text-muted-foreground hover:text-foreground hover:bg-sidebar-hover flex min-h-8 items-center gap-2 rounded-md px-2 text-sm"
          href="/calendar/connections"
        >
          <Plus aria-hidden className="size-4" />
          {connections.every((row) => row.provider === "sokosumi")
            ? t("rail.connect")
            : t("rail.manage")}
        </Link>
      </div>

      {people.length > 0 ? (
        <div>
          <Heading>{t("rail.people")}</Heading>
          {people.length > 8 ? (
            <div className="px-2 pb-1">
              <Input
                aria-label={t("rail.searchPeople")}
                className="h-8 text-sm"
                onChange={(event) => setFilter(event.target.value)}
                placeholder={t("rail.searchPeople")}
                value={filter}
              />
            </div>
          ) : null}
          {listed.map((person) => (
            <label
              className="hover:bg-sidebar-hover flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-sm"
              key={person.id}
            >
              <Checkbox
                checked={shownPeople.includes(person.id)}
                onCheckedChange={() =>
                  onPeopleChange(toggle(shownPeople, person.id))
                }
              />
              <UserProfileAvatar
                image={person.image ?? undefined}
                name={person.name}
              />
              <span className="min-w-0 flex-1 py-1">
                <span className="block truncate">
                  {person.name}
                  {person.id === currentUserId ? (
                    <span className="text-muted-foreground ms-1 text-xs">
                      {t("rail.you")}
                    </span>
                  ) : null}
                </span>
                {person.id !== currentUserId && hints[person.id] ? (
                  <span className="text-muted-foreground block truncate text-xs">
                    {hints[person.id]}
                  </span>
                ) : null}
              </span>
            </label>
          ))}
          {!needle && people.length > PEOPLE_SHOWN ? (
            <button
              className="text-muted-foreground hover:text-foreground px-2 py-1 text-xs"
              onClick={() => setAllPeople((open) => !open)}
              type="button"
            >
              {allPeople
                ? t("rail.showFewer")
                : t("rail.showAll", { count: people.length })}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
