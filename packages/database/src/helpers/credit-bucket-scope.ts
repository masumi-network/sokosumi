import {
  CreditBucketReferenceType,
  Prisma,
} from "../generated/prisma/client.js";
import { memberRepository } from "../repositories/member.repository.js";
import type { SharedDb } from "../types/shared-db.js";
import { resolveOrganizationBillingPlan } from "./organization-billing-plan.js";

export interface PersonalCreditBucketScopeContext {
  workspace: "personal";
  userId: string;
}

export type OrganizationCreditPoolAccess = "none" | "shared" | "enterprise";

export interface OrganizationCreditBucketScopeContext {
  workspace: "organization";
  /**
   * The member charged. Null charges the Organization pool with no member,
   * for work without an Owner (ADR 0057); no Seat applies.
   */
  userId: string | null;
  organizationId: string;
  poolAccess: OrganizationCreditPoolAccess;
}

/**
 * The Project a charge or balance read is for. Without one, Organization scope
 * sees only buckets with no Project; with one, it also sees that Project's
 * credits (ADR 0067). Personal scope ignores it.
 */
export interface CreditBucketProjectOption {
  projectId?: string | null;
}

export type CreditBucketScopeContext =
  | PersonalCreditBucketScopeContext
  | OrganizationCreditBucketScopeContext;

export function buildOrganizationCreditBucketScopeContext(params: {
  userId: string | null;
  organizationId: string;
  billingPlan: Awaited<ReturnType<typeof resolveOrganizationBillingPlan>>;
  member: { seatAssignedAt: Date | null } | null;
}): OrganizationCreditBucketScopeContext {
  const isConsumableEnterprise = isConsumableEnterprisePlan(params.billingPlan);
  const requiresAssignedSeat =
    params.billingPlan.mode === "enterprise_contract" ||
    (params.billingPlan.mode === "self_serve" &&
      params.billingPlan.plan !== "free");

  if (params.userId === null) {
    return {
      workspace: "organization",
      userId: params.userId,
      organizationId: params.organizationId,
      poolAccess: isConsumableEnterprise ? "enterprise" : "shared",
    };
  }

  const hasAssignedSeat = params.member?.seatAssignedAt != null;

  let poolAccess: OrganizationCreditPoolAccess = "none";
  if (!requiresAssignedSeat && params.member != null) {
    poolAccess = "shared";
  } else if (hasAssignedSeat && isConsumableEnterprise) {
    poolAccess = "enterprise";
  } else if (hasAssignedSeat) {
    poolAccess = "shared";
  }

  return {
    workspace: "organization",
    userId: params.userId,
    organizationId: params.organizationId,
    poolAccess,
  };
}

export async function resolveCreditBucketScopeContext(
  userId: string | null,
  organizationId: string | null,
  tx: SharedDb,
  now: Date = new Date(),
): Promise<CreditBucketScopeContext> {
  if (!organizationId) {
    if (userId === null) {
      throw new Error("A personal credit balance needs a user");
    }
    return {
      workspace: "personal",
      userId,
    };
  }

  const billingPlan = await resolveOrganizationBillingPlan(
    organizationId,
    tx,
    now,
  );
  const member =
    userId === null
      ? null
      : await memberRepository.getMemberByUserIdAndOrganizationId(
          userId,
          organizationId,
          tx,
        );

  return buildOrganizationCreditBucketScopeContext({
    userId,
    organizationId,
    billingPlan,
    member,
  });
}

function isConsumableEnterprisePlan(
  billingPlan: Awaited<ReturnType<typeof resolveOrganizationBillingPlan>>,
): boolean {
  return billingPlan.mode === "enterprise_contract" && billingPlan.isConsumable;
}

/**
 * The pool a seated member of the Organization draws from, read without any
 * member. Only for questions about the pool itself (is it empty?), never to
 * authorize spend: spend stays gated by `resolveCreditBucketScopeContext`.
 */
export async function buildOrganizationPoolScopeSql(
  organizationId: string,
  tx: SharedDb,
  now: Date = new Date(),
  { projectId }: CreditBucketProjectOption = {},
): Promise<Prisma.Sql> {
  const billingPlan = await resolveOrganizationBillingPlan(
    organizationId,
    tx,
    now,
  );
  return organizationPoolSql(
    organizationId,
    isConsumableEnterprisePlan(billingPlan),
    projectId,
  );
}

