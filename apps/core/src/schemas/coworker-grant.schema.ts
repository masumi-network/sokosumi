import { z } from "@hono/zod-openapi";
import {
  CoworkerGrantStatus,
  CoworkerSpendPolicy,
  TaskSpendApprovalRail,
  TaskSpendApprovalReason,
  TaskSpendApprovalStatus,
  ThirdPartyCoworkerTaskPolicy,
  VendorTrustTier,
} from "@sokosumi/database";

import { dateTimeSchema } from "@/helpers/datetime.js";

/**
 * The 6 v1 permission scopes grantable on a CoworkerGrant (SOKD-662).
 * `credits.charge_usage` is grantable ONLY when Vendor.trustTier is FIRST_PARTY or VERIFIED.
 */
export const COWORKER_GRANT_SCOPES = [
  "tasks.collaborate",
  "credits.spend_agents",
  "credits.charge_usage",
  "tasks.create_and_schedule",
  "workspace.data.read",
  "workspace.data.write",
] as const;

export type CoworkerGrantScope = (typeof COWORKER_GRANT_SCOPES)[number];

export const coworkerGrantScopeSchema = z
  .enum(COWORKER_GRANT_SCOPES)
  .openapi("CoworkerGrantScope");

export const coworkerGrantStatusSchema = z
  .enum(CoworkerGrantStatus)
  .openapi("CoworkerGrantStatus");

export const coworkerSpendPolicySchema = z
  .enum(CoworkerSpendPolicy)
  .openapi("CoworkerSpendPolicy");

export const thirdPartyCoworkerTaskPolicySchema = z
  .enum(ThirdPartyCoworkerTaskPolicy)
  .openapi("ThirdPartyCoworkerTaskPolicy");

export const taskSpendApprovalStatusSchema = z
  .enum(TaskSpendApprovalStatus)
  .openapi("TaskSpendApprovalStatus");

export const taskSpendApprovalRailSchema = z
  .enum(TaskSpendApprovalRail)
  .openapi("TaskSpendApprovalRail");

export const taskSpendApprovalReasonSchema = z
  .enum(TaskSpendApprovalReason)
  .openapi("TaskSpendApprovalReason");

const optionalNonNegativeCreditsSchema = z
  .number()
  .finite()
  .min(0)
  .nullable()
  .optional();

export const coworkerGrantCoworkerSummarySchema = z
  .object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    image: z.string().nullable(),
    vendorId: z.string().uuid(),
    vendorName: z.string(),
    vendorTrustTier: z.enum(VendorTrustTier),
    legacyUnrestricted: z.boolean(),
  })
  .openapi("CoworkerGrantCoworkerSummary");

export const coworkerGrantSchema = z
  .object({
    id: z.string().uuid(),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
    coworkerId: z.string(),
    workspaceId: z.string().uuid(),
    status: coworkerGrantStatusSchema,
    pausedAt: dateTimeSchema.nullable(),
    scopes: z.array(coworkerGrantScopeSchema),
    spendPolicy: coworkerSpendPolicySchema,
    maxPerChargeCredits: z.number().nullable(),
    maxDailyCredits: z.number().nullable(),
    maxMonthlyCredits: z.number().nullable(),
    defaultTaskMaxCredits: z.number().nullable(),
    expiresAt: dateTimeSchema.nullable(),
    resolvedAt: dateTimeSchema.nullable(),
    spent24hCredits: z.number(),
    spent30dCredits: z.number(),
    suggestedTaskMaxCredits: z.number(),
    coworker: coworkerGrantCoworkerSummarySchema,
  })
  .openapi("CoworkerGrant");

export const workspaceCoworkerGrantsResponseSchema = z
  .object({
    workspaceId: z.string().uuid(),
    thirdPartyCoworkerTaskPolicy: thirdPartyCoworkerTaskPolicySchema,
    grants: z.array(coworkerGrantSchema),
  })
  .openapi("WorkspaceCoworkerGrantsResponse");

