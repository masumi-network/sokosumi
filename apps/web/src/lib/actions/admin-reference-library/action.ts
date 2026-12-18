"use server";

import {
  type AdminReferenceImage,
  type AdminReferenceImageReviewResult,
  ReferenceImageReviewStatus,
} from "@sokosumi/core-client";
import type { Session } from "@sokosumi/utils";
import { err, ok } from "neverthrow";
import { refresh } from "next/cache";
import { z } from "zod";

import {
  type ActionResultDto,
  toActionResult,
} from "@/lib/actions/action-result";
import type { ActionError } from "@/lib/actions/errors/action-error";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import { assertAdminSession } from "@/lib/auth/admin-access";
import { isAdminAccessRequiredError } from "@/lib/auth/errors";
import { toCoreApiActionError } from "@/lib/clients/core.client";
import { adminReferenceLibraryService } from "@/lib/services/admin-reference-library.service";
import {
  type AuthenticatedRequest,
  withSession,
} from "@/middleware/auth-middleware";

const claimSchema = z.object({
  limit: z.int().min(1).max(50).optional(),
  priorities: z.array(z.int().min(1).max(4)).min(1).max(4).optional(),
  kind: z.string().min(1).max(40).optional(),
});

const reviewSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(100),
  status: z.enum(ReferenceImageReviewStatus),
});

async function runAdminAction<Input, Output>(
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
          message: "Invalid reference library input",
        }),
      );
    }
    return toActionResult(ok(await run(parsed.data)));
  } catch (error) {
    if (isAdminAccessRequiredError(error)) {
      return toActionResult(
        err({
          code: CommonErrorCode.UNAUTHORIZED,
          message: "Admin access required",
        }),
      );
    }
    return toActionResult(err(toCoreApiActionError(error)));
  }
}

interface ReferenceLibraryActionParameters extends AuthenticatedRequest {
  input: unknown;
}

/** Leases the next pending cards for the review deck. */
export const claimReferenceImagesAction = withSession<
  ReferenceLibraryActionParameters,
  ActionResultDto<AdminReferenceImage[], ActionError>
>(({ input, session }) =>
  runAdminAction(session, input, claimSchema, (body) =>
    adminReferenceLibraryService.claim(body),
  ),
);

/**
 * Sets one status on 1–100 images: keep, remove, unsure, undo or restore.
 * The deck keeps its own cards, so the page is not re-rendered (that would
 * claim again on every key press).
 */
export const reviewReferenceImagesAction = withSession<
  ReferenceLibraryActionParameters,
  ActionResultDto<AdminReferenceImageReviewResult, ActionError>
>(({ input, session }) =>
  runAdminAction(session, input, reviewSchema, (body) =>
    adminReferenceLibraryService.review(body),
  ),
);

/** The grid's review: the page re-renders with the new tab counts and page. */
export const bulkReviewReferenceImagesAction = withSession<
  ReferenceLibraryActionParameters,
  ActionResultDto<AdminReferenceImageReviewResult, ActionError>
>(({ input, session }) =>
  runAdminAction(session, input, reviewSchema, async (body) => {
    const result = await adminReferenceLibraryService.review(body);
    refresh();
    return result;
  }),
);
