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

/**
 * How long an open check holds back a check that no person started: a monitor Run, a crawl continuation, a Soko Bot
 * request. Past it the Task is taken as stuck. It matches Web `SEO_CHECK_STALE_MS`.
 */
export const SEO_SLOT_LEASE_MS = 3 * 60 * 60 * 1000;

/** Locks the owner row: a stale caller retries after any concurrent dispatch, archive or reopen. */
async function lockSeoOwner(
  tx: Prisma.TransactionClient,
  actor: Pick<SeoActor, "owner">,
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
}

const activeCheckConflict = () =>
  conflict(
    "This audit already has an active check. Wait for it to finish or cancel its Task.",
    { kind: CORE_API_ERROR_KINDS.SEO_AUDIT_ACTIVE_CHECK },
  );

/** Archive refuses while any check of the owner is in flight. */
export async function requireIdleSeoOwner(
  tx: Prisma.TransactionClient,
  actor: Pick<SeoActor, "owner">,
): Promise<void> {
  await lockSeoOwner(tx, actor);
  if ((await activeSeoAnalyses(tx, actor)).length > 0)
    throw activeCheckConflict();
}

/**
 * Called after the owner lock and idempotency lookup, before dispatching a new Task. A check a person starts never
 * waits. Any other waits only for a check whose Task moved within `SEO_SLOT_LEASE_MS`, so a stuck Task blocks nothing.
 */
export async function requireSeoDispatchSlot(
  tx: Prisma.TransactionClient,
  actor: Pick<SeoActor, "owner">,
  options: { humanOneOff: boolean; ignoreTaskId?: string },
): Promise<void> {
  await lockSeoOwner(tx, actor);
  if (options.humanOneOff) return;
  if (await hasLeasedSeoAnalysis(tx, actor, options.ignoreTaskId))
    throw activeCheckConflict();
}

/**
 * The slot rule: a check is in flight while its Task is open and not archived, whatever its stored status. Archive
 * waits for every such check; a dispatch that no person started waits only for one within `SEO_SLOT_LEASE_MS`.
 * A failed check is still in flight: its open Task can deliver again, and the next upload of a report revives the check.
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
 * Whether a check waits for its owner: its Task is open, and the check failed (only closing that Task ends the check)
 * or the Task waits for its owner. `status` is the check's `seoAnalysisStatus`. A Task the reader cannot see is open
 * where the slot read found it (`inSlotRead`) and shows no status: only a failed check speaks.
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

const seoOwnerSql = (actor: Pick<SeoActor, "owner">) =>
  actor.owner.kind === "audit"
    ? PrismaRaw.sql`a."auditId" = ${actor.owner.id}::uuid AND a."projectId" IS NULL`
    : PrismaRaw.sql`a."projectId" = ${actor.owner.id}::uuid AND a."auditId" IS NULL`;

/** The owner's checks whose Task is still open: every check in flight, on any of its pages. */
export async function activeSeoAnalyses(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  actor: Pick<SeoActor, "owner">,
) {
  return db.$queryRaw<ActiveSeoAnalysisRow[]>`
    SELECT a.id, a.kind, a.status, t.id AS "taskId", a."pageIds", a."createdAt"
    FROM ${sharedTable("project_seo_analysis")} a
    JOIN ${sharedTable("task")} t ON t.id = a."taskId"
    WHERE ${seoOwnerSql(actor)} AND ${SEO_SLOT_TASK}
  `;
}

/** Whether a check of the owner's is in flight and its Task moved within `SEO_SLOT_LEASE_MS`. */
export async function hasLeasedSeoAnalysis(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  actor: Pick<SeoActor, "owner">,
  ignoreTaskId?: string,
): Promise<boolean> {
  const rows = await db.$queryRaw<unknown[]>`
    SELECT 1
    FROM ${sharedTable("project_seo_analysis")} a
    JOIN ${sharedTable("task")} t ON t.id = a."taskId"
    WHERE ${seoOwnerSql(actor)} AND ${SEO_SLOT_TASK}
      AND t."updatedAt" > (now() AT TIME ZONE 'UTC') - ${SEO_SLOT_LEASE_MS}::bigint * interval '1 millisecond'
      AND ${ignoreTaskId ? PrismaRaw.sql`t.id <> ${ignoreTaskId}` : PrismaRaw.sql`TRUE`}
    LIMIT 1
  `;
  return rows.length > 0;
}

/**
 * Whether a continuation of the crawl `continues` has an open Task, whatever its age, or with `charged` also one that
 * holds a settlement receipt, whatever its Task's status now. The lease does not apply: an open Task can still
 * complete and charge, so a second continuation of the same crawl would bill the same pages twice.
 */
