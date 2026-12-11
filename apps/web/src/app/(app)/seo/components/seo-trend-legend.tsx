"use client";

import type { GoogleEvent } from "@sokosumi/utils";
import { Info, type LucideIcon } from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import type { SeoMarkerKind, SeoMarkerSlot } from "./seo-trend-model";

import {
  type SeoTrendUpdateColor,
  UPDATE_SWATCH_CLASS,
} from "./seo-trend-plot";

/** Minimum plot width (px) before placing update chips inline under their timeline positions. */
const MIN_INLINE_TRACK_WIDTH = 320;
/** Minimum horizontal gap (px) between adjacent inline timeline chips. */
const INLINE_CHIP_GAP_PX = 8;
/** Conservative width estimate per character at text-2xs plus dot and padding so inline chips never overlap. */
const INLINE_CHAR_WIDTH_PX = 6.8;
const INLINE_CHIP_CHROME_PX = 22;
/** Minimum horizontal span (px) before rendering separate start and end date bounds on the X-axis. */
const BOUND_PAIR_MIN_GAP_PX = 92;
/** Fallback px-per-percent ratio when the X-axis width is not yet measured (e.g. JSDOM/SSR). */
const FALLBACK_PX_PER_PCT = 6;
/** Edge percentages below/above which a collapsed or start bound snaps left/right so it never clips. */
const BOUND_EDGE_LEFT_PCT = 15;
const BOUND_EDGE_RIGHT_PCT = 85;
const START_BOUND_RIGHT_ALIGN_PCT = 82;
/** Minimum separation (px, or % fallback) between a dynamic update bound and a static X-axis tick. */
const STATIC_TICK_MIN_GAP_PX = 60;
const STATIC_TICK_MIN_GAP_FALLBACK_PCT = 12;

export interface SeoTrendAxisBound {
  x: number;
  text: string;
  align: "left" | "right" | "center";
}

/**
 * Computes active Google update boundary labels for the X-axis (`Sep 24` / `Oct 8`, or collapsed `Sep 24–Oct 8`
 * on narrow tracks) plus the static-tick separation threshold so colliding static ticks hide cleanly.
 */
export function buildUpdateAxisBounds(
  update: SeoTrendLegendUpdate | null,
  bounds: { left: number; right: number } | null,
  axisWidth: number,
  formatDay: (date: string) => string,
): { labels: SeoTrendAxisBound[]; minStaticSeparationPct: number } {
  const minStaticSeparationPct =
    axisWidth > 0
      ? (STATIC_TICK_MIN_GAP_PX / axisWidth) * 100
      : STATIC_TICK_MIN_GAP_FALLBACK_PCT;
  if (!update || !bounds) {
    return { labels: [], minStaticSeparationPct };
  }
  const labels: SeoTrendAxisBound[] = [];
  const showStart = !update.clippedStart;
  const showEnd =
    !update.clippedEnd && Boolean(update.last && update.last !== update.first);
  const gapPx =
    axisWidth > 0
      ? ((bounds.right - bounds.left) / 100) * axisWidth
      : (bounds.right - bounds.left) * FALLBACK_PX_PER_PCT;

  if (showStart && showEnd && gapPx < BOUND_PAIR_MIN_GAP_PX) {
    const center = (bounds.left + bounds.right) / 2;
    labels.push({
      x:
        center < BOUND_EDGE_LEFT_PCT
          ? bounds.left
          : center > BOUND_EDGE_RIGHT_PCT
            ? bounds.right
            : center,
      text: `${formatDay(update.first)}–${formatDay(update.last as string)}`,
      align:
        center < BOUND_EDGE_LEFT_PCT
          ? "left"
          : center > BOUND_EDGE_RIGHT_PCT
            ? "right"
            : "center",
    });
  } else {
    if (showStart) {
      labels.push({
        x: bounds.left,
        text: formatDay(update.first),
        align: bounds.left > START_BOUND_RIGHT_ALIGN_PCT ? "right" : "left",
      });
    }
    if (showEnd && update.last) {
      labels.push({
        x: bounds.right,
        text: formatDay(update.last),
        align: bounds.right > 50 || showStart ? "right" : "left",
      });
    }
  }
  return { labels, minStaticSeparationPct };
}

