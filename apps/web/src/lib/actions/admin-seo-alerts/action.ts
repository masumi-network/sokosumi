"use server";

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
import { toCoreApiActionError } from "@/lib/clients/core.request";
import {
  markSeoAlertHandled,
  readAdminSeoAuditStep,
  readAdminSeoAuditTimeline,
  reopenSeoAlert,
  type SeoAlertHandledBody,
} from "@/lib/services/admin-seo-alerts.service";
import {
  type AuthenticatedRequest,
  withSession,
} from "@/middleware/auth-middleware";

const SEO_ALERTS_PATH = "/admin/seo-alerts";

function mapError(error: unknown): ActionError {
  if (isAdminAccessRequiredError(error)) {
    return { code: CommonErrorCode.UNAUTHORIZED, message: error.message };
  }
  return toCoreApiActionError(error);
}

interface MarkSeoAlertHandledParameters
  extends AuthenticatedRequest,
    SeoAlertHandledBody {
  id: string;
}

/** Core validates the run, the reasons and the note length; it answers 403 to a non-admin. */
export const markSeoAlertHandledAction = withSession<
  MarkSeoAlertHandledParameters,
  ActionResultDto<void, ActionError>
>(async ({ session, id, runId, reasons, note, seenAt }) => {
  try {
    assertAdminSession(session);
    await markSeoAlertHandled(id, {
      runId,
      reasons,
      note: note?.trim() || null,
      seenAt: seenAt ?? null,
    });
    revalidatePath(SEO_ALERTS_PATH);
    return toActionResult(ok(undefined));
  } catch (error) {
    return toActionResult(err(mapError(error)));
  }
});

interface ReopenSeoAlertParameters extends AuthenticatedRequest {
  id: string;
  seenAt: Date;
}

export const reopenSeoAlertAction = withSession<
  ReopenSeoAlertParameters,
  ActionResultDto<void, ActionError>
>(async ({ session, id, seenAt }) => {
  try {
    assertAdminSession(session);
    await reopenSeoAlert(id, seenAt);
    revalidatePath(SEO_ALERTS_PATH);
    return toActionResult(ok(undefined));
  } catch (error) {
    return toActionResult(err(mapError(error)));
  }
});

export const readAdminSeoAuditTimelineAction = withSession<
  AuthenticatedRequest & { id: string },
  ActionResultDto<
    Awaited<ReturnType<typeof readAdminSeoAuditTimeline>>,
    ActionError
  >
>(async ({ session, id }) => {
  try {
    assertAdminSession(session);
    return toActionResult(ok(await readAdminSeoAuditTimeline(id)));
  } catch (error) {
    return toActionResult(err(mapError(error)));
  }
});

export const readAdminSeoAuditStepAction = withSession<
  AuthenticatedRequest & { id: string; index: number; offset?: number },
  ActionResultDto<
    Awaited<ReturnType<typeof readAdminSeoAuditStep>>,
    ActionError
  >
>(async ({ session, id, index, offset = 0 }) => {
  try {
    assertAdminSession(session);
    return toActionResult(
      ok(
        await readAdminSeoAuditStep(
          z.uuid().parse(id),
          z.int().min(0).max(1499).parse(index),
          z.int().min(0).max(99_999_999).parse(offset),
        ),
      ),
    );
  } catch (error) {
    return toActionResult(err(mapError(error)));
  }
});
