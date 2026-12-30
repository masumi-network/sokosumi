import type { CreditCost, Prisma } from "@sokosumi/database";
import {
  convertCreditsToCents,
  seoCrawlNextPrice,
  seoFullAuditPrice,
} from "@sokosumi/utils";
import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { LIMITS } from "@/config/constants";
import { calculateCentsFromMasumiAmountStrings } from "@/helpers/agent-cost";
import { createCompensatingRefund } from "@/helpers/compensating-refund";
import { resolveScheduledSeatReduction } from "@/helpers/organization-subscription-seats";
import { calculateCentsFromX402Amount } from "@/helpers/x402-pricing";
import { fullAuditCharge } from "@/lib/seo/audit-settlement";
import { monthOfPaidYear } from "@/services/polar-yearly-grant-sync.service";

vi.mock("@/lib/db/prisma", () => ({ default: {} }));
vi.mock("@/clients/stripe.client", () => ({ stripeClient: {} }));
vi.mock("@/clients/polar.client", () => ({ listPolarProducts: vi.fn() }));

// Fixed, so a run on an unrelated change cannot fail on a new input. Await
// every `fc.assert`: it reports a failure through its promise.
fc.configureGlobal({ seed: 20261230 });

function sum(amounts: readonly bigint[]): bigint {
  return amounts.reduce((total, amount) => total + amount, 0n);
}

function creditCost(unit: string, centsPerUnit: bigint): CreditCost {
  const at = new Date(0);
  return { id: unit, createdAt: at, updatedAt: at, unit, centsPerUnit };
}

describe("a refund split by scope", () => {
  const consumptions = fc.array(
    fc.record({
      amount: fc.bigInt({ min: 1n, max: 10n ** 15n }),
      bucket: fc.record({
        projectId: fc.constantFrom(null, "project-1", "project-2", "project-3"),
      }),
    }),
    { minLength: 1, maxLength: 10 },
  );

  /** The buckets one refund creates. */
  async function refundBuckets(
    taken: { amount: bigint; bucket: { projectId: string | null } }[],
  ) {
    const buckets: {
      amount: bigint;
      projectId: string | null;
      referenceId: string;
    }[] = [];
    const tx = {
      sokoBot: { updateMany: async () => ({ count: 1 }) },
      transaction: {
        create: async ({
          data,
        }: {
          data: {
            amount: bigint;
            sourceCreditBucket: { create: (typeof buckets)[number] };
          };
        }) => {
          expect(data.amount).toBe(data.sourceCreditBucket.create.amount);
          buckets.push(data.sourceCreditBucket.create);
          return { id: `refund-${buckets.length}` };
        },
      },
    } as unknown as Prisma.TransactionClient;
    await createCompensatingRefund(tx, {
      amount: sum(taken.map((part) => part.amount)),
      actorUserId: "user-1",
      organizationId: "org-1",
      referenceId: "job-1",
      consumptions: taken,
    });
    return buckets;
  }

  it("gives each Project and the pool exactly what was taken from it", async () => {
    await fc.assert(
      fc.asyncProperty(consumptions, async (taken) => {
        const buckets = await refundBuckets(taken);
        const scopes = new Set(taken.map((part) => part.bucket.projectId));

        expect(buckets).toHaveLength(scopes.size);
        for (const projectId of scopes) {
          const given = buckets.filter((b) => b.projectId === projectId);
          expect(given.map((b) => b.amount)).toEqual([
            sum(
              taken
                .filter((part) => part.bucket.projectId === projectId)
                .map((part) => part.amount),
            ),
          ]);
        }
      }),
    );
  });

  it("asks for the same unique references when it is repeated", async () => {
    await fc.assert(
      fc.asyncProperty(consumptions, async (taken) => {
        const references = (await refundBuckets(taken)).map(
          (b) => b.referenceId,
        );
        const repeated = (await refundBuckets(taken)).map((b) => b.referenceId);

        expect(repeated).toEqual(references);
        expect(new Set(references).size).toBe(references.length);
        expect(references[0]).toBe("job-1");
      }),
    );
  });
});

