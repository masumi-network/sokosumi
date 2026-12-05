"use client";

import type {
  MeetingCalendarItem,
  WorkspaceCalendarEntry,
} from "@sokosumi/core-client";
import { Building2, House } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useRef, useState, useSyncExternalStore } from "react";
import {
  awayOn,
  dayKeyOf,
  entryEnd,
  foldCounts,
  HOUR_PX,
  hourOf,
  isAllDay,
  isFolded,
  isMarker,
  isOutOfOffice,
  isRun,
  lanes,
  layerStyle,
  workingLocationOn,
} from "@/app/calendar/calendar-model";
import type { FoldableType } from "@/app/calendar/calendar-types";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { formatTimezoneLabel } from "@/lib/schedules/timezones";
import { cn } from "@/lib/utils";
import {
  boxAfterDrag,
  type DragMode,
  dragStarted,
  EDGE_SCROLL_PX,
  nudge,
  snapDelta,
} from "../calendar-drag";
import {
  dayShifts,
  instantAt,
  referenceDay,
  shiftAt,
  shiftLabel,
  shiftNote,
} from "../second-zone";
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

/** Where an unfocused week opens: this hour sits a third of the way down. */
const MORNING = 7;
/** Header and all-day lane above the hours, for the edge dots. */
const HEAD_PX = 72;

/** A drag snaps to the quarter hour. */
const SNAP_PX = HOUR_PX / 4;
const snap = (y: number, max: number) =>
  Math.max(0, Math.min(max, Math.round(y / SNAP_PX) * SNAP_PX));
const _hourLabel = (y: number, from: number) =>
  `${String(Math.floor(y / HOUR_PX) + from).padStart(2, "0")}:${String(Math.round(((y % HOUR_PX) / HOUR_PX) * 60)).padStart(2, "0")}`;

export interface GridViewProps {
  entries: readonly WorkspaceCalendarEntry[];
  days: readonly string[];
  todayKey: string;
  timeZone: string;
  viewerId: string | null;
  selectedId: string | null;
  onSelect: (entry: WorkspaceCalendarEntry, from?: Element | null) => void;
  /** The ids of entries that are loops, and the layers folded right now. */
  loops: ReadonlySet<string>;
  folded: readonly FoldableType[];
  onOpenFold: (day: string, type: FoldableType, from?: Element | null) => void;
}

export interface WeekProps extends GridViewProps {
  /** A click or a drag on empty time: `yyyy-MM-dd` and hours as fractions. */
  onCreateRange: (
    day: string,
    startHour: number,
    endHour: number,
    rect?: DOMRect,
  ) => void;
  /** An own meeting dropped on a day and hours (15-minute snap) after a move or a resize. */
  onMoveMeeting: (
    entry: MeetingCalendarItem,
    day: string,
    startHour: number,
    endHour: number,
    /** ⌥ held on drop: a copy, not a move. */
    duplicate?: boolean,
  ) => void;
  /** A click on a date number opens that day. */
  onOpenDay?: (day: string) => void;
  /** Where the open new-event form sits, drawn as a provisional block. */
  draft?: { day: string; start: number; end: number } | null;
  /** A zone drawn as a second hour column beside the grid's own. */
  secondZone?: string | null;
}

/** A meeting being moved or resized: `top` and `height` are in grid pixels. */
interface Moving {
  entry: MeetingCalendarItem;
  mode: DragMode;
  /** ⌥ was held at the press: the drop copies. */
  alt: boolean;
  day: string;
  scroll0: number;
  x0: number;
  y0: number;
  top0: number;
  height0: number;
  top: number;
  height: number;
  moved: boolean;
}

interface Drag {
  day: string;
  y0: number;
  y1: number;
  moved: boolean;
}

/**
 * The hour grid, one column a day or seven: 44px an hour from 07:00 to 20:00,
 * an all-day lane (only when something is in it) for days away, out of
 * office and folded automation, overlapping entries
 * side by side, the working location beside the day number, a drag on
 * empty time to make an event.
 */
