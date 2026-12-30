"use server";

import { err, ok } from "neverthrow";
import { revalidatePath } from "next/cache";

import {
  type ActionResultDto,
  toActionResult,
} from "@/lib/actions/action-result";
import type { ActionError } from "@/lib/actions/errors/action-error";
import { toAdminActionError } from "@/lib/actions/errors/admin-action-error";
import { assertAdminSession } from "@/lib/auth/admin-access";
import {
  type AdminTaskX402RefundReason,
  type AdminTaskX402ResolveReason,
  adminTaskX402PaymentService,
} from "@/lib/services/admin-task-x402-payment.service";
import {
  type AuthenticatedRequest,
  withSession,
} from "@/middleware/auth-middleware";

interface RefundTaskX402PaymentParameters extends AuthenticatedRequest {
  paymentId: string;
  reason: AdminTaskX402RefundReason;
}

export const refundTaskX402PaymentAction = withSession<
  RefundTaskX402PaymentParameters,
  ActionResultDto<void, ActionError>
>(async ({ session, paymentId, reason }) => {
  try {
    assertAdminSession(session);
    await adminTaskX402PaymentService.refundPayment(paymentId, reason);
    revalidatePath("/admin/x402-payments");
    return toActionResult(ok(undefined));
  } catch (error) {
    return toActionResult(err(toAdminActionError(error)));
  }
});

interface ResolveTaskX402PaymentParameters extends AuthenticatedRequest {
  paymentId: string;
  reason: AdminTaskX402ResolveReason;
}

export const resolveTaskX402PaymentAction = withSession<
  ResolveTaskX402PaymentParameters,
  ActionResultDto<void, ActionError>
>(async ({ session, paymentId, reason }) => {
  try {
    assertAdminSession(session);
    await adminTaskX402PaymentService.resolvePayment(paymentId, reason);
    revalidatePath("/admin/x402-payments");
    return toActionResult(ok(undefined));
  } catch (error) {
    return toActionResult(err(toAdminActionError(error)));
  }
});
