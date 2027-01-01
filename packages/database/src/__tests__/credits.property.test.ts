import assert from "node:assert/strict";
import * as fc from "fast-check";
import { describe, it } from "vitest";

import type { Prisma } from "../generated/prisma/client.js";
import {
  buildFreeCreditReferenceId,
  buildOrganizationInvoiceCreditReferenceId,
  buildSignupBonusCreditReferenceId,
  buildUserInvoiceCreditReferenceId,
} from "../helpers/credit.js";
import {
  buildEnterpriseContractPeriodSchedule,
  deriveEnterpriseContractEndDate,
} from "../helpers/enterprise-contract.js";
import {
  ensureAssignedSeatsWithinCapacity,
  getUnusedSeatCount,
  resolvePurchasedSeats,
} from "../helpers/organization-seats.js";
import {
  creditBucketRepository,
  InsufficientBalanceError,
} from "../repositories/credit-bucket.repository.js";

// Fixed, so a run on an unrelated change cannot fail on a new input. Await
// every `fc.assert`: it reports a failure through its promise.
fc.configureGlobal({ seed: 20261230 });

const available = fc.oneof(
  fc.bigInt({ min: 0n, max: 5n }),
  fc.bigInt({ min: 0n, max: 10n ** 15n }),
);
/** What the bucket query answers, in spend order. */
const buckets = fc.array(available, { maxLength: 8 }).map((amounts) =>
  amounts.map((amount, index) => ({
    id: `bucket-${index}`,
    available: amount,
  })),
);
type Bucket = { id: string; available: bigint };

function sum(amounts: readonly bigint[]): bigint {
  return amounts.reduce((total, amount) => total + amount, 0n);
}

function split(rows: Bucket[], cents: bigint) {
  const tx = {
    $queryRaw: async () => rows,
  } as unknown as Prisma.TransactionClient;
  return creditBucketRepository.prepareConsumption(
    "mainnet",
    "user-1",
    null,
    cents,
    tx,
  );
}

function drain(
  rows: Bucket[],
  taken: { bucketId: string; amount: bigint }[],
): Bucket[] {
  return rows.map((row) => ({
    id: row.id,
    available:
      row.available -
      sum(taken.filter((t) => t.bucketId === row.id).map((t) => t.amount)),
  }));
}

describe("a charge split over buckets", () => {
  /** Buckets and a price they cover. */
  const covered = buckets
    .filter((rows) => rows.some((row) => row.available > 0n))
    .chain((rows) =>
      fc.record({
        rows: fc.constant(rows),
        cents: fc.bigInt({
          min: 1n,
          max: sum(rows.map((row) => row.available)),
        }),
      }),
    );

  it("takes exactly the price, each bucket once and within what it holds", async () => {
    await fc.assert(
      fc.asyncProperty(covered, async ({ rows, cents }) => {
        const parts = await split(rows, cents);

        assert.equal(sum(parts.map((part) => part.amount)), cents);
        assert.ok(parts.every((part) => part.amount > 0n));
        assert.equal(
          new Set(parts.map((part) => part.bucketId)).size,
          parts.length,
        );
        assert.ok(drain(rows, parts).every((row) => row.available >= 0n));
      }),
    );
  });

  it("empties a bucket before it takes from the next", async () => {
    await fc.assert(
      fc.asyncProperty(covered, async ({ rows, cents }) => {
        const parts = await split(rows, cents);
        const last = rows.findIndex((row) => row.id === parts.at(-1)?.bucketId);

        assert.ok(
          drain(rows, parts)
            .slice(0, last)
            .every((row) => row.available === 0n),
        );
      }),
    );
  });

  it("leaves the same credits when one price is paid in two charges", async () => {
    await fc.assert(
      fc.asyncProperty(
        covered.filter(({ cents }) => cents > 1n),
        fc.bigInt({ min: 0n, max: 10n ** 16n }),
        async ({ rows, cents }, pick) => {
          const first = 1n + (pick % (cents - 1n));
          const afterFirst = drain(rows, await split(rows, first));
          const afterBoth = drain(
            afterFirst,
            await split(afterFirst, cents - first),
          );

          assert.deepEqual(afterBoth, drain(rows, await split(rows, cents)));
        },
      ),
    );
  });

  it("refuses a price above the balance and names what is there", async () => {
    await fc.assert(
      fc.asyncProperty(
        buckets,
        fc.bigInt({ min: 1n, max: 10n ** 15n }),
        async (rows, excess) => {
          const balance = sum(rows.map((row) => row.available));

          await assert.rejects(split(rows, balance + excess), (error) => {
            assert.ok(error instanceof InsufficientBalanceError);
            assert.equal(error.available, balance);
            return true;
          });
        },
      ),
    );
  });
});

