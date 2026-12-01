import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { seoPageHost } from "./seo-focus-pages-model";

/** The checks that test the rules of a page: their issue count is the result of the run. */
export function isSeoRuleCheck(kind: string) {
  return (
    kind === "page_check" || kind === "audit_lite" || kind === "audit_full"
  );
}
/** The newest days in the row. An older day shows only while it is the one in view. */
const SEO_RUN_DAYS = 5;

export interface SeoRunDay {
  /** The UTC day of the run: the day the period filter compares. */
  day: string;
  at: Date;
  /** Null where the checks of the day tested no page rules. */
  issues: number | null;
  /** The newest check of the day that tested page rules: the check the page shows when this day is picked. */
  check: string | null;
  /** The newest check of the day of any kind: a day without a page check compares it. */
  latest: string;
  selected: boolean;
  /** A monitor started a check of the day. */
  scheduled: boolean;
  /** Inside a range of days the reader set: a range with a start marks no one run. */
  inRange: boolean;
  newest: boolean;
}

/**
 * The runs of the site as one entry per day, newest first, with the one in view marked.
 * The view of an older run is the period up to its day: the page then shows what was known on that day.
 */
export function seoRunDays(
  workspace: Pick<ProjectSeoWorkspace, "runs">,
  filters: { from: string | null; to: string | null },
) {
  const days = new Map<string, SeoRunDay>();
  /** Days whose newest rule check is known: an older check of the day says less about the page that day. */
  const counted = new Set<string>();
  // Core does not promise an order.
  const runs = (workspace.runs ?? [])
    .map((run) => ({ ...run, at: new Date(run.observedAt) }))
    .sort((a, b) => b.at.getTime() - a.at.getTime());
  for (const run of runs) {
    const day = run.at.toISOString().slice(0, 10);
    const rule = isSeoRuleCheck(run.kind);
    if (!days.has(day))
      days.set(day, {
        day,
        at: run.at,
        issues: null,
        check: null,
        latest: run.observationId,
        selected: false,
        scheduled: false,
        inRange: false,
        newest: days.size === 0,
      });
    if (run.monitorId) days.get(day)!.scheduled = true;
    // The newest check of the day that tested rules gives the count, or none where it read only some pages.
    if (rule && !counted.has(day)) {
      counted.add(day);
      const entry = days.get(day)!;
      entry.issues = run.issues;
      entry.check = run.observationId;
    }
  }
  const all = [...days.values()];
  const { from, to } = filters;
  // A period with a start is a range of days, not the view of one run.
  const selected = from
    ? undefined
    : to
      ? all.find((entry) => entry.day <= to)
      : all[0];
  if (selected) selected.selected = true;
  if (from)
    for (const entry of all)
      entry.inRange = entry.day >= from && (!to || entry.day <= to);
  return {
    days: all.filter((entry, index) => index < SEO_RUN_DAYS || entry.selected),
    /** The end date is the pick of an older run, not a date the reader set in the date fields. */
    picked: Boolean(selected && !selected.newest && selected.day === to),
    /**
     * The newest page check between the two dates, also on a day the row does not show: a range compares it. A range
     * without one compares its newest check of any kind.
     */
    rangeCheck: (() => {
      const inside = all.filter(
        (entry) => (!from || entry.day >= from) && (!to || entry.day <= to),
      );
      return (
        inside.find((entry) => entry.check)?.check ?? inside[0]?.latest ?? null
      );
    })(),
    /** Every day with a check, newest first: the calendar under "Other dates" marks them. */
    checkDays: all.map((entry) => entry.day),
  };
}

/**
 * The days whose issue count the row shows: the oldest count, then each count that differs from the one before.
 * A count equal to the day before tells nothing new, and a row of equal counts shows none.
 */
export function seoRunCountDays(days: Pick<SeoRunDay, "day" | "issues">[]) {
  const counted = days.filter((entry) => entry.issues !== null).toReversed();
  const shown = new Set<string>();
  counted.forEach((entry, index) => {
    if (index === 0 || entry.issues !== counted[index - 1].issues)
      shown.add(entry.day);
  });
  return shown.size > 1 ? shown : new Set<string>();
}