describe("the months of a paid year", () => {
  const start = fc.date({
    min: new Date("2024-01-01T00:00:00Z"),
    max: new Date("2032-12-31T23:59:59Z"),
    noInvalidDate: true,
  });
  const DAY_MS = 24 * 60 * 60 * 1000;

  it("are twelve, each starting when the last one ends", async () => {
    await fc.assert(
      fc.property(start, (periodStart) => {
        let month = monthOfPaidYear(periodStart, periodStart);
        expect(month).toMatchObject({ index: 0, startsAt: periodStart });
        for (let index = 1; index <= 11; index += 1) {
          const next = monthOfPaidYear(periodStart, month.expiresAt);
          expect(next).toMatchObject({ index, startsAt: month.expiresAt });
          month = next;
        }
        expect(monthOfPaidYear(periodStart, month.expiresAt).index).toBe(11);
      }),
    );
  });

  it("contain the moment they are read at", async () => {
    await fc.assert(
      fc.property(
        start,
        fc.integer({ min: 0, max: 364 * DAY_MS }),
        (periodStart, elapsed) => {
          const now = new Date(periodStart.getTime() + elapsed);
          const month = monthOfPaidYear(periodStart, now);
          expect(month.startsAt <= now && now < month.expiresAt).toBe(true);
        },
      ),
    );
  });
});

describe("a Seat reduction", () => {
  const PERIOD_END = 1_767_225_600;
  const seats = fc.integer({ min: 1, max: 1000 });
  const periodSeconds = fc.integer({ min: 1, max: 31 * 24 * 60 * 60 });

  it("waits for the end of the paid period and is over once it applies", async () => {
    await fc.assert(
      fc.property(
        seats,
        seats,
        periodSeconds,
        periodSeconds,
        (now, later, paidFor, nextFor) => {
          const phases = [
            {
              start_date: PERIOD_END - paidFor,
              end_date: PERIOD_END,
              items: [{ quantity: now }],
            },
            {
              start_date: PERIOD_END,
              end_date: PERIOD_END + nextFor,
              items: [{ quantity: later }],
            },
          ];
          const during = (current: number) =>
            resolveScheduledSeatReduction({
              status: "active",
              metadata: { purpose: "seat_reduction" },
              phases,
              current_phase: phases[current],
            } as never);

          expect(during(0)).toEqual({
            effectiveAt: new Date(PERIOD_END * 1000),
            seats: later,
          });
          expect(during(1)).toBeNull();
        },
      ),
    );
  });
});

describe("an agent's price in credits", () => {
  const amount = fc.bigInt({ min: 1n, max: 10n ** 18n });
  const rate = fc.bigInt({ min: 1n, max: 10n ** 12n });

  it("of several amounts is the sum of their prices", async () => {
    const costs = fc
      .tuple(rate, rate)
      .map(([ada, token]) => [
        creditCost("lovelace", ada),
        creditCost("token", token),
      ]);
    const amounts = fc.array(
      fc.record({
        unit: fc.constantFrom("", "lovelace", "token"),
        amount: amount.map(String),
      }),
      { minLength: 1, maxLength: 6 },
    );

    await fc.assert(
      fc.property(amounts, costs, (rows, creditCosts) => {
        const total = calculateCentsFromMasumiAmountStrings(rows, creditCosts);
        expect(total > 0n).toBe(true);
        expect(total).toBe(
          sum(
            rows.map((row) =>
              calculateCentsFromMasumiAmountStrings([row], creditCosts),
            ),
          ),
        );
      }),
    );
  });

  describe("paid with x402", () => {
    const ASSET = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
    const minimum = convertCreditsToCents(LIMITS.MIN_CHARGEABLE_CREDITS);
    const decimals = fc.integer({ min: 0, max: 30 });
    const price = (units: bigint, scale: number, centsPerToken: bigint) =>
      calculateCentsFromX402Amount(
        {
          pair: { caip2Network: "eip155:8453", asset: ASSET, decimals: scale },
          amount: units.toString(),
        },
        [creditCost(`eip155:8453/erc20:${ASSET}`, centsPerToken)],
      );

    it("covers the payment, and exceeds it by less than a cent or is the minimum", async () => {
      await fc.assert(
        fc.property(amount, decimals, rate, (units, scale, centsPerToken) => {
          const cents = price(units, scale, centsPerToken);
          const token = 10n ** BigInt(scale);

          expect(cents >= minimum).toBe(true);
          expect(cents * token >= units * centsPerToken).toBe(true);
          expect(
            cents === minimum || (cents - 1n) * token < units * centsPerToken,
          ).toBe(true);
        }),
      );
    });

    it("never gets cheaper by splitting one payment in two", async () => {
      await fc.assert(
        fc.property(
          amount,
          amount,
          decimals,
          rate,
          (a, b, scale, centsPerToken) => {
            expect(
              price(a, scale, centsPerToken) + price(b, scale, centsPerToken) >=
                price(a + b, scale, centsPerToken),
            ).toBe(true);
          },
        ),
      );
    });
  });
});

