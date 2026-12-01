import { type Prisma, TaskStatus } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

import { conflict, notFound } from "@/helpers/error";
import type {
  ProjectSeoWorkspace,
  SeoActor,
} from "@/schemas/project-seo.schema";
import { seoAnalysisStatus } from "./seo-analysis-status";

type SeoActiveCheck = NonNullable<ProjectSeoWorkspace["activeCheck"]>;

export const SEO_INACTIVE_TASK_STATUSES: readonly TaskStatus[] = [
  TaskStatus.COMPLETED,
  TaskStatus.FAILED,
  TaskStatus.CANCELED,
];

/** Called after the owner lock and idempotency lookup, before dispatching a new Task. */
export async function requireNoActiveSeoAnalysis(
  tx: Prisma.TransactionClient,
  actor: Pick<SeoActor, "owner">,
  ignoreTaskId?: string,
): Promise<void> {
  // A row lock alone preserves an older Serializable snapshot. A write makes a stale caller retry after any
  // concurrent dispatch, including the scheduler's Read Committed transaction, before inspecting active Tasks.
  if (actor.owner.kind === "audit") {
    const activeAudit = await tx.$executeRaw`
      UPDATE ${sharedTable("seo_audit")} SET "updatedAt" = "updatedAt" WHERE id = ${actor.owner.id}::uuid AND "deletedAt" IS NULL AND "archivedAt" IS NULL
    `;
    if (!activeAudit) throw notFound("SEO audit not found");
  } else
    await tx.$executeRaw`
      UPDATE ${sharedTable("project")} SET "updatedAt" = "updatedAt" WHERE id = ${actor.owner.id}::uuid
    `;
  if (await hasActiveSeoAnalysis(tx, actor, ignoreTaskId))
    throw conflict(
      "This audit already has an active check. Wait for it to finish or cancel its Task.",
      { kind: CORE_API_ERROR_KINDS.SEO_AUDIT_ACTIVE_CHECK },
    );
}

type ActiveSeoAnalysisRow = {
  id: string;
  kind: string;
  status: string;
  taskStatus: string;
  pageIds: string[];
  createdAt: Date;
};

/** The owner's checks whose Task is still open: the owner runs one check at a time, on any of its pages. */
async function activeSeoAnalyses(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  actor: Pick<SeoActor, "owner">,
  ignoreTaskId?: string,
) {
  const owner =
    actor.owner.kind === "audit"
      ? PrismaRaw.sql`a."auditId" = ${actor.owner.id}::uuid AND a."projectId" IS NULL`
      : PrismaRaw.sql`a."projectId" = ${actor.owner.id}::uuid AND a."auditId" IS NULL`;
  return db.$queryRaw<ActiveSeoAnalysisRow[]>`
    SELECT a.id, a.kind, a.status, t.status::text AS "taskStatus", a."pageIds", a."createdAt"
    FROM ${sharedTable("project_seo_analysis")} a
    JOIN ${sharedTable("task")} t ON t.id = a."taskId"
    WHERE ${owner} AND t."archivedAt" IS NULL
      AND t.status::text NOT IN (${PrismaRaw.join(SEO_INACTIVE_TASK_STATUSES)})
      AND ${ignoreTaskId ? PrismaRaw.sql`t.id <> ${ignoreTaskId}` : PrismaRaw.sql`TRUE`}
  `;
}

/** Whether a check of the owner's still runs. */
export async function hasActiveSeoAnalysis(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  actor: Pick<SeoActor, "owner">,
  ignoreTaskId?: string,
): Promise<boolean> {
  return (await activeSeoAnalyses(db, actor, ignoreTaskId)).length > 0;
}

/** The check that makes `requireNoActiveSeoAnalysis` refuse a new one, read with the same rule. Null when none does. */
export async function seoActiveCheck(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  actor: Pick<SeoActor, "owner">,
): Promise<SeoActiveCheck | null> {
  const checks = (await activeSeoAnalyses(db, actor)).map((row) => ({
    analysisId: row.id,
    kind: row.kind as SeoActiveCheck["kind"],
    // A saved result does not free the slot while its Task stays open.
    status:
      seoAnalysisStatus(row.status, row.taskStatus) === "requested"
        ? ("requested" as const)
        : ("running" as const),
    pageIds: row.pageIds,
    createdAt: row.createdAt.toISOString(),
  }));
  const rank = (check: SeoActiveCheck) =>
    (check.status === "running" ? 0 : 2) +
    (check.kind === "audit_full" ? 0 : 1);
  return (
    checks.toSorted(
      (a, b) =>
        rank(a) - rank(b) ||
        b.createdAt.localeCompare(a.createdAt) ||
        a.analysisId.localeCompare(b.analysisId),
    )[0] ?? null
  );
}

/** Restoring or reopening a linked Task must acquire the same Audit slot as a new dispatch. */
export async function requireSeoTaskReactivation(
  tx: Prisma.TransactionClient,
  taskId: string,
): Promise<void> {
  const analysis = await tx.projectSeoAnalysis.findUnique({
    where: { taskId },
    select: { auditId: true, projectId: true },
  });
  if (!analysis) return;
  const owner = analysis.auditId
    ? { kind: "audit" as const, id: analysis.auditId }
    : analysis.projectId
      ? { kind: "project" as const, id: analysis.projectId }
      : null;
  if (!owner) throw conflict("The SEO check no longer has an audit");
  await requireNoActiveSeoAnalysis(tx, { owner }, taskId);
}
