import * as Sentry from "@sentry/node";
import { z } from "zod";

import { listPolarProducts, type PolarProduct } from "@/clients/polar.client";

/** What CMO sells through Polar (ADR 0068), read from the Polar products. */

export interface CmoPlan {
  /** The monthly grant, on yearly plans too. */
  credits: number;
  currency: string;
  interval: "month" | "year";
  name: string;
  /** Price per interval in the currency's minor unit. */
  priceAmount: number;
  productId: string;
  tier: string;
}

export interface CmoTopUpPack {
  credits: number;
  currency: string;
  name: string;
  /** Price in the currency's minor unit. */
  priceAmount: number;
  productId: string;
}

// For older cent-priced subscriptions, the following rule still applies.
// One unit covers the plan. Each additional unit prepays one cent of USD advertising so a refill can match spend exactly.
export const maxAdBudgetCents = 250000;
// This minimum applies to the selected target only. A refill may be smaller.
export const monthlyAdBudgetSchema = z.union([
  z.literal(0),
  z.int().min(500).max(maxAdBudgetCents).multipleOf(100),
]);

export function adBudgetForUnits(
  units: number | null | undefined,
  unitCents: number,
) {
  if (
    units == null ||
    !Number.isInteger(units) ||
    units < 1 ||
    (unitCents !== 1 && unitCents !== 100) ||
    units > 1 + maxAdBudgetCents / unitCents
  )
    return null;
  return (units - 1) * unitCents;
}

export interface CmoCatalog {
  /** Combined monthly products stay out of the ordinary plan picker. */
  adPlans?: (CmoPlan & { refillUnitCents: number })[];
  /** Monthly plans before yearly, each by credits. */
  plans: CmoPlan[];
  /** By credits. */
  topUps: CmoTopUpPack[];
}

// Polar metadata values are strings, numbers or booleans; the dashboard
// stores what is typed there as a string.
const creditsSchema = z
  .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
  .pipe(z.number().int().positive());

/** The metadata that makes a Polar product a CMO plan or a top-up pack. */
export const cmoProductMetadataSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("plan"),
    tier: z.string().trim().min(1),
    credits: creditsSchema,
    adBudgetCents: z.never().optional(),
  }),
  // Older Core deployments ignore this kind instead of selling a combined price as an ordinary plan.
  z.object({
    kind: z.literal("ad-plan"),
    tier: z.string().trim().min(1),
    credits: creditsSchema,
    basePriceCents: creditsSchema,
    refillUnitCents: creditsSchema.optional(),
  }),
  z.object({ kind: z.literal("top-up"), credits: creditsSchema }),
]);

let catalogCache: Promise<CmoCatalog> | null = null;

function fixedPrice(product: PolarProduct) {
  for (const price of product.prices) {
    if ("amount_type" in price && price.amount_type === "fixed") {
      if (!price.is_archived) return price;
    }
  }
  return null;
}

/** Verify the actual rate on both the product and the subscription before setting units. */
export function isRefillPrice(
  price: PolarProduct["prices"][number] | undefined,
  basePriceCents: number,
  unitCents: number,
) {
  return !(
    (unitCents !== 1 && unitCents !== 100) ||
    !price ||
    !("amount_type" in price) ||
    price.amount_type !== "unit_based" ||
    price.price_currency !== "usd" ||
    price.tax_behavior !== "exclusive" ||
    (price.minimum_units ?? 1) !== 1 ||
    price.tiers.type !== "graduated" ||
    price.tiers.tiers.length !== 2 ||
    price.tiers.tiers[0]?.bound !== 1 ||
    Number(price.tiers.tiers[0]?.unit_amount) !== basePriceCents ||
    price.tiers.tiers[1]?.bound !== 1 + maxAdBudgetCents / unitCents ||
    Number(price.tiers.tiers[1]?.unit_amount) !== unitCents
  );
}

