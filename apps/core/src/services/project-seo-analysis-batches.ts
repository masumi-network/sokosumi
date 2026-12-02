import type {
  ProjectSeoAnalysis,
  ProjectSeoObservation,
} from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { seoIssueKey } from "@sokosumi/utils";
import { internalServerError } from "@/helpers/error";
import { publicSeoPayloadSchema } from "@/helpers/project-seo-report";
import { scopedObservationChecks } from "@/helpers/seo-checklist-breakdown";
import prisma from "@/lib/db/prisma";
import { storedSeoAnalysisBatch } from "@/lib/seo/analysis-batch";
import type {
  ProjectSeoWorkspace,
  SeoActor,
} from "@/schemas/project-seo.schema";
import { SEO_ATTENTION_TASK_STATUSES } from "./project-seo-analysis-concurrency";
import { SEO_ISSUE_SEVERITIES } from "./project-seo-check-identity";
import { indexAuditFindings } from "./project-seo-index-projection";
import {
  normalizeSeoUrl,
  seoLinkedTaskWhere,
  seoOwnerWhere,
} from "./project-seo-store";
import { seoAnalysisStatus } from "./seo-analysis-status";

type SeoAnalysisBatch = NonNullable<
  ProjectSeoWorkspace["analysisBatches"]
>[number];

const BATCH_CHECK_KINDS = ["audit_full", "page_check"];

/** The issues a check found on its own pages, as the runs row counts them: null where it checked nothing or only some of them. */
export function seoBatchCheckIssues(
  row: ProjectSeoObservation,
  pageUrls: Set<string>,
  privateRows: ProjectSeoObservation[],
) {
  const parsed = publicSeoPayloadSchema.safeParse(row.payload);
  if (!parsed.success)
    throw internalServerError("Stored SEO evidence is not readable");
  // A page of the check that its report does not name (a page that timed out) leaves a count of only some pages.
  const reported = new Set(parsed.data.pageUrls.map(normalizeSeoUrl));
  if ([...pageUrls].some((url) => !reported.has(url))) return null;
  const ownPage = (url: string) => pageUrls.has(normalizeSeoUrl(url));
  const { coverage } = scopedObservationChecks(parsed.data, ownPage);
  const issues =
    new Set(
      parsed.data.findings
        .filter(
          (item) =>
            SEO_ISSUE_SEVERITIES.has(item.severity) && ownPage(item.pageUrl),
        )
        .map((item) => seoIssueKey({ observationId: row.id, ...item })),
    ).size +
    (indexAuditFindings(privateRows, [row], pageUrls, {}).counts.get(row.id) ??
      0);
  const incomplete =
    !coverage.checked || coverage.failed || coverage.modules?.failed;
  return issues === 0 && incomplete ? null : issues;
}

function batchState(
  statuses: SeoAnalysisBatch["checks"][number]["status"][],
): SeoAnalysisBatch["state"] {
  if (statuses.some((status) => status === "requested" || status === "running"))
    return "running";
  const failed = statuses.filter((status) => status === "failed").length;
  if (failed === statuses.length) return "failed";
  return failed ? "partial" : "completed";
}

/** The newest saved result of each Task, independent of filters. Only those payloads are read. */
async function newestResults(
  actor: SeoActor,
  taskIds: string[],
  loaded: ProjectSeoObservation[],
) {
  if (!taskIds.length) return new Map<string, ProjectSeoObservation>();
  const owner =
    actor.owner.kind === "audit"
      ? PrismaRaw.sql`"auditId" = ${actor.owner.id}::uuid AND "projectId" IS NULL`
      : PrismaRaw.sql`"projectId" = ${actor.owner.id}::uuid AND "auditId" IS NULL`;
  // One row per Task, in the order of SEO_EVIDENCE_ORDER: a Task with many files still returns one row.
  const rows = await prisma.$queryRaw<{ id: string; sourceTaskId: string }[]>`
    SELECT DISTINCT ON ("sourceTaskId") id, "sourceTaskId"
    FROM ${sharedTable("project_seo_observation")}
    WHERE ${owner}
      AND "ownerId" IS NULL
      AND "sourceTaskId" = ANY(${taskIds}::text[])
      AND kind IN (${PrismaRaw.join(BATCH_CHECK_KINDS)})
    ORDER BY "sourceTaskId", "observedAt" DESC, "createdAt" DESC, id DESC
  `;
  const loadedById = new Map(loaded.map((row) => [row.id, row]));
  const missing = rows.flatMap(({ id }) => (loadedById.has(id) ? [] : [id]));
  if (missing.length) {
    const saved = await prisma.projectSeoObservation.findMany({
      where: { id: { in: missing } },
    });
    for (const row of saved) loadedById.set(row.id, row);
  }
  return new Map(
    rows.flatMap(({ id, sourceTaskId }) => {
      const result = loadedById.get(id);
      return sourceTaskId && result ? [[sourceTaskId, result] as const] : [];
    }),
  );
}

