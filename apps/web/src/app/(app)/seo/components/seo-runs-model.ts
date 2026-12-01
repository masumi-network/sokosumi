import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { SEO_CHECK_STALE_MS } from "./seo-setup-model";

/** The checks that test the rules of a page: their issue count is the result of the run. */
export function isSeoRuleCheck(kind: string) {
  return (
    kind === "page_check" || kind === "audit_lite" || kind === "audit_full"
  );
}
/** The newest days in the row. An older day shows only while it is the one in view. */
const SEO_RUN_DAYS = 5;

/** The runs of the site; the analyses and observations tell which runs a batch's page check saved. */
type SeoRunsWorkspace = Pick<ProjectSeoWorkspace, "runs"> &
  Partial<Pick<ProjectSeoWorkspace, "analyses" | "observations">>;

/** The results of the page checks that batches started: they read only the pages no full audit read. */
function batchPageCheckResults(workspace: SeoRunsWorkspace) {
  const tasks = new Set(
    (workspace.analyses ?? []).flatMap((analysis) =>
      analysis.batchId && analysis.kind === "page_check" && analysis.taskId
        ? [analysis.taskId]
        : [],
    ),
  );
  return new Set(
    (workspace.observations ?? []).flatMap((row) =>
      row.sourceTaskId && tasks.has(row.sourceTaskId) ? [row.id] : [],
    ),
  );
}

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
  workspace: SeoRunsWorkspace,
  filters: { from: string | null; to: string | null },
) {
  const days = new Map<string, SeoRunDay>();
  /** Days whose newest rule check is known: an older check of the day says less about the page that day. */
  const counted = new Set<string>();
  // The page check of a batch gives a day its count only where no other rule check ran that day: it read the pages
  // the full audits of its batch did not read.
  const batchChecks = batchPageCheckResults(workspace);
  const batchCheckOf = new Map<string, { issues: number | null; id: string }>();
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
      if (batchChecks.has(run.observationId)) {
        if (!batchCheckOf.has(day))
          batchCheckOf.set(day, { issues: run.issues, id: run.observationId });
        continue;
      }
      counted.add(day);
      const entry = days.get(day)!;
      entry.issues = run.issues;
      entry.check = run.observationId;
    }
  }
  for (const [day, check] of batchCheckOf)
    if (!counted.has(day)) {
      const entry = days.get(day)!;
      entry.issues = check.issues;
      entry.check = check.id;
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
  workspace: SeoRunsWorkspace,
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
  workspace: SeoRunsWorkspace,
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
  /** A check still open past the stale cutoff never ends by itself: it counts as failed. */
  status: SeoAnalysis["status"];
  /** The name of a full audit's row: the host of its focus page, with the page's path where two audits share it. */
  site: string;
  pageUrls: string[];
  /** Null until the check saved a result that tested page rules, and where its result read only some pages. */
  issues: number | null;
}

/** Running while a check runs; partial when some checks failed and the others finished. */
export type SeoRunBatchState = "running" | "completed" | "partial" | "failed";

export interface SeoRunBatch {
  id: string;
  /** The UTC day of the newest result, else the day the batch started: the day the runs row marks it on. */
  day: string;
  /** Every UTC day with a result of the batch, else the day it started: a batch past midnight shows on each. */
  days: string[];
  audits: SeoRunBatchCheck[];
  pageCheck: SeoRunBatchCheck | null;
  state: SeoRunBatchState;
  /** The checks that failed or never ended. */
  failed: number;
}

function batchState(statuses: SeoAnalysis["status"][]): SeoRunBatchState {
  if (statuses.some((status) => status === "requested" || status === "running"))
    return "running";
  const failed = statuses.filter((status) => status === "failed").length;
  if (failed === statuses.length) return "failed";
  return failed ? "partial" : "completed";
}

const utcDay = (at: number | Date) => new Date(at).toISOString().slice(0, 10);

/** The site of a full audit: its host, or host and path where another audit of the batch has the same host. */
function siteOf(url: string, sharedHost: boolean) {
  try {
    const { host, pathname } = new URL(url);
    return sharedHost ? `${host}${pathname}` : host;
  } catch {
    return url;
  }
}

/**
 * The analyses that one request started together (one full audit per focus page and one page check), as one entry
 * per batch, newest first. An analysis without a batch is not in the list. A check open past the stale cutoff counts
 * as failed, as the run control stops waiting for it then.
 */
