import {
  parseSelfServeSubscriptionPlanName,
  type SelfServeSubscriptionPlanName,
} from "@sokosumi/utils";
import type {
  EnterpriseContract,
  Subscription,
} from "../generated/prisma/client.js";
import { EnterpriseContractStatus } from "../generated/prisma/client.js";
import { subscriptionRepository } from "../repositories/subscription.repository.js";
import type { SharedDb } from "../types/shared-db.js";
import {
  deriveEnterpriseContractEndDate,
  isEnterpriseContractConsumable,
} from "./enterprise-contract.js";
import { resolvePurchasedSeats } from "./organization-seats.js";
import { isActiveSubscriptionStatus } from "./subscription.js";

export type OrganizationBillingPlan =
  | {
      mode: "enterprise_contract";
      plan: "enterprise";
      isConsumable: boolean;
      purchasedSeats: number;
      contractId: string;
      endsAt: Date;
      activatedAt: Date;
      cancelAtPeriodEnd: false;
      cancelAt: null;
      periodEnd: null;
    }
  | {
      mode: "self_serve";
      plan: SelfServeSubscriptionPlanName;
      purchasedSeats: number;
      subscriptionId: string | null;
      cancelAtPeriodEnd: boolean;
      cancelAt: Date | null;
      periodEnd: Date | null;
    };

export function buildOrganizationBillingPlanFromRecords(
  activeContract: Pick<
    EnterpriseContract,
    "id" | "activatedAt" | "periodCount" | "status" | "seats"
  > | null,
  subscription: Pick<
    Subscription,
    | "id"
    | "status"
    | "plan"
    | "seats"
    | "cancelAtPeriodEnd"
    | "cancelAt"
    | "periodEnd"
  > | null,
  now: Date = new Date(),
): OrganizationBillingPlan {
  if (activeContract?.activatedAt) {
    const isConsumable = isEnterpriseContractConsumable({
      activatedAt: activeContract.activatedAt,
      now,
      periodCount: activeContract.periodCount,
      status: activeContract.status,
    });

    return {
      mode: "enterprise_contract",
      plan: "enterprise",
      isConsumable,
      purchasedSeats: activeContract.seats,
      contractId: activeContract.id,
      endsAt: deriveEnterpriseContractEndDate(
        activeContract.activatedAt,
        activeContract.periodCount,
      ),
      activatedAt: activeContract.activatedAt,
      cancelAtPeriodEnd: false,
      cancelAt: null,
      periodEnd: null,
    };
  }

  const plan =
    subscription && isActiveSubscriptionStatus(subscription.status)
      ? (parseSelfServeSubscriptionPlanName(subscription.plan) ?? "free")
      : "free";

  const purchasedSeats =
    plan === "free" ? 0 : resolvePurchasedSeats(subscription?.seats);

  return {
    mode: "self_serve",
    plan,
    purchasedSeats,
    subscriptionId: subscription?.id ?? null,
    cancelAtPeriodEnd: subscription?.cancelAtPeriodEnd ?? false,
    cancelAt: subscription?.cancelAt ?? null,
    periodEnd: subscription?.periodEnd ?? null,
  };
}

export async function resolveOrganizationBillingPlan(
  organizationId: string,
  tx: SharedDb,
  now: Date = new Date(),
): Promise<OrganizationBillingPlan> {
  const activeContract = await tx.enterpriseContract.findFirst({
    where: {
      organizationId,
      status: EnterpriseContractStatus.active,
      activatedAt: {
        not: null,
      },
    },
    orderBy: [{ updatedAt: "desc" }],
  });

  if (activeContract?.activatedAt) {
    return buildOrganizationBillingPlanFromRecords(activeContract, null, now);
  }

  const subscription =
    await subscriptionRepository.resolveActiveSubscriptionByReferenceId(
      organizationId,
      tx,
    );

  return buildOrganizationBillingPlanFromRecords(null, subscription, now);
}
