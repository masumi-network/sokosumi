import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import {
  allowedSeoChecks,
  defaultFullAuditSeconds,
  SEO_LIGHT_AUDIT_KIND,
  type SeoCheckKind,
  seoPrimaryCheck,
} from "./seo-form-model";

/**
 * The id of the workspace notice that says checks are off; the run of the checks card points to it. The setup card
 * shows the reason in place of that notice, so the header run, which points to the notice, gets its reason from here.
 * The two never show together.
 */
export const SEO_DISPATCH_PAUSED_ID = "seo-dispatch-paused";

/**
 * done: finished. next: the one step that carries the primary button.
 * running: a check is in flight. waiting: needs the step before it.
 */
export type SeoSetupState = "done" | "next" | "running" | "waiting";

export function seoSetupPages(workspace: ProjectSeoWorkspace) {
  const byId = new Map(workspace.pages.map((page) => [page.id, page]));
  return workspace.scope.pageIds
    .map((id) => byId.get(id))
    .filter((page) => page !== undefined);
}

type SeoAnalysis = ProjectSeoWorkspace["analyses"][number];
/** Core does not promise an order: the newest by date decides. */
const newestAnalysis = (analyses: SeoAnalysis[]) =>
  analyses.reduce<SeoAnalysis | null>(
    (latest, analysis) =>
      !latest || new Date(analysis.createdAt) > new Date(latest.createdAt)
        ? analysis
        : latest,
    null,
  );

/** After three hours, show that the check is late and stop estimating its progress. */
export const SEO_CHECK_STALE_MS = 3 * 60 * 60_000;

type SeoCheck = Omit<
  NonNullable<ProjectSeoWorkspace["activeCheck"]>,
  "analysisId"
> & {
  id: string;
};

/** Why a check waits for its owner. A rejected report leaves its Task open: only that Task's end closes the check. */
export function seoCheckAttentionNote(
  check: Pick<SeoCheck, "status" | "taskId">,
) {
  if (check.status !== "failed") return "setup.checkAttention" as const;
  return check.taskId
    ? ("setup.checkRejected" as const)
    : ("setup.checkRejectedHidden" as const);
}

/** Core supplies the owner-wide check. Older workspace responses fall back to their visible checks. */
export function seoRunningCheck(
  workspace: ProjectSeoWorkspace,
): SeoCheck | null {
  if (workspace.activeCheck !== undefined) {
    if (!workspace.activeCheck) return null;
    const { analysisId, ...check } = workspace.activeCheck;
    // A failed check whose Task is open is never running: only its owner moves it on.
    return {
      id: analysisId,
      ...check,
      needsAttention: check.needsAttention || check.status === "failed",
    };
  }

  const shown = new Set(workspace.analyses.map((analysis) => analysis.id));
  const rank = (check: SeoCheck) =>
    (check.status === "running" ? 0 : 2) +
    (check.kind === "audit_full" ? 0 : 1);
  return (
    [
      ...workspace.analyses,
      ...(workspace.analysisBatches ?? []).flatMap((batch) =>
        batch.checks
          .filter((check) => !shown.has(check.analysisId))
          .map((check) => ({
            id: check.analysisId,
            kind: check.kind,
            status: check.status,
            pageIds: check.pageIds,
            createdAt: batch.startedAt,
          })),
      ),
    ]
      .flatMap((check) => {
        const { id, kind, status, pageIds, createdAt } = check;
        // Without Core's check, the Task's status is not known here.
        return status === "requested" || status === "running"
          ? [
              {
                id,
                kind,
                status,
                pageIds,
                createdAt,
                taskId: null,
                needsAttention: false,
              },
            ]
          : [];
      })
      .toSorted(
        (a, b) =>
          rank(a) - rank(b) ||
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() ||
          a.id.localeCompare(b.id),
      )[0] ?? null
  );
}

/**
 * The page reads again while a check is in flight. Core counts the check as open until its Task completes, but the check runs
 * until Core imports its report: a check in view, also one of a batch, keeps the reads going for three hours.
 */
export function seoWorkspacePolls(workspace: ProjectSeoWorkspace, now: Date) {
  const open = (status: string, createdAt: Date) =>
    (status === "requested" || status === "running") &&
    now.getTime() - new Date(createdAt).getTime() < SEO_CHECK_STALE_MS;
  return (
    seoCheckRunning(workspace) ||
    workspace.analyses.some((check) => open(check.status, check.createdAt)) ||
    (workspace.analysisBatches ?? []).some((batch) =>
      batch.checks.some((check) => open(check.status, batch.startedAt)),
    )
  );
}

