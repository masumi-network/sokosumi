import * as Sentry from "@sentry/node";
import { MemberRole } from "@sokosumi/database";

import {
  createPolarCheckout,
  ensurePolarOrganizationCustomer,
  type PolarBillingAddress,
  updatePolarCustomerBilling,
} from "@/clients/polar.client";
import { isFirstPartyAppUrl } from "@/config/cors-allow-origin";
import { getEnv } from "@/config/env";
import { hasCmoVipFreeMonthEligibility } from "@/helpers/cmo-waitlist";
import { serviceUnavailable } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { type CmoPlan, getCmoCatalog } from "@/services/cmo-catalog.service";
import {
  CmoConflictError,
  type Cuso,
  type CusoTarget,
  cmoPayer,
  requireCuso,
} from "@/services/cmo-cuso.service";
import type { CmoCheckoutMetadata } from "@/services/polar-subscription.service";
import { stripeCustomerBillingService } from "@/services/stripe-customer-billing.service";

/**
 * Starts Polar's hosted checkout for a Cuso (ADR 0068), a plan or a top-up:
 * any member of his organization may pay, always as the organization's Polar
 * customer (`polarCustomerFor`); the metadata is what the paid order's grant reads
 * (`cmoCheckoutMetadataSchema`). `productsFor` refuses what the Cuso may not
 * buy and lists the products, the preselected one first.
 */
/** CMO.xyz's GA4 ids for a checkout made with analytics consent. */
export interface CheckoutAnalytics {
  clientId: string;
  sessionId?: string | undefined;
}

export async function startCmoCheckout(
  input: CusoTarget & {
    returnUrl: string;
    backUrl: string;
    analytics?: CheckoutAnalytics | undefined;
    adBudgetCents?: number | undefined;
    discountId?: string | undefined;
    trialInterval?: "day" | "week" | "month" | "year" | undefined;
    trialIntervalCount?: number | undefined;
  },
  kind: "plan" | "top-up",
  productsFor: (
    cuso: Cuso,
  ) => Promise<string[] | { productId: string; units: number }>,
): Promise<{ url: string }> {
  if (
    !isFirstPartyAppUrl(input.returnUrl) ||
    !isFirstPartyAppUrl(input.backUrl)
  ) {
    throw new CmoConflictError("The return address must be CMO's own page");
  }
  const cuso = await requireCuso(input);
  const { organizationId } = await cmoPayer(cuso);
  const products = await productsFor(cuso);
  const productIds = Array.isArray(products) ? products : [products.productId];
  const { customerId, customerEmail } = await polarCustomerFor(
    organizationId,
    input.userId,
  );
  const metadata: CmoCheckoutMetadata & {
    kind: typeof kind;
    marketingRefill?: string;
    ga_client_id?: string;
    ga_session_id?: string;
  } = {
    kind,
    ...(!Array.isArray(products) && { marketingRefill: "true" }),
    projectId: cuso.projectId,
    organizationId,
    userId: input.userId,
    // Read back by `reportPolarEventToGa4` when the order is paid.
    ...(input.analytics
      ? {
          ga_client_id: input.analytics.clientId,
          ...(input.analytics.sessionId
            ? { ga_session_id: input.analytics.sessionId }
            : {}),
        }
      : {}),
  };
  const url = await createPolarCheckout({
    productIds,
    customerId,
    customerEmail,
    metadata,
    returnUrl: input.returnUrl,
    backUrl: input.backUrl,
    // A top-up grants its pack in full whatever was paid: codes for plans only
    // (FREEMONTH: first month free on the monthly plans).
    allowDiscountCodes: kind === "plan" && !input.adBudgetCents,
    ...(!Array.isArray(products) && { units: products.units }),
    ...(input.discountId ? { discountId: input.discountId } : {}),
    ...(input.trialInterval && input.trialIntervalCount
      ? {
          trialInterval: input.trialInterval,
          trialIntervalCount: input.trialIntervalCount,
        }
      : {}),
  });
  return { url };
}

/**
 * The organization's Polar customer and the payer's email for the checkout.
 * Passing the customer's id keeps the order on the organization whatever
 * email the payer types: with only an external id, Polar takes the customer
 * that already has that email (it may be another organization's). Without
 * it there is no checkout; its billing details are copied on a best effort.
 * Any member may pay, but only an organization owner owns a new customer
 * (`polarCustomerOwnerEmail`).
 */
export async function polarCustomerFor(
  organizationId: string,
  userId: string,
): Promise<{ customerId: string; customerEmail: string }> {
  const [organization, payer] = await Promise.all([
    prisma.organization.findUnique({
      where: { id: organizationId },
      select: { name: true },
    }),
    prisma.user.findUnique({ where: { id: userId }, select: { email: true } }),
  ]);
  if (!organization || !payer)
    throw new Error("The checkout's organization or payer is missing");
  const customerId = await ensurePolarOrganizationCustomer({
    organizationId,
    name: organization.name,
    resolveOwnerEmail: () => polarCustomerOwnerEmail(organizationId, userId),
  }).catch((error: unknown) => {
    Sentry.captureException(error, {
      tags: { context: "cmo_polar_customer" },
    });
    throw serviceUnavailable("Polar is not reachable, try again");
  });
  await copyBillingToPolar(customerId, organizationId, organization.name).catch(
    (error: unknown) =>
      Sentry.captureException(error, {
        tags: { context: "cmo_polar_customer_billing" },
      }),
  );
  return { customerId, customerEmail: payer.email };
}