export async function hasAssignedOrganizationSeat(
  userId: string,
  organizationId: string | null,
  tx: SharedDb,
): Promise<boolean> {
  if (!organizationId) {
    return true;
  }

  const context = await resolveCreditBucketScopeContext(
    userId,
    organizationId,
    tx,
  );
  if (context.workspace === "personal") {
    return true;
  }
  return context.poolAccess !== "none";
}

function unsatisfiableOrganizationScopeSql(organizationId: string): Prisma.Sql {
  return Prisma.sql`cb."organizationId" = ${organizationId} AND FALSE`;
}

function buildOrganizationSharedScopeSql(
  includeEnterprise: boolean,
): Prisma.Sql {
  const enterprisePoolSql = includeEnterprise
    ? Prisma.sql`
        OR (
          cb."referenceType" IN (
            ${CreditBucketReferenceType.ENTERPRISE_PERIOD},
            ${CreditBucketReferenceType.ENTERPRISE_TOP_UP}
          )
        )`
    : Prisma.sql``;

  return Prisma.sql`(
    cb."referenceType" IS NULL
    OR (
      cb."referenceType" = ${CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD}
      AND cb."userId" IS NULL
    )
    OR (
      cb."referenceType" IS DISTINCT FROM ${CreditBucketReferenceType.STRIPE_SUBSCRIPTION_PERIOD}
      AND cb."referenceType" IS DISTINCT FROM ${CreditBucketReferenceType.ENTERPRISE_PERIOD}
      AND cb."referenceType" IS DISTINCT FROM ${CreditBucketReferenceType.ENTERPRISE_TOP_UP}
    )
    ${enterprisePoolSql}
  )`;
}

export function buildCreditBucketScopeSql(
  context: CreditBucketScopeContext,
  { projectId }: CreditBucketProjectOption = {},
): Prisma.Sql {
  if (context.workspace === "personal") {
    return Prisma.sql`cb."userId" = ${context.userId} AND cb."organizationId" IS NULL`;
  }

  if (context.poolAccess === "none") {
    return unsatisfiableOrganizationScopeSql(context.organizationId);
  }

  return organizationPoolSql(
    context.organizationId,
    context.poolAccess === "enterprise",
    projectId,
  );
}

function organizationPoolSql(
  organizationId: string,
  includeEnterprise: boolean,
  projectId: string | null | undefined,
): Prisma.Sql {
  const projectSql = projectId
    ? Prisma.sql`(cb."projectId" IS NULL OR cb."projectId" = ${projectId})`
    : Prisma.sql`cb."projectId" IS NULL`;
  return Prisma.sql`
    cb."organizationId" = ${organizationId}
    AND ${projectSql}
    AND ${buildOrganizationSharedScopeSql(includeEnterprise)}
  `;
}

/**
 * The spend order as a whole ORDER BY clause: soonest expiry, smallest
 * original amount, oldest, then id. Spend order key: the charge's Project
 * credits before the pool (ADR 0067).
 */
export function creditBucketSpendOrderSql(
  projectId: string | null | undefined,
): Prisma.Sql {
  const order = Prisma.sql`"expiresAt" ASC NULLS LAST, amount ASC, "createdAt" ASC, id ASC`;
  return projectId
    ? Prisma.sql`ORDER BY ("projectId" IS NULL) ASC, ${order}`
    : Prisma.sql`ORDER BY ${order}`;
}

export function buildEnterprisePoolScopeSql(
  context: CreditBucketScopeContext,
): Prisma.Sql | null {
  if (
    context.workspace !== "organization" ||
    context.poolAccess !== "enterprise"
  ) {
    return null;
  }

  return Prisma.sql`
    cb."organizationId" = ${context.organizationId}
    AND cb."referenceType" IN (
      ${CreditBucketReferenceType.ENTERPRISE_PERIOD},
      ${CreditBucketReferenceType.ENTERPRISE_TOP_UP}
    )
  `;
}