/** Adds the product to the catalog, or returns why it does not belong. */
function addProduct(catalog: CmoCatalog, product: PolarProduct): string | null {
  if (product.metadata.kind === "ad-credits") return null;
  const metadata = cmoProductMetadataSchema.safeParse(product.metadata);
  if (!metadata.success) return z.prettifyError(metadata.error);
  if (metadata.data.kind === "ad-plan") {
    const active = product.prices.filter((p) => !p.is_archived);
    const price = active[0];
    const {
      tier,
      credits,
      basePriceCents,
      refillUnitCents = 100,
    } = metadata.data;
    if (
      product.recurring_interval !== "month" ||
      product.recurring_interval_count !== 1 ||
      active.length !== 1 ||
      !isRefillPrice(price, basePriceCents, refillUnitCents)
    )
      return "ad plans require the monthly base price and a matching USD unit price up to $2,500";
    (catalog.adPlans ??= []).push({
      tier,
      credits,
      interval: "month",
      currency: "usd",
      priceAmount: basePriceCents,
      refillUnitCents,
      name: product.name,
      productId: product.id,
    });
    return null;
  }
  const price = fixedPrice(product);
  if (!price) return "no fixed price";
  const entry = {
    credits: metadata.data.credits,
    currency: price.price_currency,
    name: product.name,
    priceAmount: price.price_amount,
    productId: product.id,
  };

  if (metadata.data.kind === "top-up") {
    if (product.is_recurring) return "a top-up pack must not recur";
    catalog.topUps.push(entry);
    return null;
  }
  const interval = product.recurring_interval;
  if (
    (interval !== "month" && interval !== "year") ||
    product.recurring_interval_count !== 1
  ) {
    return "a plan must recur every month or every year";
  }
  catalog.plans.push({ ...entry, interval, tier: metadata.data.tier });
  return null;
}

async function loadCatalog(): Promise<CmoCatalog> {
  const catalog: CmoCatalog = { plans: [], topUps: [] };
  for (const product of await listPolarProducts()) {
    const issue = addProduct(catalog, product);
    if (issue) {
      Sentry.captureMessage("Polar product ignored by the CMO catalog", {
        level: "warning",
        tags: { error_type: "invalid_polar_product" },
        extra: { productId: product.id, productName: product.name, issue },
      });
    }
  }
  // A budget is available only at exactly the normal tier price plus its ad credits.
  if (catalog.adPlans) {
    const bundles = catalog.adPlans;
    catalog.adPlans = bundles.filter((bundle) => {
      const valid =
        catalog.plans.filter(
          (p) =>
            p.tier === bundle.tier &&
            p.interval === "month" &&
            p.currency === "usd" &&
            p.credits === bundle.credits &&
            p.priceAmount === bundle.priceAmount,
        ).length === 1 &&
        bundles.filter(
          (p) =>
            p.tier === bundle.tier &&
            p.priceAmount === bundle.priceAmount &&
            p.refillUnitCents === bundle.refillUnitCents &&
            p.credits === bundle.credits,
        ).length === 1;
      if (!valid)
        Sentry.captureMessage("Invalid Polar ad plan", {
          level: "error",
          extra: { productId: bundle.productId },
        });
      return valid;
    });
  }
  // New checkouts and conversions pick dollars first. Existing subscribers match by ID.
  catalog.adPlans?.sort((a, b) => b.refillUnitCents - a.refillUnitCents);
  catalog.plans.sort(
    (a, b) =>
      a.interval.localeCompare(b.interval) ||
      a.credits - b.credits ||
      a.productId.localeCompare(b.productId),
  );
  catalog.topUps.sort((a, b) => a.credits - b.credits);
  return catalog;
}

/**
 * The CMO plans and Project top-up packs, cached for the process lifetime as
 * the Stripe subscription catalog is (a failed load is not cached and is
 * retried on the next call).
 */
export async function getCmoCatalog(): Promise<CmoCatalog> {
  if (!catalogCache) {
    catalogCache = loadCatalog().catch((error) => {
      catalogCache = null;
      throw error;
    });
  }
  return await catalogCache;
}