describe("a grant's reference", () => {
  // Few ids, so two grants often differ in one part only.
  const id = fc.constantFrom("a", "b", "a_b");
  const grantType = fc.constantFrom("subscription" as const, "topup" as const);
  const grant = fc.oneof(
    fc.tuple(fc.constant("user-invoice" as const), id, id, grantType),
    fc.tuple(fc.constant("org-invoice" as const), id, id, grantType),
    fc.tuple(
      fc.constant("free" as const),
      id,
      id,
      fc.constantFrom("user" as const, "organization" as const),
    ),
    fc.tuple(fc.constant("signup" as const), id),
  );
  type Grant = typeof grant extends fc.Arbitrary<infer T> ? T : never;

  function referenceId(input: Grant): string {
    switch (input[0]) {
      case "user-invoice":
        return buildUserInvoiceCreditReferenceId(input[1], input[2], input[3]);
      case "org-invoice":
        return buildOrganizationInvoiceCreditReferenceId(
          input[1],
          input[2],
          input[3],
        );
      case "free":
        return buildFreeCreditReferenceId({
          targetId: input[1],
          grantId: input[2],
          targetType: input[3],
        });
      case "signup":
        return buildSignupBonusCreditReferenceId(input[1]);
    }
  }

  it("is equal for a repeated grant and different for any other", async () => {
    await fc.assert(
      fc.property(grant, grant, (a, b) => {
        assert.equal(
          referenceId(a) === referenceId(b),
          JSON.stringify(a) === JSON.stringify(b),
        );
        assert.equal(referenceId(a), referenceId([...a] as Grant));
      }),
      { numRuns: 1000 },
    );
  });
});

describe("an enterprise contract's months", () => {
  it("grant every month once, with no gap or overlap", async () => {
    await fc.assert(
      fc.property(
        fc.record({
          activatedAt: fc.date({
            min: new Date("2024-01-01T00:00:00Z"),
            max: new Date("2032-12-31T23:59:59Z"),
            noInvalidDate: true,
          }),
          centsPerMonth: fc.bigInt({ min: 1n, max: 10n ** 17n }),
          periodCount: fc.integer({ min: 1, max: 60 }),
          purchasedSeats: fc.integer({ min: 1, max: 1000 }),
        }),
        (contract) => {
          const months = buildEnterpriseContractPeriodSchedule(contract);

          assert.equal(months.length, contract.periodCount);
          assert.equal(
            sum(months.map((month) => month.centsToGrant)),
            contract.centsPerMonth * BigInt(contract.periodCount),
          );
          assert.deepEqual(months[0]?.periodStart, contract.activatedAt);
          assert.deepEqual(
            months.at(-1)?.periodEnd,
            deriveEnterpriseContractEndDate(
              contract.activatedAt,
              contract.periodCount,
            ),
          );
          for (const [index, month] of months.entries()) {
            assert.ok(month.periodStart < month.periodEnd);
            assert.equal(month.purchasedSeats, contract.purchasedSeats);
            const next = months[index + 1];
            if (next) {
              assert.equal(
                next.periodStart.getTime(),
                month.periodEnd.getTime() + 1,
              );
            }
          }
        },
      ),
    );
  });
});

describe("Seats", () => {
  const count = fc.integer({ min: 0, max: 1000 });

  it("a paid plan has at least one, whatever is stored", async () => {
    await fc.assert(
      fc.property(
        fc.option(fc.integer({ min: -5, max: 1000 }), { nil: null }),
        (stored) => {
          assert.equal(resolvePurchasedSeats(stored), Math.max(stored ?? 0, 1));
        },
      ),
    );
  });

  it("assigned and unused add up to purchased, and more are refused", async () => {
    await fc.assert(
      fc.property(count, count, (purchased, assigned) => {
        const unused = getUnusedSeatCount(purchased, assigned);
        assert.ok(unused >= 0);
        if (assigned <= purchased) {
          ensureAssignedSeatsWithinCapacity(assigned, purchased);
          assert.equal(assigned + unused, purchased);
        } else {
          assert.equal(unused, 0);
          assert.throws(() =>
            ensureAssignedSeatsWithinCapacity(assigned, purchased),
          );
        }
      }),
    );
  });
});