export interface SeoTrendLegendUpdate {
  name: string;
  kind?: GoogleEvent["kind"];
  first: string;
  last?: string | null;
  open: boolean;
  clippedStart?: boolean;
  clippedEnd?: boolean;
  x: number;
  width: number;
  startX?: number;
  endX?: number;
}

/**
 * Computes non-overlapping left offsets (in px) for update chips directly under the chart timeline.
 * Returns `null` when the plot is too narrow or any two chips would collide, signalling a wrapped fallback row.
 */
export function layoutUpdateTimelineChips(
  items: readonly { id: string; anchorPct: number; label: string }[],
  trackWidth: number,
): { id: string; left: number }[] | null {
  if (!items.length || trackWidth < MIN_INLINE_TRACK_WIDTH) return null;
  const placed: { id: string; left: number; right: number }[] = [];
  for (const item of items) {
    const width = Math.ceil(
      item.label.length * INLINE_CHAR_WIDTH_PX + INLINE_CHIP_CHROME_PX,
    );
    if (width > trackWidth) return null;
    const ideal = (item.anchorPct / 100) * trackWidth;
    const left = Math.min(Math.max(0, ideal), trackWidth - width);
    const prev = placed.at(-1);
    if (prev && left < prev.right + INLINE_CHIP_GAP_PX) {
      return null;
    }
    placed.push({ id: item.id, left, right: left + width });
  }
  return placed.map(({ id, left }) => ({ id, left }));
}

export interface SeoTrendLegendPending {
  events: string;
  kind: SeoMarkerKind;
  days: string;
}

interface SeoTrendLegendProps {
  t: ReturnType<typeof useSeoResultTranslations<"App.Seo.overview">>;
  seriesLabel?: string;
  drawBars?: boolean;
  hasLoneDots?: boolean;
  hasGapBridges?: boolean;
  markerIcons: Record<SeoMarkerKind, LucideIcon>;
  markedKinds: readonly SeoMarkerKind[];
  markerCount: SeoMarkerSlot | undefined;
  groupedPending: readonly SeoTrendLegendPending[];
  updates: readonly SeoTrendLegendUpdate[];
  updateColors?: readonly SeoTrendUpdateColor[];
  updatesAsOf: string | null;
  showUpdatesAsOf: boolean;
  end: string;
  interactiveUpdates: boolean;
  activeUpdate: string | null;
  pinnedUpdate: string | null;
  onHoverUpdate: (name: string) => void;
  onLeaveUpdate: (name: string) => void;
  onTogglePinUpdate: (name: string) => void;
  day: (date: string) => string;
  fullDay: (date: string) => string;
  updateDay: (date: string, other: string) => string;
  kindName: (kind: SeoMarkerKind) => string;
}

/**
 * Legend row under a trend chart: plotted marker icons, grouped pending post-data
 * events with an inline GSC-lag explanation popover, optional interactive Google
 * update band toggles, and the updates-as-of coverage note.
 */
