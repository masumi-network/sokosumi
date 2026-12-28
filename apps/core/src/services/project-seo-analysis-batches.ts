import type {
  Prisma,
  ProjectSeoAnalysis,
  ProjectSeoObservation,
  TaskStatus,
} from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { internalServerError } from "@/helpers/error";
import {
  type PublicSeoPayload,
  type SeoReportRow,
  seoRowReport,
} from "@/helpers/project-seo-report";
import { storedSeoAnalysisBatch } from "@/lib/seo/analysis-batch";
import { seoGoogleDataOwnerId } from "@/lib/seo/data-visibility";
import type {
  ProjectSeoWorkspace,
  SeoActor,
} from "@/schemas/project-seo.schema";
import { seoCheckNeedsAttention } from "./project-seo-analysis-concurrency";
import {
  BATCH_CHECK_KINDS,
  type SeoCheckSummary,
  seoBatchCheckIssues,
  seoReportCheckSummary,
  storedSeoCheckSummary,
} from "./project-seo-check-summary";
import { seoLinkedTaskWhere, seoOwnerWhere } from "./project-seo-store";
import { seoAnalysisStatus } from "./seo-analysis-status";

type SeoAnalysisBatch = NonNullable<
  ProjectSeoWorkspace["analysisBatches"]
>[number];

function batchState(
  statuses: SeoAnalysisBatch["checks"][number]["status"][],
): SeoAnalysisBatch["state"] {
  if (statuses.some((status) => status === "requested" || status === "running"))
    return "running";
  const failed = statuses.filter((status) => status === "failed").length;
  if (failed === statuses.length) return "failed";
  return failed ? "partial" : "completed";
}

type BatchResult = Pick<
  ProjectSeoObservation,
  "id" | "kind" | "sourceTaskId" | "observedAt" | "checkSummary"
>;

/** The newest saved result of each Task, independent of filters, without its payload. */
async function newestResults(
  db: Prisma.TransactionClient,
  actor: SeoActor,
  taskIds: string[],
) {
  if (!taskIds.length) return new Map<string, BatchResult>();
  const owner =
    actor.owner.kind === "audit"
      ? PrismaRaw.sql`"auditId" = ${actor.owner.id}::uuid AND "projectId" IS NULL`
      : PrismaRaw.sql`"projectId" = ${actor.owner.id}::uuid AND "auditId" IS NULL`;
  // One row per Task, in the order of SEO_EVIDENCE_ORDER: a Task with many files still returns one row.
  const rows = await db.$queryRaw<BatchResult[]>`
    SELECT DISTINCT ON ("sourceTaskId") id, kind, "sourceTaskId", "observedAt", "checkSummary"
    FROM ${sharedTable("project_seo_observation")}
    WHERE ${owner}
      AND "ownerId" IS NULL
      AND "sourceTaskId" = ANY(${taskIds}::text[])
      AND kind IN (${PrismaRaw.join(BATCH_CHECK_KINDS)})
    ORDER BY "sourceTaskId", "observedAt" DESC, "createdAt" DESC, id DESC
  `;
  return new Map(
    rows.flatMap((row) =>
      row.sourceTaskId ? [[row.sourceTaskId, row] as const] : [],
    ),
  );
}

/**
 * The summary of each result for the pages of its check. A result imported before the summary, or summarised for
 * other pages, is read from its payload: from the rows the workspace loaded where it can, else in one read.
 */
async function checkSummaries(
  db: Prisma.TransactionClient,
  checks: { result: BatchResult; scope: Set<string> }[],
  loaded: Array<ProjectSeoObservation & SeoReportRow>,
) {
  const summaries = new Map<string, SeoCheckSummary>();
  const stale = checks.filter(({ result, scope }) => {
    const stored = storedSeoCheckSummary(result.checkSummary, scope);
    if (stored) summaries.set(result.id, stored);
    return !stored;
  });
  const rows = new Map<string, SeoReportRow>(
    loaded.map((row) => [row.id, row]),
  );
  const missing = [
    ...new Set(
      stale.flatMap(({ result }) => (rows.has(result.id) ? [] : [result.id])),
    ),
  ];
  if (missing.length)
    for (const row of await db.projectSeoObservation.findMany({
      where: { id: { in: missing } },
      select: { id: true, payload: true },
    }))
      rows.set(row.id, row);
  // A result summarised for several checks is parsed once; a loaded one not at all, the workspace load did.
  const reports = new Map<string, PublicSeoPayload | null>();
  const reportOf = (id: string) => {
    if (!reports.has(id))
      reports.set(id, seoRowReport(rows.get(id) ?? { payload: undefined }));
    return reports.get(id) ?? null;
  };
  for (const { result, scope } of stale) {
    const summary = seoReportCheckSummary(reportOf(result.id), scope);
    if (!summary)
      throw internalServerError("Stored SEO evidence is not readable");
    summaries.set(result.id, summary);
  }
  return summaries;
}

/**
 * Every check of each batch that has a check in `inView`, with its status and result. The page and date filters of
 * the read do not cut a batch: its siblings, their Task status and their saved results are read again here, and the
 * results the workspace already loaded are reused. `read` is the workspace's Task read: its Tasks are not read again,
 * so a check here and the active check say the same; `db` is the snapshot both were read in. A check names its Task only where the reader can see that Task;
 * `pageCheckTaskIds` holds every page check's Task, for the runs rows that the reader sees without the Task.
 */
