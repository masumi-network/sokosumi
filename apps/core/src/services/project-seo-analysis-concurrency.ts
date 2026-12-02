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

/**
 * The slot rule: a check holds its owner's slot while its Task is open and not archived, whatever its stored status.
 * A failed check still holds it: its open Task can deliver again, and the next upload of a report revives the check.
 */
const SEO_SLOT_TASK = PrismaRaw.sql`t."archivedAt" IS NULL
      AND t.status::text NOT IN (${PrismaRaw.join(SEO_INACTIVE_TASK_STATUSES)})`;

/** `SEO_SLOT_TASK` for a Task already read. */
export function seoTaskHoldsSlot(task: {
  status: TaskStatus;
  archivedAt: Date | null;
}): boolean {
  return !task.archivedAt && !SEO_INACTIVE_TASK_STATUSES.includes(task.status);
}

/**
 * Whether a check waits for its owner: its Task holds the slot, and the check failed (only closing that Task frees
 * the slot) or the Task waits for its owner. `status` is the check's `seoAnalysisStatus`. A Task the reader cannot
 * see holds the slot where the slot read found it (`inSlotRead`) and shows no status: only a failed check speaks.
 */
export function seoCheckNeedsAttention(
  status: string,
  task: { status: TaskStatus; archivedAt: Date | null } | undefined,
  inSlotRead: boolean,
): boolean {
  if (task ? !seoTaskHoldsSlot(task) : !inSlotRead) return false;
  return (
    status === "failed" ||
    SEO_ATTENTION_TASK_STATUSES.includes(task?.status ?? "")
  );
}

type ActiveSeoAnalysisRow = {
  id: string;
  kind: string;
  status: string;
  taskId: string;
  pageIds: string[];
  createdAt: Date;
};

/** The owner's checks whose Task is still open: the owner runs one check at a time, on any of its pages. */
export async function activeSeoAnalyses(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  actor: Pick<SeoActor, "owner">,
  ignoreTaskId?: string,
) {
  const owner =
    actor.owner.kind === "audit"
      ? PrismaRaw.sql`a."auditId" = ${actor.owner.id}::uuid AND a."projectId" IS NULL`
      : PrismaRaw.sql`a."projectId" = ${actor.owner.id}::uuid AND a."auditId" IS NULL`;
  return db.$queryRaw<ActiveSeoAnalysisRow[]>`
    SELECT a.id, a.kind, a.status, t.id AS "taskId", a."pageIds", a."createdAt"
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

/** The checks that hold their Audit's slot, by the rule of `requireNoActiveSeoAnalysis`, per Audit among `auditIds`. */
export async function seoAuditSlotChecks(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  auditIds: string[],
): Promise<Map<string, { status: string; taskId: string }[]>> {
  if (!auditIds.length) return new Map();
  // Every slot holder, not the first: the list says whether one of them waits for its owner. An Audit without an open
  // Task reads each of its checks either way.
  const rows = await db.$queryRaw<
    Array<{ auditId: string; status: string; taskId: string }>
  >`
    SELECT a."auditId", a.status, a."taskId"
    FROM unnest(${auditIds}::uuid[]) AS o(id)
    JOIN ${sharedTable("project_seo_analysis")} a ON a."auditId" = o.id
    JOIN ${sharedTable("task")} t ON t.id = a."taskId"
    WHERE a."projectId" IS NULL AND ${SEO_SLOT_TASK}
  `;
  return Map.groupBy(rows, (row) => row.auditId);
}

/**
 * The check that makes `requireNoActiveSeoAnalysis` refuse a new one, from the `slots` of `activeSeoAnalyses` and the
 * reader's one Task read, which holds every slot Task the reader can see. The check rows of the response read the same
 * Tasks, so a check this read shows ended is not shown as open. Null when none is left. A failed check whose Task
 * stays open needs its owner: only closing that Task frees the slot. A Task the reader cannot see shows neither its
 * status nor its id; the stored status speaks.
 */
export function seoActiveCheck(
  slots: ActiveSeoAnalysisRow[],
  tasks: { id: string; status: TaskStatus; archivedAt: Date | null }[],
): SeoActiveCheck | null {
  const checks = slots.flatMap((row) => {
    const task = tasks.find((item) => item.id === row.taskId);
    if (task && !seoTaskHoldsSlot(task)) return [];
    const status = seoAnalysisStatus(row.status, task);
    return [
      {
        analysisId: row.id,
        kind: row.kind as SeoActiveCheck["kind"],
        // A saved result does not free the slot while its Task stays open. A rejected report does not either: the
        // check says it failed.
        status:
          status === "failed"
            ? ("failed" as const)
            : status === "requested"
              ? ("requested" as const)
              : ("running" as const),
        pageIds: row.pageIds,
        createdAt: row.createdAt.toISOString(),
        taskId: task ? row.taskId : null,
        needsAttention: seoCheckNeedsAttention(status, task, true),
      },
    ];
  });
  // A check that waits for its owner comes first: the reader can move it on. Among those, one whose Task the reader
  // sees comes first: a hidden Task gives the reader nothing to open.
  const rank = (check: SeoActiveCheck) =>
    (check.needsAttention ? (check.taskId ? 0 : 4) : 8) +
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

export const SEO_TASK_ENDED_WITHOUT_RESULT =
  "The Task failed or was canceled before a result was imported";

/** A reopened Task can still deliver, so its check did not end without a result. A rejected report stays failed. */
export async function reviveSeoAnalysisOfReopenedTask(
  tx: Prisma.TransactionClient,
  taskId: string,
): Promise<void> {
  // A Serializable reopen whose snapshot predates the ended-Task sweep fails here with 40001 and retries.
  await tx.$queryRaw`
    SELECT id FROM ${sharedTable("project_seo_analysis")} WHERE "taskId" = ${taskId} AND status = 'requested'
    FOR NO KEY UPDATE
  `;
  await tx.projectSeoAnalysis.updateMany({
    where: {
      taskId,
      status: "failed",
      failureReason: SEO_TASK_ENDED_WITHOUT_RESULT,
    },
    data: { status: "requested", failureReason: null },
  });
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
