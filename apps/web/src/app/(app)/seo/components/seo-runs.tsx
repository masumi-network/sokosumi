"use client";

import { CalendarRange, CircleAlert, Loader2 } from "lucide-react";
import Link from "next/link";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { type ReactNode, useId, useMemo, useRef, useState } from "react";
import { taskHref } from "@/app/tasks/utils/task-href";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { useScrollChildIntoViewX } from "@/hooks/effects/use-scroll-child-into-view-x";
import { useScrollToEnd } from "@/hooks/effects/use-scroll-to-end";
import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { SeoReportFiles } from "./seo-report-files";
import { SEO_TASK_LINK_CLASS, SeoRunBatchAlertLine } from "./seo-run-batch";
import { SeoRunCalendar } from "./seo-run-calendar";
import { SeoRunDayDialog, SeoRunDayHover } from "./seo-run-day";
import { seoRunDiffOf, seoStopCheckId } from "./seo-run-diff-model";
import { SeoRunSelectedBar } from "./seo-run-selected-bar";
import {
  type SeoRunBatch,
  seoNextScheduledCheck,
  seoRunBatches,
  seoRunBatchesInView,
  seoRunBatchPartialDays,
  seoRunCountDays,
  seoRunDayDeltas,
  seoRunDays,
  seoRunInlineAlerts,
  seoStopRuleCheck,
} from "./seo-runs-model";
import { seoRunProgress } from "./seo-setup-model";
import { seoStops } from "./seo-timeline-model";
import type { SeoReportFileProps } from "./use-seo-report-files";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const MINUTE_MS = 60_000;
/** The key of the stop that holds every event the page has. */
const WHOLE = "whole";
/** One stop of the timeline. The line runs through the middle of its dot, 16 px from the top. */
const STOP_CLASS =
  "relative flex min-w-28 flex-1 self-stretch flex-col items-center text-center";
const LINE_CLASS = "absolute top-4 h-0 border-t";
/** A day of the line: muted, bright while pressed. Clicking selects directly without an intermediate popup. */
const STOP_BUTTON_CLASS =
  "group text-muted-foreground hover:text-foreground hover:bg-card-background aria-pressed:bg-card-background aria-pressed:text-foreground focus-visible:ring-ring press relative flex min-h-18 w-full max-w-28 flex-1 flex-col items-center justify-start rounded-md border border-transparent px-3 py-2.5 transition-colors outline-none focus-visible:ring-2 aria-pressed:border-border aria-pressed:font-medium aria-pressed:shadow-xs";

/**
 * The checks of the site over the tabs, in a compact card of their own: title, "Other dates" calendar, reports, and
 * run control on one header line; a single white card holding the timeline (with per-stop counts and direct 1-click
 * selection) plus a 1-line selected-check summary bar with View details and Open report actions. Standing alerts
 * appear below only for multi-site running, late, failed/partial, or needs-attention batches.
 */
