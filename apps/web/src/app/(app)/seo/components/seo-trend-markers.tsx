"use client";

import type { LucideIcon } from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import type {
  SeoChartMarkerDetail,
  SeoMarkerKind,
  SeoMarkerSlot,
} from "./seo-trend-model";

/** Maximum fixed issue titles rendered directly inside a marker detail popover before truncating. */
const MAX_FIXED_ITEMS = 5;

/** Maximum new issue titles rendered directly inside a marker detail popover before truncating. */
const MAX_ADDED_ITEMS = 3;

export interface SeoTrendPlottedEvent {
  kind: SeoMarkerKind;
  label: string;
  detail?: SeoChartMarkerDetail;
}

export interface SeoTrendPlottedChange {
  date: string;
  kind: SeoMarkerKind;
  x: number;
  events: SeoTrendPlottedEvent[];
}

interface SeoTrendMarkerRowProps {
  rowRef: (node: HTMLDivElement | null) => void;
  t: ReturnType<typeof useSeoResultTranslations<"App.Seo.overview">>;
  plottedChanges: readonly SeoTrendPlottedChange[];
  markerSlots: readonly SeoMarkerSlot[];
  markerIcons: Record<SeoMarkerKind, LucideIcon>;
  day: (date: string) => string;
  fullDay: (date: string) => string;
  kindName: (kind: SeoMarkerKind) => string;
}

function markerIconTone(kind: SeoMarkerKind): string {
  if (kind === "fixed") return "text-status-success";
  if (kind === "verified") return "text-foreground";
  return "text-muted-foreground";
}

function hasRichDetail(
  detail: SeoChartMarkerDetail | undefined,
): detail is SeoChartMarkerDetail {
  if (!detail) return false;
  const fixedCount = detail.fixedTotal ?? detail.fixed?.length ?? 0;
  const addedCount = detail.addedTotal ?? detail.added?.length ?? 0;
  return Boolean(fixedCount > 0 || addedCount > 0 || detail.issueDelta);
}

/**
 * Separates rich check diffs (deduplicated when both an audit and a fixed-issues marker come from
 * the same check observation) from plain events such as page changes, tasks, and baseline audits.
 */
function splitDayEvents(events: readonly SeoTrendPlottedEvent[]) {
  const diffs: SeoChartMarkerDetail[] = [];
  const diffIndexByObservation = Object.create(null) as Record<string, number>;
  const plainEvents: SeoTrendPlottedEvent[] = [];

  const seenPlain = new Set<string>();
  for (const event of events) {
    if (hasRichDetail(event.detail)) {
      const obsId = event.detail.observationId;
      if (obsId && diffIndexByObservation[obsId] !== undefined) {
        const existing = diffs[diffIndexByObservation[obsId]];
        diffs[diffIndexByObservation[obsId]] = {
          ...existing,
          ...event.detail,
          summary: existing.summary ?? event.detail.summary,
          fixed:
            (existing.fixed?.length ?? 0) >= (event.detail.fixed?.length ?? 0)
              ? existing.fixed
              : event.detail.fixed,
          fixedTotal: Math.max(
            existing.fixedTotal ?? 0,
            event.detail.fixedTotal ?? 0,
          ),
          added:
            (existing.added?.length ?? 0) >= (event.detail.added?.length ?? 0)
              ? existing.added
              : event.detail.added,
          addedTotal: Math.max(
            existing.addedTotal ?? 0,
            event.detail.addedTotal ?? 0,
          ),
          issueDelta: existing.issueDelta ?? event.detail.issueDelta,
        };
      } else {
        if (obsId) diffIndexByObservation[obsId] = diffs.length;
        diffs.push(event.detail);
      }
    } else {
      const plainKey = `${event.kind}:${event.label}`;
      if (seenPlain.has(plainKey)) continue;
      seenPlain.add(plainKey);
      plainEvents.push(event);
    }
  }

  return { diffs, plainEvents };
}