/** The payer when they own the organization, else its longest-standing owner. */
async function polarCustomerOwnerEmail(
  organizationId: string,
  userId: string,
): Promise<string> {
  const owners = await prisma.member.findMany({
    where: { organizationId, role: MemberRole.OWNER },
    orderBy: { createdAt: "asc" },
    select: { userId: true, user: { select: { email: true } } },
  });
  const owner = owners.find((o) => o.userId === userId) ?? owners[0];
  if (!owner) throw new Error("The organization has no owner");
  return owner.user.email;
}

/**
 * Stripe holds the organization's billing details and wins: its address and
 * first tax ID overwrite Polar's, and Polar keeps its own when Stripe has none.
 */
async function copyBillingToPolar(
  customerId: string,
  organizationId: string,
  name: string,
): Promise<void> {
  const { address, taxIds } =
    await stripeCustomerBillingService.getOrganizationBillingDetailsById(
      organizationId,
    );
  // Stripe keeps a partial address with blanks; Polar needs the country and
  // refuses the whole request (the name with it) without one.
  const blankAsNull = (value: string | null) => value || null;
  await updatePolarCustomerBilling(customerId, {
    name,
    billingAddress: address?.country
      ? {
          line1: blankAsNull(address.line1),
          line2: blankAsNull(address.line2),
          city: blankAsNull(address.city),
          // Polar reads a US or Canadian state as "CA" and stores "US-CA".
          state: blankAsNull(address.state),
          postal_code: blankAsNull(address.postalCode),
          // Stripe's ISO country code; Polar refuses one it does not know.
          country: address.country as PolarBillingAddress["country"],
        }
      : null,
    taxId: taxIds[0]?.value ?? null,
  });
}

/**
 * Starts the checkout of a Cuso's CMO plan: the interval's plans, the
 * cheapest first unless the person picked a tier (Polar opens on the first).
 *
 * shortcut: two checkouts opened before either is paid can both be paid;
 * the second subscription is then revoked at Polar, reported and gets no
 * row (`polar_subscription_project_live_key`). Refund it by hand in Polar.
 */
export async function startCmoPlanCheckout(
  input: CusoTarget & {
    interval: CmoPlan["interval"];
    adBudgetCents?: number | undefined;
    tier?: string | undefined;
    returnUrl: string;
    /** Polar's back link: without the success marker of `returnUrl`. */
    backUrl: string;
    analytics?: CheckoutAnalytics | undefined;
  },
): Promise<{ url: string }> {
  const vipEligible = await hasCmoVipFreeMonthEligibility(input.userId);
  const vipDiscountId =
    vipEligible && input.interval === "month" && !input.adBudgetCents
      ? getEnv().CMO_VIP_FREE_MONTH_DISCOUNT_ID
      : undefined;
  // Yearly plans already include 2 months free; VIP/referral adds +1 free trial
  // month upfront ($0 today, then yearly billing) = 2 months + 1 free.
  const vipYearlyTrial =
    vipEligible && input.interval === "year"
      ? { trialInterval: "month" as const, trialIntervalCount: 1 }
      : {};

  return await startCmoCheckout(
    { ...input, discountId: vipDiscountId, ...vipYearlyTrial },
    "plan",
    async (cuso) => {
      const subscription = await prisma.polarSubscription.findFirst({
        where: { projectId: cuso.projectId, endedAt: null },
        select: { id: true },
      });
      if (subscription) {
        throw new CmoConflictError("This Cuso already has a CMO subscription");
      }
      if (input.adBudgetCents) {
        const { requireAdsOwner } = await import("./cmo-ads.service");
        await requireAdsOwner(input);
        const plan = (await getCmoCatalog()).adPlans?.find(
          (p) => input.interval === "month" && p.tier === input.tier,
        );
        if (!plan)
          throw new CmoConflictError("Choose an available monthly ad budget.");
        // Authorize exactly the combined product the owner reviewed in CMO.
        await prisma.cmoManagedAds.upsert({
          where: { projectId: cuso.projectId },
          create: { projectId: cuso.projectId },
          update: {},
        });
        return {
          productId: plan.productId,
          units: 1 + input.adBudgetCents / plan.refillUnitCents,
        };
      }
      const plans = (await getCmoCatalog()).plans.filter(
        (plan) => plan.interval === input.interval,
      );
      if (plans.length === 0) {
        throw serviceUnavailable("CMO plans are not set up");
      }
      return [
        ...plans.filter((plan) => plan.tier === input.tier),
        ...plans.filter((plan) => plan.tier !== input.tier),
      ].map((plan) => plan.productId);
    },
  );
}
