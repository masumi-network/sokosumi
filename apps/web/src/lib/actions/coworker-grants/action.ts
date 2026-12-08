"use server";

import {
  CoworkerGrantScope,
  CoworkerSpendPolicy,
  ThirdPartyCoworkerTaskPolicy,
} from "@sokosumi/core-client";
import { err, ok } from "neverthrow";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { toActionResult } from "@/lib/actions/action-result";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import { toCoreApiActionError } from "@/lib/clients/core.client";
import { coworkerGrantService } from "@/lib/services/coworker-grant.service";
import {
  type AuthenticatedRequest,
  withSession,
} from "@/middleware/auth-middleware";

const SCOPE_VALUES = [
  CoworkerGrantScope.TASKS_COLLABORATE,
  CoworkerGrantScope.CREDITS_SPEND_AGENTS,
  CoworkerGrantScope.CREDITS_CHARGE_USAGE,
  CoworkerGrantScope.TASKS_CREATE_AND_SCHEDULE,
  CoworkerGrantScope.WORKSPACE_DATA_READ,
  CoworkerGrantScope.WORKSPACE_DATA_WRITE,
] as const;

const SPEND_POLICY_VALUES = [
  CoworkerSpendPolicy.NONE,
  CoworkerSpendPolicy.APPROVE_EACH,
  CoworkerSpendPolicy.CAPPED,
  CoworkerSpendPolicy.UNLIMITED,
] as const;

const TASK_POLICY_VALUES = [
  ThirdPartyCoworkerTaskPolicy.APPROVE_EACH_TASK,
  ThirdPartyCoworkerTaskPolicy.GRANTED_COWORKERS,
  ThirdPartyCoworkerTaskPolicy.BLOCK_THIRD_PARTY,
] as const;

const nonNegativeOptionalCreditsSchema = z
  .number()
  .finite()
  .min(0)
  .nullable()
  .optional();

const upsertGrantSchema = z.object({
  workspaceId: z.string().min(1),
  coworkerId: z.string().min(1),
  organizationSlug: z.string().min(1).nullable().optional(),
  status: z.enum(["GRANTED", "DENIED"]).optional(),
  scopes: z.array(z.enum(SCOPE_VALUES)).optional(),
  spendPolicy: z.enum(SPEND_POLICY_VALUES).optional(),
  maxPerChargeCredits: nonNegativeOptionalCreditsSchema,
  maxDailyCredits: nonNegativeOptionalCreditsSchema,
  maxMonthlyCredits: nonNegativeOptionalCreditsSchema,
  defaultTaskMaxCredits: nonNegativeOptionalCreditsSchema,
  expiresAt: z.string().datetime().nullable().optional(),
});

const workspaceCoworkerActionSchema = z.object({
  workspaceId: z.string().min(1),
  coworkerId: z.string().min(1),
  organizationSlug: z.string().min(1).nullable().optional(),
});

const updatePolicySchema = z.object({
  workspaceId: z.string().min(1),
  organizationSlug: z.string().min(1).nullable().optional(),
  thirdPartyCoworkerTaskPolicy: z.enum(TASK_POLICY_VALUES),
});

const approveSpendSchema = z.object({
  taskId: z.string().min(1),
  approvalId: z.string().min(1),
  mode: z.enum(["once", "auto_approve_task", "raise_grant_cap"]).optional(),
  newTaskMaxCredits: z.number().finite().positive().nullable().optional(),
  newDailyMaxCredits: z.number().finite().positive().nullable().optional(),
});

const denySpendSchema = z.object({
  taskId: z.string().min(1),
  approvalId: z.string().min(1),
  reason: z.string().trim().max(500).optional(),
});

const taskViewSchema = z.object({
  taskId: z.string().min(1),
});

const disputeSchema = z.object({
  taskId: z.string().min(1),
  claimId: z.string().min(1),
  reason: z.string().trim().max(1000).optional(),
  pauseCoworker: z.boolean().optional(),
});

function revalidateWorkspaceGrantPages(organizationSlug?: string | null) {
  revalidatePath("/account");
  revalidatePath("/organization");
  if (organizationSlug) {
    revalidatePath(`/organizations/${organizationSlug}`);
  }
}

interface UpsertWorkspaceCoworkerGrantParameters
  extends AuthenticatedRequest,
    z.infer<typeof upsertGrantSchema> {}

export const upsertWorkspaceCoworkerGrantAction = withSession(
  async (params: UpsertWorkspaceCoworkerGrantParameters) => {
    const parsed = upsertGrantSchema.safeParse(params);
    if (!parsed.success) {
      return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
    }
    try {
      const { workspaceId, coworkerId, organizationSlug, expiresAt, ...rest } =
        parsed.data;
      const grant = await coworkerGrantService.upsertWorkspaceGrant(
        workspaceId,
        coworkerId,
        {
          ...rest,
          ...(expiresAt !== undefined
            ? { expiresAt: expiresAt ? new Date(expiresAt) : null }
            : {}),
        },
      );
      revalidateWorkspaceGrantPages(organizationSlug);
      return toActionResult(ok(grant));
    } catch (error) {
      return toActionResult(err(toCoreApiActionError(error)));
    }
  },
);

interface WorkspaceCoworkerGrantParameters
  extends AuthenticatedRequest,
    z.infer<typeof workspaceCoworkerActionSchema> {}