function MarkerDiffDetails({
  diff,
  showHeaderDelta,
  t,
}: {
  diff: SeoChartMarkerDetail;
  showHeaderDelta: boolean;
  t: ReturnType<typeof useSeoResultTranslations<"App.Seo.overview">>;
}) {
  const fixedItems = diff.fixed ?? [];
  const fixedTotal = diff.fixedTotal ?? fixedItems.length;
  const shownFixed = fixedItems.slice(0, MAX_FIXED_ITEMS);
  const moreFixed = Math.max(0, fixedTotal - shownFixed.length);

  const addedItems = diff.added ?? [];
  const addedTotal = diff.addedTotal ?? addedItems.length;
  const shownAdded = addedItems.slice(0, MAX_ADDED_ITEMS);
  const moreAdded = Math.max(0, addedTotal - shownAdded.length);

  const hasDelta = Boolean(diff.issueDelta && diff.issueDelta.from !== null);
  const heading =
    diff.summary ||
    (fixedTotal === 0 && addedTotal === 0
      ? t("markerDetails.auditCheck")
      : undefined);

  return (
    <div className="space-y-1.5">
      {heading || (showHeaderDelta && hasDelta) ? (
        <div className="flex items-center justify-between gap-2">
          {heading ? (
            <p className="text-muted-foreground min-w-0 truncate">{heading}</p>
          ) : (
            <span />
          )}
          {showHeaderDelta && hasDelta && diff.issueDelta ? (
            <span className="bg-muted text-foreground shrink-0 rounded px-1.5 py-0.5 text-2xs font-medium tabular-nums">
              {t("markerDetails.issuesDelta", {
                from: diff.issueDelta.from as number,
                to: diff.issueDelta.to,
              })}
            </span>
          ) : null}
        </div>
      ) : null}
      {fixedTotal > 0 ? (
        <div className="space-y-1">
          <p className="text-status-success font-medium">
            {t("markerDetails.fixedHeading", { count: fixedTotal })}
          </p>
          {shownFixed.length > 0 ? (
            <ul className="space-y-0.5">
              {shownFixed.map((title, index) => (
                <li
                  key={`fixed:${index}:${title}`}
                  className="text-foreground flex items-start gap-1.5"
                >
                  <span
                    aria-hidden
                    className="text-status-success shrink-0 leading-4"
                  >
                    •
                  </span>
                  <span className="min-w-0 break-words leading-4">{title}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {moreFixed > 0 ? (
            <p className="text-muted-foreground">
              {t("markerDetails.moreItems", { count: moreFixed })}
            </p>
          ) : null}
        </div>
      ) : null}
      {addedTotal > 0 ? (
        <div className="space-y-1">
          <p className="text-muted-foreground font-medium">
            {t("markerDetails.addedHeading", { count: addedTotal })}
          </p>
          {shownAdded.length > 0 ? (
            <ul className="space-y-0.5">
              {shownAdded.map((title, index) => (
                <li
                  key={`added:${index}:${title}`}
                  className="text-foreground flex items-start gap-1.5"
                >
                  <span
                    aria-hidden
                    className="text-muted-foreground shrink-0 leading-4"
                  >
                    •
                  </span>
                  <span className="min-w-0 break-words leading-4">{title}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {moreAdded > 0 ? (
            <p className="text-muted-foreground">
              {t("markerDetails.moreItems", { count: moreAdded })}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function MarkerDaySection({
  change,
  t,
  markerIcons,
  fullDay,
  kindName,
}: {
  change: SeoTrendPlottedChange;
  t: ReturnType<typeof useSeoResultTranslations<"App.Seo.overview">>;
  markerIcons: Record<SeoMarkerKind, LucideIcon>;
  fullDay: (date: string) => string;
  kindName: (kind: SeoMarkerKind) => string;
}) {
  const { diffs, plainEvents } = splitDayEvents(change.events);
  const singleDiff = diffs.length === 1 ? diffs[0] : null;
  const headerDelta =
    singleDiff?.issueDelta && singleDiff.issueDelta.from !== null
      ? singleDiff.issueDelta
      : null;

  return (
    <div className="space-y-2 py-2 first:pt-0 last:pb-0">
      <div className="flex items-center justify-between gap-2">
        <p className="text-foreground font-semibold tabular-nums">
          {fullDay(change.date)}
        </p>
        {headerDelta ? (
          <span className="bg-muted text-foreground shrink-0 rounded px-1.5 py-0.5 text-2xs font-medium tabular-nums">
            {t("markerDetails.issuesDelta", {
              from: headerDelta.from as number,
              to: headerDelta.to,
            })}
          </span>
        ) : null}
      </div>
      {diffs.map((diff, index) => (
        <MarkerDiffDetails
          key={diff.observationId ?? `diff:${index}`}
          diff={diff}
          showHeaderDelta={diffs.length > 1}
          t={t}
        />
      ))}
      {plainEvents.length > 0 ? (
        <ul className="space-y-1">
          {plainEvents.map((event, index) => {
            const Icon = markerIcons[event.kind];
            const text = event.label
              ? t("markerEvent", {
                  kind: kindName(event.kind),
                  label: event.label,
                })
              : event.kind === "audit"
                ? t("markerDetails.auditCheck")
                : kindName(event.kind);
            return (
              <li
                key={`${event.kind}:${event.label}:${index}`}
                className="text-foreground flex items-start gap-1.5"
              >
                <Icon
                  aria-hidden
                  className={cn(
                    "mt-0.5 size-3.5 shrink-0",
                    markerIconTone(event.kind),
                  )}
                />
                <span className="min-w-0 break-words leading-4">{text}</span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * Interactive row of site-event markers under the trend plot: one clickable icon per marked day
 * (or a clickable count pill when adjacent marked days sit too close together). Clicking any marker
 * opens a structured popover showing fixed issues, new issues, issue deltas, and site events.
 */
export function SeoTrendMarkerRow({
  rowRef,
  t,
  plottedChanges,
  markerSlots,
  markerIcons,
  day,
  fullDay,
  kindName,
}: SeoTrendMarkerRowProps) {
  return (
    <div ref={rowRef} className="relative z-10 h-6">
      {markerSlots.map(({ from, to, left, width }) => {
        const change = plottedChanges[from];
        const groupedChanges = plottedChanges.slice(from, to + 1);
        const isGroup = to > from;
        const totalEvents = groupedChanges.reduce(
          (sum, item) => sum + item.events.length,
          0,
        );
        const triggerLabel = isGroup
          ? t("markerDetails.markerGroupButton", {
              count: totalEvents,
              from: day(plottedChanges[from].date),
              to: day(plottedChanges[to].date),
            })
          : t("markerDetails.markerButton", { day: day(change.date) });
        const Icon = markerIcons[change.kind];

        return (
          <Popover key={change.date}>
            <PopoverTrigger asChild>
              {isGroup ? (
                <button
                  type="button"
                  data-testid="seo-trend-marker"
                  aria-label={triggerLabel}
                  className="text-foreground hover:bg-accent focus-visible:ring-ring focus-visible:ring-offset-background absolute top-0 inline-flex h-6 min-w-6 cursor-pointer items-center justify-center rounded-sm px-0.5 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
                  style={{ left, minWidth: width }}
                >
                  <span className="bg-muted inline-flex h-4 min-w-4 items-center justify-center rounded-sm px-1 text-center text-xs leading-4 font-medium whitespace-nowrap tabular-nums">
                    {to - from + 1}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="seo-trend-marker"
                  aria-label={triggerLabel}
                  className={cn(
                    "hover:bg-accent focus-visible:ring-ring focus-visible:ring-offset-background absolute top-0 inline-flex size-6 cursor-pointer items-center justify-center rounded-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-offset-2",
                    markerIconTone(change.kind),
                    change.kind !== "fixed" && "hover:text-foreground",
                  )}
                  style={{ left }}
                >
                  <Icon aria-hidden className="size-3.5" />
                </button>
              )}
            </PopoverTrigger>
            <PopoverContent
              side="top"
              align="center"
              sideOffset={6}
              collisionPadding={12}
              data-testid="seo-trend-marker-details"
              className="w-80 max-w-[calc(100vw-2rem)] p-3 text-xs"
            >
              <div className="max-h-72 divide-y overflow-y-auto">
                {groupedChanges.map((item) => (
                  <MarkerDaySection
                    key={item.date}
                    change={item}
                    t={t}
                    markerIcons={markerIcons}
                    fullDay={fullDay}
                    kindName={kindName}
                  />
                ))}
              </div>
            </PopoverContent>
          </Popover>
        );
      })}
    </div>
  );
}
