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
  markerIcons: Record<SeoMarkerKind, LucideIcon>;
  markedKinds: readonly SeoMarkerKind[];
  markerCount: SeoMarkerSlot | undefined;
  groupedPending: readonly SeoTrendLegendPending[];
  updates: readonly SeoTrendLegendUpdate[];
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
  markerIcons,
  markedKinds,
  markerCount,
  groupedPending,
  updates,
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
  const hasLegend = Boolean(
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
    <ul className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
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
      {updates.map((update) => {
        const label = updateLabel(update);
        const highlighted = activeUpdate === update.name;
        const pinned = pinnedUpdate === update.name;
        if (interactiveUpdates) {
          return (
            <li key={update.name} className="min-w-0 max-w-full">
              <button
                type="button"
                aria-pressed={pinned}
                data-testid="seo-trend-update-toggle"
                data-highlighted={highlighted ? "true" : undefined}
                className={cn(
                  "focus-visible:ring-ring inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md border px-2 py-0.5 text-left text-xs transition-colors outline-none focus-visible:ring-2",
                  highlighted
                    ? "bg-chart-5-quinary border-control-border text-foreground font-medium"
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
                    "size-3 shrink-0 rounded-xs border",
                    highlighted
                      ? "bg-quaternary dark:bg-tertiary border-foreground"
                      : "bg-quinary dark:bg-quaternary border-tertiary",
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
              // The band's fill with a Neutral 400 or 600 edge: the border token vanished on the dark card.
              className="bg-quinary dark:bg-quaternary border-tertiary size-3 shrink-0 rounded-xs border"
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

/** Floating opaque pill shown inside the plot over the currently highlighted Google update band. */
export function SeoTrendUpdatePill({
  updates,
  activeUpdate,
}: {
  updates: readonly Pick<SeoTrendLegendUpdate, "name" | "x" | "width">[];
  activeUpdate: string | null;
}) {
  if (!activeUpdate) return null;
  return (
    <>
      {updates
        .filter((update) => update.name === activeUpdate)
        .map((update) => {
          const alignRight = update.x > UPDATE_PILL_ALIGN_RIGHT_PCT;
          const rightPct = Math.max(0, 100 - (update.x + update.width));
          const leftPct = Math.max(0, update.x);
          return (
            <span
              key={`band-pill:${update.name}`}
              aria-hidden
              data-testid="seo-trend-update-pill"
              className="bg-popover border-control-border text-foreground text-2xs pointer-events-none absolute top-1.5 truncate rounded-sm border px-1.5 py-0.5 font-medium"
              style={
                alignRight
                  ? { right: `${rightPct}%`, maxWidth: `${100 - rightPct}%` }
                  : { left: `${leftPct}%`, maxWidth: `${100 - leftPct}%` }
              }
            >
              {update.name}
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
