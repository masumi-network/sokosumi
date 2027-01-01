import assert from "node:assert/strict";
import * as fc from "fast-check";
import { describe, it } from "vitest";

import { EnterpriseContractStatus } from "../generated/prisma/client.js";
import { buildOrganizationCreditBucketScopeContext } from "../helpers/credit-bucket-scope.js";
import {
  buildOrganizationBillingPlanFromRecords,
  type OrganizationBillingPlan,
} from "../helpers/organization-billing-plan.js";

// Fixed, so a run on an unrelated change cannot fail on a new input. Await
// every `fc.assert`: it reports a failure through its promise.
fc.configureGlobal({ seed: 20261231 });

const NOW = new Date("2026-06-15T00:00:00Z");
const at = fc.date({
  min: new Date("2024-01-01T00:00:00Z"),
  max: new Date("2028-12-31T00:00:00Z"),
  noInvalidDate: true,
});
const nullable = <T>(value: fc.Arbitrary<T>) => fc.option(value, { nil: null });

const contract = fc.record({
  id: fc.constant("contract-1"),
  activatedAt: nullable(at),
  periodCount: fc.integer({ min: 1, max: 36 }),
  status: fc.constantFrom(...Object.values(EnterpriseContractStatus)),
  seats: fc.integer({ min: 1, max: 100 }),
});
const subscription = fc.record({
  id: fc.constant("subscription-1"),
  status: fc.constantFrom("active", "trialing", "past_due", "canceled"),
  plan: fc.constantFrom("free", "starter", "standard", "pro", "unknown"),
  seats: nullable(fc.integer({ min: 0, max: 100 })),
  cancelAtPeriodEnd: fc.boolean(),
  cancelAt: nullable(at),
  periodEnd: nullable(at),
});
/** What the organization pays for, from the rows it may have. */
const billingPlan = fc
  .tuple(nullable(contract), nullable(subscription))
  .map(([activeContract, activeSubscription]) =>
    buildOrganizationBillingPlanFromRecords(
      activeContract,
      activeSubscription,
      NOW,
    ),
  );

/** Whether the member may use the organization's paid product. */
function hasSeat(
  plan: OrganizationBillingPlan,
  member: { seatAssignedAt: Date | null } | null,
): boolean {
  return (
    buildOrganizationCreditBucketScopeContext({
      userId: "user-1",
      organizationId: "org-1",
      billingPlan: plan,
      member,
    }).poolAccess !== "none"
  );
}

describe("a Seat", () => {
  it("is never held by someone who is not a member, on any plan", async () => {
    await fc.assert(
      fc.property(billingPlan, (plan) => {
        assert.equal(hasSeat(plan, null), false);
      }),
    );
  });

  it("is every member's on the free plan and must be assigned on a paid one", async () => {
    await fc.assert(
      fc.property(billingPlan, nullable(at), (plan, seatAssignedAt) => {
        assert.equal(
          hasSeat(plan, { seatAssignedAt }),
          plan.plan === "free" || seatAssignedAt !== null,
        );
      }),
    );
  });
});
