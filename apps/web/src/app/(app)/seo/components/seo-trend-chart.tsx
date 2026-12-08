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
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useId,
  useState,
} from "react";
import { useLayoutResizeObserver } from "@/hooks/effects/use-resize-observer";
import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import {
  buildUpdateAxisBounds,
  SeoTrendLegend,
  SeoTrendSrTable,
  SeoTrendUpdateTimelineRow,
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
import {
  assignUpdateColors,
  SeoTrendPlot,
  updateVisualBounds,
} from "./seo-trend-plot";

interface SeoTrendChartProps {
  report?: boolean;
  points: SeoTrendPoint[];
  unit: ProjectSeoMetric["unit"];
  /** What the chart shows: "Search clicks". */
  label: string;
  formatValue: (value: number) => string;
  /** Text for a day without a measurement. */
  unavailable: string;
  /** Optional per-day override for a null value (e.g. a day intentionally hidden for low volume). */
  formatUnavailable?: (date: string) => string;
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
  /** Optional per-day context appended to the readout (e.g. "3 clicks / 94 impressions" on CTR). */
  formatPointDetail?: (date: string) => string | null;
  /** Optional footer note or control rendered beneath the legend (e.g. low-volume CTR filter). */
  footnote?: ReactNode;
}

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
  formatUnavailable,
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
  interactiveUpdates = true,
  formatPointDetail,
  footnote,
}: SeoTrendChartProps) {
  const t = useSeoResultTranslations("App.Seo.overview", report);
  const local = useFormatter();
  const english = useSeoResultFormatter();
  const format = report ? english : local;
  const hintId = useId();
  const [active, setActive] = useState<number | null>(null);
  const [markerRow, setMarkerRow] = useState<HTMLDivElement | null>(null);
  const [axisRow, setAxisRow] = useState<HTMLDivElement | null>(null);
  const [axisWidth, setAxisWidth] = useState(0);
  const [markerRoom, setMarkerRoom] = useState({
    width: 0,
    rem: DEFAULT_REM_PX,
  });
  useLayoutResizeObserver(
    axisRow,
    () => {
      if (!axisRow) return;
      const width = axisRow.getBoundingClientRect().width;
      setAxisWidth((prev) => (prev === width ? prev : width));
    },
    { immediate: true },
  );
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
  const activeUpdateEntry = activeUpdate
    ? (model.updates.find((update) => update.name === activeUpdate) ?? null)
    : null;
  const updateColors = assignUpdateColors(model.updates);
  const last = points.length - 1;
  const day = (date: string) =>
    format.dateTime(new Date(`${date}T12:00:00Z`), {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
  const value = (point: {
    date: string;
    value: number | null;
    outside?: SeoTrendPoint["outside"] | null;
  }) =>
    point.value !== null
      ? formatValue(point.value)
      : point.outside && outsideLabel
        ? outsideLabel(point.outside.top)
        : (formatUnavailable?.(point.date) ?? unavailable);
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
    const detail = formatPointDetail?.(point.date);
    const changed = changeOn(point.date);
    return `${day(point.date)} · ${value(point)}${detail ? ` (${detail})` : ""}${changed ? ` · ${format.list(changed)}` : ""}`;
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
  const focusDetail = focus ? formatPointDetail?.(focus.date) : null;
  const labelled = [...new Set([0, Math.floor(last / 2), last])];
  const plotHeight = dense ? "h-28 sm:h-32" : compact ? "h-32 sm:h-48" : "h-48";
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
  const hasGapBridges =
    !drawBars && variant === "area" && model.gapBridges.length > 0;
  const hasLoneDots = !drawBars && model.dots.length > 0;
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
        onFocus={(event) => {
          if (event.target !== event.currentTarget) return;
          setFocused(true);
          show(active ?? last);
        }}
        onBlur={(event) => {
          if (event.target !== event.currentTarget) return;
          setFocused(false);
          show(null);
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          handleKeyDown(event);
        }}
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
          className="text-muted-foreground h-6 truncate pb-2 text-xs leading-4"
        >
          {focus ? (
            <>
              {day(focus.date)}:{" "}
              <span className="text-foreground font-semibold tabular-nums">
                {value(focus)}
              </span>
              {focusDetail ? (
                <span className="tabular-nums"> ({focusDetail})</span>
              ) : null}
              {changeOn(focus.date)
                ? ` · ${format.list(changeOn(focus.date) ?? [])}`
                : null}
            </>
          ) : null}
        </p>
        <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2">
          <SeoTrendPlot
            model={model}
            updateColors={updateColors}
            activeUpdate={activeUpdate}
            interactiveUpdates={interactiveUpdates}
            onHoverUpdate={setHoveredUpdate}
            onLeaveUpdate={(name) =>
              setHoveredUpdate((current) => (current === name ? null : current))
            }
            onTogglePinUpdate={(name) => {
              if (activePinnedUpdate === name) {
                setPinnedUpdate(null);
                setHoveredUpdate((current) =>
                  current === name ? null : current,
                );
              } else {
                setPinnedUpdate(name);
              }
            }}
            active={active}
            variant={variant}
            drawBars={drawBars}
            markAreaSpikes={markAreaSpikes}
            plotHeight={plotHeight}
            formatValue={formatValue}
            onPointerMove={handlePointerMove}
          />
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
            ref={setAxisRow}
            data-testid="seo-trend-axis"
            aria-hidden
            className="text-muted-foreground relative h-4 text-xs tabular-nums"
          >
            {(() => {
              const axisTicks =
                model.axis ?? labelled.map((index) => model.points[index]);
              const activeBounds = activeUpdateEntry
                ? updateVisualBounds(activeUpdateEntry, drawBars)
                : null;
              const { labels: boundLabels, minStaticSeparationPct } =
                buildUpdateAxisBounds(
                  activeUpdateEntry,
                  activeBounds,
                  axisWidth,
                  day,
                );
              const collidesWithBound = (x: number) =>
                boundLabels.some(
                  (bound) => Math.abs(bound.x - x) < minStaticSeparationPct,
                );
              return (
                <>
                  {axisTicks.map(({ x, date }, index, labels) => {
                    if (collidesWithBound(x)) return null;
                    return (
                      <span
                        key={date}
                        className={cn(
                          "absolute whitespace-nowrap transition-opacity duration-150 motion-reduce:transition-none",
                          index > 0 &&
                            index < labels.length - 1 &&
                            "max-sm:hidden",
                          boundLabels.length > 0 && "opacity-50",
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
                  })}
                  {boundLabels.map((bound) => (
                    <span
                      key={`${bound.text}:${bound.x}`}
                      data-testid="seo-trend-update-bound"
                      className="text-foreground absolute font-medium whitespace-nowrap"
                      style={
                        bound.align === "right"
                          ? { right: `${Math.max(0, 100 - bound.x)}%` }
                          : bound.align === "center"
                            ? {
                                left: `${bound.x}%`,
                                transform: "translateX(-50%)",
                              }
                            : { left: `${Math.max(0, bound.x)}%` }
                      }
                    >
                      {bound.text}
                    </span>
                  ))}
                </>
              );
            })()}
          </div>
          {model.updates.length > 0 && interactiveUpdates ? (
            <>
              <span />
              <SeoTrendUpdateTimelineRow
                updates={model.updates}
                updateColors={updateColors}
                activeUpdate={activeUpdate}
                pinnedUpdate={activePinnedUpdate}
                trackWidth={axisWidth}
                hasMarkers={plottedChanges.length > 0}
                onHoverUpdate={setHoveredUpdate}
                onLeaveUpdate={(name) =>
                  setHoveredUpdate((current) =>
                    current === name ? null : current,
                  )
                }
                onTogglePinUpdate={(name) => {
                  if (activePinnedUpdate === name) {
                    setPinnedUpdate(null);
                    setHoveredUpdate((current) =>
                      current === name ? null : current,
                    );
                  } else {
                    setPinnedUpdate(name);
                  }
                }}
                onDismissUpdate={(name) => {
                  setPinnedUpdate((current) =>
                    current === name ? null : current,
                  );
                  setHoveredUpdate((current) =>
                    current === name ? null : current,
                  );
                }}
                shortLabel={(update) =>
                  t("googleEventShort", {
                    kind: (update.kind ?? "core update").replaceAll(" ", "_"),
                  })
                }
                dateRange={(update) =>
                  update.open
                    ? t("googleUpdateDateOpen", { from: fullDay(update.first) })
                    : update.last && update.last !== update.first
                      ? t("googleUpdateDateRange", {
                          from: updateDay(update.first, update.last),
                          to: fullDay(update.last),
                        })
                      : fullDay(update.first)
                }
                explainUpdate={(update) =>
                  t("googleEventExplain", {
                    kind: (update.kind ?? "core update").replaceAll(" ", "_"),
                  })
                }
                clippedStartNote={t("googleUpdateStartedBefore")}
                anchorPctOf={(update) =>
                  updateVisualBounds(
                    {
                      x: update.x,
                      width: update.width,
                      startX: update.startX ?? update.x,
                      endX: update.endX ?? update.x + update.width,
                      clippedStart: update.clippedStart ?? false,
                      clippedEnd: update.clippedEnd ?? update.open,
                    },
                    drawBars,
                  ).left
                }
              />
            </>
          ) : null}
        </div>
      </div>
      {/* One short key for the marks; the readout names each day's events. */}
      <SeoTrendLegend
        t={t}
        seriesLabel={label}
        drawBars={drawBars}
        hasLoneDots={hasLoneDots}
        hasGapBridges={hasGapBridges}
        markerIcons={MARKER_ICONS}
        markedKinds={markedKinds}
        markerCount={markerCount}
        groupedPending={groupedPending}
        updates={interactiveUpdates ? [] : model.updates}
        updateColors={updateColors}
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
        rows={model.points.map((point) => {
          const detail = formatPointDetail?.(point.date);
          return {
            key: point.date,
            day: day(point.date),
            value: detail ? `${value(point)} (${detail})` : value(point),
            events: format.list(changeOn(point.date) ?? []),
          };
        })}
      />
      {model.inverted ? (
        <figcaption className="text-muted-foreground text-xs">
          {positionNote ?? t("positionAxis")}
        </figcaption>
      ) : null}
      {footnote ? (
        <div className="text-muted-foreground text-xs">{footnote}</div>
      ) : null}
    </figure>
  );
}
