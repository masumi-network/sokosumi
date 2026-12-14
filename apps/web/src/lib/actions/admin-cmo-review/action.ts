"use server";

import type {
  AdminCmoReviewApproveResponse,
  AdminCmoReviewQueueResponse,
  AdminCmoReviewRegenerateResponse,
  AdminCmoReviewRewriteResponse,
} from "@sokosumi/core-client";
import type { Session } from "@sokosumi/utils";
import { err, ok } from "neverthrow";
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

const queueQuerySchema = z.object({
  projectId: z.uuid().optional(),
  provider: z
    .enum(["x", "linkedin", "facebook", "instagram", "tiktok", "youtube"])
    .optional(),
  limit: z.int().min(1).max(100).optional(),
});

const approveSchema = z.object({
  postId: z.uuid(),
});

const rewriteSchema = z.object({
  postId: z.uuid(),
  text: z.string().trim().min(1).max(10_000),
});

const regenerateSchema = z.object({
  postId: z.uuid(),
  note: z.string().trim().max(400).optional(),
  target: z.enum(["copy", "visual", "both"]).default("both"),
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

async function runReviewAction<Input, Output>(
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
          message: "Invalid review input",
        }),
      );
    }

    const output = await run(parsed.data);
    return toActionResult(ok(output));
  } catch (error) {
    return toActionResult(err(toAdminActionError(error)));
  }
}

interface AdminCmoReviewParameters extends AuthenticatedRequest {
  input: unknown;
}

export const fetchAdminCmoReviewQueueAction = withSession<
  AdminCmoReviewParameters,
  ActionResultDto<AdminCmoReviewQueueResponse, ActionError>
>(({ input, session }) =>
  runReviewAction(session, input, queueQuerySchema, (query) =>
    coreClient.listAdminCmoReviewQueue(query),
  ),
);

export const approveAdminCmoReviewPostAction = withSession<
  AdminCmoReviewParameters,
  ActionResultDto<AdminCmoReviewApproveResponse, ActionError>
>(({ input, session }) =>
  runReviewAction(session, input, approveSchema, ({ postId }) =>
    coreClient.approveAdminCmoReviewPost(postId),
  ),
);

export const rewriteAdminCmoReviewPostAction = withSession<
  AdminCmoReviewParameters,
  ActionResultDto<AdminCmoReviewRewriteResponse, ActionError>
>(({ input, session }) =>
  runReviewAction(session, input, rewriteSchema, ({ postId, text }) =>
    coreClient.rewriteAdminCmoReviewPost(postId, { text }),
  ),
);

export const regenerateAdminCmoReviewPostAction = withSession<
  AdminCmoReviewParameters,
  ActionResultDto<AdminCmoReviewRegenerateResponse, ActionError>
>(({ input, session }) =>
  runReviewAction(
    session,
    input,
    regenerateSchema,
    ({ postId, note, target }) =>
      coreClient.regenerateAdminCmoReviewPost(postId, {
        target,
        ...(note ? { note } : {}),
      }),
  ),
);
