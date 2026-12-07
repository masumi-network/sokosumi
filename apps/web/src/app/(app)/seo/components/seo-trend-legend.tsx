"use client";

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

/** Horizontal threshold (%) past which a floating update pill anchors to the right edge of its band. */
const UPDATE_PILL_ALIGN_RIGHT_PCT = 55;

export interface SeoTrendLegendUpdate {
  name: string;
  first: string;
  last?: string | null;
  open: boolean;
  x: number;
  width: number;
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
 * Interactive Google update pills placed directly underneath the chart timeline:
 * aligned toward each update's side of the timeline via pure flex layout so pills
 * naturally wrap without overlapping or clipping at any viewport width or font size.
 */
export function SeoTrendUpdateTimelineRow({
  updates,
  updateColors,
  activeUpdate,
  pinnedUpdate,
  onHoverUpdate,
  onLeaveUpdate,
  onTogglePinUpdate,
  updateLabel,
}: {
  updates: readonly SeoTrendLegendUpdate[];
  updateColors: readonly SeoTrendUpdateColor[];
  activeUpdate: string | null;
  pinnedUpdate: string | null;
  onHoverUpdate: (name: string) => void;
  onLeaveUpdate: (name: string) => void;
  onTogglePinUpdate: (name: string) => void;
  updateLabel: (update: SeoTrendLegendUpdate) => string;
}) {
  if (!updates.length) return null;

  const justifyClass =
    updates.length === 2 &&
    updates[0].x < UPDATE_PILL_ALIGN_RIGHT_PCT &&
    updates[1].x >= UPDATE_PILL_ALIGN_RIGHT_PCT
      ? "sm:justify-between"
      : updates.length === 1 && updates[0].x >= UPDATE_PILL_ALIGN_RIGHT_PCT
        ? "sm:justify-end"
        : "justify-start";

  return (
    <ul
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-1.5 sm:ps-11",
        justifyClass,
      )}
    >
      {updates.map((update, index) => {
        const label = updateLabel(update);
        const highlighted = activeUpdate === update.name;
        const pinned = pinnedUpdate === update.name;
        const swatchClass =
          UPDATE_SWATCH_CLASS[updateColors[index] ?? "chart-2"];
        return (
          <li key={update.name} className="min-w-0 max-w-full">
            <button
              type="button"
              aria-pressed={pinned}
              data-testid="seo-trend-update-toggle"
              data-highlighted={highlighted ? "true" : undefined}
              className={cn(
                "focus-visible:ring-ring inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-xl border px-2.5 py-0.5 text-left text-xs transition-colors outline-none focus-visible:ring-2 sm:rounded-full",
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
      })}
    </ul>
  );
}

/** Floating opaque pill shown inside the plot over the currently highlighted Google update band. */
export function SeoTrendUpdatePill({
  updates,
  updateColors,
  activeUpdate,
}: {
  updates: readonly Pick<SeoTrendLegendUpdate, "name" | "x" | "width">[];
  updateColors?: readonly SeoTrendUpdateColor[];
  activeUpdate: string | null;
}) {
  if (!activeUpdate) return null;
  return (
    <>
      {updates.map((update, index) => {
        if (update.name !== activeUpdate) return null;
        const alignRight = update.x > UPDATE_PILL_ALIGN_RIGHT_PCT;
        const rightPct = Math.max(0, 100 - (update.x + update.width));
        const leftPct = Math.max(0, update.x);
        const swatchClass =
          UPDATE_SWATCH_CLASS[updateColors?.[index] ?? "chart-2"];
        return (
          <span
            key={`band-pill:${update.name}`}
            aria-hidden
            data-testid="seo-trend-update-pill"
            className="bg-popover border-control-border text-foreground text-2xs pointer-events-none absolute top-2 inline-flex items-center gap-1.5 truncate rounded-full border px-2 py-0.5 font-medium shadow-xs"
            style={
              alignRight
                ? { right: `${rightPct}%`, maxWidth: `${100 - rightPct}%` }
                : { left: `${leftPct}%`, maxWidth: `${100 - leftPct}%` }
            }
          >
            <span
              aria-hidden
              className={cn("size-1.5 shrink-0 rounded-full", swatchClass)}
            />
            <span className="truncate">{update.name}</span>
          </span>
        );
      })}
    </>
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
