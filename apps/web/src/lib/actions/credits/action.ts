"use server";

import { isPositiveIntegerCredits } from "@sokosumi/utils";
import { err, ok } from "neverthrow";
import { invalidatePrivateSidebarChrome } from "@/app/components/private-sidebar-cache";
import {
  type ActionResultDto,
  toActionResult,
} from "@/lib/actions/action-result";
import type { ActionError } from "@/lib/actions/errors/action-error";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import { CreditsErrorCode } from "@/lib/actions/errors/error-codes/credits";
import { CoreApiRequestError, coreClient } from "@/lib/clients/core.client";
import { userService } from "@/lib/services/user.service";
import {
  type AuthenticatedRequest,
  withSession,
} from "@/middleware/auth-middleware";

/** Core lets only owners and admins buy or claim credits for an organization. */
function isForbiddenByCore(error: unknown): boolean {
  return error instanceof CoreApiRequestError && error.status === 403;
}

interface PurchaseCreditsParameters extends AuthenticatedRequest {
  organizationId: string | null;
  credits: number;
  returnPath?: string;
}

export const purchaseCredits = withSession<
  PurchaseCreditsParameters,
  ActionResultDto<{ url: string }, ActionError>
>(async ({ organizationId, credits, returnPath, session }) => {
  if (!isPositiveIntegerCredits(credits)) {
    return toActionResult(
      err({
        message: "Invalid credits",
        code: CreditsErrorCode.INVALID_CREDITS,
      }),
    );
  }

  if (organizationId) {
    const member = await userService.getMyMemberInOrganization(organizationId);
    if (!member) {
      return toActionResult(
        err({
          message: "Unauthorized",
          code: CommonErrorCode.UNAUTHORIZED,
        }),
      );
    }
  }

  try {
    const { data } = await coreClient.createCreditCheckoutSession({
      organizationId,
      credits,
      returnPath,
    });

    // Clear private sidebar so soft nav after checkout return refetches credits.
    invalidatePrivateSidebarChrome({
      userId: session.user.id,
      organizationId:
        organizationId ?? session.session.activeOrganizationId ?? null,
    });

    return toActionResult(ok({ url: data.url }));
  } catch (error) {
    console.error("Failed to purchase credits", error);
    return toActionResult(
      err({
        code: isForbiddenByCore(error)
          ? CommonErrorCode.UNAUTHORIZED
          : CommonErrorCode.INTERNAL_SERVER_ERROR,
      }),
    );
  }
});

interface ClaimFreeCreditsWithCouponParameters extends AuthenticatedRequest {
  organizationId: string | null;
  couponId: string;
  returnPath?: string;
}

export const claimFreeCreditsWithCoupon = withSession<
  ClaimFreeCreditsWithCouponParameters,
  ActionResultDto<{ url: string }, ActionError>
>(async ({ organizationId, couponId, returnPath, session }) => {
  if (organizationId) {
    const member = await userService.getMyMemberInOrganization(organizationId);
    if (!member) {
      return toActionResult(
        err({
          message: "Unauthorized",
          code: CommonErrorCode.UNAUTHORIZED,
        }),
      );
    }
  }

  try {
    const { data: coupon } = await coreClient.getCouponDetails(couponId);
    const promo = await coreClient.claimCoupon(couponId, { organizationId });
    if (!promo.data.active) {
      return toActionResult(
        err({
          message: "Invalid coupon",
          code: CreditsErrorCode.INVALID_COUPON,
        }),
      );
    }

    const { data } = await coreClient.createCreditCheckoutSession({
      organizationId,
      credits: coupon.credits,
      promotionCodeId: promo.data.promotionCodeId,
      returnPath: returnPath ?? "/billing?tab=coupon",
    });

    invalidatePrivateSidebarChrome({
      userId: session.user.id,
      organizationId:
        organizationId ?? session.session.activeOrganizationId ?? null,
    });

    return toActionResult(ok({ url: data.url }));
  } catch (error) {
    console.error("Failed to get free credits with coupon", error);
    if (
      error instanceof CoreApiRequestError &&
      (error.status === 400 || error.status === 404)
    ) {
      return toActionResult(
        err({
          message: "Invalid coupon",
          code: CreditsErrorCode.INVALID_COUPON,
        }),
      );
    }
    return toActionResult(
      err({
        code: isForbiddenByCore(error)
          ? CommonErrorCode.UNAUTHORIZED
          : CommonErrorCode.INTERNAL_SERVER_ERROR,
      }),
    );
  }
});
