"use client";

import { CircleAlert, Loader2 } from "lucide-react";
import Link from "next/link";
import type { useTranslations } from "next-intl";
import type { ComponentProps, RefObject } from "react";
import { taskHref } from "@/app/tasks/utils/task-href";
import { cn } from "@/lib/utils";
import { SEO_TASK_LINK_CLASS } from "./seo-run-batch";
import { SeoRunDayHover } from "./seo-run-day";
import type { SeoRunBatch, SeoRunDay } from "./seo-runs-model";
import { type seoRunProgress } from "./seo-setup-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * One stop of the timeline: a one-line pill, so the whole line is one row high. The line runs behind the pills,
 * through their middle; a pill's fill cuts it. Every label stays on one line: a stop is at least as wide as its
 * label. A wide line with many stops shares the room, then scrolls.
 */
const STOP_CLASS = "flex min-w-max flex-1 items-center first:flex-none";
const LINE_CLASS = "border-border h-0 min-w-4 flex-1 border-t";
/** A day of the line: muted, bright while pressed. Clicking selects directly without an intermediate popup. */
const STOP_BUTTON_CLASS =
  "group text-muted-foreground hover:text-foreground hover:bg-card-background aria-pressed:bg-card-background aria-pressed:text-foreground focus-visible:ring-ring press flex h-7 min-w-max items-center gap-1.5 rounded-full border border-transparent px-2.5 whitespace-nowrap transition-colors outline-none focus-visible:ring-2 aria-pressed:font-medium max-sm:min-h-11";

/** The new or solved count beside a stop's count. */
const TAG_CLASS = "text-2xs font-normal whitespace-nowrap tabular-nums";
/** A stop that is not a day to pick: the check in flight, or the next scheduled one. */
const STATIC_STOP_CLASS =
  "flex h-7 items-center gap-1.5 rounded-full px-2.5 whitespace-nowrap";

type HoverNodes = ComponentProps<typeof SeoRunDayHover>["nodes"];

/**
 * The days of the Checks timeline, oldest on the left: one stop per check with its count and the change since the
 * stop before, then the check in flight and the next scheduled one.
 */