/**
 * The time a full audit needs after its last page: the steps for the whole site, then the report files. Measured
 * on the first audit that added pages (2026-11-22, 5 pages): the last page ended after 28 minutes, the Task after 48.
 */
const SEO_AFTER_PAGES_SECONDS = 1200;
/** The bar never shows a full share: only the result says that the check is done. */
const SEO_RUN_SHARE_MAX = 0.95;
const MINUTE_MS = 60_000;

// Acknowledge the launch immediately. Do not imply work is underway after a long queue wait.
export function seoStarting(
  check: { kind: string; createdAt: Date | string } | null | undefined,
  now: Date,
) {
  return (
    check?.kind === "audit_full" &&
    now.getTime() - new Date(check.createdAt).getTime() < 2 * MINUTE_MS
  );
}

/**
 * Use completed work from the worker. Before its first checkpoint show no invented percentage.
 * For older servers without a progress field the usual time
 * is the middle time of the earlier runs of the same kind. A full audit takes at least the time of its pages: the
 * selected pages and the pages it adds. An earlier full audit can be shorter, because it added no page. A first
 * check of another kind has no usual time: no share and no time left.
 * A check whose Task has not started yet is queued: it has no estimate, because the time until the start is unknown.
 * A check whose Task waits for its owner has no estimate either: it goes on only when the owner answers.
 */
export function seoRunProgress(workspace: ProjectSeoWorkspace, now: Date) {
  const check = seoRunningCheck(workspace);
  if (!check) return null;
  const { needsAttention, taskId } = check;
  // A Task that waits for its owner is not queued for the agent, and it is not late: it goes on when the owner answers.
  const queued = check.status === "requested" && !needsAttention;
  // A clock that runs behind Core's gives a time before the start.
  const elapsed = Math.max(
    0,
    now.getTime() - new Date(check.createdAt).getTime(),
  );
  if (
    (!check.progress && elapsed >= SEO_CHECK_STALE_MS) ||
    queued ||
    needsAttention
  )
    return {
      queued,
      ...(queued && seoStarting(check, now) && { starting: true }),
      needsAttention,
      taskId,
      share: null,
      minutesLeft: null,
      late: !needsAttention && elapsed >= SEO_CHECK_STALE_MS,
    };
  if (check.progress !== undefined && taskId) {
    const live = check.progress;
    // Delivery at 99% means the report is ready but the final cost is still pending.
    const checkingCost = live?.stage === "delivery" && live.percent === 99;
    const remaining =
      live && !checkingCost
        ? new Date(live.estimatedFinishAt).getTime() - now.getTime()
        : null;
    return {
      queued,
      needsAttention,
      taskId,
      stage: checkingCost ? ("checkingCost" as const) : live?.stage,
      share: live ? live.percent / 100 : null,
      minutesLeft:
        remaining && remaining > 0 ? Math.ceil(remaining / MINUTE_MS) : null,
      late: remaining !== null && remaining <= 0,
    };
  }
  const earlier = (workspace.runs ?? [])
    .flatMap((run) =>
      run.kind === check.kind && run.seconds ? [run.seconds] : [],
    )
    .sort((a, b) => a - b);
  const middle = earlier.length
    ? earlier[Math.floor((earlier.length - 1) / 2)]
    : 0;
  const selected = check.pageIds.length;
  const pagesSeconds =
    check.kind === "audit_full"
      ? // Only servers predating worker progress reach this legacy estimate.
        defaultFullAuditSeconds(Math.min(10, selected + 4)) +
        SEO_AFTER_PAGES_SECONDS
      : 0;
  const usualSeconds = Math.max(middle, pagesSeconds);
  if (!usualSeconds)
    return {
      queued: false,
      needsAttention,
      taskId,
      share: null,
      minutesLeft: null,
      late: false,
    };
  const usual = usualSeconds * 1000;
  const late = elapsed >= usual;
  return {
    queued: false,
    needsAttention,
    taskId,
    share: Math.min(SEO_RUN_SHARE_MAX, elapsed / usual),
    // To the nearest minute, like the start time beside it, and never "0 minutes".
    minutesLeft: late
      ? null
      : Math.max(1, Math.round((usual - elapsed) / MINUTE_MS)),
    late,
  };
}

/** A check that Core accepted and has not finished. */
export function seoCheckRunning(workspace: ProjectSeoWorkspace) {
  return seoRunningCheck(workspace) !== null;
}

/**
 * A full audit is the primary run for eligible pages, else the Light audit where paid search data allows it, else
 * the free HTML page check. After an automatic page check fails, setup also offers a free retry. The menu beside the
 * run holds the other one-off checks: the Light audit, the custom check where paid search data gives it keywords and
 * backlinks, and the free page check. None shows where the run already is that check. A reader without permission to
 * run a check sees no run control.
 */