export function CalendarWeek({
  entries,
  days,
  todayKey,
  timeZone,
  viewerId,
  selectedId,
  onSelect,
  loops,
  folded,
  onOpenFold,
  onCreateRange,
  onMoveMeeting,
  onOpenDay,
  draft,
  secondZone,
}: WeekProps) {
  const scroller = useRef<HTMLDivElement | null>(null);
  const t = useTranslations("App.Calendar");
  const format = useFormatter();
  const locale = useLocale();
  const hydrated = useHydrated();
  const now = hydrated ? new Date() : null;
  const nowDay = now ? dayKeyOf(now, timeZone) : null;
  const [drag, setDrag] = useState<Drag | null>(null);
  const [moving, setMoving] = useState<Moving | null>(null);
  // A drag changes only these two nodes, straight in the DOM: a render of the
  // whole week per pointer move is what made it janky. State changes once to
  // start, once on a day change, and once at the drop.
  const liveMove = useRef<{ top: number; height: number } | null>(null);
  const liveDrag = useRef<number | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const previewLabel = useRef<HTMLSpanElement | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const ghostLabel = useRef<HTMLSpanElement | null>(null);
  const clockText = (hours: number) =>
    format.dateTime(
      new Date(
        Date.UTC(2000, 0, 1, Math.floor(hours), Math.round((hours % 1) * 60)),
      ),
      "time",
      { timeZone: "UTC" },
    );
  // A drag ends in a click on the block; it must not open the panel.
  const dragged = useRef(false);
  // Whether entries wait above or below the part of the day on screen.
  const [edge, setEdge] = useState({ above: false, below: false, head: 72 });
  const second = secondZone && secondZone !== timeZone ? secondZone : null;
  // The second column's labels are the reference day's, hour by hour; a day
  // whose shifts differ (a clock-change week) says so in its own header.
  const shiftsByDay = new Map(
    days.map((day) => [day, second ? dayShifts(day, timeZone, second) : []]),
  );
  const shiftsOf = (day: string) =>
    shiftsByDay.get(day) ?? (second ? dayShifts(day, timeZone, second) : []);
  const refDay = referenceDay(days, todayKey, shiftsOf);
  const refShifts = shiftsOf(refDay);
  // Any half-hour shift in the day, not only at noon, needs minutes.
  const minutes = refShifts.some((shift) => shift != null && shift % 60 !== 0);
  const refShift = second
    ? shiftAt(instantAt(refDay, 12, timeZone), timeZone, second)
    : 0;
  // Half-hour zones print minutes, which a 12-hour clock makes wider.
  const secondWidth = minutes ? "64px " : "48px ";
  const columns = `${second ? secondWidth : ""}48px repeat(${days.length}, minmax(0, 1fr))`;
  // The viewer's zone can differ on the server, so zone text waits for the
  // browser like the now-line; the columns render on both, so nothing shifts.
  // Names are read at the grid's noon, the instant the offsets are read at.
  const zoneName = (
    zone: string,
    day: string,
    style: "long" | "short" = "short",
  ) =>
    hydrated
      ? formatTimezoneLabel(zone, locale, instantAt(day, 12, timeZone), style)
      : "";
  const secondHour = (hour: number) => {
    // A skipped hour (spring forward) has no time to show.
    if (!hydrated || refShifts[hour] == null) return "";
    const at = instantAt(refDay, hour, timeZone);
    return format.dateTime(at, minutes ? "time" : "hour", {
      timeZone: second ?? "UTC",
    });
  };
  const byDay = new Map<string, WorkspaceCalendarEntry[]>();
  for (const entry of entries) {
    // Days away and out of office are the lane's away strips, not entries.
    if (entry.kind === "companyLeave") continue;
    if (isMarker(entry) || isOutOfOffice(entry)) continue;
    if (isFolded(entry, loops, folded)) continue;
    const key = dayKeyOf(entry.scheduledAt, timeZone);
    byDay.set(key, [...(byDay.get(key) ?? []), entry]);
  }
  const timedAll = [...byDay.values()]
    .flat()
    .filter((entry) => !isAllDay(entry));
  // A normal 24-hour scroller: nothing is cut off, everything is a scroll away.
  const from = 0;
  const to = 24;
  const gridHeight = (to - from) * HOUR_PX;
  const focusHour =
    days.includes(todayKey) && now ? hourOf(now, timeZone) : MORNING;
  /** The strip of entries off screen above and below, from the scroller's state. */
  function measureEdges(node: HTMLElement) {
    // The sticky header and all-day lane cover the top of the scroller.
    const box = node.getBoundingClientRect();
    const head = Math.max(
      ...[...node.querySelectorAll("[data-head]")].map(
        (cell) => cell.getBoundingClientRect().bottom - box.top,
      ),
      HEAD_PX,
    );
    const top = node.scrollTop;
    const bottom = top + node.clientHeight;
    let above = false;
    let below = false;
    for (const entry of timedAll) {
      const y = hourOf(entry.scheduledAt, timeZone) * HOUR_PX + head;
      if (y + HOUR_PX / 2 < top + head) above = true;
      else if (y > bottom) below = true;
    }
    setEdge((current) =>
      current.above === above &&
      current.below === below &&
      current.head === head
        ? current
        : { above, below, head },
    );
  }
  /** Opens a range with the focus hour a third of the way down; later renders keep the reader's place. */
  function openAtFocus(node: HTMLDivElement | null) {
    scroller.current = node;
    if (!node) return;
    const key = `${days.length}:${days[0]}`;
    if (node.dataset.focused !== key) {
      node.dataset.focused = key;
      node.scrollTop = Math.max(
        0,
        focusHour * HOUR_PX + HEAD_PX - node.clientHeight / 3,
      );
    }
    measureEdges(node);
  }
  const hasLane = days.some(
    (day) =>
      awayOn(entries, day, timeZone).length > 0 ||
      (byDay.get(day) ?? []).some(isAllDay) ||
      foldCounts(entries, loops, folded, day, timeZone).length > 0,
  );
  const select = (entry: WorkspaceCalendarEntry, from?: Element | null) => {
    if (!dragged.current) onSelect(entry, from);
  };
  const weekday = (day: string) =>
    format.dateTime(new Date(`${day}T12:00:00Z`), {
      weekday: days.length === 1 ? "long" : "short",
      timeZone: "UTC",
    });

  function columnY(event: { clientY: number; currentTarget: Element }) {
    const rect = event.currentTarget.getBoundingClientRect();
    return snap(event.clientY - rect.top, gridHeight);
  }
  useEventListener("document", "pointermove", (event) => {
    if (!drag) return;
    const column = document.querySelector<HTMLElement>(
      `[data-day="${drag.day}"][data-grid]`,
    );
    if (!column) return;
    const y = snap(
      event.clientY - column.getBoundingClientRect().top,
      gridHeight,
    );
    const moved = drag.moved || Math.abs(y - drag.y0) > SNAP_PX / 2;
    const y1 = Math.max(drag.y0 + SNAP_PX, y);
    if (moved !== drag.moved) {
      liveDrag.current = y1;
      setDrag({ ...drag, moved, y1 });
      return;
    }
    // Only a new quarter hour changes anything, and only in the DOM.
    if (y1 === (liveDrag.current ?? drag.y1)) return;
    liveDrag.current = y1;
    if (ghostRef.current) {
      ghostRef.current.style.height = `${y1 - drag.y0}px`;
      if (ghostLabel.current)
        ghostLabel.current.textContent = `${clockText(from + drag.y0 / HOUR_PX)} – ${clockText(from + y1 / HOUR_PX)}`;
    }
  });
  useEventListener("document", "pointermove", (event) => {
    if (!moving) return;
    const node = scroller.current;
    // Near the top or bottom edge a drag scrolls the grid under it.
    if (node && node.clientHeight > 0) {
      const edge = node.getBoundingClientRect();
      if (event.clientY > edge.bottom - EDGE_SCROLL_PX) node.scrollTop += 14;
      else if (event.clientY < edge.top + HEAD_PX + EDGE_SCROLL_PX / 2)
        node.scrollTop -= 14;
    }
    const travelled =
      event.clientY - moving.y0 + ((node?.scrollTop ?? 0) - moving.scroll0);
    const column = (
      document.elementsFromPoint?.(event.clientX, event.clientY) ?? []
    ).find(
      (el): el is HTMLElement =>
        el instanceof HTMLElement && el.dataset.grid !== undefined,
    );
    const box = boxAfterDrag(
      moving.mode,
      moving.top0,
      moving.height0,
      snapDelta(travelled),
      gridHeight,
    );
    const day =
      moving.mode === "move" ? (column?.dataset.day ?? moving.day) : moving.day;
    const moved =
      moving.moved ||
      dragStarted(event.clientX - moving.x0, event.clientY - moving.y0);
    const live = liveMove.current;
    const same =
      live !== null && live.top === box.top && live.height === box.height;
    liveMove.current = box;
    // State changes only when the drag starts or crosses to another day.
    if (day !== moving.day || moved !== moving.moved) {
      setMoving({ ...moving, day, moved });
      return;
    }
    if (same) return;
    if (previewRef.current) {
      previewRef.current.style.top = `${box.top}px`;
      previewRef.current.style.height = `${box.height}px`;
      if (previewLabel.current)
        previewLabel.current.textContent = `${clockText(from + box.top / HOUR_PX)} – ${clockText(from + (box.top + box.height + 2) / HOUR_PX)}`;
    }
  });
  useEventListener("document", "pointerup", () => {
    if (!moving) return;
    const done = { ...moving, ...(liveMove.current ?? {}) };
    liveMove.current = null;
    setMoving(null);
    if (!done.moved) return;
    dragged.current = true;
    setTimeout(() => {
      dragged.current = false;
    }, 0);
    onMoveMeeting(
      done.entry,
      done.day,
      from + done.top / HOUR_PX,
      // A block is drawn 2px short of its hour so neighbours do not touch.
      from + (done.top + done.height + 2) / HOUR_PX,
      done.alt && done.mode === "move",
    );
  });
  useEventListener("document", "keydown", (event) => {
    if (drag && event.key === "Escape") {
      liveDrag.current = null;
      setDrag(null);
    }
    if (moving && event.key === "Escape") {
      event.stopPropagation();
      dragged.current = true;
      setTimeout(() => {
        dragged.current = false;
      }, 0);
      liveMove.current = null;
      setMoving(null);
    }
  });
  useEventListener("document", "pointerup", () => {
    if (!drag) return;
    const end = drag.moved ? (liveDrag.current ?? drag.y1) : drag.y0 + HOUR_PX;
    liveDrag.current = null;
    setDrag(null);
    const column = document.querySelector<HTMLElement>(
      `[data-day="${drag.day}"][data-grid]`,
    );
    const box = column?.getBoundingClientRect();
    onCreateRange(
      drag.day,
      from + drag.y0 / HOUR_PX,
      Math.min(24, from + end / HOUR_PX),
      box
        ? new DOMRect(box.left, box.top + drag.y0, box.width, end - drag.y0)
        : undefined,
    );
  });

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        className="app-scrollbar relative flex-1 overflow-auto outline-none"
        data-testid="calendar-week"
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Home") {
            event.preventDefault();
            event.currentTarget.scrollTo({ top: 0 });
          } else if (event.key === "End") {
            event.preventDefault();
            event.currentTarget.scrollTo({ top: gridHeight });
          }
        }}
        onScroll={(event) => measureEdges(event.currentTarget)}
        ref={openAtFocus}
        tabIndex={0}
      >
        <div
          className="grid min-w-0 pb-2"
          style={{ gridTemplateColumns: columns }}
        >
          {second ? (
            <div
              className="bg-background text-muted-foreground sticky top-0 z-10 flex flex-col items-end justify-end pe-2 pb-1 text-2xs leading-tight tabular-nums"
              data-testid="calendar-second-zone-head"
              title={zoneName(second, refDay, "long") || undefined}
            >
              <span>{hydrated ? shiftLabel(refShift) : null}</span>
              <span className="max-w-full truncate">
                {zoneName(second, refDay)}
              </span>
            </div>
          ) : null}
          <div
            className={cn(
              "bg-background sticky top-0 z-10",
              second &&
                "text-foreground flex items-end justify-end pe-2 pb-1 text-2xs leading-tight",
            )}
          >
            {second ? (
              <span className="max-w-full truncate">
                {zoneName(timeZone, refDay)}
              </span>
            ) : null}
          </div>
          {days.map((day) => {
            const today = day === todayKey;
            const location = workingLocationOn(entries, day, timeZone);
            const note =
              second && hydrated ? shiftNote(shiftsOf(day), refShifts) : null;
            const noteFrom =
              note?.from != null
                ? format.dateTime(instantAt(day, note.from, timeZone), "hour", {
                    timeZone,
                  })
                : null;
            return (
              <div
                className="@container bg-background border-border sticky top-0 z-10 h-16 border-s px-2 pt-2"
                data-head=""
                key={day}
              >
                <div
                  className={cn(
                    "flex items-baseline justify-between gap-1 text-xs font-medium",
                    today ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  {/* A narrow column with a note keeps the note and the date number. */}
                  <span
                    className={cn(
                      "min-w-0 truncate",
                      note && "@max-[8rem]:sr-only",
                    )}
                  >
                    {weekday(day)}
                  </span>
                  {second && note ? (
                    <span
                      className="text-muted-foreground shrink-0 text-2xs font-normal whitespace-nowrap tabular-nums"
                      data-testid="calendar-zone-shift"
                    >
                      <span aria-hidden>
                        {noteFrom ? `${noteFrom} ` : ""}
                        {shiftLabel(note.shift)}
                      </span>
                      <span className="sr-only">
                        {t(noteFrom ? "week.zoneShiftFrom" : "week.zoneShift", {
                          zone: zoneName(second, day),
                          shift: shiftLabel(note.shift),
                          time: noteFrom ?? "",
                        })}
                      </span>
                    </span>
                  ) : null}
                </div>
                <div className="mt-0.5 flex items-center gap-2">
                  <button
                    className={cn(
                      "hover:bg-quinary inline-grid h-7 min-w-7 place-items-center rounded-full text-lg leading-7 tabular-nums",
                      today
                        ? "bg-primary text-primary-foreground px-1 font-medium"
                        : "font-medium",
                    )}
                    disabled={!onOpenDay || days.length === 1}
                    onClick={() => onOpenDay?.(day)}
                    type="button"
                  >
                    {Number(day.slice(8, 10))}
                  </button>
                  {location ? (
                    <span
                      className="text-muted-foreground inline-flex min-w-0 items-center gap-1 truncate text-xs"
                      data-testid="calendar-working-location"
                      title={t("header.workingLocation")}
                    >
                      {location === "home" ? (
                        <House aria-hidden className="size-3 shrink-0" />
                      ) : (
                        <Building2 aria-hidden className="size-3 shrink-0" />
                      )}
                      {location === "home"
                        ? t("header.home")
                        : location === "office"
                          ? t("header.office")
                          : location}
                    </span>
                  ) : null}
                </div>
              </div>
            );
          })}
          {hasLane && second ? (
            <div className="bg-background border-border sticky top-16 z-10 border-b" />
          ) : null}
          {hasLane ? (
            <div className="bg-background border-border text-muted-foreground sticky top-16 z-10 border-b pe-2 pt-1 text-end text-xs">
              {t("week.allDay")}
            </div>
          ) : null}
          {(hasLane ? days : []).map((day) => {
            const pills = foldCounts(entries, loops, folded, day, timeZone);
            return (
              <div
                className="bg-background border-border sticky top-16 z-10 flex min-h-6 flex-col gap-0.5 border-s border-b px-0.5 py-0.5"
                data-head=""
                key={day}
              >
                {awayOn(entries, day, timeZone).map((item) => (
                  <div
                    className="calendar-block calendar-block-busy flex h-5 min-w-0 items-center gap-1 rounded ps-2 pe-1 text-xs leading-none font-medium whitespace-nowrap"
                    data-testid="calendar-away"
                    key={item.entry.id}
                    onClick={() => onSelect(item.entry)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") onSelect(item.entry);
                    }}
                    role="button"
                    style={layerStyle("leave")}
                    tabIndex={0}
                  >
                    <span className="truncate">
                      {item.name.trim().split(/\s+/)[0]} ·{" "}
                      {item.kind === "outOfOffice"
                        ? t("header.outOfOffice")
                        : t(`leaveKind.${item.kind}`)}
                    </span>
                  </div>
                ))}
                {(byDay.get(day) ?? []).filter(isAllDay).map((entry) => (
                  <EntryBlock
                    entry={entry}
                    key={entry.id}
                    onSelect={onSelect}
                    selected={entry.id === selectedId}
                    timeZone={timeZone}
                    variant="strip"
                    viewerId={viewerId}
                  />
                ))}
                {pills.length > 0 ? (
                  <div className="flex flex-wrap gap-1 py-0.5">
                    {pills.map((pill) => (
                      <button
                        className="bg-muted text-muted-foreground hover:text-foreground inline-flex h-5 items-center rounded-full px-2 text-xs whitespace-nowrap"
                        data-testid="calendar-fold-pill"
                        key={pill.type}
                        onClick={(event) =>
                          onOpenFold(day, pill.type, event.currentTarget)
                        }
                        type="button"
                      >
                        {t(
                          pill.type === "social" ? "fold.posts" : "fold.runs",
                          {
                            count: pill.count,
                          },
                        )}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
          {second ? (
            <div
              className="text-muted-foreground relative text-2xs tabular-nums"
              data-testid="calendar-second-zone-hours"
              style={{ height: gridHeight }}
            >
              {Array.from(
                { length: to - from - 1 },
                (_, index) => from + index + 1,
              ).map((hour) => (
                <div
                  className="absolute end-2 -translate-y-1/2 whitespace-nowrap"
                  data-hour={hour}
                  key={hour}
                  style={{ top: (hour - from) * HOUR_PX }}
                >
                  {secondHour(hour)}
                </div>
              ))}
            </div>
          ) : null}
          <div
            className="text-muted-foreground relative text-xs tabular-nums"
            style={{ height: gridHeight }}
          >
            {Array.from({ length: to - from }, (_, index) => from + index).map(
              (hour) => (
                <div
                  className="absolute end-2 -translate-y-1/2 whitespace-nowrap"
                  key={hour}
                  style={{ top: (hour - from) * HOUR_PX }}
                >
                  {hour === from
                    ? ""
                    : format.dateTime(
                        new Date(Date.UTC(2000, 0, 1, hour)),
                        "hour",
                        {
                          timeZone: "UTC",
                        },
                      )}
                </div>
              ),
            )}
          </div>
          {days.map((day) => {
            const timed = (byDay.get(day) ?? []).filter((entry) => {
              const start = hourOf(entry.scheduledAt, timeZone);
              return !isAllDay(entry) && start >= from && start < to;
            });
            // Plans lane among plans. A run is a thin row that lanes only
            // with a run at the same minute: a chain of runs a quarter hour
            // apart must not fan the column into slivers.
            const timedOf = (items: WorkspaceCalendarEntry[], thin: boolean) =>
              items.map((entry) => ({
                entry,
                start: entry.scheduledAt.getTime(),
                end: thin
                  ? entry.scheduledAt.getTime() + 1
                  : entryEnd(entry).getTime(),
              }));
            const placed = [
              ...lanes(
                timedOf(
                  timed.filter((entry) => !isRun(entry)),
                  false,
                ),
              ),
              ...lanes(timedOf(timed.filter(isRun), true)),
            ];
            const ghost = drag?.day === day ? drag : null;
            return (
              <div
                className={cn(
                  "calendar-hours border-border relative cursor-crosshair border-s",
                )}
                data-day={day}
                data-grid=""
                key={day}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  const y0 = columnY(event);
                  setDrag({ day, y0, y1: y0 + SNAP_PX, moved: false });
                }}
                style={{ height: gridHeight }}
              >
                {now && nowDay === day ? (
                  <div
                    aria-hidden
                    className="bg-primary pointer-events-none absolute inset-x-0 z-[2] h-0.5 before:absolute before:-start-1 before:-top-0.75 before:size-2 before:rounded-full before:bg-primary"
                    data-testid="calendar-now"
                    style={{ top: (hourOf(now, timeZone) - from) * HOUR_PX }}
                  />
                ) : null}
                {placed.map(({ entry, lane, lanes: count }) => {
                  const top =
                    (hourOf(entry.scheduledAt, timeZone) - from) * HOUR_PX;
                  const height = Math.min(
                    gridHeight - top,
                    Math.max(
                      18,
                      ((entryEnd(entry).getTime() -
                        entry.scheduledAt.getTime()) /
                        3_600_000) *
                        HOUR_PX -
                        2,
                    ),
                  );
                  const own =
                    entry.kind === "meeting" &&
                    !entry.busy &&
                    (entry.own || entry.person?.id === viewerId)
                      ? entry
                      : null;
                  return (
                    <EntryBlock
                      entry={entry}
                      height={height}
                      key={entry.id}
                      onDragStart={
                        own
                          ? (event, mode) =>
                              setMoving({
                                entry: own,
                                mode,
                                alt: event.altKey,
                                scroll0: scroller.current?.scrollTop ?? 0,
                                day,
                                x0: event.clientX,
                                y0: event.clientY,
                                top0: top,
                                height0: height,
                                top,
                                height,
                                moved: false,
                              })
                          : undefined
                      }
                      className={
                        moving?.moved && entry.id === moving.entry.id
                          ? "pointer-events-none opacity-40"
                          : undefined
                      }
                      onNudge={
                        own
                          ? (dayDelta, minutes) => {
                              const target = days[days.indexOf(day) + dayDelta];
                              if (!target) return;
                              const start = hourOf(entry.scheduledAt, timeZone);
                              const moved = nudge(
                                start,
                                start + (height + 2) / HOUR_PX,
                                minutes,
                              );
                              onMoveMeeting(
                                own,
                                target,
                                moved.startHour,
                                moved.endHour,
                              );
                            }
                          : undefined
                      }
                      onSelect={select}
                      selected={entry.id === selectedId}
                      style={{
                        top,
                        height,
                        insetInlineStart: `calc(${(lane / count) * 100}% + 2px)`,
                        width: `calc(${100 / count}% - ${count > 1 ? 4 : 6}px)`,
                      }}
                      timeZone={timeZone}
                      variant="timed"
                      viewerId={viewerId}
                    />
                  );
                })}
                {moving?.moved && moving.day === day ? (
                  <div
                    className="pointer-events-none absolute inset-x-0 z-[5]"
                    ref={previewRef}
                    style={{
                      top: (liveMove.current ?? moving).top,
                      height: (liveMove.current ?? moving).height,
                    }}
                  >
                    <span
                      className="bg-foreground text-background absolute -top-6 start-1 z-10 rounded px-1.5 py-0.5 text-xs tabular-nums"
                      ref={previewLabel}
                    >
                      {clockText(
                        from + (liveMove.current ?? moving).top / HOUR_PX,
                      )}{" "}
                      –{" "}
                      {clockText(
                        from +
                          ((liveMove.current ?? moving).top +
                            (liveMove.current ?? moving).height +
                            2) /
                            HOUR_PX,
                      )}
                    </span>
                    <EntryBlock
                      className="opacity-90"
                      entry={moving.entry}
                      height={(liveMove.current ?? moving).height}
                      onSelect={select}
                      selected
                      style={{
                        top: 0,
                        height: "100%",
                        insetInlineStart: "2px",
                        width: "calc(100% - 6px)",
                        pointerEvents: "none",
                      }}
                      timeZone={timeZone}
                      variant="timed"
                      viewerId={viewerId}
                    />
                  </div>
                ) : null}
                {draft && draft.day === day ? (
                  <div
                    aria-hidden
                    className="calendar-ghost calendar-grow text-foreground pointer-events-none absolute inset-x-0.5 z-[4] rounded-md px-2 py-1 text-xs leading-4"
                    data-testid="calendar-draft"
                    style={{
                      top: (draft.start - from) * HOUR_PX,
                      height: Math.max(
                        18,
                        (draft.end - draft.start) * HOUR_PX - 2,
                      ),
                    }}
                  >
                    <span className="font-medium">{t("form.newEvent")}</span>
                  </div>
                ) : null}
                {ghost?.moved ? (
                  <div
                    aria-hidden
                    className="calendar-ghost text-foreground pointer-events-none absolute inset-x-0.5 z-[4] rounded px-2 py-0.5 text-xs leading-4"
                    data-testid="calendar-ghost"
                    ref={ghostRef}
                    style={{
                      top: ghost.y0,
                      height: (liveDrag.current ?? ghost.y1) - ghost.y0,
                    }}
                  >
                    <span className="font-medium">{t("form.newEvent")}</span>
                    <span
                      className="ms-1 opacity-75 tabular-nums"
                      ref={ghostLabel}
                    >
                      {clockText(from + ghost.y0 / HOUR_PX)} –{" "}
                      {clockText(
                        from + (liveDrag.current ?? ghost.y1) / HOUR_PX,
                      )}
                    </span>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
      {edge.above ? (
        <div
          aria-hidden
          className="from-background pointer-events-none absolute inset-x-0 z-20 flex h-6 justify-center bg-gradient-to-b to-transparent pt-1"
          data-testid="calendar-edge-above"
          style={{ top: edge.head }}
        >
          <i className="bg-muted-foreground size-1 rounded-full opacity-60" />
        </div>
      ) : null}
      {edge.below ? (
        <div
          aria-hidden
          className="from-background pointer-events-none absolute inset-x-0 bottom-0 z-20 flex h-6 items-end justify-center bg-gradient-to-t to-transparent pb-1"
          data-testid="calendar-edge-below"
        >
          <i className="bg-muted-foreground size-1 rounded-full opacity-60" />
        </div>
      ) : null}
    </div>
  );
}