/**
 * The newest page check observed inside the days of a stop: after the day before it, up to its own day (no end on the
 * newest stop). It reads the runs, not the events, so a date filter that drops the save event of an older check keeps
 * the stop on the same check.
 */
export function seoStopRuleCheck(
  workspace: Pick<ProjectSeoWorkspace, "runs">,
  after: string | null,
  through: string | null,
) {
  return (workspace.runs ?? [])
    .filter((run) => {
      const day = new Date(run.observedAt).toISOString().slice(0, 10);
      return (
        isSeoRuleCheck(run.kind) &&
        (after === null || day > after) &&
        (through === null || day <= through)
      );
    })
    .sort(
      (a, b) =>
        new Date(b.observedAt).getTime() - new Date(a.observedAt).getTime(),
    )[0]?.observationId;
}

/**
 * The next check a schedule starts: the soonest one of a running schedule, else null. A paused or ended schedule
 * starts none, and a time in the past is one the schedule already passed.
 */
export function seoNextScheduledCheck(
  monitors: Pick<
    ProjectSeoWorkspace["monitors"][number],
    "state" | "nextRunAt"
  >[],
  now: Date,
): Date | null {
  const next = monitors
    .filter(({ state, nextRunAt }) => state === "ACTIVE" && nextRunAt)
    .map(({ nextRunAt }) => new Date(nextRunAt as Date))
    .filter((at) => at.getTime() > now.getTime())
    .sort((a, b) => a.getTime() - b.getTime());
  return next[0] ?? null;
}

/** The audit timeline stays visible for its first completed check or a check currently running. */
export function seoRunsRow(days: SeoRunDay[], running: boolean) {
  return days.length > 0 || running;
}

/** The runs row names the day of this rule check: it is the run in view, so a line with its date says it twice. */
export function seoRunsDateCheck(
  workspace: Pick<ProjectSeoWorkspace, "runs">,
  filters: { from: string | null; to: string | null },
  checkId: string | null,
) {
  const { days, picked } = seoRunDays(workspace, filters);
  const inView = days.find((entry) => entry.selected);
  // An end the row did not set (a day without a check, or the newest day) is a range up to it, as on the row.
  return (
    checkId !== null &&
    days.length > 1 &&
    inView?.check === checkId &&
    (filters.to === null || picked)
  );
}

/**
 * The position checks span every day of the runs row up to the day in view: the row names their days, so a line
 * that names them says them twice. Gives the number of days it names for the words (1 or 2: one day, or more),
 * 0 where the line keeps its dates: a span that starts later or ends on another day would read on the row as the
 * checks of every day it shows, or of the day in view. A row of fewer than two days and a range (also an end the
 * row did not set) name no one day in view. The days are UTC days, as on the row.
 */
export function seoRunsNameSpan(
  workspace: Pick<ProjectSeoWorkspace, "runs">,
  filters: { from: string | null; to: string | null },
  /** The oldest and the newest position check; a time that is not known names no day. */
  oldest: string | Date | null | undefined,
  newest: string | Date | null | undefined,
) {
  const { days, picked } = seoRunDays(workspace, filters);
  const inView = days.find((entry) => entry.selected);
  const first = days.at(-1);
  const day = (time: string | Date | null | undefined) =>
    time == null ? null : new Date(time).toISOString().slice(0, 10);
  if (
    days.length < 2 ||
    !inView ||
    !first ||
    (filters.to !== null && !picked) ||
    day(newest) !== inView.day ||
    day(oldest) !== first.day
  )
    return 0;
  return inView.day === first.day ? 1 : 2;
}

type SeoAnalysis = ProjectSeoWorkspace["analyses"][number];