export async function hasOpenCrawlOf(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  actor: Pick<SeoActor, "owner">,
  continues: string,
  options: { ignoreTaskId?: string; charged?: boolean } = {},
): Promise<boolean> {
  const { ignoreTaskId, charged } = options;
  const rows = await db.$queryRaw<unknown[]>`
    SELECT 1
    FROM ${sharedTable("project_seo_analysis")} a
    JOIN ${sharedTable("task")} t ON t.id = a."taskId"
    WHERE ${seoOwnerSql(actor)}
      AND (${SEO_SLOT_TASK}${charged ? PrismaRaw.sql` OR a.request->'fullAuditCost' IS NOT NULL` : PrismaRaw.empty})
      AND a.kind = 'crawl_next' AND a.request->>'continues' = ${continues}
      AND ${ignoreTaskId ? PrismaRaw.sql`t.id <> ${ignoreTaskId}` : PrismaRaw.sql`TRUE`}
    LIMIT 1
  `;
  return rows.length > 0;
}

/**
 * Whether a continuation of the crawl `continues` other than `analysis` charged for these pages: it holds a
 * settlement receipt, whatever its Task's status now, and its Report imported or can still arrive within
 * `SEO_SLOT_LEASE_MS` of the charge. Past that without a Report the sale takes the Report as lost and sells the step
 * again: that sale may charge. A receipt from before `fullAuditChargedAt` reads the row's `updatedAt`: the charge
 * or a later write, so the wait can only run longer.
 */
export async function crawlStepCharged(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  analysis: { id: string; auditId: string | null; projectId: string | null },
  continues: string,
): Promise<boolean> {
  const rows = await db.$queryRaw<unknown[]>`
    SELECT 1
    FROM ${sharedTable("project_seo_analysis")} a
    WHERE a.kind = 'crawl_next' AND a.id <> ${analysis.id}::uuid
      AND a."auditId" IS NOT DISTINCT FROM ${analysis.auditId}::uuid
      AND a."projectId" IS NOT DISTINCT FROM ${analysis.projectId}::uuid
      AND a.request->>'continues' = ${continues}
      AND a.request->'fullAuditCost' IS NOT NULL
      AND (a.status = 'completed'
        OR coalesce((a.request->>'fullAuditChargedAt')::timestamptz, a."updatedAt" AT TIME ZONE 'UTC')
          > now() - ${SEO_SLOT_LEASE_MS}::bigint * interval '1 millisecond')
    LIMIT 1
  `;
  return rows.length > 0;
}

export const SEO_CRAWL_OPEN_MESSAGE =
  "A crawl of these next pages is still open. Wait for it to finish, or cancel its Task.";
const SEO_CRAWL_TAKEN_MESSAGE =
  "Another crawl of these next pages is open or completed. Start the next crawl from the newest one instead.";

/** The checks in flight, whose Task is open, per Audit among `auditIds`. */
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
 * The check in flight that the workspace shows, from the `slots` of `activeSeoAnalyses` and the
 * reader's one Task read, which holds every slot Task the reader can see. The check rows of the response read the same
 * Tasks, so a check this read shows ended is not shown as open. Null when none is left. A failed check whose Task
 * stays open needs its owner: only closing that Task ends the check. A Task the reader cannot see shows neither its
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
        // A saved result does not end the check while its Task stays open. A rejected report does not either: the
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

/**
 * Restoring or reopening a linked Task takes the owner lock like a new dispatch. A person's reopen never waits; a
 * monitor Run, a crawl continuation or a Soko Bot Task waits like its dispatch would.
 */
export async function requireSeoTaskReactivation(
  tx: Prisma.TransactionClient,
  taskId: string,
): Promise<void> {
  const analysis = await tx.projectSeoAnalysis.findUnique({
    where: { taskId },
    select: { auditId: true, projectId: true, kind: true, request: true },
  });
  if (!analysis) return;
  const owner = analysis.auditId
    ? { kind: "audit" as const, id: analysis.auditId }
    : analysis.projectId
      ? { kind: "project" as const, id: analysis.projectId }
      : null;
  if (!owner) throw conflict("The SEO check no longer has an audit");
  const task = await tx.task.findUniqueOrThrow({
    where: { id: taskId },
    select: { scheduleId: true, creatorSokoBotId: true },
  });
  await requireSeoDispatchSlot(
    tx,
    { owner },
    {
      humanOneOff:
        !task.scheduleId &&
        !task.creatorSokoBotId &&
        analysis.kind !== "crawl_next" &&
        // An automated runner, such as a CMO rankings check, has neither on its Task.
        (analysis.request as { automated?: unknown } | null)?.automated !==
          true,
      ignoreTaskId: taskId,
    },
  );
  const continues = (analysis.request as { continues?: unknown } | null)
    ?.continues;
  if (
    analysis.kind === "crawl_next" &&
    typeof continues === "string" &&
    // A completed sibling charged for these pages, also when its Report is lost: the lost-report sale stays open instead.
    (await hasOpenCrawlOf(tx, { owner }, continues, {
      ignoreTaskId: taskId,
      charged: true,
    }))
  )
    throw conflict(SEO_CRAWL_TAKEN_MESSAGE);
}