export function SeoRuns({
  model,
  shown,
  runButton,
  versions,
}: {
  model: SeoWorkspaceModel;
  /** The workspace decides once whether the line shows: it holds the date filter then. */
  shown: boolean;
  /** The run of the page; none on the Agent tab while its setup card leads. */
  runButton?: ReactNode;
  versions: SeoReportFileProps["versions"];
}) {
  const t = useTranslations("App.Seo");
  const format = useFormatter();
  const report = useSeoResultTranslations("App.Seo");
  const reportFormat = useSeoResultFormatter();
  const now = useNow({ updateInterval: MINUTE_MS });
  const { days, picked, checkDays, rangeCheck } = seoRunDays(
    model.data,
    model.filters,
  );
  // The stop (or standalone alert batch) whose details are open in the dialog.
  // Kept while closing so content does not empty while the dialog fades.
  const [detailsDay, setDetailsDay] = useState<string | null>(null);
  const [detailsBatchId, setDetailsBatchId] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const openDetails = (day: string) => {
    setDetailsDay(day);
    setDetailsBatchId(null);
    setDetailsOpen(true);
  };
  const openBatchDetails = (batch: SeoRunBatch) => {
    const matchedDay = batch.days.find((d) => stopsByDay.has(d)) ?? null;
    setDetailsDay(matchedDay);
    setDetailsBatchId(batch.id);
    setDetailsOpen(true);
  };
  const [previewDay, setPreviewDay] = useState<string | null>(null);
  const rangeTrigger = useRef<HTMLButtonElement>(null);
  function changePreview(day: string, open: boolean) {
    setPreviewDay((current) => (open ? day : current === day ? null : current));
  }
  // Core sends the events of the period in view only: with an older day picked, the newer stops hold nothing, so
  // their preview can still offer to load the day.
  // The stops the row shows: the oldest of them also holds the older days. The key stands for days, a new array
  // each render. One more stop holds every event the page has: the details of a range the reader set, where Core
  // sends the events of the range only.
  const shownDaysKey = days.map(({ day }) => day).join(",");
  const stopsByDay = useMemo(
    () =>
      new Map([
        ...seoStops(model.data, shownDaysKey ? shownDaysKey.split(",") : []),
        ...seoStops(model.data, [WHOLE]),
      ]),
    [model.data, shownDaysKey],
  );
  if (previewDay && !stopsByDay.has(previewDay)) setPreviewDay(null);
  const stopOf = (day: string) =>
    stopsByDay.get(day) ?? { after: null, newest: false, nodes: [] };
  // The button the details came from: the stop of the card, which is gone when the dialog closes, or the footer button.
  const returnTo = useRef<HTMLElement | null>(null);
  const progress = seoRunProgress(model.data, now);
  // The way back unmounts with its line: focus moves to the newest entry.
  const newestRef = useRef<HTMLButtonElement>(null);
  const line = useRef<HTMLOListElement>(null);
  const pickedDay = picked ? model.filters.to : null;
  const running = Boolean(progress);
  const titleId = useId();
  const next = shown ? seoNextScheduledCheck(model.data.monitors, now) : null;
  // On a phone the line scrolls sideways: its right end starts in view, with the newest day.
  useScrollToEnd(line, `${days.length}:${running}:${next !== null}`, {
    axis: "horizontal",
    enabled: days.length > 0,
  });
  // A picked older day comes into view; a pick already in view does not move the line.
  useScrollChildIntoViewX(
    line,
    () =>
      pickedDay
        ? line.current?.querySelector<HTMLElement>(
            `time[datetime="${pickedDay}"]`,
          )
        : null,
    pickedDay,
  );
  const showReports =
    versions.length > 0 ||
    (model.updating &&
      (model.data.observations.some((row) => row.sourceTaskId) ||
        model.data.analyses.some((row) => row.taskId)));
  const inView = days.find((entry) => entry.selected);
  const batches = seoRunBatches(model.data, now);
  // A request of focus pages is one entry: its day says so where one of its checks failed.
  const partialDays = seoRunBatchPartialDays(batches);
  // A batch whose checks all failed saved no run: the card still shows it, also before the first run.
  const batchesInView = seoRunBatchesInView(batches, {
    day: inView?.day,
    latest: !model.filters.from && !model.filters.to,
    from: model.filters.from,
    to: model.filters.to,
  });
  const inlineAlerts = seoRunInlineAlerts(batchesInView);
  if (!shown && !runButton && !showReports && !inlineAlerts.length) return null;
  const dayOf = (at: Date, formatter = format) =>
    // The day of the filter: a run late in the evening west of UTC is on the next day.
    formatter.dateTime(at, { month: "short", day: "numeric", timeZone: "UTC" });
  const stops = days.toReversed();
  const countDays = seoRunCountDays(days);
  const deltas = seoRunDayDeltas(days);
  const runningBatch = batches.find((batch) => batch.state === "running");
  const queuedPagesCount =
    runningBatch?.audits.length && runningBatch.pageCheck?.pageUrls.length
      ? runningBatch.pageCheck.pageUrls.length
      : 0;
  const selectedDayBatches = inView
    ? batches.filter((batch) => batch.days.includes(inView.day))
    : [];
  const selectedPageCheck = selectedDayBatches.find(
    (batch) => batch.pageCheck && batch.pageCheck.issues !== null,
  )?.pageCheck;
  const detailsBatch = detailsBatchId
    ? (batches.find((batch) => batch.id === detailsBatchId) ?? null)
    : null;
  const detailsBatches = detailsBatch
    ? [detailsBatch]
    : detailsDay === WHOLE
      ? batchesInView
      : detailsDay
        ? batches.filter((batch) => batch.days.includes(detailsDay))
        : [];
  const { from, to } = model.filters;
  // A range the reader set in the calendar: no one check is in view then.
  const ranged = Boolean(from || (to && !picked));
  const utcDay = (day: string) => new Date(`${day}T00:00:00Z`);
  // A refetch can take the open stop/batch off the row: the dialog closes with it.
  const details = detailsDay ? stopsByDay.get(detailsDay) : undefined;
  if (detailsOpen && !details && !detailsBatch) setDetailsOpen(false);
  if (previewDay === WHOLE && !ranged) setPreviewDay(null);
  // The stop whose details the footer opens: the day in view, or every event of a range.
  const detailsStop =
    !shown || model.invalidDates ? undefined : ranged ? WHOLE : inView?.day;
  // The check a stop compares: the newest page check of its day or range, else of its days, else any check.
  const checkOf = (stop: string) => {
    if (stop === WHOLE)
      return rangeCheck ?? seoStopCheckId(stopOf(WHOLE).nodes);
    const entry = days.find((item) => item.day === stop);
    const { after, newest } = stopOf(stop);
    return (
      entry?.check ??
      seoStopRuleCheck(model.data, after, newest ? null : stop) ??
      entry?.latest
    );
  };
  // A stop with no events can still hold a check that was stored after it: its comparison is worth opening.
  const comparesAt = (stop: string) =>
    Boolean(seoRunDiffOf(model.data, checkOf(stop) ?? undefined));
  const hasDetails = detailsStop
    ? stopOf(detailsStop).nodes.length > 0 ||
      comparesAt(detailsStop) ||
      (detailsStop === WHOLE
        ? batchesInView.length > 0
        : selectedDayBatches.length > 0)
    : false;
  // An invalid date in the address names no range: the line gives the way back alone.
  const rangeOf = (label = t, formatter = format) =>
    !ranged || model.invalidDates
      ? null
      : from
        ? label("runs.shown", {
            range: formatter.dateTimeRange(
              utcDay(from),
              to ? utcDay(to) : now,
              {
                month: "short",
                day: "numeric",
                timeZone: "UTC",
              },
            ),
          })
        : label("runs.shownUntil", { day: dayOf(utcDay(to ?? ""), formatter) });
  const rangeText = rangeOf();
  const latest = (
    <button
      type="button"
      className="text-foreground focus-visible:ring-ring hit-area rounded-sm underline underline-offset-4 outline-none focus-visible:ring-2"
      onClick={() => {
        newestRef.current?.focus();
        void model.setFilters({ from: null, to: null });
      }}
    >
      {t("runs.latest")}
    </button>
  );
  const selectedSummaryParts: string[] = [];
  const formatDelta = (delta: number | undefined) => {
    if (!delta) return null;
    return delta > 0
      ? t("runs.deltaNew", { count: delta })
      : t("runs.deltaFixed", { count: Math.abs(delta) });
  };
  if (inView && !ranged && !model.invalidDates) {
    const selectedDeltaLabel = formatDelta(deltas[inView.day]);
    if (inView.actions !== null) {
      selectedSummaryParts.push(
        t("runs.actionsToFixLong", { count: inView.actions }),
      );
      if (selectedDeltaLabel) selectedSummaryParts.push(selectedDeltaLabel);
      if (inView.issues !== null && inView.issues > 0) {
        selectedSummaryParts.push(
          t("runs.ruleIssues", { count: inView.issues }),
        );
      }
    } else if (inView.pageCheckOnly && inView.issues !== null) {
      selectedSummaryParts.push(
        inView.issues === 0
          ? t("runs.pageCheckClean")
          : t("runs.pageCheckIssues", { count: inView.issues }),
      );
      if (selectedDeltaLabel) selectedSummaryParts.push(selectedDeltaLabel);
    } else if (inView.issues !== null) {
      selectedSummaryParts.push(t("runs.ruleIssues", { count: inView.issues }));
      if (selectedDeltaLabel) selectedSummaryParts.push(selectedDeltaLabel);
    }
    if (
      !inView.pageCheckOnly &&
      selectedPageCheck &&
      selectedPageCheck.issues !== null
    ) {
      const pageCheckText = [
        t("runs.pageCheckSummary", { count: selectedPageCheck.issues }),
        selectedPageCheck.pageUrls.length
          ? t("runs.pageCheckPages", {
              count: selectedPageCheck.pageUrls.length,
            })
          : null,
      ]
        .filter(Boolean)
        .join(" · ");
      selectedSummaryParts.push(pageCheckText);
    }
  }
  return (
    // Compact Variant A Checks block: title + Other dates + Reports + Run on one header row,
    // a single bordered white card holding the rich inline timeline + 1-line selected-check bar,
    // and an inline alert strip ONLY when a batch needs attention, runs multi-site, or failed before any stop.
    <section
      className={cn(HOLDER_CLASS, "flex min-w-0 flex-wrap items-center gap-2")}
    >
      {/* Under the audit name, the h2 of the page. */}
      <h3 id={titleId} className="px-2 py-1 text-sm font-semibold">
        {t("runs.label")}
      </h3>
      {/* The date controls form one group, the run apart from it; the group adds no box of its own. */}
      <div
        role={shown ? "group" : undefined}
        aria-labelledby={shown ? titleId : undefined}
        className="contents"
      >
        {shown ? (
          <SeoRunCalendar
            model={model}
            checkDays={checkDays}
            shownDay={model.invalidDates || from ? undefined : inView?.day}
          >
            <button
              type="button"
              data-active={ranged}
              className="text-muted-foreground hover:text-foreground data-[state=open]:text-foreground data-[active=true]:text-foreground focus-visible:ring-ring hit-area inline-flex items-center gap-1 rounded-sm px-1.5 py-1 text-xs transition-colors outline-none focus-visible:ring-2"
            >
              <CalendarRange aria-hidden className="size-3.5" />
              {t("runs.dates")}
            </button>
          </SeoRunCalendar>
        ) : null}
        {showReports || runButton ? (
          <div className="ms-auto flex flex-wrap items-center gap-1">
            {showReports ? (
              <SeoReportFiles
                key={model.viewerKey}
                versions={versions}
                model={model}
              />
            ) : null}
            {runButton}
          </div>
        ) : null}
        {shown ? (
          <div
            className={cn(
              HOLDER_ITEM_CLASS,
              "min-w-0 basis-full overflow-hidden",
            )}
          >
            <div className="px-2 py-1">
              <ol
                ref={line}
                role="list"
                // On a phone the line scrolls sideways in itself, without a scroll track. The days come in from the oldest.
                className="app-scrollbar stagger scroll-edge-x -mx-1 -mb-1 flex min-w-0 flex-1 overflow-x-auto p-1 text-sm max-sm:supports-[animation-timeline:scroll()]:[scrollbar-width:none]"
                onKeyDown={(event) => {
                  if (
                    event.key !== "ArrowLeft" &&
                    event.key !== "ArrowRight" &&
                    event.key !== "Home" &&
                    event.key !== "End"
                  ) {
                    return;
                  }
                  const buttons = Array.from(
                    event.currentTarget.querySelectorAll<HTMLButtonElement>(
                      "li button[aria-pressed]",
                    ),
                  );
                  const currentButton =
                    event.target instanceof Element
                      ? event.target.closest<HTMLButtonElement>(
                          "button[aria-pressed]",
                        )
                      : null;
                  const currentIndex = currentButton
                    ? buttons.indexOf(currentButton)
                    : -1;
                  if (currentIndex === -1 || buttons.length < 2) return;
                  event.preventDefault();
                  const nextIndex =
                    event.key === "ArrowLeft"
                      ? Math.max(0, currentIndex - 1)
                      : event.key === "ArrowRight"
                        ? Math.min(buttons.length - 1, currentIndex + 1)
                        : event.key === "Home"
                          ? 0
                          : buttons.length - 1;
                  buttons[nextIndex]?.focus();
                }}
              >
                {stops.map((entry, index) => {
                  const deltaLabel = formatDelta(deltas[entry.day]);
                  const showMetric = countDays.has(entry.day);
                  const stopMetricLabel = !showMetric
                    ? null
                    : entry.actions !== null
                      ? t("runs.actionsToFix", { count: entry.actions })
                      : entry.pageCheckOnly && entry.issues !== null
                        ? entry.issues === 0
                          ? t("runs.pageCheckClean")
                          : t("runs.pageCheckIssues", { count: entry.issues })
                        : entry.issues !== null
                          ? t("runs.ruleIssues", {
                              count: entry.issues,
                            })
                          : null;
                  return (
                    <li key={entry.day} className={STOP_CLASS}>
                      {index > 0 ? (
                        <span
                          aria-hidden
                          className={cn(
                            LINE_CLASS,
                            "border-border right-1/2 left-0",
                          )}
                        />
                      ) : null}
                      {/* The line runs on to a later day, or dashed to the check in flight or the next scheduled one: those
                      are not done. */}
                      {index < stops.length - 1 || running || next ? (
                        <span
                          aria-hidden
                          className={cn(
                            LINE_CLASS,
                            "border-border right-0 left-1/2",
                            index === stops.length - 1 && "border-dashed",
                          )}
                        />
                      ) : null}
                      <SeoRunDayHover
                        workspace={model.data}
                        day={dayOf(entry.at)}
                        nodes={stopOf(entry.day).nodes}
                        issues={entry.issues}
                        actions={entry.actions}
                        pageCheckOnly={entry.pageCheckOnly}
                        hasComparison={comparesAt(entry.day)}
                        pinned={false}
                        allowHover={!detailsOpen}
                        directSelect
                        previewLabel={t("runs.previewOf", {
                          day: dayOf(entry.at),
                        })}
                        onPinnedChange={() => {}}
                        onSelectDay={
                          entry.selected && !ranged
                            ? undefined
                            : () =>
                                void model.setFilters({
                                  from: null,
                                  to: entry.newest ? null : entry.day,
                                })
                        }
                        selectLabel={t("runs.showDay", {
                          day: dayOf(entry.at),
                        })}
                        onDetails={() => {
                          returnTo.current =
                            line.current
                              ?.querySelector(`time[datetime="${entry.day}"]`)
                              ?.closest("button") ?? null;
                          openDetails(entry.day);
                        }}
                      >
                        <button
                          ref={entry.newest ? newestRef : undefined}
                          type="button"
                          aria-pressed={entry.selected}
                          className={STOP_BUTTON_CLASS}
                          onClick={(event) => {
                            if (entry.selected && !ranged) {
                              if (
                                stopOf(entry.day).nodes.length > 0 ||
                                comparesAt(entry.day) ||
                                batches.some((batch) =>
                                  batch.days.includes(entry.day),
                                )
                              ) {
                                returnTo.current = event.currentTarget;
                                openDetails(entry.day);
                              }
                              return;
                            }
                            void model.setFilters({
                              from: null,
                              to: entry.newest ? null : entry.day,
                            });
                          }}
                        >
                          <span
                            aria-hidden
                            className={cn(
                              // The ring in the page colour cuts the line around the dot.
                              "ring-background group-hover:ring-card-background group-aria-pressed:ring-card-background mb-1 size-2.5 rounded-full ring-4 transition-colors duration-150 motion-reduce:transition-none",
                              entry.selected || entry.inRange
                                ? "bg-foreground"
                                : "bg-muted-foreground group-hover:bg-foreground",
                            )}
                          />
                          <time
                            dateTime={entry.day}
                            className="whitespace-nowrap"
                          >
                            {dayOf(entry.at)}
                          </time>
                          {entry.inRange ? (
                            <span className="sr-only">{t("runs.inRange")}</span>
                          ) : null}
                          {stopMetricLabel ? (
                            <span className="text-muted-foreground group-aria-pressed:text-foreground text-xs font-normal tabular-nums">
                              {stopMetricLabel}
                            </span>
                          ) : (
                            <span className="text-muted-foreground text-xs font-normal">
                              {t("runs.stopKind", { kind: entry.kind })}
                            </span>
                          )}
                          {stopMetricLabel && deltaLabel ? (
                            <span className="text-muted-foreground text-2xs font-normal tabular-nums">
                              {deltaLabel}
                            </span>
                          ) : null}
                          {entry.scheduled ? (
                            <span className="text-muted-foreground text-xs font-normal">
                              {t("runs.scheduled")}
                            </span>
                          ) : null}
                          {partialDays.has(entry.day) ? (
                            <span className="text-muted-foreground text-xs font-normal">
                              {t("runs.batch.partial")}
                            </span>
                          ) : null}
                        </button>
                      </SeoRunDayHover>
                    </li>
                  );
                })}
                {progress ? (
                  <li className={STOP_CLASS}>
                    {stops.length ? (
                      // Dashed: the run is not done.
                      <span
                        aria-hidden
                        className={cn(
                          LINE_CLASS,
                          "border-border right-1/2 left-0 border-dashed",
                        )}
                      />
                    ) : null}
                    {next ? (
                      <span
                        aria-hidden
                        className={cn(
                          LINE_CLASS,
                          "border-border right-0 left-1/2 border-dashed",
                        )}
                      />
                    ) : null}
                    <span
                      className={cn(
                        "relative flex min-h-18 flex-1 flex-col items-center justify-start border border-transparent px-3 py-2.5",
                        progress.queued && "text-muted-foreground",
                      )}
                    >
                      {progress.needsAttention ? (
                        // The Task waits for its owner: no spinner, because nothing moves until the owner answers.
                        // Yellow is a fill under a dark glyph: as text on white it does not show.
                        <CircleAlert
                          aria-hidden
                          className="bg-semantic-warning text-semantic-warning-foreground -mt-[3px] mb-[1px] size-4 rounded-full"
                        />
                      ) : progress.queued ? (
                        // Accepted, not started: a hollow dashed dot, no spinner and no estimate.
                        <span
                          aria-hidden
                          className="border-muted-foreground bg-background ring-background mb-1 size-2.5 rounded-full border border-dashed ring-4"
                        />
                      ) : (
                        <Loader2
                          aria-hidden
                          className="bg-background -mt-[3px] mb-[1px] size-4 animate-spin rounded-full motion-reduce:animate-pulse"
                        />
                      )}
                      {progress.needsAttention
                        ? t("setup.checkAttentionBadge")
                        : progress.queued
                          ? t("runs.queued")
                          : t("runs.running")}
                      {progress.needsAttention && progress.taskId ? (
                        <Link
                          href={taskHref({
                            id: progress.taskId,
                            identifier: null,
                            name: "",
                          })}
                          className={cn(SEO_TASK_LINK_CLASS, "text-xs")}
                        >
                          {t("openTask")}
                        </Link>
                      ) : null}
                      {progress.minutesLeft || progress.late ? (
                        <span className="text-muted-foreground text-xs">
                          {progress.minutesLeft
                            ? t("runs.left", { minutes: progress.minutesLeft })
                            : t("runs.late")}
                        </span>
                      ) : queuedPagesCount > 0 ? (
                        <span className="text-muted-foreground text-xs">
                          {t("runs.queuedSummary", { pages: queuedPagesCount })}
                        </span>
                      ) : null}
                    </span>
                  </li>
                ) : null}
                {next ? (
                  // The next check a schedule starts: an open dot at the dashed end, not a day to pick.
                  <li className={STOP_CLASS}>
                    <span
                      aria-hidden
                      className={cn(
                        LINE_CLASS,
                        "border-border right-1/2 left-0 border-dashed",
                      )}
                    />
                    <span className="text-muted-foreground relative flex min-h-18 flex-1 flex-col items-center justify-start border border-transparent px-3 py-2.5">
                      <span
                        aria-hidden
                        className="border-muted-foreground bg-background ring-background mb-1 size-2.5 rounded-full border ring-4"
                      />
                      {/* The UTC day, as on every stop: a local day could read as the day of the newest check. */}
                      <time dateTime={next.toISOString().slice(0, 10)}>
                        {dayOf(next)}
                      </time>
                      <span className="text-xs">{t("runs.next")}</span>
                    </span>
                  </li>
                ) : null}
              </ol>
            </div>
            <SeoRunSelectedBar
              model={model}
              inView={inView}
              ranged={ranged}
              picked={picked}
              latest={latest}
              rangeText={rangeText}
              rangeLabel={rangeOf(report, reportFormat)}
              wholeKey={WHOLE}
              detailsStop={detailsStop}
              hasDetails={hasDetails}
              previewDay={previewDay}
              detailsOpen={detailsOpen}
              rangeTrigger={rangeTrigger}
              selectedSummaryParts={selectedSummaryParts}
              dayOf={dayOf}
              stopNodes={(day) => stopOf(day).nodes}
              onChangePreview={changePreview}
              onOpenDetails={(day, trigger) => {
                returnTo.current = trigger;
                openDetails(day);
              }}
              t={t}
            />
          </div>
        ) : null}
      </div>
      {/* Inline status/alert strip ONLY for batches that need attention, run multi-site, or failed before any stop. */}
      {inlineAlerts.map((batch) => (
        <SeoRunBatchAlertLine
          key={`${model.viewerKey}:${batch.id}`}
          batch={batch}
          onDetails={(trigger) => {
            returnTo.current = trigger;
            openBatchDetails(batch);
          }}
        />
      ))}
      <SeoRunDayDialog
        workspace={model.data}
        open={detailsOpen}
        title={
          detailsDay === WHOLE
            ? report("runs.details")
            : detailsDay
              ? dayOf(utcDay(detailsDay), reportFormat)
              : detailsBatch
                ? dayOf(utcDay(detailsBatch.day), reportFormat)
                : ""
        }
        description={
          details?.after
            ? report("runs.since", {
                day: dayOf(utcDay(details.after), reportFormat),
              })
            : detailsDay === WHOLE && rangeText
              ? (rangeOf(report, reportFormat) ?? "")
              : details?.newest
                ? report("runs.sinceAll")
                : details
                  ? report("runs.sinceStart")
                  : ""
        }
        nodes={details?.nodes ?? []}
        batches={detailsBatches}
        model={model}
        checkId={detailsDay ? checkOf(detailsDay) : undefined}
        onClose={() => setDetailsOpen(false)}
        onCloseAutoFocus={(event) => {
          // The dialog has no trigger: without a button to go back to, focus goes to the newest stop.
          event.preventDefault();
          (returnTo.current?.isConnected
            ? returnTo.current
            : newestRef.current
          )?.focus();
        }}
      />
    </section>
  );
}
