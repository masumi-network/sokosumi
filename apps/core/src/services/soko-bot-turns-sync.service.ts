import { randomUUID } from "node:crypto";
import { type Prisma, SokoBotTurnStatus } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { getEnv } from "@/config/env";
import { readPreprodControl } from "@/helpers/preprod-control";
import { isPostgresLockTimeout } from "@/helpers/prisma";
import { databaseNow } from "@/lib/db/database-now";
import prisma from "@/lib/db/prisma";
import { createCoreLogger, logCoreWarning } from "@/lib/evlog";
import { isPreprodOn } from "@/lib/network";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  DetachedNetworkRefusal,
  detachedNetworkScope,
} from "@/lib/soko-bot/detached-network";
import { reportSokoBotReconciliationLeaseLoss } from "@/lib/soko-bot/reconciliation-lease";
import {
  ACTIVE_TURN_STATUSES,
  sokoBotControlPlane,
  staleTurnLeaseWhere,
  startRecoveryEligibility,
  TURN_LEASE_MS,
} from "@/services/soko-bot-control-plane.service";

const BATCH_SIZE = 20;
export const PREPROD_TURN_BATCH_SIZE = 5;
export const PREPROD_TURN_LOCK_TIMEOUT_MS = 250;
const PREPROD_TURN_LOCK_TIMEOUT_SQL = PrismaRaw.raw(
  `'${PREPROD_TURN_LOCK_TIMEOUT_MS}ms'`,
);

/** Temporary refusals must never fill the bounded queues ahead of Mainnet. */
async function eligiblePreprodTurnNetworks(): Promise<Prisma.SokoBotTurnWhereInput | null> {
  const control = await readPreprodControl();
  if (control.state === "unavailable") return null;
  if (control.state === "open") {
    return { OR: [{ network: "preprod" }, { network: null }] };
  }
  // A known stale generation is final even while paused.
  return {
    network: "preprod",
    OR: [
      { preprodGeneration: { not: control.generation } },
      { preprodGeneration: null },
    ],
  };
}

