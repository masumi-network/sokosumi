import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { seoFocusSite } from "./seo-focus-pages-model";
import type { SeoReportVersion } from "./seo-report-files-model";
import { SEO_CHECK_STALE_MS } from "./seo-setup-model";
import { seoObservationActionCount } from "./seo-timeline-model";

/** The checks that test the rules of a page: their issue count is the result of the run. */
export function isSeoRuleCheck(kind: string) {
  return (
    kind === "page_check" || kind === "audit_lite" || kind === "audit_full"
  );
}
/** The newest days in the row. An older day shows only while it is the one in view. */
const SEO_RUN_DAYS = 5;

type SeoRunsWorkspace = Pick<ProjectSeoWorkspace, "runs"> &
  Partial<
    Pick<ProjectSeoWorkspace, "observations" | "actions" | "reviewDismissals">
  >;

export type SeoRunDayKind =
  | "audit_full"
  | "audit_lite"
  | "page_check"
  | "serp"
  | "metrics"
  | "links"
  | "other";

export interface SeoRunDay {
  /** The UTC day of the run: the day the period filter compares. */
  day: string;
  at: Date;
  /** Null where the checks of the day tested no page rules. */
  issues: number | null;
  /** Open actions/recommendations for this day's audit when loaded on the workspace. */
  actions: number | null;
  /** Primary check kind for the day (full/lite audit preferred over a free page check). */
  kind: SeoRunDayKind;
  /** True when the day only has a page check and no full/lite audit. */
  pageCheckOnly: boolean;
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

function toRunDayKind(kind: string): SeoRunDayKind {
  if (
    kind === "audit_full" ||
    kind === "audit_lite" ||
    kind === "page_check" ||
    kind === "serp" ||
    kind === "metrics" ||
    kind === "links"
  )
    return kind;
  return "other";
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
  const batchCheckOf = new Map<
    string,
    { issues: number | null; id: string; kind: SeoRunDayKind }
  >();
  // Core does not promise an order.
  const runs = (workspace.runs ?? [])
    .map((run) => ({ ...run, at: new Date(run.observedAt) }))
    .sort((a, b) => b.at.getTime() - a.at.getTime());
  for (const run of runs) {
    const day = run.at.toISOString().slice(0, 10);
    const rule = isSeoRuleCheck(run.kind);
    const runKind = toRunDayKind(run.kind);
    if (!days.has(day))
      days.set(day, {
        day,
        at: run.at,
        issues: null,
        actions: null,
        kind: runKind,
        pageCheckOnly: runKind === "page_check",
        check: null,
        latest: run.observationId,
        selected: false,
        scheduled: false,
        inRange: false,
        newest: days.size === 0,
      });
    if (run.monitorId) days.get(day)!.scheduled = true;
    // Prefer full/lite audits over any page_check on the same day so a clean page check never masks an audit's issues.
    if (rule && !counted.has(day)) {
      if (run.batchPageCheck || runKind === "page_check") {
        if (!batchCheckOf.has(day))
          batchCheckOf.set(day, {
            issues: run.issues,
            id: run.observationId,
            kind: runKind,
          });
        continue;
      }
      counted.add(day);
      const entry = days.get(day)!;
      entry.issues = run.issues;
      entry.actions =
        run.actionsCount != null && run.actionsCount > 0
          ? run.actionsCount
          : null;
      entry.check = run.observationId;
      entry.kind = runKind;
      entry.pageCheckOnly = false;
    }
  }
  for (const [day, check] of batchCheckOf)
    if (!counted.has(day)) {
      const entry = days.get(day)!;
      entry.issues = check.issues;
      entry.check = check.id;
      entry.kind = check.kind;
      entry.pageCheckOnly = check.kind === "page_check";
    }
  if (workspace.observations?.length && workspace.actions) {
    const actionCtx = {
      actions: workspace.actions,
      reviewDismissals: workspace.reviewDismissals ?? [],
    };
    for (const entry of days.values()) {
      // Core's per-run actionsCount reflects that observation's own actions; workspace.actions moves recurring
      // actions forward to the newest observation, so only fall back when Core did not supply a count.
      if (entry.actions !== null || entry.pageCheckOnly) continue;
      const obs = entry.check
        ? workspace.observations.find((item) => item.id === entry.check)
        : undefined;
      if (obs) {
        entry.actions = seoObservationActionCount(actionCtx, obs);
      }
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
 * Every day on the timeline that carries an issue or action count shows it directly
 * so stops never collapse into bare dates.
 */
export function seoRunCountDays(
  days: readonly (Pick<SeoRunDay, "day" | "issues"> & {
    actions?: number | null;
  })[],
) {
  return new Set(
    days
      .filter(
        (entry) =>
          entry.issues !== null ||
          (entry.actions !== undefined && entry.actions !== null),
      )
      .map((entry) => entry.day),
  );
}

/**
 * Signed delta vs. the immediately preceding comparable stop on the timeline (oldest -> newest), with the day of
 * that stop. Only non-zero deltas are returned so unchanged days stay visually quiet. A net change in a count: it
 * does not say which problems are new or fixed.
 */
export function seoRunDayDeltas(
  days: readonly (Pick<SeoRunDay, "day" | "issues"> & {
    actions?: number | null;
    pageCheckOnly?: boolean;
  })[],
): Record<string, { delta: number; since: string }> {
  const ordered = [...days].reverse();
  const deltas: Record<string, { delta: number; since: string }> = {};
  let prev: {
    day: string;
    value: number;
    metric: "actions" | "issues";
    pageCheckOnly: boolean;
  } | null = null;
  for (const entry of ordered) {
    const pageCheckOnly = Boolean(entry.pageCheckOnly);
    const metric =
      entry.actions !== undefined && entry.actions !== null
        ? ("actions" as const)
        : entry.issues !== null
          ? ("issues" as const)
          : null;
    if (!metric) continue;
    const value =
      metric === "actions"
        ? (entry.actions as number)
        : (entry.issues as number);
    if (
      prev &&
      prev.metric === metric &&
      prev.pageCheckOnly === pageCheckOnly
    ) {
      const diff = value - prev.value;
      if (diff !== 0) deltas[entry.day] = { delta: diff, since: prev.day };
    }
    prev = { day: entry.day, value, metric, pageCheckOnly };
  }
  return deltas;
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

type SeoAnalysisBatch = NonNullable<
  ProjectSeoWorkspace["analysisBatches"]
>[number];
type SeoAnalysisBatchCheck = SeoAnalysisBatch["checks"][number];

/** One check of a batch: a full audit of one site, or the free page check of the other pages. */
export interface SeoRunBatchCheck {
  analysisId: string;
  taskId: string | null;
  status: SeoAnalysisBatchCheck["status"];
  /** The check's Task waits for its owner: the owner moves it on, so it is not late. */
  needsAttention: boolean;
  /** Still open past the time the longest check takes: Core still waits for it, the card says it takes long. */
  late: boolean;
  /** The name of a full audit's row: the host of its focus page, with the page's path where two audits share it. */
  site: string;
  pageUrls: string[];
  /** Core's count of the issues on the check's own pages: null until it saved a result, or where it read only some. */
  issues: number | null;
  /** The report of the check's Task, whatever the page and date filters show. Null before Core started a Task. */
  report: SeoReportVersion | null;
}

/** Running while a check runs; partial when some checks failed and the others finished. */
export type SeoRunBatchState = SeoAnalysisBatch["state"];

export interface SeoRunBatch {
  id: string;
  startedAt: Date;
  /** The UTC day of the newest result, else the day the batch started. */
  day: string;
  /** Every UTC day with a result of the batch, else the day it started: a batch past midnight shows on each. */
  days: string[];
  audits: SeoRunBatchCheck[];
  pageCheck: SeoRunBatchCheck | null;
  state: SeoRunBatchState;
  /** The checks that failed. */
  failed: number;
}

const utcDay = (at: number | Date) => new Date(at).toISOString().slice(0, 10);

/**
 * The checks that one request started together (one full audit per focus page and one page check), as one entry
 * per batch, newest first. Core sends every check of a batch, whatever the page and date filters show.
 */
export function seoRunBatches(
  workspace: Pick<ProjectSeoWorkspace, "pages" | "analysisBatches">,
  now: Date,
): SeoRunBatch[] {
  const urlOf = new Map(workspace.pages.map((page) => [page.id, page.url]));
  return (workspace.analysisBatches ?? [])
    .map((batch) => {
      const started = new Date(batch.startedAt).getTime();
      const results = batch.checks.flatMap((check) =>
        check.savedAt ? [new Date(check.savedAt).getTime()] : [],
      );
      // A full audit's site is named as the focus picker names it, among the focus pages of the batch.
      const focusUrls = batch.checks.flatMap((check) =>
        check.kind === "audit_full" && check.focusPageId
          ? (urlOf.get(check.focusPageId) ?? [])
          : [],
      );
      const checkOf = (check: SeoAnalysisBatchCheck): SeoRunBatchCheck => {
        const pageUrls = check.pageIds.flatMap((pageId) => {
          const url = urlOf.get(pageId);
          return url ? [url] : [];
        });
        const focusUrl = check.focusPageId
          ? urlOf.get(check.focusPageId)
          : undefined;
        return {
          analysisId: check.analysisId,
          taskId: check.taskId,
          status: check.status,
          needsAttention: check.needsAttention,
          late:
            !check.needsAttention &&
            (check.status === "requested" || check.status === "running") &&
            now.getTime() - started >= SEO_CHECK_STALE_MS,
          site: focusUrl
            ? seoFocusSite(focusUrl, focusUrls)
            : (pageUrls[0] ?? ""),
          pageUrls,
          issues: check.issues,
          report: check.taskId
            ? {
                taskId: check.taskId,
                at: check.savedAt ? new Date(check.savedAt) : new Date(started),
                kind: check.kind,
                canRecover: !check.savedAt && check.status !== "completed",
              }
            : null,
        };
      };
      const audits = batch.checks
        .filter((check) => check.kind === "audit_full")
        .map(checkOf)
        .sort(
          (a, b) =>
            a.site.localeCompare(b.site) ||
            a.analysisId.localeCompare(b.analysisId),
        );
      const check = batch.checks.find((item) => item.kind === "page_check");
      return {
        id: batch.id,
        startedAt: new Date(started),
        day: utcDay(Math.max(started, ...results)),
        days: results.length
          ? [...new Set(results.map(utcDay))].sort().reverse()
          : [utcDay(started)],
        audits,
        pageCheck: check ? checkOf(check) : null,
        state: batch.state,
        failed: batch.checks.filter((item) => item.status === "failed").length,
        started,
      };
    })
    .sort((a, b) => b.started - a.started || a.id.localeCompare(b.id))
    .map(({ started: _started, ...batch }) => batch);
}

/**
 * The batches the runs card sums up, newest first: every batch with a day in view, and each batch that still runs
 * in time. On the newest view a batch not older than the newest day is in view too (also one with no result, or with
 * no day on the row yet). A range of dates shows each batch with a day inside it. A batch that runs late shows only
 * on its days, so it does not hide newer batches. A batch with a check that waits for its owner stays in view, as the
 * setup card's check does.
 */
export function seoRunBatchesInView(
  batches: readonly SeoRunBatch[],
  view: {
    day: string | undefined;
    latest: boolean;
    /** The start of a range of dates, with its end. A range has no one day in view. */
    from?: string | null;
    to?: string | null;
  },
) {
  const { day, latest, from, to } = view;
  return batches.filter(
    (batch) =>
      (batch.state === "running" &&
        ![...batch.audits, batch.pageCheck].some((check) => check?.late)) ||
      [...batch.audits, batch.pageCheck].some(
        (check) => check?.needsAttention,
      ) ||
      (latest
        ? day === undefined || batch.day >= day
        : from
          ? batch.days.some((item) => item >= from && (!to || item <= to))
          : day !== undefined && batch.days.includes(day)),
  );
}

/**
 * Batches that warrant a compact inline alert/status strip above the tabs:
 * - any check waiting on the owner (`needsAttention`),
 * - any running multi-site batch (`audits.length > 1`) or late check,
 * - any failed or partly-done batch so failures remain immediately visible.
 * Routine completed batches and single-site queued runs stay inside the timeline + Details dialog.
 */
export function seoRunInlineAlerts(
  batches: readonly SeoRunBatch[],
): SeoRunBatch[] {
  return batches.filter((batch) => {
    const allChecks = [
      ...batch.audits,
      ...(batch.pageCheck ? [batch.pageCheck] : []),
    ];
    if (allChecks.some((check) => check.needsAttention)) return true;
    if (
      batch.state === "running" &&
      (batch.audits.length > 1 || allChecks.some((check) => check.late))
    )
      return true;
    if (batch.state === "failed" || batch.state === "partial") return true;
    return false;
  });
}

/** The days the runs row marks partly done: the newest batch on each of its days says how that day ended. */
export function seoRunBatchPartialDays(batches: readonly SeoRunBatch[]) {
  const seen = new Set<string>();
  const partial = new Set<string>();
  for (const batch of batches)
    for (const day of batch.days) {
      if (seen.has(day)) continue;
      seen.add(day);
      if (batch.state === "partial") partial.add(day);
    }
  return partial;
}