export function SeoTrendLegend({
  t,
  seriesLabel,
  drawBars = false,
  hasLoneDots = false,
  hasGapBridges = false,
  markerIcons,
  markedKinds,
  markerCount,
  groupedPending,
  updates,
  updateColors,
  updatesAsOf,
  showUpdatesAsOf,
  end,
  interactiveUpdates,
  activeUpdate,
  pinnedUpdate,
  onHoverUpdate,
  onLeaveUpdate,
  onTogglePinUpdate,
  day,
  fullDay,
  updateDay,
  kindName,
}: SeoTrendLegendProps) {
  const hasSeriesLegend = Boolean(seriesLabel || hasLoneDots || hasGapBridges);
  const hasLegend = Boolean(
    hasSeriesLegend ||
      markedKinds.length ||
      markerCount ||
      updates.length ||
      showUpdatesAsOf ||
      groupedPending.length,
  );
  if (!hasLegend) return null;

  const updateLabel = (update: SeoTrendLegendUpdate) =>
    update.open
      ? t("googleUpdateOpen", {
          name: update.name,
          from: day(update.first),
        })
      : update.last && update.last !== update.first
        ? t("googleUpdate", {
            name: update.name,
            from: updateDay(update.first, update.last),
            to: updateDay(update.last, update.first),
          })
        : t("googleUpdateDay", {
            name: update.name,
            day: day(update.first),
          });

  return (
    <ul className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
      {seriesLabel ? (
        <li className="flex items-center gap-1.5">
          {drawBars ? (
            <span
              aria-hidden
              className="bg-foreground inline-block h-2.5 w-1.5 shrink-0 rounded-xs opacity-75"
            />
          ) : (
            <span
              aria-hidden
              className="bg-foreground inline-block h-0.5 w-3.5 shrink-0 rounded-full"
            />
          )}
          <span>{seriesLabel}</span>
        </li>
      ) : null}
      {hasLoneDots ? (
        <li className="flex items-center gap-1.5">
          <span
            aria-hidden
            className="bg-foreground inline-block size-1.5 shrink-0 rounded-full"
          />
          <span>{t("legendSingleDay")}</span>
        </li>
      ) : null}
      {hasGapBridges ? (
        <li className="flex items-center gap-1.5">
          <span
            aria-hidden
            className="border-muted-foreground inline-block w-3.5 shrink-0 border-t-2 border-dashed opacity-70"
          />
          <span>{t("legendNoData")}</span>
        </li>
      ) : null}
      {markedKinds.map((kind) => {
        const Icon = markerIcons[kind];
        return (
          <li key={kind} className="flex items-center gap-1.5">
            <Icon aria-hidden className="size-3.5 shrink-0" />
            {kindName(kind)}
          </li>
        );
      })}
      {groupedPending.map((group) => {
        const Icon = markerIcons[group.kind];
        return (
          <li key={`pending:${group.events}`} className="min-w-0 max-w-full">
            <Popover>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  data-testid="seo-pending-audit-trigger"
                  className="text-muted-foreground hover:text-foreground hover:border-control-border hover:bg-accent focus-visible:ring-ring inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md border border-transparent px-1.5 py-0.5 text-left text-xs transition-colors outline-none focus-visible:ring-2"
                >
                  <Icon aria-hidden className="size-3.5 shrink-0" />
                  <span className="min-w-0 underline decoration-dotted underline-offset-2">
                    {t("markerPending", {
                      events: group.events,
                      days: group.days,
                    })}
                  </span>
                  <Info aria-hidden className="size-3 shrink-0" />
                </button>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                side="top"
                className="w-72 max-w-[calc(100vw-2rem)] space-y-1 p-3 text-xs"
              >
                <p className="text-foreground font-semibold">
                  {t("markerPendingTitle")}
                </p>
                <p className="text-muted-foreground leading-relaxed">
                  {t("markerPendingHelp")}
                </p>
              </PopoverContent>
            </Popover>
          </li>
        );
      })}
      {markerCount ? (
        <li className="flex items-center gap-1.5">
          <span
            aria-hidden
            className="bg-muted text-foreground h-3.5 min-w-3.5 shrink-0 rounded-sm px-0.5 text-center text-xs leading-3.5 font-medium tabular-nums"
          >
            {markerCount.to - markerCount.from + 1}
          </span>
          {t("markerCount")}
        </li>
      ) : null}
      {updates.map((update, index) => {
        const label = updateLabel(update);
        const highlighted = activeUpdate === update.name;
        const pinned = pinnedUpdate === update.name;
        const swatchClass =
          UPDATE_SWATCH_CLASS[updateColors?.[index] ?? "chart-2"];
        if (interactiveUpdates) {
          return (
            <li key={update.name} className="min-w-0 max-w-full">
              <button
                type="button"
                aria-pressed={pinned}
                data-testid="seo-trend-update-toggle"
                data-highlighted={highlighted ? "true" : undefined}
                className={cn(
                  "focus-visible:ring-ring inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-left text-xs transition-colors outline-none focus-visible:ring-2",
                  highlighted
                    ? "bg-senary border-control-border text-foreground font-medium"
                    : "border-border bg-background text-muted-foreground hover:border-control-border hover:text-foreground",
                )}
                onMouseEnter={() => onHoverUpdate(update.name)}
                onMouseLeave={() => onLeaveUpdate(update.name)}
                onFocus={() => onHoverUpdate(update.name)}
                onBlur={() => onLeaveUpdate(update.name)}
                onClick={() => onTogglePinUpdate(update.name)}
              >
                <span
                  aria-hidden
                  className={cn(
                    "size-2 shrink-0 rounded-full",
                    swatchClass,
                    highlighted && "ring-foreground ring-1 ring-offset-1",
                  )}
                />
                <span className="min-w-0">{label}</span>
              </button>
            </li>
          );
        }
        return (
          <li key={update.name} className="flex items-center gap-1.5">
            <span
              aria-hidden
              className={cn("size-2 shrink-0 rounded-full", swatchClass)}
            />
            {label}
          </li>
        );
      })}
      {/* Past the last known update the chart can miss one, so the date shows; otherwise only a screen reader hears it. */}
      {showUpdatesAsOf && updatesAsOf && end > updatesAsOf ? (
        <li>{t("googleUpdatesAsOf", { day: fullDay(updatesAsOf) })}</li>
      ) : (
        showUpdatesAsOf &&
        updatesAsOf && (
          <li className="sr-only">
            {t("googleUpdatesAsOf", { day: fullDay(updatesAsOf) })}
          </li>
        )
      )}
    </ul>
  );
}

