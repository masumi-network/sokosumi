"use server";

import type {
  AdminCmoReviewApproveResponse,
  AdminCmoReviewBrandResponse,
  AdminCmoReviewCancelOverdueResponse,
  AdminCmoReviewCancelResponse,
  AdminCmoReviewFlagResponse,
  AdminCmoReviewMediaReplaceResponse,
  AdminCmoReviewMediaUploadResponse,
  AdminCmoReviewQueueResponse,
  AdminCmoReviewRegenerateResponse,
  AdminCmoReviewRewriteResponse,
  AdminCmoReviewStuckResponse,
} from "@sokosumi/core-client";
import type { Session } from "@sokosumi/utils";
import { err, ok } from "neverthrow";
import { z } from "zod";

import {
  type ActionResultDto,
  toActionResult,
} from "@/lib/actions/action-result";
import type { ActionError } from "@/lib/actions/errors/action-error";
import { toAdminActionError } from "@/lib/actions/errors/admin-action-error";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import { assertAdminSession } from "@/lib/auth/admin-access";
import { coreClient } from "@/lib/clients/core.client";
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

const reasonSchema = z.string().trim().max(400).optional();
const postSchema = z.object({ postId: z.uuid() });
const projectSchema = z.object({ projectId: z.uuid() });
const cancelOverdueSchema = projectSchema.extend({
  scheduledBefore: z.iso.datetime(),
  count: z.number().int().min(1).max(200),
  skipIds: z.array(z.uuid()).max(1000),
});

const approveSchema = z.object({
  postId: z.uuid(),
  reason: reasonSchema,
});

const rewriteSchema = z.object({
  postId: z.uuid(),
  text: z.string().trim().min(1).max(10_000),
  reason: reasonSchema,
});

const regenerateSchema = z.object({
  postId: z.uuid(),
  note: z.string().trim().max(400).optional(),
  target: z.enum(["copy", "visual", "both"]).default("both"),
  pieceKind: z.enum(["image", "video", "text"]).optional(),
  reason: reasonSchema,
});

const flagSchema = z.object({
  postId: z.uuid(),
  note: z.string().trim().min(1).max(400),
});

const mediaUploadSchema = z.object({
  postId: z.uuid(),
  filename: z.string().trim().min(1).max(255),
  contentType: z.string().trim().min(1).max(255),
  size: z.int().min(1),
});

const mediaReplaceSchema = z.object({
  postId: z.uuid(),
  pathname: z.string().trim().min(1).max(1024),
  reason: reasonSchema,
});

/** Leaves out empty optional strings so Core never stores a blank reason. */
function withText<Key extends string>(
  key: Key,
  value: string | undefined,
): Partial<Record<Key, string>> {
  return value ? ({ [key]: value } as Record<Key, string>) : {};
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
  runReviewAction(session, input, approveSchema, ({ postId, reason }) =>
    coreClient.approveAdminCmoReviewPost(
      postId,
      reason ? { reason } : undefined,
    ),
  ),
);

export const rewriteAdminCmoReviewPostAction = withSession<
  AdminCmoReviewParameters,
  ActionResultDto<AdminCmoReviewRewriteResponse, ActionError>
>(({ input, session }) =>
  runReviewAction(session, input, rewriteSchema, ({ postId, text, reason }) =>
    coreClient.rewriteAdminCmoReviewPost(postId, {
      text,
      ...withText("reason", reason),
    }),
  ),
);

export const fetchAdminCmoReviewStuckAction = withSession<
  AdminCmoReviewParameters,
  ActionResultDto<AdminCmoReviewStuckResponse, ActionError>
>(({ input, session }) =>
  runReviewAction(session, input ?? {}, z.object({}), () =>
    coreClient.listAdminCmoReviewStuck(),
  ),
);

export const flagAdminCmoReviewPostAction = withSession<
  AdminCmoReviewParameters,
  ActionResultDto<AdminCmoReviewFlagResponse, ActionError>
>(({ input, session }) =>
  runReviewAction(session, input, flagSchema, ({ postId, note }) =>
    coreClient.flagAdminCmoReviewPost(postId, { note }),
  ),
);

export const cancelAdminCmoReviewPostAction = withSession<
  AdminCmoReviewParameters,
  ActionResultDto<AdminCmoReviewCancelResponse, ActionError>
>(({ input, session }) =>
  runReviewAction(session, input, postSchema, ({ postId }) =>
    coreClient.cancelAdminCmoReviewPost(postId),
  ),
);

export const cancelAdminCmoReviewOverdueAction = withSession<
  AdminCmoReviewParameters,
  ActionResultDto<AdminCmoReviewCancelOverdueResponse, ActionError>
>(({ input, session }) =>
  runReviewAction(
    session,
    input,
    cancelOverdueSchema,
    ({ projectId, scheduledBefore, ...body }) =>
      coreClient.cancelAdminCmoReviewOverdue(projectId, {
        ...body,
        scheduledBefore: new Date(scheduledBefore),
      }),
  ),
);

export const fetchAdminCmoReviewBrandAction = withSession<
  AdminCmoReviewParameters,
  ActionResultDto<AdminCmoReviewBrandResponse, ActionError>
>(({ input, session }) =>
  runReviewAction(session, input, projectSchema, ({ projectId }) =>
    coreClient.getAdminCmoReviewBrand(projectId),
  ),
);

export const createAdminCmoReviewMediaUploadAction = withSession<
  AdminCmoReviewParameters,
  ActionResultDto<AdminCmoReviewMediaUploadResponse, ActionError>
>(({ input, session }) =>
  runReviewAction(session, input, mediaUploadSchema, ({ postId, ...body }) =>
    coreClient.createAdminCmoReviewMediaUpload(postId, body),
  ),
);

export const replaceAdminCmoReviewMediaAction = withSession<
  AdminCmoReviewParameters,
  ActionResultDto<AdminCmoReviewMediaReplaceResponse, ActionError>
>(({ input, session }) =>
  runReviewAction(
    session,
    input,
    mediaReplaceSchema,
    ({ postId, pathname, reason }) =>
      coreClient.replaceAdminCmoReviewMedia(postId, {
        pathname,
        ...withText("reason", reason),
      }),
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
    ({ postId, note, target, pieceKind, reason }) =>
      coreClient.regenerateAdminCmoReviewPost(postId, {
        target,
        ...withText("note", note),
        ...(pieceKind ? { pieceKind } : {}),
        ...withText("reason", reason),
      }),
  ),
);
