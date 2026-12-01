"use client";

import type {
  CalendarConnection,
  CalendarTeamPerson,
  WorkspaceCalendarEntry,
} from "@sokosumi/core-client";
import { ChevronLeft, ChevronRight, Eye, EyeOff, Lock } from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import {
  addDays,
  awayOn,
  dayKeyOf,
  isMarker,
  layerStyle,
  weekStartOf,
} from "@/app/calendar/calendar-model";
import {
  CALENDAR_PRESETS,
  type CalendarPreset,
  type CalendarType,
  calendarTypeOf,
  type FoldableType,
  isFoldable,
} from "@/app/calendar/calendar-types";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { UserProfileAvatar } from "@/components/user/user-profile-avatar";
import { cn } from "@/lib/utils";

const VISIBILITY_ICON = {
  PRIVATE: Lock,
  BUSY: EyeOff,
  SHARED: Eye,
} as const;

export interface CalendarRailProps {
  /** The entries of the days in view, for the small counts and the dots. */
  entries: readonly WorkspaceCalendarEntry[];
  /** The ids of entries that are loops; they never count. */
  loops: ReadonlySet<string>;
  preset: CalendarPreset;
  onPreset: (preset: CalendarPreset) => void;
  availableTypes: readonly CalendarType[];
  shownTypes: readonly CalendarType[];
  onTypesChange: (types: CalendarType[]) => void;
  folded: readonly FoldableType[];
  onFoldChange: (folded: FoldableType[]) => void;
  people: readonly CalendarTeamPerson[];
  shownPeople: readonly string[];
  onPeopleChange: (ids: string[]) => void;
  connections: readonly CalendarConnection[];
  onConnectionVisibility: (
    connection: CalendarConnection,
    visibility: CalendarConnection["calendarVisibility"],
  ) => void;
  currentUserId: string | null;
  canViewAs: boolean;
  viewAs: string | null;
  onViewAs: (userId: string | null) => void;
  cursorDay: string;
  todayKey: string;
  timeZone: string;
  miniMonth: string;
  onMiniMonth: (month: string) => void;
  onPickDay: (day: string) => void;
}