export const upsertCoworkerGrantRequestSchema = z
  .object({
    status: z
      .enum([CoworkerGrantStatus.GRANTED, CoworkerGrantStatus.DENIED])
      .optional()
      .default(CoworkerGrantStatus.GRANTED),
    scopes: z.array(coworkerGrantScopeSchema).default(["tasks.collaborate"]),
    spendPolicy: coworkerSpendPolicySchema.default(
      CoworkerSpendPolicy.APPROVE_EACH,
    ),
    maxPerChargeCredits: optionalNonNegativeCreditsSchema,
    maxDailyCredits: optionalNonNegativeCreditsSchema,
    maxMonthlyCredits: optionalNonNegativeCreditsSchema,
    defaultTaskMaxCredits: optionalNonNegativeCreditsSchema,
    expiresAt: dateTimeSchema.nullable().optional(),
  })
  .openapi("UpsertCoworkerGrantRequest");

export const workspaceThirdPartyPolicySchema = z
  .object({
    workspaceId: z.string().uuid(),
    thirdPartyCoworkerTaskPolicy: thirdPartyCoworkerTaskPolicySchema,
  })
  .openapi("WorkspaceThirdPartyPolicy");

export const patchWorkspaceThirdPartyPolicyRequestSchema = z
  .object({
    thirdPartyCoworkerTaskPolicy: thirdPartyCoworkerTaskPolicySchema,
  })
  .openapi("PatchWorkspaceThirdPartyPolicyRequest");

export const taskSpendApprovalSummarySchema = z
  .object({
    id: z.string().uuid(),
    createdAt: dateTimeSchema,
    taskId: z.string(),
    coworkerId: z.string(),
    coworkerName: z.string().nullable(),
    workspaceId: z.string().uuid(),
    network: z.string(),
    rail: taskSpendApprovalRailSchema,
    agentId: z.string().nullable(),
    agentName: z.string().nullable(),
    quotedCredits: z.number(),
    reason: taskSpendApprovalReasonSchema,
    overageCredits: z.number().nullable(),
    status: taskSpendApprovalStatusSchema,
    expiresAt: dateTimeSchema,
    approvedAt: dateTimeSchema.nullable(),
    consumedAt: dateTimeSchema.nullable(),
    suggestedTaskMaxCredits: z.number().optional(),
    currentDailyMaxCredits: z.number().nullable().optional(),
  })
  .openapi("TaskSpendApprovalSummary");

export const approveTaskSpendRequestSchema = z
  .object({
    mode: z
      .enum(["once", "auto_approve_task", "raise_grant_cap"])
      .optional()
      .default("once"),
    newTaskMaxCredits: optionalNonNegativeCreditsSchema,
    newDailyMaxCredits: optionalNonNegativeCreditsSchema,
  })
  .openapi("ApproveTaskSpendRequest");

export const denyTaskSpendRequestSchema = z
  .object({
    reason: z.string().trim().max(500).optional(),
  })
  .openapi("DenyTaskSpendRequest");

export const requestTaskPaymentDisputeSchema = z
  .object({
    reason: z.string().trim().max(500).optional(),
    pauseCoworker: z.boolean().optional().default(false),
  })
  .openapi("RequestTaskPaymentDisputeRequest");

export const taskPaymentClaimDisputeStatusSchema = z
  .enum([
    "OPEN_WINDOW",
    "DISPUTE_REQUESTED",
    "DISPUTED_REFUNDED",
    "SETTLED",
    "CLOSED",
  ])
  .openapi("TaskPaymentClaimDisputeStatus");

export const taskPaymentClaimSummarySchema = z
  .object({
    claimId: z.string(),
    taskEventId: z.string().nullable(),
    agentId: z.string().nullable(),
    agentName: z.string().nullable(),
    credits: z.number(),
    unlockTime: dateTimeSchema.nullable(),
    disputeStatus: taskPaymentClaimDisputeStatusSchema,
    canRequestDispute: z.boolean(),
    disputeRequestedAt: dateTimeSchema.nullable(),
    disputeReason: z.string().nullable(),
    createdAt: dateTimeSchema,
  })
  .openapi("TaskPaymentClaimSummary");