export const pauseWorkspaceCoworkerGrantAction = withSession(
  async (params: WorkspaceCoworkerGrantParameters) => {
    const parsed = workspaceCoworkerActionSchema.safeParse(params);
    if (!parsed.success) {
      return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
    }
    try {
      const grant = await coworkerGrantService.pauseWorkspaceGrant(
        parsed.data.workspaceId,
        parsed.data.coworkerId,
      );
      revalidateWorkspaceGrantPages(parsed.data.organizationSlug);
      return toActionResult(ok(grant));
    } catch (error) {
      return toActionResult(err(toCoreApiActionError(error)));
    }
  },
);

export const resumeWorkspaceCoworkerGrantAction = withSession(
  async (params: WorkspaceCoworkerGrantParameters) => {
    const parsed = workspaceCoworkerActionSchema.safeParse(params);
    if (!parsed.success) {
      return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
    }
    try {
      const grant = await coworkerGrantService.resumeWorkspaceGrant(
        parsed.data.workspaceId,
        parsed.data.coworkerId,
      );
      revalidateWorkspaceGrantPages(parsed.data.organizationSlug);
      return toActionResult(ok(grant));
    } catch (error) {
      return toActionResult(err(toCoreApiActionError(error)));
    }
  },
);

export const revokeWorkspaceCoworkerGrantAction = withSession(
  async (params: WorkspaceCoworkerGrantParameters) => {
    const parsed = workspaceCoworkerActionSchema.safeParse(params);
    if (!parsed.success) {
      return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
    }
    try {
      const grant = await coworkerGrantService.revokeWorkspaceGrant(
        parsed.data.workspaceId,
        parsed.data.coworkerId,
      );
      revalidateWorkspaceGrantPages(parsed.data.organizationSlug);
      return toActionResult(ok(grant));
    } catch (error) {
      return toActionResult(err(toCoreApiActionError(error)));
    }
  },
);

interface UpdateThirdPartyPolicyParameters
  extends AuthenticatedRequest,
    z.infer<typeof updatePolicySchema> {}

export const updateWorkspaceThirdPartyPolicyAction = withSession(
  async (params: UpdateThirdPartyPolicyParameters) => {
    const parsed = updatePolicySchema.safeParse(params);
    if (!parsed.success) {
      return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
    }
    try {
      const policy = await coworkerGrantService.updateThirdPartyPolicy(
        parsed.data.workspaceId,
        {
          thirdPartyCoworkerTaskPolicy:
            parsed.data.thirdPartyCoworkerTaskPolicy,
        },
      );
      revalidateWorkspaceGrantPages(parsed.data.organizationSlug);
      return toActionResult(ok(policy));
    } catch (error) {
      return toActionResult(err(toCoreApiActionError(error)));
    }
  },
);

interface ApproveTaskSpendParameters
  extends AuthenticatedRequest,
    z.infer<typeof approveSpendSchema> {}

export const approveTaskSpendApprovalAction = withSession(
  async (params: ApproveTaskSpendParameters) => {
    const parsed = approveSpendSchema.safeParse(params);
    if (!parsed.success) {
      return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
    }
    try {
      const { taskId, approvalId, ...body } = parsed.data;
      const approval = await coworkerGrantService.approveTaskSpend(
        taskId,
        approvalId,
        body,
      );
      revalidatePath(`/tasks/${taskId}`);
      revalidatePath("/tasks");
      return toActionResult(ok(approval));
    } catch (error) {
      return toActionResult(err(toCoreApiActionError(error)));
    }
  },
);

interface DenyTaskSpendParameters
  extends AuthenticatedRequest,
    z.infer<typeof denySpendSchema> {}

export const denyTaskSpendApprovalAction = withSession(
  async (params: DenyTaskSpendParameters) => {
    const parsed = denySpendSchema.safeParse(params);
    if (!parsed.success) {
      return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
    }
    try {
      const { taskId, approvalId, reason } = parsed.data;
      const approval = await coworkerGrantService.denyTaskSpend(
        taskId,
        approvalId,
        reason ? { reason } : {},
      );
      revalidatePath(`/tasks/${taskId}`);
      revalidatePath("/tasks");
      return toActionResult(ok(approval));
    } catch (error) {
      return toActionResult(err(toCoreApiActionError(error)));
    }
  },
);

interface RecordTaskViewedParameters
  extends AuthenticatedRequest,
    z.infer<typeof taskViewSchema> {}

export const recordTaskViewedAction = withSession(
  async (params: RecordTaskViewedParameters) => {
    const parsed = taskViewSchema.safeParse(params);
    if (!parsed.success) {
      return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
    }
    try {
      const result = await coworkerGrantService.recordTaskViewed(
        parsed.data.taskId,
      );
      return toActionResult(ok(result));
    } catch (error) {
      return toActionResult(err(toCoreApiActionError(error)));
    }
  },
);

interface RequestTaskPaymentDisputeParameters
  extends AuthenticatedRequest,
    z.infer<typeof disputeSchema> {}

export const requestTaskPaymentClaimDisputeAction = withSession(
  async (params: RequestTaskPaymentDisputeParameters) => {
    const parsed = disputeSchema.safeParse(params);
    if (!parsed.success) {
      return toActionResult(err({ code: CommonErrorCode.BAD_INPUT }));
    }
    try {
      const { taskId, claimId, reason, pauseCoworker } = parsed.data;
      const claim = await coworkerGrantService.requestTaskPaymentDispute(
        taskId,
        claimId,
        {
          ...(reason ? { reason } : {}),
          ...(pauseCoworker !== undefined ? { pauseCoworker } : {}),
        },
      );
      revalidatePath(`/tasks/${taskId}`);
      revalidatePath("/history");
      return toActionResult(ok(claim));
    } catch (error) {
      return toActionResult(err(toCoreApiActionError(error)));
    }
  },
);
