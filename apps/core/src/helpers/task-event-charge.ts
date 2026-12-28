import type { Prisma } from "@sokosumi/database";
import { TaskStatus } from "@sokosumi/database";
import type { CoworkerSpendGuardContext } from "@/helpers/coworker-spend-guard";
import { chargesCredits } from "@/lib/credits/policy";
import type { NetworkScope, SharedDb } from "@/lib/db/network-scope";
import {
  botRefusingTaskCharge,
  coworkerOverLimit,
  DAILY_LIMIT_PAUSE_COMMENT,
  requireDailyCredits,
} from "@/lib/soko-bot/daily-credit-cap";
import {
  requireSeoTaskReactivation,
  reviveSeoAnalysisOfReopenedTask,
  SEO_INACTIVE_TASK_STATUSES,
} from "@/services/project-seo-analysis-concurrency";

import { conflict } from "./error.js";
import {
  createTaskEventTransaction,
  isInsufficientBalanceError,
} from "./task-credits.js";

/**
 * Statuses that may be paused to OUT_OF_CREDITS on insufficient balance.
 * Terminal tasks (COMPLETED/FAILED/CANCELED) and already-OUT_OF_CREDITS keep
 * their status — a failed charge on those surfaces as a plain 422 instead.
 *
 * Extracted from the task-events route so the x402 pay endpoint charges
 * through the exact same machinery (PR1-SPEC §3.5): one debit path, one
 * out-of-credits pause rule.
 */
const OUT_OF_CREDITS_PAUSE_STATUSES = new Set<TaskStatus>([
  TaskStatus.DRAFT,
  TaskStatus.QUEUED,
  TaskStatus.READY,
  TaskStatus.GRANT_PENDING,
  TaskStatus.INPUT_REQUIRED,
  TaskStatus.APPROVAL_REQUIRED,
  TaskStatus.AUTHENTICATION_REQUIRED,
  TaskStatus.CREDITS_TOPPED_UP,
  TaskStatus.RUNNING,
  TaskStatus.AWAITING_EXTERNAL,
]);

/**
 * Applies a task status transition guarded against concurrent movement: the
 * row must still be at the status this request read, or the transaction
 * rolls back with a 409. Shared by the task-events route (every
 * caller-requested or charge-replaced status) and the x402 pay flow's
 * OUT_OF_CREDITS pause, so the guard — and its load-bearing conflict
 * message — cannot drift between the two writers of the same transition.
 */
export async function applyGuardedTaskStatusUpdate(params: {
  tx: Prisma.TransactionClient;
  taskId: string;
  expectedStatus: TaskStatus;
  eventStatus: TaskStatus;
}): Promise<void> {
  const reopens =
    SEO_INACTIVE_TASK_STATUSES.includes(params.expectedStatus) &&
    !SEO_INACTIVE_TASK_STATUSES.includes(params.eventStatus);
  if (reopens) await requireSeoTaskReactivation(params.tx, params.taskId);
  const updateResult = await params.tx.task.updateMany({
    where: { id: params.taskId, status: params.expectedStatus },
    data: {
      status: params.eventStatus,
      // Leaving Queued drops its Run at (ADR 0041).
      ...(params.expectedStatus === TaskStatus.QUEUED &&
      params.eventStatus !== TaskStatus.QUEUED
        ? { runAt: null }
        : {}),
    },
  });
  if (updateResult.count !== 1) {
    throw conflict("Task status was changed by another request");
  }
  // After the Task write: the ended-Task sweep locks the Task row, so a check it failed before this reopen is seen.
  if (reopens) await reviveSeoAnalysisOfReopenedTask(params.tx, params.taskId);
}

/**
 * Charges a Task to its Owner (ADR 0057): their balance in the Task's
 * Organization, or their personal credits. `userId` null is work without an
 * Owner, charged to the Organization pool with no member. The Task's Project
 * credits are spent first (ADR 0067). `sokoBotId`: the bot that asked for the
 * charge; over its daily credit limit it is refused with a 422 and the Task
 * keeps its status. A Coworker's charge (`attribution`) over the limit of the
 * bot that created or assigned the Task pauses it like a short balance: its
 * work may be done, so the Task must neither fail nor hide the open charge.
 */