export async function loadSeoAnalysisBatches(
  db: Prisma.TransactionClient,
  actor: SeoActor,
  inView: ProjectSeoAnalysis[],
  loaded: ProjectSeoObservation[],
  pages: { id: string; url: string }[],
  privateMetricsAllowed: boolean,
  includePrivateIndexing: boolean,
  read: {
    ids: ReadonlySet<string>;
    tasks: { id: string; status: TaskStatus; archivedAt: Date | null }[];
    /** The Tasks the slot read found: a check shows it waits for its owner as the active check does. */
    slotTaskIds: ReadonlySet<string>;
  },
): Promise<{ batches: SeoAnalysisBatch[]; pageCheckTaskIds: Set<string> }> {
  const knownTasks = new Set(inView.map((row) => row.taskId));
  const resultTasks = [
    ...new Set(
      loaded.flatMap((row) =>
        row.ownerId === null &&
        BATCH_CHECK_KINDS.includes(row.kind) &&
        row.sourceTaskId &&
        !knownTasks.has(row.sourceTaskId)
          ? [row.sourceTaskId]
          : [],
      ),
    ),
  ];
  const resultAnalyses = resultTasks.length
    ? await db.projectSeoAnalysis.findMany({
        where: {
          ...seoOwnerWhere(actor),
          taskId: { in: resultTasks },
          // Only a check of a batch names a batch; a single check adds nothing here.
          NOT: {
            request: { path: ["batch", "id"], equals: PrismaRaw.AnyNull },
          },
        },
        select: { request: true },
      })
    : [];
  const ids = [
    ...new Set(
      [...inView, ...resultAnalyses].flatMap(
        (row) => storedSeoAnalysisBatch(row.request)?.id ?? [],
      ),
    ),
  ];
  if (!ids.length) return { batches: [], pageCheckTaskIds: new Set() };
  const children = await db.projectSeoAnalysis.findMany({
    where: {
      ...seoOwnerWhere(actor),
      OR: ids.map((id) => ({ request: { path: ["batch", "id"], equals: id } })),
    },
  });
  const taskIds = children.flatMap((row) => (row.taskId ? [row.taskId] : []));
  const unread = taskIds.filter((id) => !read.ids.has(id));
  const auditTaskIds = children.flatMap((row) =>
    row.kind === "audit_full" && row.taskId ? [row.taskId] : [],
  );
  // One after another: the reads share the snapshot's one connection.
  const tasks = unread.length
    ? await db.task.findMany({
        where: {
          id: { in: unread },
          ...seoLinkedTaskWhere(actor, privateMetricsAllowed),
        },
        select: { id: true, status: true, archivedAt: true },
      })
    : [];
  const results = await newestResults(db, actor, taskIds);
  // The Search Console issues the runs row adds to an audit, read for every audit of the batch.
  const privateRows =
    privateMetricsAllowed && includePrivateIndexing && auditTaskIds.length
      ? await db.projectSeoObservation.findMany({
          where: {
            ...seoOwnerWhere(actor),
            kind: "index_triage",
            ownerId: seoGoogleDataOwnerId(actor),
            visibility: "PRIVATE",
            sourceTaskId: { in: auditTaskIds },
          },
          orderBy: [
            { observedAt: "desc" },
            { createdAt: "desc" },
            { id: "desc" },
          ],
        })
      : [];
  const taskById = new Map(
    [...read.tasks, ...tasks].map((task) => [task.id, task]),
  );
  const checkStatus = (row: ProjectSeoAnalysis) =>
    seoAnalysisStatus(
      row.status,
      row.taskId ? taskById.get(row.taskId) : undefined,
    );
  const urlOf = new Map(pages.map((page) => [page.id, page.url]));
  const scopeOf = (row: ProjectSeoAnalysis) =>
    new Set(row.pageIds.flatMap((pageId) => urlOf.get(pageId) ?? []));
  const summaries = await checkSummaries(
    db,
    children.flatMap((row) => {
      const result = row.taskId ? results.get(row.taskId) : undefined;
      return BATCH_CHECK_KINDS.includes(row.kind) && result
        ? [{ result, scope: scopeOf(row) }]
        : [];
    }),
    loaded,
  );
  const batches = ids.map((id) => {
    const rows = children.filter(
      (row) => storedSeoAnalysisBatch(row.request)?.id === id,
    );
    const checks = rows
      .filter((row) => BATCH_CHECK_KINDS.includes(row.kind))
      .map((row) => {
        const result = row.taskId ? results.get(row.taskId) : undefined;
        const summary = result && summaries.get(result.id);
        const task = row.taskId ? taskById.get(row.taskId) : undefined;
        const status = checkStatus(
          row,
        ) as SeoAnalysisBatch["checks"][number]["status"];
        return {
          analysisId: row.id,
          kind: row.kind as SeoAnalysisBatch["checks"][number]["kind"],
          status,
          // The same Task read as the status and the Task id: a Task the reader cannot see says nothing.
          taskId: task ? task.id : null,
          needsAttention: seoCheckNeedsAttention(
            status,
            task,
            read.slotTaskIds.has(row.taskId ?? ""),
          ),
          pageIds: row.pageIds,
          focusPageId: storedSeoAnalysisBatch(row.request)?.focusPageId ?? null,
          savedAt: result ? result.observedAt.toISOString() : null,
          issues:
            result && summary
              ? seoBatchCheckIssues(summary, result, privateRows)
              : null,
        };
      });
    return {
      id,
      state: batchState(checks.map((check) => check.status)),
      startedAt: new Date(
        Math.min(...rows.map((row) => row.createdAt.getTime())),
      ).toISOString(),
      checks,
    };
  });
  return {
    batches,
    pageCheckTaskIds: new Set(
      children.flatMap((row) =>
        row.kind === "page_check" && row.taskId ? [row.taskId] : [],
      ),
    ),
  };
}