/** One check of a batch: a full audit of one site, or the free page check of the other pages. */
export interface SeoRunBatchCheck {
  analysisId: string;
  taskId: string | null;
  status: SeoAnalysis["status"];
  /** The site of a full audit: the host of its focus page. */
  host: string | null;
  pageUrls: string[];
  /** Null until the check saved a result that tested page rules. */
  issues: number | null;
}

/** Running while a check runs; partial when some checks failed and the others finished. */
export type SeoRunBatchState = "running" | "completed" | "partial" | "failed";

export interface SeoRunBatch {
  id: string;
  /** The UTC day of the newest result, else the day the batch started: the day the runs row shows it on. */
  day: string;
  audits: SeoRunBatchCheck[];
  pageCheck: SeoRunBatchCheck | null;
  state: SeoRunBatchState;
}

function batchState(statuses: SeoAnalysis["status"][]): SeoRunBatchState {
  if (statuses.some((status) => status === "requested" || status === "running"))
    return "running";
  const failed = statuses.filter((status) => status === "failed").length;
  if (failed === statuses.length) return "failed";
  return failed ? "partial" : "completed";
}

/**
 * The analyses that one request started together (one full audit per focus page and one page check), as one entry
 * per batch, newest first. An analysis without a batch is not in the list.
 */
export function seoRunBatches(
  workspace: Pick<ProjectSeoWorkspace, "analyses" | "observations" | "pages"> &
    Partial<Pick<ProjectSeoWorkspace, "runs">>,
): SeoRunBatch[] {
  const groups = new Map<string, SeoAnalysis[]>();
  for (const analysis of workspace.analyses)
    if (analysis.batchId)
      groups.set(analysis.batchId, [
        ...(groups.get(analysis.batchId) ?? []),
        analysis,
      ]);
  const urlOf = new Map(workspace.pages.map((page) => [page.id, page.url]));
  return [...groups]
    .map(([id, children]) => {
      const results: Date[] = [];
      const checkOf = (analysis: SeoAnalysis): SeoRunBatchCheck => {
        const observation = analysis.taskId
          ? workspace.observations.find(
              (row) =>
                row.sourceTaskId === analysis.taskId &&
                isSeoRuleCheck(row.kind),
            )
          : undefined;
        if (observation) results.push(new Date(observation.observedAt));
        // The runs row counts the issues of a check: the summary gives the same number.
        const run = observation
          ? workspace.runs?.find((row) => row.observationId === observation.id)
          : undefined;
        const focusUrl = analysis.primaryPageId
          ? urlOf.get(analysis.primaryPageId)
          : undefined;
        return {
          analysisId: analysis.id,
          taskId: analysis.taskId,
          status: analysis.status,
          host: focusUrl ? seoPageHost(focusUrl) : null,
          pageUrls: analysis.pageIds.flatMap((pageId) => {
            const url = urlOf.get(pageId);
            return url ? [url] : [];
          }),
          issues: observation ? (run?.issues ?? observation.issues) : null,
        };
      };
      const audits = children
        .filter((analysis) => analysis.kind === "audit_full")
        .map(checkOf)
        .sort((a, b) => (a.host ?? "").localeCompare(b.host ?? ""));
      const check = children.find((analysis) => analysis.kind === "page_check");
      const pageCheck = check ? checkOf(check) : null;
      const started = Math.min(
        ...children.map((analysis) => new Date(analysis.createdAt).getTime()),
      );
      const newest = Math.max(started, ...results.map((at) => at.getTime()));
      return {
        id,
        day: new Date(newest).toISOString().slice(0, 10),
        audits,
        pageCheck,
        state: batchState(children.map((analysis) => analysis.status)),
        started,
      };
    })
    .sort((a, b) => b.started - a.started)
    .map(({ started: _started, ...batch }) => batch);
}

/** The batch the runs card sums up: one still running, else the batch of the day in view. */
export function seoRunBatchInView(
  batches: readonly SeoRunBatch[],
  day: string | undefined,
) {
  return (
    batches.find((batch) => batch.state === "running") ??
    batches.find((batch) => batch.day === day) ??
    null
  );
}