export async function chargeTaskCreditsOrMarkOutOfCredits(params: {
  userId: string | null;
  organizationId: string | null;
  projectId: string | null;
  cents: bigint;
  currentStatus: TaskStatus;
  scope: NetworkScope;
  tx: SharedDb;
  attribution?: {
    coworkerId?: string | null;
    workspaceId?: string | null;
    taskId?: string | null;
  };
  coworkerSpendGuard?: CoworkerSpendGuardContext;
  sokoBotId?: string;
}): Promise<{
  transactionId: string | null;
  /** When set, the billed status was rejected for balance and replaced. */
  eventStatus: TaskStatus | null;
  /** Set when a bot's daily limit, not the balance, paused the Task. */
  overDailyLimit?: true;
}> {
  const { coworkerId, taskId } = params.attribution ?? {};
  if (coworkerId && taskId && networkChargesCredits(params.scope)) {
    if (await botRefusingTaskCharge(params.tx, taskId, params.cents)) {
      if (!OUT_OF_CREDITS_PAUSE_STATUSES.has(params.currentStatus))
        throw coworkerOverLimit();
      return {
        transactionId: null,
        eventStatus: TaskStatus.OUT_OF_CREDITS,
        overDailyLimit: true,
      };
    }
  }
  try {
    const transactionId = await createTaskEventTransaction({
      userId: params.userId,
      organizationId: params.organizationId,
      projectId: params.projectId,
      cents: params.cents,
      scope: params.scope,
      tx: params.tx,
      ...(params.attribution ? { attribution: params.attribution } : {}),
      ...(params.coworkerSpendGuard
        ? { coworkerSpendGuard: params.coworkerSpendGuard }
        : {}),
    });
    // After the debit, which answers for a refused Network: reading the
    // Network of such a scope throws. A refusal here rolls the debit back.
    if (chargesCredits(params.scope.network))
      await requireDailyCredits(params.tx, params.sokoBotId, params.cents);
    return { transactionId, eventStatus: null };
  } catch (error) {
    // Terminal tasks (COMPLETED/FAILED/CANCELED) and already-OUT_OF_CREDITS keep
    // their status — rethrow as 422. Only mid-run tasks pause to OUT_OF_CREDITS.
    if (
      !isInsufficientBalanceError(error) ||
      !OUT_OF_CREDITS_PAUSE_STATUSES.has(params.currentStatus)
    ) {
      throw error;
    }
    // Caller persists OUT_OF_CREDITS then returns 422 (not the requested
    // outcome — the billed action did not land).
    return { transactionId: null, eventStatus: TaskStatus.OUT_OF_CREDITS };
  }
}

/** False for a refused Network too: the debit answers for that one. */
function networkChargesCredits(scope: NetworkScope): boolean {
  try {
    return chargesCredits(scope.network);
  } catch {
    return false;
  }
}

/**
 * Says in the Task's activity that the bot's daily limit, not the balance,
 * paused it. An event of its own, because the pause event keeps the
 * Coworker's comment, and dated after it, so readers see it last. It names no
 * author: one by the bot would keep the events sync from waking that bot.
 */
export async function explainDailyLimitPause(
  tx: Prisma.TransactionClient,
  pause: { taskId: string; createdAt: Date },
): Promise<void> {
  await tx.taskEvent.create({
    data: {
      taskId: pause.taskId,
      comment: DAILY_LIMIT_PAUSE_COMMENT,
      createdAt: new Date(pause.createdAt.getTime() + 1),
    },
  });
}

/**
 * Links a charged Task event to its debit, in the Network that holds the
 * debit, on the charge's open transaction: one insert, directly after the
 * event's. The event already carries the scope's Network as its tag; the
 * link's key to it refuses any other. A refusal by the database is a defect,
 * so nothing is caught and the charge rolls back.
 */
export async function linkTaskEventCharge(params: {
  scope: NetworkScope;
  tx: SharedDb;
  taskEventId: string;
  transactionId: string;
}): Promise<void> {
  const { scope, tx, taskEventId, transactionId } = params;
  await tx.$executeRaw`INSERT INTO ${scope.networkTable("task_event_charge")} ("taskEventId", "network", "transactionId") VALUES (${taskEventId}, ${scope.network}, ${transactionId})`;
}