export function SeoRunsLine({
  model,
  line,
  newestRef,
  stops,
  countDays,
  actionChangeOf,
  partialDays,
  batches,
  progress,
  next,
  queuedPagesCount,
  ranged,
  detailsOpen,
  dayOf,
  stopNodes,
  comparesAt,
  onOpenDetails,
  t,
}: {
  model: SeoWorkspaceModel;
  line: RefObject<HTMLOListElement | null>;
  newestRef: RefObject<HTMLButtonElement | null>;
  /** The days, oldest first. */
  stops: SeoRunDay[];
  countDays: Set<string>;
  /** The change in the count since the stop before, as words; null when it is none or not comparable. */
  /** New and solved recommendations against the check before; null where none or not comparable. */
  actionChangeOf: (
    day: string,
  ) => { newCount: number; solvedCount: number } | null;
  partialDays: Set<string>;
  batches: SeoRunBatch[];
  progress: ReturnType<typeof seoRunProgress>;
  next: Date | null;
  queuedPagesCount: number;
  ranged: boolean;
  detailsOpen: boolean;
  dayOf: (at: Date) => string;
  stopNodes: (day: string) => HoverNodes;
  comparesAt: (day: string) => boolean;
  onOpenDetails: (day: string, trigger: HTMLElement | null) => void;
  t: ReturnType<typeof useTranslations<"App.Seo">>;
}) {
  const starting = progress && "starting" in progress && progress.starting;
  return (
    <ol
      ref={line}
      role="list"
      // Positioned, so a stop's screen-reader text scrolls inside the line and does not widen the page.
      // On a phone the line scrolls sideways in itself, without a scroll track. The days come in from the oldest. A wide line hides the track too: it shares its row with the summary, and its edges fade where a day is cut.
      className="app-scrollbar stagger scroll-edge-x relative flex min-w-0 flex-[1_1_28rem] overflow-x-auto px-0.5 py-1 text-sm supports-[animation-timeline:scroll()]:[scrollbar-width:none]"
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
            ? event.target.closest<HTMLButtonElement>("button[aria-pressed]")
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
        const showMetric = countDays.has(entry.day);
        // Tags only beside "N recommendations": other stops count something else.
        const actionChange =
          showMetric && entry.actions !== null
            ? actionChangeOf(entry.day)
            : null;
        const stopMetricLabel = !showMetric
          ? null
          : entry.actions !== null
            ? t("runs.recommendations", { count: entry.actions })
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
            {index > 0 ? <span aria-hidden className={LINE_CLASS} /> : null}
            {/* The line runs on to a later day, or dashed to the check in flight or the next scheduled one: those
            are not done. Each stop draws only the line that leads to it, so the dashed part belongs to those two. */}
            <SeoRunDayHover
              workspace={model.data}
              day={dayOf(entry.at)}
              nodes={stopNodes(entry.day)}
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
              onDetails={() =>
                onOpenDetails(
                  entry.day,
                  line.current
                    ?.querySelector(`time[datetime="${entry.day}"]`)
                    ?.closest("button") ?? null,
                )
              }
            >
              <button
                ref={entry.newest ? newestRef : undefined}
                type="button"
                aria-pressed={entry.selected}
                className={STOP_BUTTON_CLASS}
                onClick={(event) => {
                  if (entry.selected && !ranged) {
                    if (
                      stopNodes(entry.day).length > 0 ||
                      comparesAt(entry.day) ||
                      batches.some((batch) => batch.days.includes(entry.day))
                    ) {
                      onOpenDetails(entry.day, event.currentTarget);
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
                    "size-2 shrink-0 rounded-full transition-colors duration-150 motion-reduce:transition-none",
                    // A check that is no full audit has a hollow dot: its kind is in the name, not on the line.
                    entry.kind === "audit_full"
                      ? entry.selected || entry.inRange
                        ? "bg-foreground group-aria-pressed:ring-border group-aria-pressed:ring-4"
                        : "bg-muted-foreground group-hover:bg-foreground"
                      : entry.selected || entry.inRange
                        ? "border-foreground border-2"
                        : "border-muted-foreground group-hover:border-foreground border-2",
                  )}
                />
                <time dateTime={entry.day} className="whitespace-nowrap">
                  {dayOf(entry.at)}
                </time>
                {entry.inRange ? (
                  <span className="sr-only">{t("runs.inRange")}</span>
                ) : null}
                {stopMetricLabel && entry.actions !== null ? (
                  // The count alone, and only on the picked day: a count on every stop crowds the line. The hover
                  // preview and the name say what it counts.
                  <span className="text-muted-foreground group-aria-pressed:text-foreground text-xs font-normal tabular-nums">
                    <span
                      aria-hidden
                      className="hidden group-aria-pressed:inline"
                    >
                      {entry.actions}
                    </span>
                    <span className="sr-only">{stopMetricLabel}</span>
                  </span>
                ) : stopMetricLabel ? (
                  <span className="text-muted-foreground group-aria-pressed:text-foreground text-xs font-normal whitespace-nowrap tabular-nums">
                    {stopMetricLabel}
                  </span>
                ) : (
                  // The hollow dot shows the kind; the picked day spells it out.
                  <span className="text-muted-foreground sr-only text-xs font-normal group-aria-pressed:not-sr-only">
                    {t("runs.stopKind", { kind: entry.kind })}
                  </span>
                )}
                {actionChange?.newCount ? (
                  <span
                    data-stop-tag
                    className={cn(TAG_CLASS, "text-foreground")}
                  >
                    <span aria-hidden>
                      {t("runs.actionsNew", { count: actionChange.newCount })}
                    </span>
                    <span className="sr-only">
                      {t("runs.actionsNewLabel", {
                        count: actionChange.newCount,
                      })}
                    </span>
                  </span>
                ) : null}
                {actionChange?.solvedCount ? (
                  <span
                    data-stop-tag
                    className={cn(TAG_CLASS, "text-status-success")}
                  >
                    <span aria-hidden>
                      {t("runs.actionsSolved", {
                        count: actionChange.solvedCount,
                      })}
                    </span>
                    <span className="sr-only">
                      {t("runs.actionsSolvedLabel", {
                        count: actionChange.solvedCount,
                      })}
                    </span>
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
            <span aria-hidden className={cn(LINE_CLASS, "border-dashed")} />
          ) : null}
          <span
            // The late state shows as a colour only: the pointer gets its words too.
            title={
              progress.late && !progress.minutesLeft
                ? t("runs.late")
                : undefined
            }
            className={cn(
              STATIC_STOP_CLASS,
              progress.queued && "text-muted-foreground",
            )}
          >
            {progress.needsAttention ? (
              // The Task waits for its owner: no spinner, because nothing moves until the owner answers.
              // Yellow is a fill under a dark glyph: as text on white it does not show.
              <CircleAlert
                aria-hidden
                className="bg-semantic-warning text-semantic-warning-foreground size-4 shrink-0 rounded-full"
              />
            ) : progress.queued && !starting ? (
              // Accepted, not started: a hollow dashed dot, no spinner and no estimate.
              <span
                aria-hidden
                className="border-muted-foreground size-2 shrink-0 rounded-full border border-dashed"
              />
            ) : (
              <Loader2
                aria-hidden
                className={cn(
                  "size-3.5 shrink-0 animate-spin motion-reduce:animate-pulse",
                  progress.late &&
                    !progress.minutesLeft &&
                    "text-status-warning",
                )}
              />
            )}
            {progress.needsAttention
              ? t("setup.checkAttentionBadge")
              : progress.queued
                ? t(starting ? "analysis.starting" : "runs.queued")
                : progress.stage && progress.share !== null
                  ? `${Math.round(progress.share * 100)}% · ${t(`setup.stage.${progress.stage}`)}`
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
              // A late check says so in its name and in the warning colour of its spinner: the words crowd the line.
              <span
                className={cn(
                  "text-muted-foreground text-xs",
                  !progress.minutesLeft && "sr-only",
                )}
              >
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
          <span aria-hidden className={cn(LINE_CLASS, "border-dashed")} />
          <span className={cn(STATIC_STOP_CLASS, "text-muted-foreground")}>
            <span
              aria-hidden
              className="border-muted-foreground size-2 shrink-0 rounded-full border"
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
  );
}
