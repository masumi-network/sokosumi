import { z } from "@hono/zod-openapi";
import { getEnv } from "@/config/env";
import prisma from "@/lib/db/prisma";
import { createAdCheckout } from "./cmo-ad-payment.service";
import { adRenewal, scheduleAdRenewal } from "./cmo-ad-renewal.service";
import { requireAdsOwner, withAdLock } from "./cmo-ads.service";
import { monthlyAdBudgetSchema } from "./cmo-catalog.service";
import { CmoConflictError, type CusoTarget } from "./cmo-cuso.service";
import { refreshEnrollment } from "./cmo-managed-account.service";
import { setManagedMonthlyCap } from "./cmo-managed-campaign.service";
import {
  enrollmentActionSchema,
  enrollmentStateSchema,
} from "./cmo-managed-enrollment.service";
import {
  readAdFunds,
  readBudget,
  stopManagedSpend,
} from "./cmo-managed-spend.service";

export const managedGoogleAction = z
  .discriminatedUnion("action", [
    ...enrollmentActionSchema.options,
    z.strictObject({
      action: z.literal("renewal"),
      amountCents: monthlyAdBudgetSchema,
    }),
    z.strictObject({ action: z.literal("tracking"), enabled: z.boolean() }),
    z.strictObject({
      action: z.literal("limit"),
      monthlyCapCents: z.int().min(100).max(100_000_000),
    }),
    z.strictObject({
      action: z.literal("checkout"),
      requestId: z.uuid(),
      amountCents: z.int().min(100).max(99_999_999),
      returnUrl: z.url(),
    }),
  ])
  .openapi("CmoManagedGoogleAction");
export const managedGoogleState = enrollmentStateSchema
  .extend({
    renewal: z
      .object({
        currentCents: z.int(),
        nextCents: z.int(),
        planCents: z.int(),
        renewsAt: z.string(),
        maxAdBudgetCents: z.int(),
        roundsUpToDollar: z.boolean(),
      })
      .optional(),
    extrasEnabled: z.boolean().optional(),
    tracking: z.boolean(),
    monthlyCapCents: z.int().nullable(),
    checkoutUrl: z.url().optional(),
    funding: z
      .object({
        balanceCents: z.int(),
        reservedCents: z.int(),
        availableCents: z.int(),
        spendCents: z.int(),
        holdReason: z.string().nullable(),
        updatedAt: z.string(),
      })
      .optional(),
  })
  .openapi("CmoManagedGoogleState");

type Action = z.infer<typeof managedGoogleAction>;
type State = z.infer<typeof managedGoogleState>;

export async function manageGoogle(
  target: CusoTarget,
  input: Action,
): Promise<State> {
  const cuso = await requireAdsOwner(target);
  const where = { projectId: cuso.projectId };
  return withAdLock(cuso.projectId, async () => {
    let account = await prisma.cmoManagedAds.findUnique({ where });
    const renewal =
      input.action === "refresh"
        ? (await adRenewal(cuso.projectId))?.view
        : undefined;
    if (!account && input.action === "refresh")
      return {
        status: "new",
        monthlyCapCents: null,
        tracking: false,
        ...(renewal && { renewal }),
      };
    account ??= await prisma.cmoManagedAds.create({ data: where });
    if (input.action === "renewal") {
      const updated = await scheduleAdRenewal(
        cuso.projectId,
        input.amountCents,
      );
      return {
        status: enrollmentStateSchema.shape.status.parse(account.status),
        monthlyCapCents: account.monthlyCapCents,
        tracking: account.tracking,
        renewal: updated,
      };
    }
    if (input.action === "tracking")
      account = await prisma.cmoManagedAds.update({
        where,
        data: { tracking: input.enabled },
      });
    if (input.action === "limit") {
      if (
        account.platformAdAccountId &&
        account.monthlyCapCents &&
        input.monthlyCapCents < account.monthlyCapCents
      ) {
        // A lower limit may already be exhausted. Stopping campaigns first also
        // prevents a subsequent provider cap change from resuming them.
        await stopManagedSpend(account.projectId);
        const { remote } = await readBudget(account);
        if (
          remote.monthlyCapCents !== null &&
          input.monthlyCapCents < remote.monthlyCapCents
        )
          await setManagedMonthlyCap(
            account.platformAdAccountId,
            input.monthlyCapCents,
          );
      } else if (account.platformAdAccountId && account.status === "paused") {
        // Explicitly reapply a funded cap after a budget pause. A higher
        // provider cap reopens the account, so first clear its resume list.
        const { remote, funding, monthSpendCents } = await readAdFunds(account);
        const cap = Math.min(
          input.monthlyCapCents,
          monthSpendCents + funding.balanceCents,
        );
        if (
          remote.status === "paused_budget" &&
          !remote.transition &&
          !funding.holdReason &&
          remote.monthlyCapCents !== null &&
          cap > remote.monthlyCapCents
        ) {
          await stopManagedSpend(account.projectId);
          await setManagedMonthlyCap(account.platformAdAccountId, cap);
        }
      }
      account = await prisma.cmoManagedAds.update({
        where,
        data: { monthlyCapCents: input.monthlyCapCents },
      });
    }
    try {
      const result = await refreshEnrollment(
        cuso,
        account,
        input.action === "limit" ||
          input.action === "tracking" ||
          input.action === "checkout"
          ? { action: "refresh" }
          : input,
      );
      const state: State = {
        ...result,
        ...(renewal && { renewal }),
        extrasEnabled: Boolean(getEnv().CMO_AD_POLAR_PRODUCT_ID),
        tracking: account.tracking,
        monthlyCapCents: account.monthlyCapCents,
      };
      if (state.status === "ready" || state.budgetPaused) {
        const current = await prisma.cmoManagedAds.findUniqueOrThrow({ where });
        const { funding } = await readAdFunds(current);
        state.funding = funding;
        if (input.action === "checkout") {
          if (funding.holdReason)
            throw new CmoConflictError(funding.holdReason);
          state.checkoutUrl = await createAdCheckout({ ...input, ...target });
        }
      } else if (input.action === "checkout")
        throw new CmoConflictError("Finish setting up Google Ads first.");
      return state;
    } catch (error) {
      // A Zernio outage must not prevent stopping a recurring Polar purchase.
      if (input.action !== "refresh" || !renewal) throw error;
      return {
        status: "failed",
        message:
          "Google Ads is unavailable. You can still change your next payment.",
        tracking: account.tracking,
        monthlyCapCents: account.monthlyCapCents,
        renewal,
      };
    }
  });
}
