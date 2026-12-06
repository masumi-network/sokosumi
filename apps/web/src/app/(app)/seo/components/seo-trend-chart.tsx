"use client";

import type { ProjectSeoMetric } from "@sokosumi/core-client";
import {
  BadgeCheck,
  CircleCheck,
  type LucideIcon,
  PenLine,
  ScanSearch,
} from "lucide-react";
import { useFormatter } from "next-intl";
import { type KeyboardEvent, type PointerEvent, useId, useState } from "react";
import { useLayoutResizeObserver } from "@/hooks/effects/use-resize-observer";
import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import {
  SeoTrendLegend,
  SeoTrendSrTable,
  SeoTrendUpdatePill,
} from "./seo-trend-legend";
import {
  SEO_MARKER_KINDS,
  type SeoChartMarker,
  type SeoMarkerKind,
  type SeoTrendPoint,
  seoChartEvents,
  seoMarkerLayout,
  seoPendingMarkerGroups,
  seoTrendModel,
} from "./seo-trend-model";

interface SeoTrendChartProps {
  report?: boolean;
  points: SeoTrendPoint[];
  unit: ProjectSeoMetric["unit"];
  /** What the chart shows: "Search clicks". */
  label: string;
  formatValue: (value: number) => string;
  /** Text for a day without a measurement. */
  unavailable: string;
  /** Text for a read that did not find the page in its `top` results (a point with `outside`). */
  outsideLabel?: (top: number | null) => string;
  /** First and last day of the x axis, when another chart beside this one shares it. */
  domain?: { from: string; to: string };
  /** Events on the site, drawn as a dashed line and an icon on their day. */
  markers?: SeoChartMarker[];
  /** The points are single reads: a line joins neighbouring reads (seoTrendModel `joinReads`). */
  joinReads?: boolean;
  /** Replaces the note under a position axis, which speaks of days without impressions. */
  positionNote?: string;
  /** The metric's source and key, which choose the Google updates shaded behind it. */
  series: Pick<ProjectSeoMetric, "source" | "key">;
  /** A shorter plot on a phone, where the chart shares the first screen with what follows it. */
  compact?: boolean;
  /** Shorter plot on every width when combined beside summary metrics. */
  dense?: boolean;
  /** Draws count series as an area-and-line curve with non-zero day nodes. */
  variant?: "default" | "area";
  /** Collapses post-data events (such as recent audits awaiting Google Search Console lag) into grouped legend chips. */
  groupPendingMarkers?: boolean;
  /** Suppresses the updates-as-of legend item (including sr-only copy) when the parent header already announces it. */
  hideUpdatesAsOf?: boolean;
  /** Lets readers hover, focus, or pin a Google update legend item to highlight its rollout band on the plot. */
  interactiveUpdates?: boolean;
}

/** Share of a day band a bar fills; the rest is the gap between bars. */
const BAR_FILL = 0.7;

/** Maximum non-zero points for which area charts draw individual spike nodes. */
const MAX_AREA_SPIKE_DOTS = 12;

/** Width of a marker icon, `size-3.5`, in rem so it follows the reader's font size. */
const MARKER_ICON_REM = 0.875;

/** Least distance between the starts of two marker icons: the icon and a small gap. */
const MARKER_STEP_REM = 1;

/** The root font size the rem sizes resolve to before the marker row is measured. */
const DEFAULT_REM_PX = 16;

/** Width of one digit of a count marker, `text-xs` tabular figures with room to spare, in rem. */
const MARKER_DIGIT_REM = 0.5;

/** Inner left and right padding of a count marker together, `px-0.5`, in rem. */
const MARKER_COUNT_PADDING_REM = 0.25;

const MARKER_ICONS: Record<SeoMarkerKind, LucideIcon> = {
  audit: ScanSearch,
  change: PenLine,
  task: CircleCheck,
  verified: BadgeCheck,
};

/**
 * One daily metric on one axis: bars for counts, a line for rates and positions,
 * a hairline grid, and a readout that snaps to the nearest day from the pointer
 * or the arrow keys. Callers that need every value readable without the pointer
 * add a table, as the traffic tiles do.
 */
