import { randomUUID } from "node:crypto";
import { netTable, sharedTable } from "@sokosumi/database/sql-tables";
import { waitUntil } from "@vercel/functions";
import { getEnv } from "@/config/env";
import { networkStamp, readPreprodControl } from "@/helpers/preprod-control";
import { networkUsesSharedSchema } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import {
  createCoreLogger,
  logCoreWarning,
  runAsBackgroundWork,
} from "@/lib/evlog";
import { isPreprodOn, networkKey } from "@/lib/network";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { DetachedNetworkRefusal } from "@/lib/soko-bot/detached-network";
import { syncLockService } from "@/services/sync-lock.service";

export const PREPROD_FOREIGN_DECISIONS_SYNC_LOCK_KEY = networkKey(
  "preprod",
  "soko-bot-foreign-decisions-sync",
);
export const PREPROD_FOREIGN_DECISIONS_CURSOR_KEY = networkKey(
  "preprod",
  "soko-bot-foreign-decisions-sync",
);
export const FOREIGN_DECISION_BATCH_SIZE = 500;

interface ForeignDecisionPageRow {
  delegationId: string;
  jobId: string;
  turnId: string | null;
  outcome: string | null;
  error: string | null;
  decisionId: string | null;
}

function isLockTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: unknown }).code;
  const meta = (
    error as {
      meta?: {
        driverAdapterError?: { cause?: { originalCode?: unknown } };
      };
    }
  ).meta;
  const pgCode = meta?.driverAdapterError?.cause?.originalCode;
  return (
    code === "55P03" ||
    pgCode === "55P03" ||
    error.message.includes("55P03") ||
    error.message.includes("canceling statement due to lock timeout")
  );
}

export interface ReconcileForeignPreprodDecisionsInput {
  generation: number;
  abortSignal: AbortSignal;
  shouldContinue: () => boolean;
}

export interface ReconcileForeignPreprodDecisionsResult {
  scanned: number;
  expired: number;
  interrupted: boolean;
  locked: boolean;
}

