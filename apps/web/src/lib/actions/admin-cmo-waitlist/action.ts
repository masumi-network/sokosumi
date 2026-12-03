"use server";

import {
  type AdminCmoWaitlistEntry,
  AdminCmoWaitlistStatus,
} from "@sokosumi/core-client";
import type { Session } from "@sokosumi/utils";
import { err, ok } from "neverthrow";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  type ActionResultDto,
  toActionResult,
} from "@/lib/actions/action-result";
import type { ActionError } from "@/lib/actions/errors/action-error";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import { assertAdminSession } from "@/lib/auth/admin-access";
import { isAdminAccessRequiredError } from "@/lib/auth/errors";
import { coreClient, toCoreApiActionError } from "@/lib/clients/core.client";
import {
  type AuthenticatedRequest,
  withSession,
} from "@/middleware/auth-middleware";

const ADMIN_CMO_WAITLIST_PATH = "/admin/cmo-waitlist";

const createEntrySchema = z
  .object({
    email: z.email().max(320).optional(),
    name: z.string().trim().max(120).optional(),
    website: z.string().trim().max(2048).optional(),
    status: z
      .enum([
        AdminCmoWaitlistStatus.WAITLIST,
        AdminCmoWaitlistStatus.VIP_INVITED,
        AdminCmoWaitlistStatus.REGISTERED,
      ])
      .default(AdminCmoWaitlistStatus.WAITLIST),
    bonusSpots: z.int().min(0).max(10000).default(0),
    invitedBy: z.string().trim().max(120).optional(),
    inviterRole: z.string().trim().max(120).optional(),
    inviterAvatar: z.string().trim().max(2048).optional(),
    vipNote: z.string().trim().max(500).optional(),
  })
  .refine(
    (data) =>
      data.status === AdminCmoWaitlistStatus.VIP_INVITED ||
      Boolean(data.email && data.email.trim().length > 0),
    {
      message: "Email is required for waitlist entries",
      path: ["email"],
    },
  );

const updateEntrySchema = z.object({
  id: z.uuid(),
  name: z.string().trim().max(120).nullable().optional(),
  website: z.string().trim().max(2048).nullable().optional(),
  status: z.enum(AdminCmoWaitlistStatus).optional(),
  bonusSpots: z.int().min(0).max(10000).optional(),
  invitedBy: z.string().trim().max(120).nullable().optional(),
  inviterRole: z.string().trim().max(120).nullable().optional(),
  inviterAvatar: z.string().trim().max(2048).nullable().optional(),
  vipNote: z.string().trim().max(500).nullable().optional(),
  generateVipToken: z.boolean().optional(),
});

const entryIdSchema = z.object({
  id: z.uuid(),
});

function toAdminActionError(error: unknown): ActionError {
  if (isAdminAccessRequiredError(error)) {
    return {
      code: CommonErrorCode.UNAUTHORIZED,
      message: "Admin access required",
    };
  }
  return toCoreApiActionError(error);
}

async function runWaitlistAction<Input, Output>(
  session: Session,
  input: unknown,
  schema: z.ZodType<Input>,
  run: (parsed: Input) => Promise<Output>,
): Promise<ActionResultDto<Output, ActionError>> {
  try {
    assertAdminSession(session);
    const parsed = schema.safeParse(input);
    if (!parsed.success) {
      return toActionResult(
        err({
          code: CommonErrorCode.BAD_INPUT,
          message: "Invalid waitlist input",
        }),
      );
    }

    const output = await run(parsed.data);
    revalidatePath(ADMIN_CMO_WAITLIST_PATH);
    return toActionResult(ok(output));
  } catch (error) {
    return toActionResult(err(toAdminActionError(error)));
  }
}

interface AdminCmoWaitlistParameters extends AuthenticatedRequest {
  input: unknown;
}

export const createAdminCmoWaitlistEntryAction = withSession<
  AdminCmoWaitlistParameters,
  ActionResultDto<AdminCmoWaitlistEntry, ActionError>
>(({ input, session }) =>
  runWaitlistAction(session, input, createEntrySchema, (body) =>
    coreClient.createAdminCmoWaitlistEntry(body),
  ),
);

export const updateAdminCmoWaitlistEntryAction = withSession<
  AdminCmoWaitlistParameters,
  ActionResultDto<AdminCmoWaitlistEntry, ActionError>
>(({ input, session }) =>
  runWaitlistAction(session, input, updateEntrySchema, ({ id, ...body }) =>
    coreClient.updateAdminCmoWaitlistEntry(id, body),
  ),
);

export const deleteAdminCmoWaitlistEntryAction = withSession<
  AdminCmoWaitlistParameters,
  ActionResultDto<{ id: string }, ActionError>
>(({ input, session }) =>
  runWaitlistAction(session, input, entryIdSchema, async ({ id }) => {
    await coreClient.deleteAdminCmoWaitlistEntry(id);
    return { id };
  }),
);