describe("an audit's charge", () => {
  const microUsd = fc.integer({ min: 0, max: 100_000_000 });
  const costs = fc.record({
    gatewayMicroUsd: microUsd,
    directModelMicroUsd: microUsd,
    dataForSeoMicroUsd: microUsd,
    otherApiMicroUsd: microUsd,
  });
  const costOf = (cost: Record<string, number>) =>
    Object.values(cost).reduce((total, part) => total + part, 0);

  it("is the cost plus half rounded up once, or the minimum", async () => {
    await fc.assert(
      fc.property(
        costs,
        fc.constantFrom(seoFullAuditPrice(), seoCrawlNextPrice()),
        (cost, terms) => {
          const exact = Math.ceil((costOf(cost) * 150) / 1_000_000);
          expect(fullAuditCharge({ version: 1, ...cost }, terms)).toBe(
            Math.max(exact, terms.minimumCredits),
          );
        },
      ),
    );
  });

  it("never passes an approved maximum", async () => {
    await fc.assert(
      fc.property(costs, (cost) => {
        expect(
          fullAuditCharge({ version: 1, ...cost }, seoFullAuditPrice(750)),
        ).toBeLessThanOrEqual(750);
      }),
    );
  });

  it("covers every delivered country and charges nothing for the others", async () => {
    const countries = ["DE", "FR"].map((countryCode) => ({
      countryCode,
      languageCode: countryCode.toLowerCase(),
    }));
    const markets = fc.tuple(
      ...countries.map((country) =>
        fc.record({
          countryCode: fc.constant(country.countryCode),
          languageCode: fc.constant(country.languageCode),
          delivered: fc.boolean(),
          microUsd,
        }),
      ),
    );

    await fc.assert(
      fc.property(costs, markets, (cost, rows) => {
        const ranking = rows.reduce((total, row) => total + row.microUsd, 0);
        const all = {
          ...cost,
          dataForSeoMicroUsd: cost.dataForSeoMicroUsd + ranking,
        };
        const terms = {
          ...seoFullAuditPrice(),
          marketMinimumCredits: 500,
          markets: countries,
        };
        const charge = (delivered: typeof rows) =>
          fullAuditCharge({ version: 2, ...all, markets: delivered }, terms);
        const paidFor = rows.filter((row) => row.delivered);
        const owed =
          costOf(cost) +
          paidFor.reduce((total, row) => total + row.microUsd, 0);

        expect(charge(rows)).toBeGreaterThanOrEqual(
          Math.ceil((owed * 150) / 1_000_000),
        );
        expect(charge(rows)).toBeGreaterThanOrEqual(
          terms.minimumCredits + 500 * paidFor.length,
        );
        expect(charge(rows.map((row) => ({ ...row, delivered: false })))).toBe(
          fullAuditCharge({ version: 1, ...cost }, seoFullAuditPrice()),
        );
      }),
    );
  });
});