export function seoRunBatches(
  workspace: Pick<ProjectSeoWorkspace, "analyses" | "observations" | "pages"> &
    Partial<Pick<ProjectSeoWorkspace, "runs">>,
  now: Date,
): SeoRunBatch[] {
  const groups = new Map<string, SeoAnalysis[]>();
  for (const analysis of workspace.analyses)
    if (analysis.batchId)
      groups.set(analysis.batchId, [
        ...(groups.get(analysis.batchId) ?? []),
        analysis,
      ]);
  const urlOf = new Map(workspace.pages.map((page) => [page.id, page.url]));
  const hostOf = (url: string | undefined) => url && siteOf(url, false);
  return [...groups]
    .map(([id, children]) => {
      const results: Date[] = [];
      const statusOf = (analysis: SeoAnalysis): SeoAnalysis["status"] =>
        (analysis.status === "requested" || analysis.status === "running") &&
        now.getTime() - new Date(analysis.createdAt).getTime() >=
          SEO_CHECK_STALE_MS
          ? "failed"
          : analysis.status;
      const focusHosts = children.map((analysis) =>
        analysis.kind === "audit_full" && analysis.primaryPageId
          ? hostOf(urlOf.get(analysis.primaryPageId))
          : undefined,
      );
      const checkOf = (analysis: SeoAnalysis): SeoRunBatchCheck => {
        const observation = analysis.taskId
          ? workspace.observations.find(
              (row) =>
                row.sourceTaskId === analysis.taskId &&
                isSeoRuleCheck(row.kind),
            )
          : undefined;
        if (observation) results.push(new Date(observation.observedAt));
        // The runs row counts the issues of a check: the summary gives the same number, also Core's null.
        const run = observation
          ? workspace.runs?.find((row) => row.observationId === observation.id)
          : undefined;
        const pageUrls = analysis.pageIds.flatMap((pageId) => {
          const url = urlOf.get(pageId);
          return url ? [url] : [];
        });
        const focusUrl = analysis.primaryPageId
          ? urlOf.get(analysis.primaryPageId)
          : undefined;
        const host = hostOf(focusUrl);
        return {
          analysisId: analysis.id,
          taskId: analysis.taskId,
          status: statusOf(analysis),
          site: focusUrl
            ? siteOf(
                focusUrl,
                focusHosts.filter((item) => item === host).length > 1,
              )
            : (pageUrls[0] ?? ""),
          pageUrls,
          issues: observation ? (run ? run.issues : observation.issues) : null,
        };
      };
      const audits = children
        .filter((analysis) => analysis.kind === "audit_full")
        .map(checkOf)
        .sort(
          (a, b) =>
            a.site.localeCompare(b.site) ||
            a.analysisId.localeCompare(b.analysisId),
        );
      const check = children.find((analysis) => analysis.kind === "page_check");
      const pageCheck = check ? checkOf(check) : null;
      const started = Math.min(
        ...children.map((analysis) => new Date(analysis.createdAt).getTime()),
      );
      const newest = Math.max(started, ...results.map((at) => at.getTime()));
      const statuses = [...audits, ...(pageCheck ? [pageCheck] : [])].map(
        (item) => item.status,
      );
      return {
        id,
        day: utcDay(newest),
        days: results.length
          ? [...new Set(results.map(utcDay))].sort().reverse()
          : [utcDay(started)],
        audits,
        pageCheck,
        state: batchState(statuses),
        failed: statuses.filter((status) => status === "failed").length,
        started,
      };
    })
    .sort((a, b) => b.started - a.started || a.id.localeCompare(b.id))
    .map(({ started: _started, ...batch }) => batch);
}

/**
 * The batch the runs card sums up: one still running, else on the newest view the newest batch not older than the
 * newest day (also one with no result, or with no day on the row yet), else the batch with a result on the day in
 * view.
 */
export function seoRunBatchInView(
  batches: readonly SeoRunBatch[],
  view: { day: string | undefined; latest: boolean },
) {
  const { day, latest } = view;
  return (
    batches.find((batch) => batch.state === "running") ??
    (latest
      ? batches.find((batch) => day === undefined || batch.day >= day)
      : batches.find(
          (batch) => day !== undefined && batch.days.includes(day),
        )) ??
    null
  );
}

/** The days the runs row marks partly done: the newest batch of each day says how that day ended. */
export function seoRunBatchPartialDays(batches: readonly SeoRunBatch[]) {
  const seen = new Set<string>();
  const partial = new Set<string>();
  for (const batch of batches) {
    if (seen.has(batch.day)) continue;
    seen.add(batch.day);
    if (batch.state === "partial") partial.add(batch.day);
  }
  return partial;
}