/** The rail: the three presets, a mini month, the viewer's calendars, the layers with their fold, the people. */
export function CalendarRail({
  entries,
  loops,
  preset,
  onPreset,
  availableTypes,
  shownTypes,
  onTypesChange,
  folded,
  onFoldChange,
  people,
  shownPeople,
  onPeopleChange,
  connections,
  onConnectionVisibility,
  currentUserId,
  canViewAs,
  viewAs,
  onViewAs,
  cursorDay,
  todayKey,
  timeZone,
  miniMonth,
  onMiniMonth,
  onPickDay,
}: CalendarRailProps) {
  const t = useTranslations("App.Calendar");
  const format = useFormatter();
  const counts: Partial<Record<CalendarType, number>> = {};
  const busyDays = new Set<string>();
  for (const entry of entries) {
    if (loops.has(entry.id) || isMarker(entry)) continue;
    const type = calendarTypeOf(entry);
    counts[type] = (counts[type] ?? 0) + 1;
    busyDays.add(dayKeyOf(entry.scheduledAt, timeZone));
  }
  const first = `${miniMonth}-01`;
  const miniDays = Array.from({ length: 42 }, (_, index) =>
    addDays(weekStartOf(first), index),
  );
  const monthOf = (month: string, delta: number) => {
    const date = new Date(`${month}-01T12:00:00Z`);
    date.setUTCMonth(date.getUTCMonth() + delta);
    return date.toISOString().slice(0, 7);
  };
  const awayToday = awayOn(entries, cursorDay, timeZone);
  const toggle = <T,>(list: readonly T[], item: T) =>
    list.includes(item)
      ? list.filter((other) => other !== item)
      : [...list, item];

  return (
    <aside
      aria-label={t("rail.label")}
      className="bg-sidebar border-border flex w-56 shrink-0 flex-col gap-5 overflow-y-auto border-e px-2.5 pt-3 pb-5"
      data-testid="calendar-rail"
    >
      <div>
        <div
          className="bg-muted grid grid-cols-3 gap-0.5 rounded-lg p-0.5"
          data-testid="calendar-presets"
          role="radiogroup"
          aria-label={t("preset.label")}
        >
          {CALENDAR_PRESETS.map((candidate) => (
            <button
              aria-checked={candidate === preset}
              className={cn(
                "h-7 rounded-md text-xs font-medium",
                candidate === preset
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
              key={candidate}
              onClick={() => onPreset(candidate)}
              role="radio"
              type="button"
            >
              {t(`preset.${candidate}`)}
            </button>
          ))}
        </div>
        <p className="text-muted-foreground px-1.5 pt-1.5 text-2xs leading-4">
          {t(`preset.${preset}Note`)}
        </p>
      </div>

      <div>
        <div className="flex items-center justify-between px-1.5 pb-1.5 text-xs font-medium">
          <span>
            {format.dateTime(new Date(`${first}T12:00:00Z`), {
              month: "long",
              year: "numeric",
              timeZone: "UTC",
            })}
          </span>
          <span className="flex">
            <button
              aria-label={t("rail.previousMonth")}
              className="text-muted-foreground hover:text-foreground px-1"
              onClick={() => onMiniMonth(monthOf(miniMonth, -1))}
              type="button"
            >
              <ChevronLeft aria-hidden className="size-3.5" />
            </button>
            <button
              aria-label={t("rail.nextMonth")}
              className="text-muted-foreground hover:text-foreground px-1"
              onClick={() => onMiniMonth(monthOf(miniMonth, 1))}
              type="button"
            >
              <ChevronRight aria-hidden className="size-3.5" />
            </button>
          </span>
        </div>
        <div className="grid grid-cols-7 text-center text-2xs tabular-nums">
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
                  "hover:bg-quinary relative h-5.5 w-full rounded-md text-2xs",
                  out && "text-muted-foreground",
                  today && !selected && "font-semibold",
                  selected &&
                    "bg-foreground text-background hover:bg-foreground",
                  busyDays.has(day) &&
                    "after:absolute after:bottom-0.5 after:start-1/2 after:size-0.75 after:-translate-x-1/2 after:rounded-full after:bg-current after:opacity-60",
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
        <h3 className="text-muted-foreground px-1.5 pb-1 text-2xs font-medium tracking-wide uppercase">
          {t("rail.myCalendars")}
        </h3>
        {connections.length === 0 ? (
          <p className="text-muted-foreground px-1.5 py-1 text-2xs leading-4">
            {t("rail.noCalendar")}
          </p>
        ) : (
          connections.map((connection) => {
            const Icon = VISIBILITY_ICON[connection.calendarVisibility];
            return (
              <div
                className="flex min-h-7 items-center gap-2 rounded-md px-1.5 text-xs"
                key={connection.id}
                style={layerStyle("meetings")}
              >
                <span
                  aria-hidden
                  className="calendar-swatch size-2.5 shrink-0 rounded-xs"
                />
                <span className="min-w-0 flex-1 truncate">
                  {connection.name}
                </span>
                <Select
                  onValueChange={(value) =>
                    onConnectionVisibility(
                      connection,
                      value as CalendarConnection["calendarVisibility"],
                    )
                  }
                  value={connection.calendarVisibility}
                >
                  <SelectTrigger
                    aria-label={t("visibility.title")}
                    className="h-5 gap-1 px-1.5 py-0 text-2xs"
                    size="sm"
                  >
                    <Icon aria-hidden className="size-3" />
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent align="end">
                    {(["PRIVATE", "BUSY", "SHARED"] as const).map((value) => (
                      <SelectItem key={value} value={value}>
                        {t(`visibility.${value}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            );
          })
        )}
        <Link
          className="text-muted-foreground hover:text-foreground block px-1.5 py-1 text-2xs"
          href="/calendar/connections"
        >
          {t("rail.manageCalendars")}
        </Link>
      </div>

      <div>
        <h3 className="text-muted-foreground px-1.5 pb-1 text-2xs font-medium tracking-wide uppercase">
          {t("rail.layers")}
        </h3>
        {availableTypes.map((type) => {
          const on = shownTypes.includes(type);
          const foldable = isFoldable(type);
          const isFoldedType = foldable && folded.includes(type);
          return (
            <label
              className="hover:bg-quinary flex min-h-7 cursor-pointer items-center gap-2 rounded-md px-1.5 text-xs select-none"
              key={type}
              style={layerStyle(type)}
            >
              <input
                checked={on}
                className="sr-only"
                onChange={() => onTypesChange(toggle(shownTypes, type))}
                type="checkbox"
              />
              <span
                aria-hidden
                className={cn(
                  "size-2.5 shrink-0 rounded-xs",
                  on ? "calendar-swatch" : "calendar-swatch-off",
                )}
              />
              <span
                className={cn(
                  "min-w-0 flex-1 truncate",
                  !on && "text-muted-foreground",
                )}
              >
                {t(`layer.${type}`)}
              </span>
              {foldable ? (
                <button
                  aria-label={t(
                    isFoldedType ? "rail.spreadLayer" : "rail.foldLayer",
                    { layer: t(`layer.${type}`) },
                  )}
                  aria-pressed={isFoldedType}
                  className="bg-background border-border text-muted-foreground hover:text-foreground inline-flex h-4.5 items-center rounded border px-1 text-2xs leading-none"
                  data-testid="calendar-fold-toggle"
                  onClick={(event) => {
                    event.preventDefault();
                    onFoldChange(toggle(folded, type));
                  }}
                  type="button"
                >
                  {isFoldedType ? t("rail.folded") : t("rail.spread")}
                </button>
              ) : counts[type] ? (
                <span className="text-muted-foreground text-2xs tabular-nums">
                  {counts[type]}
                </span>
              ) : null}
            </label>
          );
        })}
      </div>

      <div>
        <h3 className="text-muted-foreground px-1.5 pb-1 text-2xs font-medium tracking-wide uppercase">
          {t("rail.people")}
        </h3>
        {people.map((person) => {
          const on = shownPeople.includes(person.id);
          const away = awayToday.some((item) => item.person?.id === person.id);
          return (
            <label
              className={cn(
                "hover:bg-quinary flex min-h-7 cursor-pointer items-center gap-2 rounded-md px-1.5 text-xs select-none",
                !on && "opacity-45",
              )}
              key={person.id}
            >
              <input
                checked={on}
                className="sr-only"
                onChange={() => onPeopleChange(toggle(shownPeople, person.id))}
                type="checkbox"
              />
              <UserProfileAvatar
                image={person.image ?? undefined}
                name={person.name}
              />
              <span className="min-w-0 flex-1 truncate">
                {person.name}
                {person.id === currentUserId ? (
                  <span className="text-muted-foreground ms-1 text-2xs">
                    {t("rail.you")}
                  </span>
                ) : null}
              </span>
              {away ? (
                <span className="text-muted-foreground text-2xs">
                  {t("rail.away")}
                </span>
              ) : null}
            </label>
          );
        })}
        {canViewAs && people.length > 1 ? (
          <div className="text-muted-foreground flex items-center gap-2 px-1.5 pt-2 text-2xs">
            <span className="shrink-0">{t("rail.viewAs")}</span>
            <Select
              onValueChange={(value) =>
                onViewAs(value === currentUserId ? null : value)
              }
              value={viewAs ?? currentUserId ?? undefined}
            >
              <SelectTrigger className="h-6 flex-1 text-2xs" size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {people
                  .filter((person) => !person.id.startsWith("person:"))
                  .map((person) => (
                    <SelectItem key={person.id} value={person.id}>
                      {person.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
      </div>

      <p className="text-muted-foreground border-border mt-auto border-t px-1.5 pt-3 text-2xs leading-4">
        {t("rail.whereThingsLive")}
      </p>
    </aside>
  );
}
