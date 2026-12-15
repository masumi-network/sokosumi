import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";

import { conflict, forbidden, notFound } from "@/helpers/error";
import type { JobOwnerContext } from "@/helpers/job";
import { validateCreditBalance } from "@/helpers/job-write";
import { requireOwnerSeat } from "@/helpers/owner-seat";
import type { NetworkScope } from "@/lib/db/network-scope";
import { serializableTransaction } from "@/lib/db/transaction";
import { requireNotCmoProject } from "@/services/cmo-cuso.service";

/**
 * The payer checks of an x402 hire: before the outbound calls, and again in
 * the debit transaction, where the rows they read are locked first.
 */

export interface X402Payer {
  owner: JobOwnerContext;
  /** The Task that names the payer, or null for a direct hire. */
  taskId: string | null;
  projectId: string | null;
  /**
   * Repeats the caller's access check inside the transaction and returns the
   * payer it reads now. A payer other than `owner` is a 409. `cents` is the
   * amount this check is for: a floor before the 402, then its price.
   */
  authorize?: (
    tx: Prisma.TransactionClient,
    cents: bigint,
  ) => Promise<JobOwnerContext>;
}

const CONFLICT_MESSAGE =
  "x402 hire conflicted with a concurrent request. Please retry.";

function payerChanged(): Error {
  return conflict(
    "The payer of this hire changed while it ran. Nothing was charged; retry the same request.",
    { kind: "concurrency_conflict" },
  );
}

function samePayer(a: JobOwnerContext, b: JobOwnerContext): boolean {
  return (
    a.ownerId === b.ownerId &&
    a.organizationId === b.organizationId &&
    a.workspaceId === b.workspaceId
  );
}

/**
 * Holds the rows that name and admit the payer until the debit commits: the
 * Task, the owner's organization membership and the Project, in that order
 * (the order the Task chat send takes Task and membership). A move of the
 * Task, a membership removal or a Project move then waits for the debit, or
 * the debit waits for it and its serializable snapshot fails, so the retry
 * reads the new state. Run it first in the debit transaction.
 */
async function lockPayerRows(
  tx: Prisma.TransactionClient,
  payer: X402Payer,
): Promise<void> {
  const { owner, taskId, projectId } = payer;
  if (taskId !== null) {
    const [task] = await tx.$queryRaw<JobOwnerContext[]>`
      SELECT "ownerId", "organizationId", "workspaceId"
      FROM ${sharedTable("task")} WHERE "id" = ${taskId} FOR SHARE
    `;
    if (!task) throw notFound("Task not found");
    if (!samePayer(task, owner)) throw payerChanged();
  }
  if (owner.organizationId !== null && owner.ownerId !== null) {
    const members = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM ${sharedTable("member")}
      WHERE "organizationId" = ${owner.organizationId}
        AND "userId" = ${owner.ownerId}
      FOR SHARE
    `;
    if (members.length === 0) {
      throw forbidden(
        "The payer is no longer a member of the organization. Nothing was charged.",
      );
    }
  }
  if (projectId !== null) {
    const [project] = await tx.$queryRaw<{ workspaceId: string }[]>`
      SELECT "workspaceId" FROM ${sharedTable("project")}
      WHERE "id" = ${projectId}::uuid FOR SHARE
    `;
    if (project?.workspaceId !== owner.workspaceId) {
      throw notFound("Project not found");
    }
  }
}

/** The payer's access, seat, Project and balance, in `tx`. */
async function checkPayer(
  tx: Prisma.TransactionClient,
  payer: X402Payer,
  scope: NetworkScope,
  cents: bigint,
): Promise<void> {
  const { owner, projectId } = payer;
  if (payer.authorize && !samePayer(await payer.authorize(tx, cents), owner)) {
    throw payerChanged();
  }
  await requireOwnerSeat(owner.ownerId, owner.organizationId, tx);
  if (projectId !== null) {
    await requireNotCmoProject(projectId, owner.workspaceId, tx);
  }
  await validateCreditBalance(
    scope,
    owner.ownerId,
    owner.organizationId,
    cents,
    tx,
    { projectId },
  );
}

/** The checks in one serializable read, before any outbound call. */
export async function preflightPayer(
  payer: X402Payer,
  scope: NetworkScope,
  cents: bigint,
): Promise<void> {
  await serializableTransaction(
    (tx) => checkPayer(tx, payer, scope, cents),
    CONFLICT_MESSAGE,
  );
}

/** Locks the payer's rows, then checks them again, in the debit `tx`. */
export async function lockAndCheckPayer(
  tx: Prisma.TransactionClient,
  payer: X402Payer,
  scope: NetworkScope,
  cents: bigint,
): Promise<void> {
  await lockPayerRows(tx, payer);
  await checkPayer(tx, payer, scope, cents);
}
