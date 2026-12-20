"use server";

import {
  type AdminCmoVideoFormat,
  CmoVideoFormatKind,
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

const ADMIN_CMO_VIDEO_FORMATS_PATH = "/admin/cmo-video-formats";

const kindsSchema = z.array(z.enum(CmoVideoFormatKind));

const createSchema = z.object({
  url: z.string().trim().min(1).max(2048),
  kinds: kindsSchema.optional(),
  needsPresenter: z.boolean().optional(),
});

const updateSchema = z.object({
  id: z.uuid(),
  title: z.string().trim().min(1).max(120).optional(),
  kinds: kindsSchema.optional(),
  needsPresenter: z.boolean().optional(),
  enabled: z.boolean().optional(),
});

const idSchema = z.object({ id: z.uuid() });

function toAdminActionError(error: unknown): ActionError {
  if (isAdminAccessRequiredError(error)) {
    return {
      code: CommonErrorCode.UNAUTHORIZED,
      message: "Admin access required",
    };
  }
  return toCoreApiActionError(error);
}

async function runVideoFormatAction<Input, Output>(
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
          message: "Invalid video format input",
        }),
      );
    }
    const output = await run(parsed.data);
    revalidatePath(ADMIN_CMO_VIDEO_FORMATS_PATH);
    return toActionResult(ok(output));
  } catch (error) {
    return toActionResult(err(toAdminActionError(error)));
  }
}

interface AdminCmoVideoFormatParameters extends AuthenticatedRequest {
  input: unknown;
}

export const createAdminCmoVideoFormatAction = withSession<
  AdminCmoVideoFormatParameters,
  ActionResultDto<AdminCmoVideoFormat, ActionError>
>(({ input, session }) =>
  runVideoFormatAction(session, input, createSchema, (body) =>
    coreClient.createAdminCmoVideoFormat(body),
  ),
);

export const updateAdminCmoVideoFormatAction = withSession<
  AdminCmoVideoFormatParameters,
  ActionResultDto<AdminCmoVideoFormat, ActionError>
>(({ input, session }) =>
  runVideoFormatAction(session, input, updateSchema, ({ id, ...body }) =>
    coreClient.updateAdminCmoVideoFormat(id, body),
  ),
);

export const retryAdminCmoVideoFormatAction = withSession<
  AdminCmoVideoFormatParameters,
  ActionResultDto<AdminCmoVideoFormat, ActionError>
>(({ input, session }) =>
  runVideoFormatAction(session, input, idSchema, ({ id }) =>
    coreClient.retryAdminCmoVideoFormat(id),
  ),
);

export const deleteAdminCmoVideoFormatAction = withSession<
  AdminCmoVideoFormatParameters,
  ActionResultDto<{ id: string }, ActionError>
>(({ input, session }) =>
  runVideoFormatAction(session, input, idSchema, async ({ id }) => {
    await coreClient.deleteAdminCmoVideoFormat(id);
    return { id };
  }),
);