export function seoRunAction(workspace: ProjectSeoWorkspace) {
  const { canEdit, canUsePaidSearchData, canRequestAnalysis } =
    workspace.availableActions;
  const check = seoRunningCheck(workspace);
  const running = check !== null;
  // Its Task waits for the owner: an input, an approval, credits or a sign-in.
  const needsAttention = check?.needsAttention === true;
  // Accepted, and its Task has not started. A Task that waits for its owner is not queued for the agent.
  const queued = check?.status === "requested" && !needsAttention;
  const pageIds = new Set(workspace.scope.pageIds);
  if (!canEdit || !pageIds.size || (!canRequestAnalysis && !running))
    return null;
  // Keep a free retry available after the automatic first check fails.
  const newest = newestAnalysis(workspace.analyses);
  const retriesFreeFirstCheck =
    !workspace.observations.length &&
    !workspace.runs?.length &&
    newest?.status === "failed" &&
    newest.kind === "page_check" &&
    workspace.analyses.filter((analysis) => analysis.kind === "page_check")
      .length === 1;
  const checks = allowedSeoChecks(canUsePaidSearchData === true, workspace);
  const kind = seoPrimaryCheck(checks);
  const full = kind === "audit_full";
  // Without paid search data the custom check has no keyword or backlink to choose: it would be the same HTML
  // check under another name, so the menu holds the paid checks only where they run.
  const menu = ([SEO_LIGHT_AUDIT_KIND, "audit_lite"] as const).filter(
    (check) => checks.includes(check) && check !== kind,
  );
  return {
    kind,
    /** The check a press starts, also while another runs: a check in flight shows in its own status. */
    label: full
      ? "runFullAudit"
      : kind === SEO_LIGHT_AUDIT_KIND
        ? "runLightAudit"
        : "runPageCheck",
    running,
    queued,
    needsAttention,
    /** A check can start now. A check in flight does not hold back another. */
    ready: canRequestAnalysis,
    /** The other one-off checks for the menu beside the run: the Light audit and the custom check. The first automatic page check and a fix can be retried in context. */
    kinds: menu,
    /** The free first check failed and nothing ran since: its free retry is offered once more. */
    retriesFreeFirstCheck: full && retriesFreeFirstCheck,
  } as const satisfies {
    kind: SeoCheckKind;
    kinds: readonly SeoCheckKind[];
    [key: string]: unknown;
  };
}

/** The filters that narrow the page or the period. Setup speaks for the whole Audit. */
export type SeoSetupFilters = {
  from: string | null;
  to: string | null;
  pageId: string | null;
  scopeId: string | null;
  channel: string | null;
};

/**
 * The first-run steps of an Audit: add a page, then run the first check.
 * Search statistics are no step here: a banner offers them, so the first
 * result does not wait for a Google account.
 * Correction: setup now offers Google between the page and the check. An explicit skip keeps public-page checks available.
 * Null once a check has saved a result, when the reader cannot edit, when a
 * filter narrows the view, and when the reader can run no check on the pages.
 * Correction: unavailable dispatch keeps the Google choice and a final explanation in setup.
 */
export function seoSetup(
  workspace: ProjectSeoWorkspace,
  filters?: SeoSetupFilters,
  googleReady = false,
) {
  const { canEdit } = workspace.availableActions;
  if (workspace.observations.length || workspace.runs?.length || !canEdit)
    return null;
  // A narrowed read can leave out pages and checks.
  if (
    filters?.from ||
    filters?.to ||
    filters?.pageId ||
    filters?.scopeId ||
    filters?.channel
  )
    return null;
  const hasPages = workspace.scope.pageIds.length > 0;
  const running = seoCheckRunning(workspace);
  // Google connection and an explicit skip remain available even while the check service is off, and while the
  // free check that starts with a new audit runs: that check is no Google choice.
  const connection: SeoSetupState = googleReady
    ? "done"
    : hasPages
      ? "next"
      : "waiting";
  const check: SeoSetupState = running
    ? "running"
    : hasPages && connection === "done"
      ? "next"
      : "waiting";
  return {
    page: hasPages ? "done" : "next",
    connection,
    check,
    next: !hasPages
      ? "page"
      : running
        ? null
        : connection === "next"
          ? "connection"
          : "check",
    // A failed check asks for a new run; while another check runs it is no news.
    failed:
      check === "next" &&
      newestAnalysis(workspace.analyses)?.status === "failed",
  } as const;
}

export type SeoSetup = NonNullable<ReturnType<typeof seoSetup>>;