export function SeoTrendChart({
  points,
  unit,
  label,
  formatValue,
  unavailable,
  outsideLabel,
  domain,
  markers,
  joinReads,
  positionNote,
  series,
  compact = false,
  dense = false,
  report = false,
  variant = "default",
  groupPendingMarkers = false,
  hideUpdatesAsOf = false,
  interactiveUpdates = false,
}: SeoTrendChartProps) {
  const t = useSeoResultTranslations("App.Seo.overview", report);
  const local = useFormatter();
  const english = useSeoResultFormatter();
  const format = report ? english : local;
  const hintId = useId();
  const [active, setActive] = useState<number | null>(null);
  const [markerRow, setMarkerRow] = useState<HTMLDivElement | null>(null);
  const [markerRoom, setMarkerRoom] = useState({
    width: 0,
    rem: DEFAULT_REM_PX,
  });
  useLayoutResizeObserver(
    markerRow,
    () => {
      if (!markerRow) return;
      // clientWidth rounds a fractional plot up, and a marker placed on that width passed the plot edge.
      const width = markerRow.getBoundingClientRect().width;
      const rem =
        Number.parseFloat(
          getComputedStyle(document.documentElement).fontSize,
        ) || DEFAULT_REM_PX;
      setMarkerRoom((prev) =>
        prev.width === width && prev.rem === rem ? prev : { width, rem },
      );
    },
    { immediate: true },
  );
  const [announced, setAnnounced] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  const [hoveredUpdate, setHoveredUpdate] = useState<string | null>(null);
  const [pinnedUpdate, setPinnedUpdate] = useState<string | null>(null);
  const model = seoTrendModel(
    points,
    unit,
    markers,
    joinReads,
    seoChartEvents(series),
    domain,
  );
  // Ignore stale hovered/pinned names once a narrower date window drops that update.
  const visibleUpdateNames = model.updates.map((update) => update.name);
  const activePinnedUpdate =
    pinnedUpdate && visibleUpdateNames.includes(pinnedUpdate)
      ? pinnedUpdate
      : null;
  const activeHoveredUpdate =
    hoveredUpdate && visibleUpdateNames.includes(hoveredUpdate)
      ? hoveredUpdate
      : null;
  const activeUpdate = interactiveUpdates
    ? (activeHoveredUpdate ?? activePinnedUpdate)
    : null;
  const last = points.length - 1;
  const day = (date: string) =>
    format.dateTime(new Date(`${date}T12:00:00Z`), {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
  const value = (point: {
    value: number | null;
    outside?: SeoTrendPoint["outside"] | null;
  }) =>
    point.value !== null
      ? formatValue(point.value)
      : point.outside && outsideLabel
        ? outsideLabel(point.outside.top)
        : unavailable;
  const fullDay = (date: string) =>
    format.dateTime(new Date(`${date}T12:00:00Z`), {
      dateStyle: "medium",
      timeZone: "UTC",
    });
  // A range that crosses years needs both years; same-year dates stay compact.
  const updateDay = (date: string, other: string) =>
    date.slice(0, 4) === other.slice(0, 4) ? day(date) : fullDay(date);
  const kindName = (kind: SeoMarkerKind) => t("markerKind", { kind });
  const eventsOn = (date: string) =>
    (model.changes.find((change) => change.date === date)?.events ?? []).map(
      (event) =>
        event.label
          ? t("markerEvent", { kind: kindName(event.kind), label: event.label })
          : kindName(event.kind),
    );
  // A day carries the events on the site and the Google updates that run on it.
  const changeOn = (date: string) => {
    const labels = [...eventsOn(date), ...model.updatesOn(date)];
    return labels.length ? labels : undefined;
  };
  const readout = (index: number | null) => {
    const point = index === null ? undefined : model.points[index];
    if (!point) return null;
    const changed = changeOn(point.date);
    return `${day(point.date)} · ${value(point)}${changed ? ` · ${format.list(changed)}` : ""}`;
  };
  const path = (indices: number[]) =>
    indices
      .map((index) => {
        const point = model.points[index];
        return `${point.x.toFixed(2)},${(point.y ?? 0).toFixed(2)}`;
      })
      .join(" ");
  const areaPolygon = (indices: number[]) => {
    const start = model.points[indices[0]];
    const end = model.points[indices[indices.length - 1]];
    return `${start.x.toFixed(2)},100 ${path(indices)} ${end.x.toFixed(2)},100`;
  };
  const drawBars = model.bars && variant !== "area";
  const nonZeroMeasured = model.points.filter(
    (point) => !point.outside && (point.value ?? 0) > 0,
  ).length;
  // Mark non-zero spikes on sparse count series; dense daily curves stay clean until hovered.
  const markAreaSpikes =
    variant === "area" &&
    !model.inverted &&
    nonZeroMeasured > 0 &&
    nonZeroMeasured <= MAX_AREA_SPIKE_DOTS;
  function show(index: number | null) {
    setActive(index);
    setAnnounced(index);
  }
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    show(Math.min(Math.max((active ?? last) + step, 0), last));
  }
  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    if (!box.width) return;
    const at = ((event.clientX - box.left) / box.width) * 100;
    let nearest = 0;
    model.points.forEach((point, index) => {
      if (Math.abs(point.x - at) < Math.abs(model.points[nearest].x - at))
        nearest = index;
    });
    setActive(nearest);
  }
  const focus = active === null ? null : model.points[active];
  const labelled = [...new Set([0, Math.floor(last / 2), last])];
  const barWidth = model.band * BAR_FILL;
  const plotHeight = dense ? "h-28 sm:h-32" : compact ? "h-32 sm:h-48" : "h-48";
  const tickLabels = model.ticks.map((tick) => formatValue(tick.value));
  const plottedChanges = model.changes.filter(
    (change): change is typeof change & { x: number } => change.x !== null,
  );
  const markerXs = plottedChanges.map((change) => change.x);
  const markerIcon = MARKER_ICON_REM * markerRoom.rem;
  const markerSlots = seoMarkerLayout(
    markerXs,
    markerRoom.width,
    markerIcon,
    MARKER_STEP_REM * markerRoom.rem,
    (days) =>
      Math.max(
        markerIcon,
        (String(days).length * MARKER_DIGIT_REM + MARKER_COUNT_PADDING_REM) *
          markerRoom.rem,
      ),
  );
  const markerCount = markerSlots.find((slot) => slot.to > slot.from);
  // The key names only the icons drawn; a weaker event of a marked day is in the readout, and so are the days of a
  // count.
  const markedKinds = SEO_MARKER_KINDS.filter((kind) =>
    markerSlots.some(
      (slot) =>
        slot.to === slot.from && plottedChanges[slot.from].kind === kind,
    ),
  );
  const pendingChanges = model.changes.filter((change) => change.x === null);
  const groupedPending = groupPendingMarkers
    ? seoPendingMarkerGroups(pendingChanges, (date) =>
        format.list(eventsOn(date)),
      ).map((group) => ({
        ...group,
        days: format.list(
          group.runs.map(([from, to]) =>
            from === to
              ? day(from)
              : format.dateTimeRange(
                  new Date(`${from}T12:00:00Z`),
                  new Date(`${to}T12:00:00Z`),
                  { month: "short", day: "numeric", timeZone: "UTC" },
                ),
          ),
        ),
      }))
    : [];
  const showUpdatesAsOf = Boolean(model.updatesAsOf && !hideUpdatesAsOf);
  return (
    <figure
      lang={report ? "en" : undefined}
      className={dense ? "min-w-0 space-y-2" : "min-w-0 space-y-3"}
    >
      <div
        role="group"
        aria-label={label}
        aria-describedby={hintId}
        tabIndex={0}
        className="focus-visible:ring-ring rounded-md focus-visible:ring-2 focus-visible:ring-offset-4 focus-visible:outline-none"
        onFocus={() => {
          setFocused(true);
          show(active ?? last);
        }}
        onBlur={() => {
          setFocused(false);
          show(null);
        }}
        onKeyDown={handleKeyDown}
        onPointerLeave={(event) => {
          // Keep the day under a lifted finger and the day the keyboard is on.
          if (event.pointerType === "mouse" && !focused) setActive(null);
        }}
      >
        <span className="sr-only" id={hintId}>
          {t("chartHint")}
        </span>
        <p className="sr-only" role="status">
          {readout(announced)}
        </p>
        {/* The readout names the day it belongs to, and only while one is chosen. */}
        <p
          aria-hidden
          data-testid="seo-trend-readout"
          className="text-muted-foreground min-h-5 pb-2 text-xs"
        >
          {focus ? (
            <>
              {day(focus.date)}:{" "}
              <span className="text-foreground font-semibold tabular-nums">
                {value(focus)}
              </span>
              {changeOn(focus.date)
                ? ` · ${format.list(changeOn(focus.date) ?? [])}`
                : null}
            </>
          ) : null}
        </p>
        <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2">
          <div
            aria-hidden
            className={cn(
              "text-muted-foreground relative min-w-8 text-right text-xs tabular-nums",
              plotHeight,
            )}
          >
            {/* The labels are absolute and add no width: every label, hidden, sizes the column, so a long
                count stays inside the card on a phone. The browser measures them, not a character count. */}
            {model.ticks.map((tick, index) => (
              <span
                key={tick.value}
                className="invisible block h-0 overflow-hidden"
              >
                {tickLabels[index]}
              </span>
            ))}
            {model.ticks.map((tick, index) => (
              <span
                key={tick.value}
                className="absolute right-0 -translate-y-1/2"
                style={{ top: `${tick.y}%` }}
              >
                {tickLabels[index]}
              </span>
            ))}
          </div>
          <div
            className={cn("relative touch-pan-y", plotHeight)}
            onPointerMove={handlePointerMove}
            onPointerDown={handlePointerMove}
          >
            <svg
              aria-hidden
              // Drawn from the first day to the last when the chart mounts.
              className="chart-wipe absolute inset-0 size-full overflow-visible"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
            >
              {/* Google updates lie behind the area fill, the grid, and the data. */}
              {model.updates.map((update) => {
                const highlighted = activeUpdate === update.name;
                const dimmed = Boolean(activeUpdate && !highlighted);
                return (
                  <g key={`update:${update.name}`}>
                    <rect
                      data-testid="seo-trend-update"
                      data-highlighted={highlighted ? "true" : undefined}
                      // In dark mode Neutral 900 met the card's Neutral 950: one step lighter, so the band shows.
                      className={
                        highlighted
                          ? "fill-quaternary dark:fill-tertiary"
                          : dimmed
                            ? "fill-senary dark:fill-quinary"
                            : "fill-quinary dark:fill-quaternary"
                      }
                      x={update.x}
                      width={update.width}
                      y={0}
                      height={100}
                    />
                    {highlighted ? (
                      <>
                        <line
                          className="stroke-control-border"
                          vectorEffect="non-scaling-stroke"
                          x1={update.x}
                          x2={update.x}
                          y1={0}
                          y2={100}
                        />
                        <line
                          className="stroke-control-border"
                          vectorEffect="non-scaling-stroke"
                          x1={update.x + update.width}
                          x2={update.x + update.width}
                          y1={0}
                          y2={100}
                        />
                      </>
                    ) : null}
                  </g>
                );
              })}
              {variant === "area" && !model.inverted
                ? model.lines.map((run) => (
                    <polygon
                      key={`area:${run[0]}`}
                      className="fill-chart-5"
                      fillOpacity={0.12}
                      points={areaPolygon(run)}
                    />
                  ))
                : null}
              {/* The dashed line of the band stands for the grid line under it. */}
              {model.ticks
                .filter((tick) => tick.y !== model.outsideFrom)
                .map((tick) => (
                  <line
                    key={tick.value}
                    className="stroke-border"
                    vectorEffect="non-scaling-stroke"
                    x1={0}
                    x2={100}
                    y1={tick.y}
                    y2={tick.y}
                  />
                ))}
              {drawBars
                ? model.points.map((point, index) =>
                    point.y === null ? null : point.value === 0 ? (
                      // A measured zero sits on the baseline; a missing day draws nothing.
                      <line
                        key={point.date}
                        data-testid="seo-trend-bar"
                        className="stroke-chart-5"
                        vectorEffect="non-scaling-stroke"
                        strokeWidth={2}
                        x1={point.x - barWidth / 2}
                        x2={point.x + barWidth / 2}
                        y1={100}
                        y2={100}
                      />
                    ) : (
                      <rect
                        key={point.date}
                        data-testid="seo-trend-bar"
                        // Neutral marks keep the data quiet next to the agent's actions; the hovered day lifts to full contrast.
                        className={
                          active === index ? "fill-foreground" : "fill-chart-5"
                        }
                        x={point.x - barWidth / 2}
                        width={barWidth}
                        y={point.y}
                        height={100 - point.y}
                      />
                    ),
                  )
                : null}
              {!drawBars && variant === "area"
                ? model.gapBridges.map(([fromIdx, toIdx]) => {
                    const start = model.points[fromIdx];
                    const end = model.points[toIdx];
                    return (
                      <line
                        key={`gap:${start.date}:${end.date}`}
                        className="stroke-border"
                        strokeDasharray="2 3"
                        strokeWidth={1.5}
                        vectorEffect="non-scaling-stroke"
                        x1={start.x}
                        y1={start.y ?? 0}
                        x2={end.x}
                        y2={end.y ?? 0}
                      />
                    );
                  })
                : null}
              {(drawBars ? [] : model.lines).map((run) => (
                <polyline
                  key={`line:${run[0]}`}
                  className={
                    variant === "area" ? "stroke-foreground" : "stroke-chart-5"
                  }
                  fill="none"
                  points={path(run)}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              {model.changes.map((change) =>
                change.x === null ? null : (
                  <line
                    key={`change:${change.date}`}
                    data-testid="seo-trend-change"
                    className="stroke-border"
                    vectorEffect="non-scaling-stroke"
                    strokeDasharray="2 3"
                    x1={change.x}
                    x2={change.x}
                    y1={0}
                    y2={100}
                  />
                ),
              )}
              {model.outsideFrom === null ? null : (
                // Under this line a mark is a read that did not find the page: it has no position.
                <line
                  data-testid="seo-trend-outside-line"
                  className="stroke-border"
                  vectorEffect="non-scaling-stroke"
                  strokeDasharray="2 3"
                  x1={0}
                  x2={100}
                  y1={model.outsideFrom}
                  y2={model.outsideFrom}
                />
              )}
              {focus && !drawBars ? (
                <line
                  className="stroke-muted-foreground"
                  vectorEffect="non-scaling-stroke"
                  x1={focus.x}
                  x2={focus.x}
                  y1={0}
                  y2={100}
                />
              ) : null}
            </svg>
            <SeoTrendUpdatePill
              updates={model.updates}
              activeUpdate={activeUpdate}
            />
            {model.points.map((point, index) =>
              point.outside ? (
                // Hollow, also when chosen: a read, but not a position.
                <span
                  key={`outside:${point.date}`}
                  aria-hidden
                  data-testid="seo-trend-outside"
                  className={cn(
                    "bg-background pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2",
                    index === active
                      ? "border-foreground"
                      : "border-muted-foreground",
                  )}
                  style={{ left: `${point.x}%`, top: `${point.y}%` }}
                />
              ) : null,
            )}
            {model.points.map((point, index) =>
              !drawBars &&
              point.y !== null &&
              !point.outside &&
              (model.dots.includes(index) ||
                index === active ||
                (markAreaSpikes && (point.value ?? 0) > 0)) ? (
                <span
                  key={point.date}
                  aria-hidden
                  data-testid="seo-trend-dot"
                  className={cn(
                    "pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full",
                    index === active || model.dots.includes(index)
                      ? "bg-foreground ring-background size-2.5 ring-2"
                      : "bg-background border-foreground size-2 border-2",
                  )}
                  style={{ left: `${point.x}%`, top: `${point.y}%` }}
                />
              ) : null,
            )}
          </div>
          {plottedChanges.length ? (
            <>
              <span />
              {/* One icon per marked day with room, under its dashed line: the strongest event of that day. */}
              {/* Days too near to draw apart share one marker that counts them; the readout names each event. */}
              <div ref={setMarkerRow} aria-hidden className="relative h-4">
                {markerSlots.map(({ from, to, left, width }) => {
                  const change = plottedChanges[from];
                  // Centred on its day, held inside the plot at either edge. A near day's icon steps aside.
                  if (to > from)
                    return (
                      <span
                        key={change.date}
                        data-testid="seo-trend-marker"
                        className="bg-muted text-foreground absolute h-3.5 rounded-sm px-0.5 text-center text-xs leading-3.5 font-medium whitespace-nowrap tabular-nums"
                        style={{ left, minWidth: width }}
                      >
                        {to - from + 1}
                      </span>
                    );
                  const Icon = MARKER_ICONS[change.kind];
                  return (
                    <Icon
                      key={change.date}
                      data-testid="seo-trend-marker"
                      className={cn(
                        "absolute size-3.5",
                        change.kind === "verified"
                          ? "text-foreground"
                          : "text-muted-foreground",
                      )}
                      style={{ left }}
                    />
                  );
                })}
              </div>
            </>
          ) : null}
          <span />
          <div
            aria-hidden
            className="text-muted-foreground relative h-4 text-xs tabular-nums"
          >
            {(model.axis ?? labelled.map((index) => model.points[index])).map(
              ({ x, date }, index, labels) => {
                return (
                  <span
                    key={date}
                    className={cn(
                      "absolute whitespace-nowrap",
                      index > 0 && index < labels.length - 1 && "max-sm:hidden",
                    )}
                    style={
                      x > 50
                        ? { right: `${100 - x}%` }
                        : x < 50
                          ? { left: `${x}%` }
                          : { left: "50%", transform: "translateX(-50%)" }
                    }
                  >
                    {day(date)}
                  </span>
                );
              },
            )}
          </div>
        </div>
      </div>
      {/* One short key for the marks; the readout names each day's events. */}
      <SeoTrendLegend
        t={t}
        markerIcons={MARKER_ICONS}
        markedKinds={markedKinds}
        markerCount={markerCount}
        groupedPending={groupedPending}
        updates={model.updates}
        updatesAsOf={model.updatesAsOf}
        showUpdatesAsOf={showUpdatesAsOf}
        end={model.end}
        interactiveUpdates={interactiveUpdates}
        activeUpdate={activeUpdate}
        pinnedUpdate={activePinnedUpdate}
        onHoverUpdate={setHoveredUpdate}
        onLeaveUpdate={(name) =>
          setHoveredUpdate((current) => (current === name ? null : current))
        }
        onTogglePinUpdate={(name) => {
          if (activePinnedUpdate === name) {
            setPinnedUpdate(null);
            setHoveredUpdate((current) => (current === name ? null : current));
          } else {
            setPinnedUpdate(name);
          }
        }}
        day={day}
        fullDay={fullDay}
        updateDay={updateDay}
        kindName={kindName}
      />
      {/* Events after the newest reported day have no place on the plot yet, so they stay in words. */}
      {!groupPendingMarkers && pendingChanges.length ? (
        <ul className="text-muted-foreground space-y-0.5 text-xs">
          {pendingChanges.map((change) => (
            <li key={change.date}>
              {t("markerLater", {
                day: day(change.date),
                events: format.list(eventsOn(change.date)),
              })}
            </li>
          ))}
        </ul>
      ) : null}
      {/* Every day in words for a screen reader, which cannot steer the readout in browse mode. */}
      <SeoTrendSrTable
        dayHeader={t("day")}
        valueHeader={label}
        eventsHeader={t("markerEvents")}
        rows={model.points.map((point) => ({
          key: point.date,
          day: day(point.date),
          value: value(point),
          events: format.list(changeOn(point.date) ?? []),
        }))}
      />
      {model.inverted ? (
        <figcaption className="text-muted-foreground text-xs">
          {positionNote ?? t("positionAxis")}
        </figcaption>
      ) : null}
    </figure>
  );
}