function findTurns<T extends Prisma.SokoBotTurnFindManyArgs>(
  preprod: boolean,
  args: Prisma.SelectSubset<T, Prisma.SokoBotTurnFindManyArgs>,
): Promise<Array<Prisma.SokoBotTurnGetPayload<T>>> {
  if (!preprod) return prisma.sokoBotTurn.findMany(args);
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL lock_timeout = ${PREPROD_TURN_LOCK_TIMEOUT_SQL}`;
    const rows = await tx.sokoBotTurn.findMany(args);
    if (rows.length > 0) {
      const ids = rows.map((row) => (row as { id: string }).id);
      await tx.$queryRaw`
        SELECT "id" FROM ${sharedTable("soko_bot_turn")}
        WHERE "id" = ANY(${ids}::uuid[])
        FOR NO KEY UPDATE
      `;
    }
    return rows;
  });
}

interface TurnLeaseClaim {
  id: string;
  leaseToken: string;
}

export interface SokoBotTurnsSyncInput {
  abortSignal: AbortSignal;
  shouldContinue: () => boolean;
  /** Only these bots' turns; every bot's when left out. */
  sokoBotIds?: readonly string[];
}

export interface SokoBotTurnsSyncResult {
  claimed: number;
  reconciled: number;
  expired: number;
  interrupted: number;
}

/**
 * The turns cron runs after its response, so each turn it could not pick up
 * is its own event. The turn stays active; the next tick tries again.
 */
function logInterrupted(
  turnId: string | undefined,
  reason: unknown,
  warning: { message: string; why: string },
): void {
  const log = createCoreLogger({
    operation: "soko_bot_turns_sync",
    turn: { id: turnId },
  });
  logCoreWarning(
    log,
    {
      message: warning.message,
      why: warning.why,
      fix: "The next soko-bot-turns sync tries the turn again, and its deadline expires it if it never recovers.",
    },
    // Only safe fields: turn work can echo its prompt.
    { failure: messageSafeErrorFields(reason) },
  );
  log.emit();
}

export class SokoBotTurnsSyncService {
  async syncActiveTurns(
    input: SokoBotTurnsSyncInput,
  ): Promise<SokoBotTurnsSyncResult> {
    const result: SokoBotTurnsSyncResult = {
      claimed: 0,
      reconciled: 0,
      expired: 0,
      interrupted: 0,
    };
    if (!getEnv().SOKO_BOT_ENABLED) return result;
    if (!input.shouldContinue()) return result;

    const scope = input.sokoBotIds
      ? { sokoBotId: { in: [...input.sokoBotIds] } }
      : {};
    await this.syncNetworkTurns(
      scope,
      { network: "mainnet" },
      BATCH_SIZE,
      false,
      input,
      result,
    );

    if (!isPreprodOn() || !input.shouldContinue()) return result;

    try {
      const preprodNetworks = await eligiblePreprodTurnNetworks();
      if (!preprodNetworks || !input.shouldContinue()) return result;
      const preprodResult: SokoBotTurnsSyncResult = {
        claimed: 0,
        reconciled: 0,
        expired: 0,
        interrupted: 0,
      };
      await this.syncNetworkTurns(
        scope,
        preprodNetworks,
        PREPROD_TURN_BATCH_SIZE,
        true,
        input,
        preprodResult,
      );
      result.claimed += preprodResult.claimed;
      result.reconciled += preprodResult.reconciled;
      result.expired += preprodResult.expired;
      result.interrupted += preprodResult.interrupted;
    } catch (error) {
      if (!isPostgresLockTimeout(error)) {
        const log = createCoreLogger({
          operation: "soko_bot_turns_sync",
          network: "preprod",
        });
        logCoreWarning(
          log,
          {
            message: "Could not sync Preprod Soko Bot turns",
            why: "Selecting or claiming Preprod turns threw",
            fix: "Mainnet turns ran unaffected; the next soko-bot-turns sync retries Preprod.",
          },
          // Only safe fields: turn work can echo its prompt.
          { failure: messageSafeErrorFields(error) },
        );
        log.emit();
      }
    }
    return result;
  }

  private async syncNetworkTurns(
    scope: Prisma.SokoBotTurnWhereInput,
    networks: Prisma.SokoBotTurnWhereInput,
    batchSize: number,
    preprod: boolean,
    input: SokoBotTurnsSyncInput,
    result: SokoBotTurnsSyncResult,
  ): Promise<void> {
    const now = await databaseNow();
    result.expired += await this.expireTurns(
      await findTurns(preprod, {
        where: {
          ...scope,
          AND: [networks],
          status: { in: [...ACTIVE_TURN_STATUSES] },
          deadlineAt: { lte: now },
        },
        select: { id: true },
        orderBy: [{ deadlineAt: "asc" }, { id: "asc" }],
        take: batchSize,
      }),
    );

    if (!input.shouldContinue()) return;

    result.expired += await this.settleUndeliverableCancellations(
      await findTurns(preprod, {
        where: {
          ...scope,
          AND: [networks],
          status: SokoBotTurnStatus.CANCEL_REQUESTED,
          eveSessionId: null,
          ...staleTurnLeaseWhere(now),
        },
        select: { id: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: batchSize,
      }),
    );

    if (!input.shouldContinue()) return;

    // A process can disappear after committing STARTING but before Eve create.
    // Replay these turns with their immutable turn id instead of expiring the
    // user's message. recoverStartingTurn owns the lease CAS.
    const recoveryNow = await databaseNow();
    const abandonedStarts = await findTurns(preprod, {
      where: {
        ...scope,
        status: SokoBotTurnStatus.STARTING,
        eveSessionId: null,
        deadlineAt: { gt: recoveryNow },
        AND: [
          networks,
          staleTurnLeaseWhere(recoveryNow),
          startRecoveryEligibility(),
        ],
      },
      select: { id: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: batchSize,
    });
    const startsToRecover: Array<{ id: string }> = [];
    for (const turn of abandonedStarts) {
      if (!input.shouldContinue()) break;
      startsToRecover.push(turn);
    }
    const recoveredStarts = await Promise.allSettled(
      startsToRecover.map((turn) =>
        sokoBotControlPlane.recoverStartingTurn(turn.id),
      ),
    );
    const recoveredClaims: TurnLeaseClaim[] = [];
    for (const [index, outcome] of recoveredStarts.entries()) {
      if (outcome.status === "fulfilled") {
        if (outcome.value?.reconciliationLeaseToken) {
          recoveredClaims.push({
            id: outcome.value.turnId,
            leaseToken: outcome.value.reconciliationLeaseToken,
          });
        }
        continue;
      }
      const turnId = startsToRecover[index]?.id;
      if (
        turnId &&
        reportSokoBotReconciliationLeaseLoss(turnId, outcome.reason)
      )
        continue;
      result.interrupted += 1;
      logInterrupted(turnId, outcome.reason, {
        message: "Could not recover a Soko Bot turn whose start was abandoned",
        why: "Recovering the start threw",
      });
    }

    const recoveredDrain = this.drainClaims(
      recoveredClaims,
      input.abortSignal,
      result,
    );
    try {
      if (input.shouldContinue()) {
        const staleClaims = await this.claimStaleTurns(
          scope,
          networks,
          batchSize,
          preprod,
          input,
        );
        await this.drainClaims(staleClaims, input.abortSignal, result);
      }
    } finally {
      await recoveredDrain;
    }
  }

  private async claimStaleTurns(
    scope: Prisma.SokoBotTurnWhereInput,
    networks: Prisma.SokoBotTurnWhereInput,
    batchSize: number,
    preprod: boolean,
    input: SokoBotTurnsSyncInput,
  ): Promise<TurnLeaseClaim[]> {
    const drainScanAt = await databaseNow();
    const stale = await findTurns(preprod, {
      where: {
        ...scope,
        AND: [networks],
        status: { in: [...ACTIVE_TURN_STATUSES] },
        deadlineAt: { gt: drainScanAt },
        eveSessionId: { not: null },
        ...staleTurnLeaseWhere(drainScanAt),
      },
      select: {
        id: true,
        eveSessionId: true,
        leaseToken: true,
        reconcilerHeartbeatAt: true,
        network: true,
        preprodGeneration: true,
      },
      orderBy: [{ reconcilerHeartbeatAt: "asc" }, { id: "asc" }],
      take: batchSize,
    });

    const claimed: TurnLeaseClaim[] = [];
    for (const turn of stale) {
      if (!input.shouldContinue()) break;
      // A turn with no stored Network cannot be resumed or charged.
      // The scope check below retires it without acquiring a lease.
      const leaseToken = randomUUID();
      const { network, preprodGeneration, ...claim } = turn;
      const updated = await prisma
        .$transaction(async (tx) => {
          if (preprod) {
            await tx.$executeRaw`SET LOCAL lock_timeout = ${PREPROD_TURN_LOCK_TIMEOUT_SQL}`;
          }
          await tx.$queryRaw`
          SELECT "id" FROM ${sharedTable("soko_bot_turn")} WHERE "id" = ${turn.id}::uuid
          FOR NO KEY UPDATE
        `;
          await detachedNetworkScope({ network, preprodGeneration }, tx);
          const claimedAt = await databaseNow(tx);
          return tx.sokoBotTurn.updateMany({
            where: {
              ...claim,
              status: { in: [...ACTIVE_TURN_STATUSES] },
              deadlineAt: { gt: claimedAt },
              ...staleTurnLeaseWhere(claimedAt),
            },
            data: {
              leaseToken,
              leaseExpiresAt: new Date(claimedAt.getTime() + TURN_LEASE_MS),
              reconcilerHeartbeatAt: claimedAt,
            },
          });
        })
        .catch(async (error: unknown) => {
          if (!(error instanceof DetachedNetworkRefusal)) throw error;
          if (error.final) await sokoBotControlPlane.finishStaleTurn(turn.id);
          return { count: 0 };
        });
      if (updated.count === 0) continue;
      claimed.push({ id: turn.id, leaseToken });
    }
    return claimed;
  }

  private async drainClaims(
    claimed: TurnLeaseClaim[],
    abortSignal: AbortSignal,
    result: SokoBotTurnsSyncResult,
  ): Promise<void> {
    result.claimed += claimed.length;

    const outcomes = await Promise.allSettled(
      claimed.map(({ id, leaseToken }) =>
        sokoBotControlPlane.reconcileTurn(id, abortSignal, leaseToken),
      ),
    );
    for (const [index, outcome] of outcomes.entries()) {
      if (outcome.status === "fulfilled") {
        result.reconciled += 1;
        continue;
      }
      const turnId = claimed[index]?.id;
      if (
        turnId &&
        reportSokoBotReconciliationLeaseLoss(turnId, outcome.reason)
      )
        continue;
      result.interrupted += 1;
      logInterrupted(turnId, outcome.reason, {
        message: "Could not resume a stalled Soko Bot turn",
        why: "Turn reconciliation threw",
      });
    }
  }

  private async expireTurns(turns: Array<{ id: string }>): Promise<number> {
    if (turns.length === 0) return 0;
    const outcomes = await Promise.allSettled(
      turns.map((turn) => sokoBotControlPlane.expireTurn(turn.id)),
    );
    let expired = 0;
    for (const outcome of outcomes) {
      if (outcome.status === "fulfilled" && outcome.value) expired += 1;
    }
    return expired;
  }

  private async settleUndeliverableCancellations(
    turns: Array<{ id: string }>,
  ): Promise<number> {
    if (turns.length === 0) return 0;
    const outcomes = await Promise.allSettled(
      turns.map((turn) =>
        sokoBotControlPlane.settleUndeliverableCancellation(turn.id),
      ),
    );
    return outcomes.filter(
      (outcome) => outcome.status === "fulfilled" && outcome.value,
    ).length;
  }
}

export const sokoBotTurnsSyncService = new SokoBotTurnsSyncService();