export async function reconcileForeignPreprodDecisions(
  input: ReconcileForeignPreprodDecisionsInput,
): Promise<ReconcileForeignPreprodDecisionsResult> {
  if (
    !isPreprodOn() ||
    networkUsesSharedSchema() ||
    !getEnv().SOKO_BOT_ENABLED
  ) {
    return { scanned: 0, expired: 0, interrupted: false, locked: false };
  }
  if (!input.shouldContinue() || input.abortSignal.aborted) {
    return { scanned: 0, expired: 0, interrupted: true, locked: false };
  }

  const scan = await prisma.syncMetadata.findUnique({
    where: { key: PREPROD_FOREIGN_DECISIONS_CURSOR_KEY },
  });
  const after = scan?.cursorId || null;
  const { generation } = input;

  let pageRows: ForeignDecisionPageRow[];
  try {
    pageRows = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '500ms'`;
      return await tx.$queryRaw<ForeignDecisionPageRow[]>`
        WITH page AS MATERIALIZED (
          SELECT l."delegationId", l."jobId"
          FROM ${netTable("preprod", "soko_bot_delegation_job")} l
          WHERE (${after}::uuid IS NULL OR l."delegationId" > ${after}::uuid)
            AND l."network" = 'preprod'
          ORDER BY l."delegationId" ASC
          LIMIT ${FOREIGN_DECISION_BATCH_SIZE}
        )
        SELECT
          p."delegationId",
          p."jobId",
          d."turnId",
          d."outcome",
          d."error",
          pd."id" AS "decisionId"
        FROM page p
        LEFT JOIN ${sharedTable("soko_bot_delegation")} d
          ON d."id" = p."delegationId"
          AND d."network" = 'preprod'
          AND d."preprodGeneration" = ${generation}::int
          AND d."kind" = 'JOB'
          AND d."action" = 'hire_agent'
          AND d."outcome" IN ('processing', 'ambiguous', 'accepted')
        LEFT JOIN ${sharedTable("soko_bot_turn")} t
          ON t."id" = d."turnId"
          AND t."network" = 'mainnet'
        LEFT JOIN ${sharedTable("soko_bot_pending_decision")} pd
          ON pd."turnId" = t."id"
          AND d."toolCallId" = ('decision:' || pd."id"::text)
          AND pd."toolName" = 'hire_agent'
          AND pd."status" = 'PROCESSING'
          AND pd."resultingEntityId" IS NULL
        ORDER BY p."delegationId" ASC
      `;
    });
  } catch (error) {
    if (isLockTimeoutError(error)) {
      return { scanned: 0, expired: 0, interrupted: true, locked: true };
    }
    throw error;
  }

  let expired = 0;
  let interrupted = false;
  let locked = false;
  let lastCommittedDelegationId: string | null = null;

  for (const row of pageRows) {
    if (!input.shouldContinue() || input.abortSignal.aborted) {
      interrupted = true;
      break;
    }
    if (
      row.decisionId !== null &&
      row.turnId !== null &&
      row.outcome !== null
    ) {
      const decisionId = row.decisionId;
      const turnId = row.turnId;
      const outcome = row.outcome;
      const errorMarker = row.error;
      const toolCallId = `decision:${decisionId}`;
      try {
        const updated = await serializableTransaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL lock_timeout = '500ms'`;
          await networkStamp(
            { network: "preprod", expectedPreprodGeneration: generation },
            tx,
          );
          const now = new Date();
          return await tx.$executeRaw`
            UPDATE ${sharedTable("soko_bot_pending_decision")} pd
            SET "status" = 'EXPIRED', "resolvedAt" = ${now}, "updatedAt" = ${now}
            FROM ${sharedTable("soko_bot_turn")} t,
                 ${sharedTable("soko_bot_delegation")} d,
                 ${netTable("preprod", "soko_bot_delegation_job")} l
            WHERE pd."id" = ${decisionId}::uuid
              AND pd."status" = 'PROCESSING'
              AND pd."toolName" = 'hire_agent'
              AND pd."resultingEntityId" IS NULL
              AND t."id" = pd."turnId"
              AND t."id" = ${turnId}::uuid
              AND t."network" = 'mainnet'
              AND d."id" = ${row.delegationId}::uuid
              AND d."turnId" = pd."turnId"
              AND d."toolCallId" = ${toolCallId}
              AND d."kind" = 'JOB'
              AND d."action" = 'hire_agent'
              AND d."network" = 'preprod'
              AND d."preprodGeneration" = ${generation}::int
              AND d."outcome" = ${outcome}
              AND d."error" IS NOT DISTINCT FROM ${errorMarker}::text
              AND l."delegationId" = d."id"
              AND l."network" = 'preprod'
              AND l."jobId" = ${row.jobId}
          `;
        }, "Foreign Preprod decision reconciliation conflicted");
        if (updated > 0) expired += updated;
      } catch (error) {
        if (error instanceof DetachedNetworkRefusal) {
          interrupted = true;
          break;
        }
        if (isLockTimeoutError(error)) {
          interrupted = true;
          locked = true;
          break;
        }
        throw error;
      }
    }
    lastCommittedDelegationId = row.delegationId;
  }

  if (interrupted) {
    if (lastCommittedDelegationId !== null) {
      await prisma.syncMetadata.upsert({
        where: { key: PREPROD_FOREIGN_DECISIONS_CURSOR_KEY },
        create: {
          key: PREPROD_FOREIGN_DECISIONS_CURSOR_KEY,
          cursorId: lastCommittedDelegationId,
          lastSyncedAt: new Date(),
        },
        update: {
          cursorId: lastCommittedDelegationId,
          lastSyncedAt: new Date(),
        },
      });
    }
  } else {
    const nextCursor =
      pageRows.length === FOREIGN_DECISION_BATCH_SIZE
        ? pageRows.at(-1)!.delegationId
        : null;
    if (nextCursor !== null || scan?.cursorId != null) {
      await prisma.syncMetadata.upsert({
        where: { key: PREPROD_FOREIGN_DECISIONS_CURSOR_KEY },
        create: {
          key: PREPROD_FOREIGN_DECISIONS_CURSOR_KEY,
          cursorId: nextCursor,
          lastSyncedAt: new Date(),
        },
        update: {
          cursorId: nextCursor,
          lastSyncedAt: new Date(),
        },
      });
    }
  }

  return { scanned: pageRows.length, expired, interrupted, locked };
}

async function runPreprodForeignDecisionSync(): Promise<void> {
  if (
    !isPreprodOn() ||
    networkUsesSharedSchema() ||
    !getEnv().SOKO_BOT_ENABLED
  ) {
    return;
  }
  const admission = await readPreprodControl();
  if (admission.state !== "open") return;

  let lock: Awaited<ReturnType<typeof syncLockService.acquireLock>>;
  try {
    lock = await syncLockService.acquireLock(
      PREPROD_FOREIGN_DECISIONS_SYNC_LOCK_KEY,
    );
  } catch {
    return;
  }

  const env = getEnv();
  const budgetMs = Math.min(
    Math.max(env.LOCK_TIMEOUT - env.LOCK_TIMEOUT_BUFFER, 1_000),
    15_000,
  );
  const deadlineMs = Date.now() + budgetMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);

  try {
    await reconcileForeignPreprodDecisions({
      generation: admission.generation,
      abortSignal: controller.signal,
      shouldContinue: () =>
        !controller.signal.aborted && Date.now() < deadlineMs,
    });
  } catch (error) {
    const log = createCoreLogger({
      operation: "preprod_foreign_decisions_sync",
    });
    logCoreWarning(
      log,
      {
        message: "Could not reconcile foreign Preprod Soko Bot decisions",
        why: "The bounded Preprod decision reconciliation pass threw",
        fix: "The next soko-bot-turns tick retries from the last committed cursor.",
      },
      { failure: messageSafeErrorFields(error) },
    );
    log.emit();
  } finally {
    clearTimeout(timer);
    await syncLockService
      .releaseLock(lock.key, lock.ownerToken)
      .catch(() => false);
  }
}

export function startPreprodForeignDecisionSync(): void {
  if (!isPreprodOn() || networkUsesSharedSchema()) return;
  waitUntil(
    runAsBackgroundWork(() => runPreprodForeignDecisionSync(), {
      syncRunId: randomUUID(),
    }),
  );
}
