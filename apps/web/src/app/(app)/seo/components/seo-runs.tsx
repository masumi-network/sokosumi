"use client";

import { CalendarRange, ChevronDown } from "lucide-react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { type ReactNode, useId, useMemo, useRef, useState } from "react";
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
import { SeoRunBatchAlertLine } from "./seo-run-batch";
import { SeoRunCalendar } from "./seo-run-calendar";
import { SeoRunDayDialog } from "./seo-run-day";
import {
  seoRunActionChange,
  seoRunDiffOf,
  seoStopCheckId,
} from "./seo-run-diff-model";
import {
  SeoRunSelectedBar,
  type SeoRunSummaryPart,
} from "./seo-run-selected-bar";
import { SeoRunsLine } from "./seo-runs-line";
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
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const MINUTE_MS = 60_000;
/** The key of the stop that holds every event the page has. */
const WHOLE = "whole";

/**
 * The checks of the site over the tabs, in a compact card of their own: title, "Other dates" calendar and run
 * control on one header line; a single white card holding the timeline (with per-stop counts and direct 1-click
 * selection) plus a 1-line selected-check summary bar with View details. Closed, the card is one line: the summary
 * of the check in view and the Timeline control that opens the timeline in place. Standing
 * alerts appear below only for multi-site running, late, failed/partial, or needs-attention batches.
 */