/**
 * Every check of each batch that has a check in `inView`, with its status and result. The page and date filters of
 * the read do not cut a batch: its siblings, their Task status and their saved results are read again here, and the
 * results the workspace already loaded are reused. A check names its Task only where the reader can see that Task;
 * `pageCheckTaskIds` holds every page check's Task, for the runs rows that the reader sees without the Task.
 */
export async function loadSeoAnalysisBatches(
  actor: SeoActor,
  inView: ProjectSeoAnalysis[],
  loaded: ProjectSeoObservation[],
  pages: { id: string; url: string }[],
  privateMetricsAllowed: boolean,
  includePrivateIndexing: boolean,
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
    ? await prisma.projectSeoAnalysis.findMany({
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
  const children = await prisma.projectSeoAnalysis.findMany({
    where: {
      ...seoOwnerWhere(actor),
      OR: ids.map((id) => ({ request: { path: ["batch", "id"], equals: id } })),
    },
  });
  const taskIds = children.flatMap((row) => (row.taskId ? [row.taskId] : []));
  const auditTaskIds = children.flatMap((row) =>
    row.kind === "audit_full" && row.taskId ? [row.taskId] : [],
  );
  const [tasks, results, privateRows] = await Promise.all([
    taskIds.length
      ? prisma.task.findMany({
          where: {
            id: { in: taskIds },
            ...seoLinkedTaskWhere(actor, privateMetricsAllowed),
          },
          select: { id: true, status: true, archivedAt: true },
        })
      : [],
    newestResults(actor, taskIds, loaded),
    // The Search Console issues the runs row adds to an audit, read for every audit of the batch.
    privateMetricsAllowed && includePrivateIndexing && auditTaskIds.length
      ? prisma.projectSeoObservation.findMany({
          where: {
            ...seoOwnerWhere(actor),
            kind: "index_triage",
            ownerId: actor.userId,
            visibility: "PRIVATE",
            sourceTaskId: { in: auditTaskIds },
          },
          orderBy: [
            { observedAt: "desc" },
            { createdAt: "desc" },
            { id: "desc" },
          ],
        })
      : [],
  ]);
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const checkStatus = (row: ProjectSeoAnalysis) =>
    seoAnalysisStatus(
      row.status,
      row.taskId ? taskById.get(row.taskId) : undefined,
    );
  const urlOf = new Map(pages.map((page) => [page.id, page.url]));
  const batches = ids.map((id) => {
    const rows = children.filter(
      (row) => storedSeoAnalysisBatch(row.request)?.id === id,
    );
    const checks = rows
      .filter((row) => BATCH_CHECK_KINDS.includes(row.kind))
      .map((row) => {
        const result = row.taskId ? results.get(row.taskId) : undefined;
        const pageUrls = new Set(
          row.pageIds.flatMap((pageId) => urlOf.get(pageId) ?? []),
        );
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
          needsAttention:
            (status === "requested" || status === "running") &&
            SEO_ATTENTION_TASK_STATUSES.includes(task?.status ?? ""),
          pageIds: row.pageIds,
          focusPageId: storedSeoAnalysisBatch(row.request)?.focusPageId ?? null,
          savedAt: result ? result.observedAt.toISOString() : null,
          issues: result
            ? seoBatchCheckIssues(result, pageUrls, privateRows)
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
