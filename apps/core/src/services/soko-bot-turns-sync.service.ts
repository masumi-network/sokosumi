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

/** Temporary refusals must never fill the bounded queues ahead of Mainnet. */
async function eligibleTurnNetworks(): Promise<Prisma.SokoBotTurnWhereInput> {
  if (!isPreprodOn()) return { network: "mainnet" };
  const control = await readPreprodControl();
  if (control.state === "unavailable") return { network: "mainnet" };
  if (control.state === "open") return {};
  // A known stale generation is final even while paused.
  return {
    OR: [
      { network: "mainnet" },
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

    const scope = input.sokoBotIds
      ? { sokoBotId: { in: [...input.sokoBotIds] } }
      : {};
    result.expired += await this.endPreCutoverGuestTurns(scope, input);
    if (input.abortSignal.aborted || !input.shouldContinue()) return result;
    const networks = await eligibleTurnNetworks();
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
        take: BATCH_SIZE,
      }),
    );

    if (!input.shouldContinue()) return result;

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
        take: BATCH_SIZE,
      }),
    );

    if (!input.shouldContinue()) return result;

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
      take: BATCH_SIZE,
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
        const staleClaims = await this.claimStaleTurns(scope, networks, input);
        await this.drainClaims(staleClaims, input.abortSignal, result);
      }
    } finally {
      await recoveredDrain;
    }
    // Switched off, Preprod's active turns are outside `networks` and would
    // stay active for good: each ends as a reset one does (#8659).
    if (!isPreprodOn() && input.shouldContinue())
      result.expired += await this.endSwitchedOffPreprodTurns(scope);
    return result;
  }

  /**
   * A guest turn started before guest turns ran in Core may still run in a
   * VM that never calls back: it is stopped and ended here (item 735).
   * shortcut: remove this scan once all pre-cutover turns and VM cleanups have ended.
   */
  private async endPreCutoverGuestTurns(
    scope: Prisma.SokoBotTurnWhereInput,
    input: SokoBotTurnsSyncInput,
  ): Promise<number> {
    let after: string | undefined;
    let ended = 0;
    while (!input.abortSignal.aborted && input.shouldContinue()) {
      const turns: { id: string }[] = await prisma.sokoBotTurn.findMany({
        where: {
          ...scope,
          ...(after ? { id: { gt: after } } : {}),
          sokoBot: { userId: { not: null } },
          OR: [
            { status: { in: [...ACTIVE_TURN_STATUSES] } },
            {
              status: "CANCELLED",
              errorKind: "guest_turn_cutover",
              errorDetail: null,
            },
          ],
        },
        select: { id: true },
        orderBy: { id: "asc" },
        take: BATCH_SIZE,
      });
      const outcomes = await Promise.allSettled(
        turns.map(({ id }) => sokoBotControlPlane.endPreCutoverGuestTurn(id)),
      );
      for (const [index, outcome] of outcomes.entries()) {
        if (outcome.status === "rejected")
          logInterrupted(turns[index]?.id, outcome.reason, {
            message: "Guest sandbox cleanup will retry",
            why: "The provider or database did not confirm cleanup",
          });
        else if (outcome.value) ended++;
      }
      if (turns.length < BATCH_SIZE) return ended;
      after = turns[turns.length - 1].id;
    }
    return ended;
  }

  private async endSwitchedOffPreprodTurns(
    scope: Prisma.SokoBotTurnWhereInput,
  ): Promise<number> {
    const turns = await prisma.sokoBotTurn.findMany({
      where: {
        ...scope,
        network: "preprod",
        status: { in: [...ACTIVE_TURN_STATUSES] },
      },
      select: { id: true },
      orderBy: { id: "asc" },
      take: BATCH_SIZE,
    });
    const outcomes = await Promise.allSettled(
      turns.map(({ id }) => sokoBotControlPlane.endSwitchedOffPreprodTurn(id)),
    );
    return outcomes.filter(
      (outcome) => outcome.status === "fulfilled" && outcome.value,
    ).length;
  }

  private async claimStaleTurns(
    scope: Prisma.SokoBotTurnWhereInput,
    networks: Prisma.SokoBotTurnWhereInput,
    input: SokoBotTurnsSyncInput,
  ): Promise<TurnLeaseClaim[]> {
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
      take: BATCH_SIZE,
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
