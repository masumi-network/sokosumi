import { type Prisma, TaskStatus } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

import { conflict, notFound } from "@/helpers/error";
import type {
  ProjectSeoWorkspace,
  SeoActor,
} from "@/schemas/project-seo.schema";
import { seoLinkedTaskWhere } from "./project-seo-store";
import { seoAnalysisStatus } from "./seo-analysis-status";

type SeoActiveCheck = NonNullable<ProjectSeoWorkspace["activeCheck"]>;

export const SEO_INACTIVE_TASK_STATUSES: readonly TaskStatus[] = [
  TaskStatus.COMPLETED,
  TaskStatus.FAILED,
  TaskStatus.CANCELED,
];

/** An open Task that waits for its owner, not for the agent. */
export const SEO_ATTENTION_TASK_STATUSES: readonly string[] = [
  TaskStatus.OUT_OF_CREDITS,
  TaskStatus.INPUT_REQUIRED,
  TaskStatus.APPROVAL_REQUIRED,
  TaskStatus.AUTHENTICATION_REQUIRED,
  TaskStatus.GRANT_PENDING,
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

/** The slot rule: a check holds its owner's slot while its Task is open and not archived. */
const SEO_SLOT_TASK = PrismaRaw.sql`t."archivedAt" IS NULL
      AND t.status::text NOT IN (${PrismaRaw.join(SEO_INACTIVE_TASK_STATUSES)})`;

type ActiveSeoAnalysisRow = {
  id: string;
  kind: string;
  status: string;
  taskId: string;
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
    SELECT a.id, a.kind, a.status, t.id AS "taskId", t.status::text AS "taskStatus", a."pageIds", a."createdAt"
    FROM ${sharedTable("project_seo_analysis")} a
    JOIN ${sharedTable("task")} t ON t.id = a."taskId"
    WHERE ${owner} AND ${SEO_SLOT_TASK}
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

/** The Audits among `auditIds` that hold a check slot, by the rule of `requireNoActiveSeoAnalysis`, in one read. */
export async function seoAuditsWithActiveCheck(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  auditIds: string[],
): Promise<Set<string>> {
  if (!auditIds.length) return new Set();
  // One probe per listed Audit that stops at its first open Task, not a join over every check of the page.
  const rows = await db.$queryRaw<Array<{ auditId: string }>>`
    SELECT o.id AS "auditId"
    FROM unnest(${auditIds}::uuid[]) AS o(id)
    WHERE EXISTS (
      SELECT 1
      FROM ${sharedTable("project_seo_analysis")} a
      JOIN ${sharedTable("task")} t ON t.id = a."taskId"
      WHERE a."auditId" = o.id AND a."projectId" IS NULL AND ${SEO_SLOT_TASK}
    )
  `;
  return new Set(rows.map((row) => row.auditId));
}

/**
 * The check that makes `requireNoActiveSeoAnalysis` refuse a new one, read with the same rule. Null when none does.
 * Its Task's status and id show only where the reader can see that Task; otherwise the stored status speaks.
 */
export async function seoActiveCheck(
  db: Pick<Prisma.TransactionClient, "$queryRaw" | "task">,
  actor: Pick<SeoActor, "owner" | "workspaceId" | "userId">,
  ownerPrivateAccess: boolean,
): Promise<SeoActiveCheck | null> {
  const rows = await activeSeoAnalyses(db, actor);
  const visible = new Set(
    rows.length
      ? (
          await db.task.findMany({
            where: {
              id: { in: rows.map((row) => row.taskId) },
              ...seoLinkedTaskWhere(actor, ownerPrivateAccess),
            },
            select: { id: true },
          })
        ).map((task) => task.id)
      : [],
  );
  const checks = rows.map((row) => {
    const taskStatus = visible.has(row.taskId) ? row.taskStatus : undefined;
    return {
      analysisId: row.id,
      kind: row.kind as SeoActiveCheck["kind"],
      // A saved result does not free the slot while its Task stays open.
      status:
        seoAnalysisStatus(
          row.status,
          taskStatus ? { status: taskStatus } : undefined,
        ) === "requested"
          ? ("requested" as const)
          : ("running" as const),
      pageIds: row.pageIds,
      createdAt: row.createdAt.toISOString(),
      taskId: taskStatus ? row.taskId : null,
      needsAttention: SEO_ATTENTION_TASK_STATUSES.includes(taskStatus ?? ""),
    };
  });
  // A check that waits for its owner comes first: the reader can move it on.
  const rank = (check: SeoActiveCheck) =>
    (check.needsAttention ? 0 : 4) +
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

/**
 * Whether a later read of the active check's Task disagrees with it: the Task ended or was archived, its wait for the
 * owner changed, or the agent started it. A Task the later read does not hold cannot disagree.
 */
export function seoActiveCheckIsStale(
  check: SeoActiveCheck,
  tasks: { id: string; status: TaskStatus; archivedAt: Date | null }[],
): boolean {
  const task = check.taskId
    ? tasks.find((row) => row.id === check.taskId)
    : undefined;
  if (!task) return false;
  return (
    task.archivedAt !== null ||
    SEO_INACTIVE_TASK_STATUSES.includes(task.status) ||
    SEO_ATTENTION_TASK_STATUSES.includes(task.status) !==
      check.needsAttention ||
    (check.status === "requested" && task.status === TaskStatus.RUNNING)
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