export function SeoRuns({
  model,
  shown,
  startCompact,
  runButton,
  notice,
}: {
  model: SeoWorkspaceModel;
  /** The workspace decides once whether the line shows: it holds the date filter then. */
  shown: boolean;
  /** The card opens as one line. Only the reader's Timeline toggle changes it after that, also across tabs. */
  startCompact: boolean;
  /** The run of the page; none on the Agent tab while its setup card leads. */
  runButton?: ReactNode;
  /** Why the run is off: the last line of the card, next to the run it explains. */
  notice?: ReactNode;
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
  // Kept while the reader moves between tabs: the card stays as they left it.
  const [timelineOpen, setTimelineOpen] = useState(!startCompact);
  const lineShown = shown && timelineOpen;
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
  useScrollToEnd(
    line,
    `${days.length}:${running}:${next !== null}:${lineShown}`,
    {
      axis: "horizontal",
      enabled: days.length > 0 && lineShown,
    },
  );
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
  if (!shown && !runButton && !notice && !inlineAlerts.length) return null;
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
  // A net change in the count, against the stop before it. Two checks that cannot be compared (another market, other
  // pages) have no change to show: the details would say "Not comparable" next to it.
  const deltaOf = (day: string) => {
    const change = deltas[day];
    if (!change) return null;
    if (
      seoRunDiffOf(model.data, checkOf(day) ?? undefined)?.comparable === false
    )
      return null;
    return t("runs.deltaSince", {
      change: change.delta,
      day: dayOf(utcDay(change.since)),
    });
  };
  // What the stop of the day says, and what only the summary line says. With the timeline in view the line does
  // not repeat the stop.
  const stopParts: string[] = [];
  // A part marked wideOnly leaves the one line of a phone: three rows of summary would push the tabs down. View
  // details still says it.
  const extraParts: SeoRunSummaryPart[] = [];
  if (inView && !ranged && !model.invalidDates) {
    const selectedDeltaLabel = deltaOf(inView.day);
    // A check that cannot be compared with the one before says why, where its change would stand.
    const inViewDiff = seoRunDiffOf(
      model.data,
      checkOf(inView.day) ?? undefined,
    );
    if (inViewDiff?.comparable === false)
      extraParts.push({
        text: t("runs.notComparable", { reason: inViewDiff.reason ?? "other" }),
        wideOnly: true,
      });
    if (inView.actions !== null) {
      stopParts.push(t("runs.recommendations", { count: inView.actions }));
      if (selectedDeltaLabel) stopParts.push(selectedDeltaLabel);
      if (inView.issues !== null && inView.issues > 0) {
        extraParts.push({
          text: t("runs.ruleIssues", { count: inView.issues }),
          wideOnly: true,
        });
      }
    } else if (inView.pageCheckOnly && inView.issues !== null) {
      stopParts.push(
        inView.issues === 0
          ? t("runs.pageCheckClean")
          : t("runs.pageCheckIssues", { count: inView.issues }),
      );
      if (selectedDeltaLabel) stopParts.push(selectedDeltaLabel);
    } else if (inView.issues !== null) {
      stopParts.push(t("runs.ruleIssues", { count: inView.issues }));
      if (selectedDeltaLabel) stopParts.push(selectedDeltaLabel);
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
      extraParts.push({ text: pageCheckText });
    }
  }
  const selectedBar = (inline: boolean) => (
    <SeoRunSelectedBar
      className={inline ? "contents" : undefined}
      model={model}
      inView={inView}
      ranged={ranged}
      picked={picked}
      stopShown={!inline}
      latest={latest}
      rangeText={rangeText}
      rangeLabel={rangeOf(report, reportFormat)}
      wholeKey={WHOLE}
      detailsStop={detailsStop}
      hasDetails={hasDetails}
      previewDay={previewDay}
      detailsOpen={detailsOpen}
      rangeTrigger={rangeTrigger}
      selectedSummaryParts={
        inline
          ? [...stopParts.map((text) => ({ text })), ...extraParts]
          : // Under the open timeline the bar has room: every part stays on every width.
            extraParts.map(({ text }) => ({ text }))
      }
      dayOf={dayOf}
      stopNodes={(day) => stopOf(day).nodes}
      onChangePreview={changePreview}
      onOpenDetails={(day, trigger) => {
        returnTo.current = trigger;
        openDetails(day);
      }}
      t={t}
    />
  );
  // The one line of the card on every tab but Agent: the summary of the check in view, the timeline closed.
  const oneLine = shown && !lineShown;
  return (
    // Compact Variant A Checks block: title + Other dates + Run on one header row,
    // a single bordered white card holding the rich inline timeline + 1-line selected-check bar,
    // and an inline alert strip ONLY when a batch needs attention, runs multi-site, or failed before any stop.
    <section
      className={cn(HOLDER_CLASS, "flex min-w-0 flex-wrap items-center gap-2")}
    >
      {/* Under the audit name, the h1 of the page. */}
      <h2 id={titleId} className="px-2 py-1 text-sm font-semibold">
        {t("runs.label")}
      </h2>
      {/* The date controls form one group, the run apart from it; the group adds no box of its own. */}
      <div
        role={shown ? "group" : undefined}
        aria-labelledby={shown ? titleId : undefined}
        className="contents"
      >
        {shown ? (
          <button
            type="button"
            aria-expanded={timelineOpen}
            onClick={() => setTimelineOpen((open) => !open)}
            className="text-muted-foreground hover:text-foreground aria-expanded:text-foreground focus-visible:ring-ring hit-area inline-flex items-center gap-1 rounded-sm px-1.5 py-1 text-xs transition-colors outline-none focus-visible:ring-2"
          >
            {t("runs.timeline")}
            <ChevronDown
              aria-hidden
              className={cn(
                "size-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none",
                timelineOpen && "rotate-180",
              )}
            />
          </button>
        ) : null}
        {/* On the one line the Timeline toggle is the one way to pick a check; the calendar comes with the timeline. */}
        {lineShown ? (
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
        {/* Its summary and View details stand in the header line, between the dates and the run. */}
        {oneLine ? selectedBar(true) : null}
        {runButton ? (
          <div
            className={cn(
              "flex flex-wrap items-center gap-1",
              !oneLine && "ms-auto",
            )}
          >
            {runButton}
          </div>
        ) : null}
        {lineShown ? (
          <div
            className={cn(
              HOLDER_ITEM_CLASS,
              "min-w-0 basis-full overflow-hidden",
            )}
          >
            <div className="px-2 py-1">
              <SeoRunsLine
                model={model}
                line={line}
                newestRef={newestRef}
                stops={stops}
                countDays={countDays}
                deltaOf={deltaOf}
                actionChangeOf={(day) =>
                  seoRunActionChange(
                    seoRunDiffOf(model.data, checkOf(day) ?? undefined),
                  )
                }
                partialDays={partialDays}
                batches={batches}
                progress={progress}
                next={next}
                queuedPagesCount={queuedPagesCount}
                ranged={ranged}
                detailsOpen={detailsOpen}
                dayOf={(at) => dayOf(at)}
                stopNodes={(day) => stopOf(day).nodes}
                comparesAt={comparesAt}
                onOpenDetails={(day, trigger) => {
                  returnTo.current = trigger;
                  openDetails(day);
                }}
                t={t}
              />
            </div>
            {selectedBar(false)}
          </div>
        ) : null}
      </div>
      {/* On the closed one line the notice waits for the open timeline: it is setup, not news, and on a
          phone it would take three more rows on every tab. Screen readers keep it, with its id for the run's
          description. */}
      {notice ? (
        <div
          className={cn(
            "text-muted-foreground basis-full px-2 text-xs",
            oneLine && "sr-only",
          )}
        >
          {notice}
        </div>
      ) : null}
      {/* Inline status/alert strip ONLY for batches that need attention, run multi-site, or failed before any stop. */}
      {/* One outlined list for every alert, so two alerts share one width; the start time tells two of them apart, also on one day. */}
      {inlineAlerts.length ? (
        <div
          className={cn(
            HOLDER_ITEM_CLASS,
            "divide-border basis-full divide-y overflow-hidden",
          )}
        >
          {inlineAlerts.map((batch) => (
            <SeoRunBatchAlertLine
              key={`${model.viewerKey}:${batch.id}`}
              batch={batch}
              day={
                inlineAlerts.length > 1
                  ? reportFormat.dateTime(batch.startedAt, "dateTime")
                  : undefined
              }
              onDetails={(trigger) => {
                returnTo.current = trigger;
                openBatchDetails(batch);
              }}
            />
          ))}
        </div>
      ) : null}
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