/**
 * Subtle, low-emphasis Google ranking change markers placed directly underneath the chart timeline.
 * When the plot has enough horizontal room, each short label aligns directly beneath its start mark;
 * otherwise the row wraps cleanly. Hovering or clicking reveals the exact region on the chart and opens
 * a concise popover with the official update name, date bounds, and plain-English meaning.
 */
export function SeoTrendUpdateTimelineRow({
  updates,
  updateColors,
  activeUpdate,
  pinnedUpdate,
  trackWidth,
  hasMarkers = false,
  onHoverUpdate,
  onLeaveUpdate,
  onTogglePinUpdate,
  onDismissUpdate,
  shortLabel,
  dateRange,
  explainUpdate,
  clippedStartNote,
  anchorPctOf,
}: {
  updates: readonly SeoTrendLegendUpdate[];
  updateColors: readonly SeoTrendUpdateColor[];
  activeUpdate: string | null;
  pinnedUpdate: string | null;
  trackWidth: number;
  hasMarkers?: boolean;
  onHoverUpdate: (name: string) => void;
  onLeaveUpdate: (name: string) => void;
  onTogglePinUpdate: (name: string) => void;
  onDismissUpdate: (name: string) => void;
  shortLabel: (update: SeoTrendLegendUpdate) => string;
  dateRange: (update: SeoTrendLegendUpdate) => string;
  explainUpdate: (update: SeoTrendLegendUpdate) => string;
  clippedStartNote: string;
  anchorPctOf: (update: SeoTrendLegendUpdate) => number;
}) {
  if (!updates.length) return null;

  const isUpdateMarkTarget = (target: EventTarget | null) =>
    target instanceof Element &&
    Boolean(target.closest('[data-testid="seo-trend-update-mark"]'));

  const inlinePositions = layoutUpdateTimelineChips(
    updates.map((update) => ({
      id: update.name,
      anchorPct: anchorPctOf(update),
      label: shortLabel(update),
    })),
    trackWidth,
  );
  const inline = inlinePositions !== null;

  return (
    <ul
      data-testid="seo-trend-update-row"
      data-layout={inline ? "inline" : "wrap"}
      className={cn(
        inline
          ? "relative h-5 min-w-0"
          : "flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1",
      )}
    >
      {updates.map((update, index) => {
        const label = shortLabel(update);
        const dates = dateRange(update);
        const highlighted = activeUpdate === update.name;
        const pinned = pinnedUpdate === update.name;
        const swatchClass =
          UPDATE_SWATCH_CLASS[updateColors[index] ?? "chart-2"];
        const inlineLeft = inlinePositions?.[index]?.left;
        const alignedUnderDot =
          inline &&
          !update.clippedStart &&
          inlineLeft !== undefined &&
          Math.abs(inlineLeft - (anchorPctOf(update) / 100) * trackWidth) < 8;
        return (
          <li
            key={update.name}
            className={cn(inline ? "absolute top-0" : "min-w-0 max-w-full")}
            style={inline ? { left: inlineLeft } : undefined}
          >
            <Popover
              open={highlighted}
              onOpenChange={(nextOpen) => {
                if (!nextOpen) onDismissUpdate(update.name);
              }}
            >
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-pressed={pinned}
                  aria-label={`${label}: ${update.name} (${dates})`}
                  data-testid="seo-trend-update-toggle"
                  data-highlighted={highlighted ? "true" : undefined}
                  className={cn(
                    "focus-visible:ring-ring text-2xs relative inline-flex max-w-full cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-left leading-tight whitespace-nowrap transition-colors outline-none focus-visible:ring-2",
                    alignedUnderDot &&
                      (hasMarkers
                        ? "before:absolute before:-top-16 before:right-0 before:-left-2.5 before:h-16"
                        : "before:absolute before:-top-10 before:right-0 before:-left-2.5 before:h-10"),
                    highlighted
                      ? "bg-accent text-foreground font-medium"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                  onMouseEnter={() => onHoverUpdate(update.name)}
                  onMouseLeave={() => onLeaveUpdate(update.name)}
                  onFocus={() => onHoverUpdate(update.name)}
                  onBlur={() => onLeaveUpdate(update.name)}
                  onClick={(event) => {
                    event.preventDefault();
                    onTogglePinUpdate(update.name);
                  }}
                >
                  {alignedUnderDot ? null : (
                    <span
                      aria-hidden
                      className={cn(
                        "size-1.5 shrink-0 rounded-full transition-opacity",
                        swatchClass,
                        highlighted ? "opacity-100" : "opacity-70",
                      )}
                    />
                  )}
                  <span className="truncate">{label}</span>
                </button>
              </PopoverTrigger>
              <PopoverContent
                side="bottom"
                align="start"
                sideOffset={6}
                collisionPadding={12}
                data-testid="seo-trend-update-details"
                onOpenAutoFocus={(event) => event.preventDefault()}
                onCloseAutoFocus={(event) => event.preventDefault()}
                onPointerDownOutside={(event) => {
                  if (isUpdateMarkTarget(event.target)) event.preventDefault();
                }}
                onInteractOutside={(event) => {
                  if (isUpdateMarkTarget(event.target)) event.preventDefault();
                }}
                onFocusOutside={(event) => {
                  if (isUpdateMarkTarget(event.target)) event.preventDefault();
                }}
                onMouseEnter={() => onHoverUpdate(update.name)}
                onMouseLeave={() => onLeaveUpdate(update.name)}
                className="w-72 max-w-[calc(100vw-2rem)] space-y-1.5 p-3 text-xs"
              >
                <div className="flex items-start gap-2">
                  <span
                    aria-hidden
                    className={cn(
                      "mt-1 size-2 shrink-0 rounded-full",
                      swatchClass,
                    )}
                  />
                  <div className="min-w-0 space-y-0.5">
                    <p className="text-foreground font-semibold leading-snug">
                      {update.name}
                    </p>
                    <p className="text-muted-foreground tabular-nums">
                      {dates}
                    </p>
                  </div>
                </div>
                <p className="text-muted-foreground leading-relaxed">
                  {explainUpdate(update)}
                </p>
                {update.clippedStart ? (
                  <p className="text-muted-foreground text-2xs">
                    {clippedStartNote}
                  </p>
                ) : null}
              </PopoverContent>
            </Popover>
          </li>
        );
      })}
    </ul>
  );
}

/** Visually hidden data table so screen readers can browse every day and its events without a pointer. */
export function SeoTrendSrTable({
  dayHeader,
  valueHeader,
  eventsHeader,
  rows,
}: {
  dayHeader: string;
  valueHeader: string;
  eventsHeader: string;
  rows: readonly { key: string; day: string; value: string; events: string }[];
}) {
  return (
    <div className="sr-only">
      <table>
        <thead>
          <tr>
            <th scope="col">{dayHeader}</th>
            <th scope="col">{valueHeader}</th>
            <th scope="col">{eventsHeader}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <td>{row.day}</td>
              <td>{row.value}</td>
              <td>{row.events}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
