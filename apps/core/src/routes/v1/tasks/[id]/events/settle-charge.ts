import type { z } from "@hono/zod-openapi";
import type { Prisma, TaskStatus } from "@sokosumi/database";
import { convertCentsToCredits, convertCreditsToCents } from "@sokosumi/utils";

import { LIMITS } from "@/config/constants";
import { calculateCentsFromMasumiAmountStrings } from "@/helpers/agent-cost";
import type { CoworkerSpendGuardContext } from "@/helpers/coworker-spend-guard";
import { unprocessableEntity } from "@/helpers/error";
import { requireMasumiPaymentWrites } from "@/helpers/mainnet-masumi-payment";
import { isV2MasumiTaskPayment } from "@/helpers/masumi-task-payment";
import { chargeTaskCreditsOrMarkOutOfCredits } from "@/helpers/task-event-charge";
import {
  cardanoV2ReadySources,
  isCardanoV2SourceReady,
  requireRates,
} from "@/lib/agent-catalog/availability";
import type { NetworkScope } from "@/lib/db/network-scope";
import { tryUseLiveLogger } from "@/lib/evlog";
import type { createTaskEventRequestSchema } from "./schema";

interface SettleTaskEventChargeParams {
  task: {
    ownerId: string | null;
    organizationId: string | null;
    projectId: string | null;
    status: TaskStatus;
  };
  credits?: number | null;
  masumiPayment?: z.infer<
    ReturnType<typeof createTaskEventRequestSchema>
  >["masumiPayment"];
  scope: NetworkScope;
  tx: Prisma.TransactionClient;
  attribution?: {
    coworkerId?: string | null;
    workspaceId?: string | null;
    taskId?: string | null;
  };
  coworkerSpendGuard?: CoworkerSpendGuardContext;
  sokoBotId?: string;
}

interface SettleTaskEventChargeResult {
  cents: bigint | undefined;
  transactionId: string | null;
  /** When set, charge failed for balance and status was replaced. */
  eventStatus: TaskStatus | null;
  /** Set when a bot's daily limit, not the balance, paused the Task. */
  overDailyLimit?: true;
  chargedMasumiPayment: boolean;
}

export async function settleTaskEventCharge({
  task,
  credits,
  masumiPayment,
  scope,
  tx,
  attribution,
  coworkerSpendGuard,
  sokoBotId,
}: SettleTaskEventChargeParams): Promise<SettleTaskEventChargeResult> {
  if (masumiPayment) {
    tryUseLiveLogger()?.set({
      taskPayment: {
        blockchainIdentifier: masumiPayment.blockchainIdentifier,
        agentIdentifier: masumiPayment.agentIdentifier,
      },
    });
    // V2 payments are gated exactly like the job flow: a payment node that
    // recently reported the payload's EXACT policy/contract source as
    // purchase-ready. Rejecting before the charge avoids a pointless
    // debit/refund cycle; unexpected node rejection is compensated below.
    const isV2TaskPayment = isV2MasumiTaskPayment(masumiPayment);
    if (isV2TaskPayment) {
      const readySources = await cardanoV2ReadySources(scope, tx);
      if (readySources.length === 0) {
        throw unprocessableEntity(
          "Cardano V2 payments are not enabled on this deployment",
        );
      }
      const paymentSource = masumiPayment.PaymentSource;
      if (!paymentSource) {
        throw unprocessableEntity(
          "V2 masumi payments must include PaymentSource with the seller's policyId and smartContractAddress",
        );
      }
      // Same matcher as the job flow. isCardanoV2SourceReady lowercases both
      // sides, so a mixed-case address or identifier from the node still
      // matches a purchase-ready source.
      const isSourceReady = isCardanoV2SourceReady(
        masumiPayment.agentIdentifier,
        paymentSource.smartContractAddress,
        readySources,
      );
      if (!isSourceReady) {
        throw unprocessableEntity(
          "The selected Cardano V2 payment source is not purchase-ready on this deployment",
        );
      }
    }
    const creditCosts = await requireRates(scope, tx);
    const cents = calculateCentsFromMasumiAmountStrings(
      masumiPayment.Amounts,
      creditCosts,
    );
    if (cents === 0n) {
      throw unprocessableEntity(
        `Credit amount rounds to zero; minimum chargeable amount is ${LIMITS.MIN_CHARGEABLE_CREDITS} credits`,
      );
    }
    const creditsValue = convertCentsToCredits(cents);
    if (creditsValue < LIMITS.MIN_CHARGEABLE_CREDITS) {
      throw unprocessableEntity(
        `Credit amount is below the minimum chargeable value (${LIMITS.MIN_CHARGEABLE_CREDITS})`,
      );
    }
    requireMasumiPaymentWrites(scope);
    const charge = await chargeTaskCreditsOrMarkOutOfCredits({
      userId: task.ownerId,
      organizationId: task.organizationId,
      projectId: task.projectId,
      cents,
      currentStatus: task.status,
      scope,
      tx,
      ...(attribution ? { attribution } : {}),
      ...(coworkerSpendGuard ? { coworkerSpendGuard } : {}),
      ...(sokoBotId ? { sokoBotId } : {}),
    });
    if (charge.eventStatus != null) {
      return {
        cents,
        transactionId: null,
        eventStatus: charge.eventStatus,
        overDailyLimit: charge.overDailyLimit,
        chargedMasumiPayment: false,
      };
    }
    return {
      cents,
      transactionId: charge.transactionId,
      eventStatus: null,
      chargedMasumiPayment: true,
    };
  }

  if (credits != null && credits > 0) {
    const cents = convertCreditsToCents(credits);
    if (cents === 0n) {
      throw unprocessableEntity(
        `Credit amount rounds to zero; minimum chargeable amount is ${LIMITS.MIN_CHARGEABLE_CREDITS} credits`,
      );
    }
    const charge = await chargeTaskCreditsOrMarkOutOfCredits({
      userId: task.ownerId,
      organizationId: task.organizationId,
      projectId: task.projectId,
      cents,
      currentStatus: task.status,
      scope,
      tx,
      ...(attribution ? { attribution } : {}),
      ...(coworkerSpendGuard ? { coworkerSpendGuard } : {}),
      ...(sokoBotId ? { sokoBotId } : {}),
    });
    if (charge.eventStatus != null) {
      return {
        cents,
        transactionId: null,
        eventStatus: charge.eventStatus,
        overDailyLimit: charge.overDailyLimit,
        chargedMasumiPayment: false,
      };
    }
    return {
      cents,
      transactionId: charge.transactionId,
      eventStatus: null,
      chargedMasumiPayment: false,
    };
  }

  return {
    cents: undefined,
    transactionId: null,
    eventStatus: null,
    chargedMasumiPayment: false,
  };
}
