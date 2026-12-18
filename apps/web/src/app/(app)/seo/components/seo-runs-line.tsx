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
import type { seoRunProgress } from "./seo-setup-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * One stop of the timeline. The line runs through the middle of its dot, 16 px from the top. Every label stays on
 * one line: a stop is at least as wide as its label, so a line with one wrapped stop no longer looks broken. A phone
 * line scrolls, so its stops keep the full 10rem; a wide line with many stops shares the room, then scrolls.
 */
const STOP_CLASS =
  "relative flex min-w-max flex-1 self-stretch max-sm:min-w-40 flex-col items-center text-center";
const LINE_CLASS = "absolute top-4 h-0 border-t";
/** A day of the line: muted, bright while pressed. Clicking selects directly without an intermediate popup. */
const STOP_BUTTON_CLASS =
  "group text-muted-foreground hover:text-foreground hover:bg-card-background aria-pressed:bg-card-background aria-pressed:text-foreground focus-visible:ring-ring press relative flex min-h-18 w-full max-w-40 min-w-max flex-1 flex-col items-center justify-start rounded-md border border-transparent px-3 py-2.5 transition-colors outline-none focus-visible:ring-2 aria-pressed:border-border aria-pressed:font-medium aria-pressed:shadow-xs";

/** A tag in a top corner of a stop, centred on the line. Its fill cuts the line as the dot ring does. */
const TAG_CLASS =
  "bg-background group-hover:bg-card-background group-aria-pressed:bg-card-background absolute top-2 rounded-sm px-1 text-2xs leading-4 font-normal whitespace-nowrap tabular-nums transition-colors duration-150 motion-reduce:transition-none";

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
  deltaOf,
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
  deltaOf: (day: string) => string | null;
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
  const running = Boolean(progress);
  return (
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
        const deltaLabel = deltaOf(entry.day);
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
            {index > 0 ? (
              <span
                aria-hidden
                className={cn(LINE_CLASS, "border-border right-1/2 left-0")}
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
                    // The ring in the page colour cuts the line around the dot.
                    "ring-background group-hover:ring-card-background group-aria-pressed:ring-card-background mb-1 size-2.5 rounded-full ring-4 transition-colors duration-150 motion-reduce:transition-none",
                    entry.selected || entry.inRange
                      ? "bg-foreground"
                      : "bg-muted-foreground group-hover:bg-foreground",
                  )}
                />
                <time dateTime={entry.day} className="whitespace-nowrap">
                  {dayOf(entry.at)}
                </time>
                {entry.inRange ? (
                  <span className="sr-only">{t("runs.inRange")}</span>
                ) : null}
                {stopMetricLabel ? (
                  <span className="text-muted-foreground group-aria-pressed:text-foreground text-xs font-normal whitespace-nowrap tabular-nums">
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
                {actionChange?.newCount ? (
                  <span className={cn(TAG_CLASS, "text-foreground right-1")}>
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
                  <span className={cn(TAG_CLASS, "text-status-success left-1")}>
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
  );
}
