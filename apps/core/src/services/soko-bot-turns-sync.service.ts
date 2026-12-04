import { randomUUID } from "node:crypto";
import { type Prisma, SokoBotTurnStatus } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { getEnv } from "@/config/env";
import { readPreprodControl } from "@/helpers/preprod-control";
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
/** Preprod's share of each selection, taken after Mainnet's full batch. */
const PREPROD_BATCH_SIZE = 5;

/** One Network's part of a tick: which turns, and how many per selection. */
interface TurnsPass {
  networks: Prisma.SokoBotTurnWhereInput;
  batchSize: number;
  /** Whether claims committed before a failed claim are still drained. */
  drainsAfterClaimError: boolean;
}

const MAINNET_PASS: TurnsPass = {
  networks: { network: "mainnet" },
  batchSize: BATCH_SIZE,
  drainsAfterClaimError: false,
};

/**
 * The turns of Preprod's pass, or none while Preprod's control cannot be read.
 * Temporary refusals must never fill the bounded queues ahead of Mainnet.
 */
async function eligiblePreprodTurnNetworks(): Promise<Prisma.SokoBotTurnWhereInput | null> {
  const control = await readPreprodControl();
  if (control.state === "unavailable") return null;
  // A turn with no stored Network is retired by the claim's scope check.
  if (control.state === "open")
    return { OR: [{ network: "preprod" }, { network: null }] };
  // A known stale generation is final even while paused.
  return {
    OR: [
      { network: "preprod", preprodGeneration: { not: control.generation } },
      { network: "preprod", preprodGeneration: null },
    ],
  };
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

export interface SokoBotTurnsSyncCounts {
  claimed: number;
  reconciled: number;
  expired: number;
  interrupted: number;
}

/** Mainnet's counts; Preprod's pass, when it ran, keeps its own. */
export interface SokoBotTurnsSyncResult extends SokoBotTurnsSyncCounts {
  preprod?: SokoBotTurnsSyncCounts;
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
    // Mainnet's selections, claims and drains complete before Preprod's
    // first selection.
    await this.syncPass(scope, MAINNET_PASS, input, result);
    if (!isPreprodOn() || !input.shouldContinue()) return result;
    return { ...result, preprod: await this.syncPreprodTurns(scope, input) };
  }

  /**
   * Preprod's pass of a tick, after Mainnet's. It has its own counts and its
   * own error boundary: the tick's outcome and Mainnet's counts do not depend
   * on it.
   */
  async syncPreprodTurns(
    scope: Prisma.SokoBotTurnWhereInput,
    input: SokoBotTurnsSyncInput,
  ): Promise<SokoBotTurnsSyncCounts> {
    const counts = { claimed: 0, reconciled: 0, expired: 0, interrupted: 0 };
    try {
      const networks = await eligiblePreprodTurnNetworks();
      if (networks && input.shouldContinue()) {
        await this.syncPass(
          scope,
          {
            networks,
            batchSize: PREPROD_BATCH_SIZE,
            drainsAfterClaimError: true,
          },
          input,
          counts,
        );
      }
    } catch (error) {
      const log = createCoreLogger({
        operation: "soko_bot_turns_sync",
        network: "preprod",
      });
      logCoreWarning(
        log,
        {
          message:
            "Could not finish the Preprod pass of the Soko Bot turns sync",
          why: "Selecting or claiming Preprod turns threw",
          fix: "Mainnet's pass of this tick was already complete. The next soko-bot-turns sync runs the Preprod pass again.",
        },
        // Only safe fields: turn work can echo its prompt.
        { failure: messageSafeErrorFields(error) },
      );
      log.emit();
    }
    return counts;
  }

  private async syncPass(
    scope: Prisma.SokoBotTurnWhereInput,
    pass: TurnsPass,
    input: SokoBotTurnsSyncInput,
    result: SokoBotTurnsSyncCounts,
  ): Promise<void> {
    const { networks, batchSize } = pass;
    const now = await databaseNow();
    result.expired += await this.expireTurns(
      await prisma.sokoBotTurn.findMany({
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
      await prisma.sokoBotTurn.findMany({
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
    const abandonedStarts = await prisma.sokoBotTurn.findMany({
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
    const staleClaims: TurnLeaseClaim[] = [];
    try {
      if (input.shouldContinue()) {
        await this.claimStaleTurns(scope, pass, input, staleClaims);
        await this.drainClaims(
          staleClaims.splice(0),
          input.abortSignal,
          result,
        );
      }
    } catch (error) {
      // A committed claim is drained as a completed pass drains it.
      if (pass.drainsAfterClaimError) {
        await this.drainClaims(staleClaims, input.abortSignal, result);
      }
      throw error;
    } finally {
      await recoveredDrain;
    }
  }

  private async claimStaleTurns(
    scope: Prisma.SokoBotTurnWhereInput,
    { networks, batchSize }: TurnsPass,
    input: SokoBotTurnsSyncInput,
    claimed: TurnLeaseClaim[],
  ): Promise<void> {
    const drainScanAt = await databaseNow();
    const stale = await prisma.sokoBotTurn.findMany({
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

    for (const turn of stale) {
      if (!input.shouldContinue()) break;
      // A turn with no stored Network cannot be resumed or charged.
      // The scope check below retires it without acquiring a lease.
      const leaseToken = randomUUID();
      const { network, preprodGeneration, ...claim } = turn;
      const updated = await prisma
        .$transaction(async (tx) => {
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
  }

  private async drainClaims(
    claimed: TurnLeaseClaim[],
    abortSignal: AbortSignal,
    result: SokoBotTurnsSyncCounts,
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
