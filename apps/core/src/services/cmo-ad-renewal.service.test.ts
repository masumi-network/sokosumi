import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { syncAdRefills } from "./cmo-ad-refill-sync.service";
import {
  adRenewal,
  reconcileAdRefill,
  scheduleAdRenewal,
} from "./cmo-ad-renewal.service";

const m = vi.hoisted(() => ({
  subscription: vi.fn(),
  account: vi.fn(),
  due: vi.fn(),
  save: vi.fn(),
  check: vi.fn(),
  balance: vi.fn(),
  receipts: vi.fn(),
  live: vi.fn(),
  units: vi.fn(),
  convert: vi.fn(),
  record: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    cmoManagedAds: {
      findUnique: m.account,
      findMany: m.due,
      update: m.save,
      updateMany: m.check,
    },
    cmoAdPayment: { findMany: m.receipts },
    polarSubscription: { findFirst: m.subscription },
  },
}));
vi.mock("./cmo-managed-spend.service", () => ({ readAdFunds: m.balance }));
vi.mock("@/clients/polar.client", () => ({
  getPolarSubscription: m.live,
  changePolarAdUnits: m.units,
  convertPolarAdPlan: m.convert,
}));
vi.mock("./polar-plan-change.service", () => ({
  withPlanChangeClaim: async (_: string, run: () => Promise<unknown>) => run(),
}));
vi.mock("./polar-subscription.service", () => ({
  recordPolarSubscriptionChange: m.record,
}));
vi.mock("./cmo-cuso.service", () => ({
  CmoConflictError: class extends Error {},
}));
vi.mock("./cmo-catalog.service", async (actual) => ({
  ...(await actual<typeof import("./cmo-catalog.service")>()),
  getCmoCatalog: async () => {
    const base = {
      productId: "base",
      refillUnitCents: 1,
      priceAmount: 20000,
      currency: "usd",
      tier: "starter",
      interval: "month",
    };
    return {
      plans: [base, { ...base, productId: "base-scale", tier: "scale" }],
      adPlans: [
        { ...base, productId: "combined" },
        { ...base, productId: "dollar", refillUnitCents: 100, tier: "scale" },
        { ...base, productId: "other-combined", tier: "growth" },
      ],
    };
  },
}));
const row = {
  status: "active",
  cancelAtPeriodEnd: false,
  polarSubscriptionId: "sub",
  polarProductId: "combined",
  pendingPolarProductId: null,
  organizationId: "org",
};
const live = {
  id: "sub",
  customer: { external_id: "org" },
  currency: "usd",
  amount: 30000,
  units: 10001,
  prices: [
    {
      amount_type: "unit_based",
      price_currency: "usd",
      tax_behavior: "exclusive",
      minimum_units: 1,
      tiers: {
        type: "graduated",
        tiers: [
          { bound: 1, unit_amount: 20000 },
          { bound: 250001, unit_amount: 1 },
        ],
      },
    },
  ],
  product_id: "combined",
  product: {
    metadata: {
      kind: "ad-plan",
      refillUnitCents: "1",
      tier: "starter",
      credits: 1000,
      basePriceCents: "20000",
    },
  },
  status: "active",
  recurring_interval: "month",
  current_period_start: "2098-12-03T00:00:00Z",
  current_period_end: "2099-01-03T00:00:00Z",
};
const account = {
  projectId: "project",
  platformAdAccountId: "google",
  currentTargetCents: 10000,
  nextTargetCents: 10000,
  refillSubscriptionId: "sub",
  targetPeriodStart: new Date(live.current_period_start),
};
const nearRenewal = new Date("2099-01-02T23:40:00Z");
beforeEach(() => {
  vi.resetAllMocks();
  m.subscription.mockResolvedValue(row);
  m.account.mockResolvedValue(account);
  m.live.mockResolvedValue(live);
  m.units.mockImplementation(async (_id, units) => ({
    ...live,
    pending_update:
      units === live.units
        ? null
        : { units, applies_at: live.current_period_end },
  }));
});
it.each([0, 500, 3700, 37500, 250000])(
  "schedules %i with the current charge untouched",
  async (amount) => {
    expect(await scheduleAdRenewal("project", amount)).toMatchObject({
      currentCents: 10000,
      nextCents: amount,
      planCents: 20000,
    });
    expect(m.units).toHaveBeenCalledExactlyOnceWith("sub", 1);
    expect(m.save.mock.calls[0]?.[0].data.nextTargetCents).toBe(amount);
    expect(m.record).toHaveBeenCalledOnce();
  },
);
it("can undo a scheduled decrease and ignores duplicate requests", async () => {
  m.account.mockResolvedValue({ ...account, nextTargetCents: 5000 });
  m.live.mockResolvedValue({ ...live, pending_update: { units: 2501 } });
  await scheduleAdRenewal("project", 5000);
  expect(m.units).not.toHaveBeenCalled();
  expect(await scheduleAdRenewal("project", 10000)).toMatchObject({
    nextCents: 10000,
  });
  expect(m.units).toHaveBeenCalledExactlyOnceWith("sub", 1);
});
it("refuses other tier changes and invalid budgets", async () => {
  for (const amount of [-100, 1, 100, 123, 400, 499, 501, 250100])
    await expect(scheduleAdRenewal("project", amount)).rejects.toThrow();
  m.subscription.mockResolvedValue({ ...row, pendingPolarProductId: "growth" });
  expect(await adRenewal("project")).toBeUndefined();
  await expect(scheduleAdRenewal("project", 5000)).rejects.toThrow();
  expect(m.units).not.toHaveBeenCalled();
});
it("does not claim success if Polar changes the current amount", async () => {
  m.units.mockResolvedValue({ ...live, amount: 20000, units: 1 });
  await expect(scheduleAdRenewal("project", 0)).rejects.toThrow();
  expect(m.record).not.toHaveBeenCalled();
});
it("blocks a discount on the existing subscription from reducing a combined charge", async () => {
  m.live.mockResolvedValue({ ...live, discount_id: "coupon" });
  await expect(scheduleAdRenewal("project", 15000)).rejects.toThrow("discount");
  expect(m.units).not.toHaveBeenCalled();
});
it("converts a base plan at the same price before setting next month's budget", async () => {
  m.subscription.mockResolvedValue({ ...row, polarProductId: "base" });
  m.live.mockResolvedValue({
    ...live,
    amount: 20000,
    product_id: "base",
    units: null,
    product: { metadata: { kind: "plan", tier: "starter", credits: 1000 } },
  });
  const converted = { ...live, amount: 20000, units: 1 };
  m.convert.mockResolvedValue({ ...converted, amount: 20100 });
  await expect(scheduleAdRenewal("project", 37500)).rejects.toThrow();
  expect(m.units).not.toHaveBeenCalled();
  m.convert.mockResolvedValue(converted);
  m.account.mockResolvedValue({ ...account, refillSubscriptionId: null });
  expect(await scheduleAdRenewal("project", 37500)).toMatchObject({
    currentCents: 0,
    nextCents: 37500,
  });
});

it.each([
  [37500, 27500, 10000],
  [37500, 37500, 0],
  [37500, 36266, 1234],
  [20000, 27500, 0],
  [50000, 27500, 22500],
  [0, 27500, 0],
  [37500, 0, 37500],
])(
  "refills a %i target over %i remaining with exactly %i cents",
  async (target, balanceCents, expected) => {
    m.account.mockResolvedValue({ ...account, nextTargetCents: target });
    m.live.mockResolvedValue({ ...live, pending_update: { units: 777 } });
    m.balance.mockResolvedValue({
      funding: {
        balanceCents,
        availableCents: 0,
        reservedCents: balanceCents,
        holdReason: null,
      },
    });
    await reconcileAdRefill("project", nearRenewal);
    expect(m.units).toHaveBeenCalledExactlyOnceWith("sub", 1 + expected);
    expect(m.save).not.toHaveBeenCalled();
  },
);
const dollar = {
  ...live,
  product_id: "dollar",
  product: {
    metadata: {
      kind: "ad-plan",
      tier: "scale",
      credits: 1000,
      basePriceCents: 20000,
    },
  },
  units: 101,
  prices: [
    {
      ...live.prices[0],
      tiers: {
        type: "graduated",
        tiers: [
          { bound: 1, unit_amount: 20000 },
          { bound: 2501, unit_amount: 100 },
        ],
      },
    },
  ],
};

it.each([
  [37500, 27475, 102], // $100.25 spent, $101 collected, $375.75 left
  [37500, 37575, 1],
  [37500, 27575, 101], // the previous $0.75 also reduces this refill
  [37500, 27500, 101],
  [500, 499, 2],
  [500, 0, 6],
  [250000, 1, 2501],
  [0, 0, 1],
])(
  "rounds only the shortfall for a %i cent target and %i balance to %i Polar units",
  async (target, balanceCents, expectedUnits) => {
    m.subscription.mockResolvedValue({ ...row, polarProductId: "dollar" });
    m.account.mockResolvedValue({ ...account, nextTargetCents: target });
    m.live.mockResolvedValue({ ...dollar, pending_update: { units: 22 } });
    m.balance.mockResolvedValue({ funding: { balanceCents } });
    m.units.mockImplementation(async (_, units) => ({
      ...dollar,
      pending_update: units === dollar.units ? null : { units },
    }));
    expect(await reconcileAdRefill("project", nearRenewal)).toBe(true);
    expect(m.units).toHaveBeenCalledExactlyOnceWith("sub", expectedUnits);
    expect(m.save).not.toHaveBeenCalled();
  },
);

it("adds a $5 budget to an ordinary plan at renewal and counts the existing $4.99", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(nearRenewal);
  m.subscription.mockResolvedValue({ ...row, polarProductId: "base-scale" });
  m.live.mockResolvedValue({
    ...live,
    product_id: "base-scale",
    amount: 20000,
    units: null,
    product: { metadata: { kind: "plan", tier: "scale", credits: 1000 } },
  });
  m.account.mockResolvedValue({ ...account, refillSubscriptionId: null });
  const converted = { ...dollar, amount: 20000, units: 1 };
  m.convert.mockResolvedValue(converted);
  m.save.mockImplementation(({ data }) => ({ ...account, ...data }));
  m.balance.mockResolvedValue({ funding: { balanceCents: 499 } });
  m.units.mockResolvedValue({ ...converted, pending_update: { units: 2 } });
  expect(await scheduleAdRenewal("project", 500)).toMatchObject({
    currentCents: 0,
    nextCents: 500,
    roundsUpToDollar: true,
  });
  expect(m.convert).toHaveBeenCalledExactlyOnceWith("sub", "dollar");
  expect(m.units).toHaveBeenCalledExactlyOnceWith("sub", 2);
  expect(m.save.mock.calls[0]?.[0].data.nextTargetCents).toBe(500);
});

it("hides untracked dollar invoices instead of promising a plan-only payment", async () => {
  m.subscription.mockResolvedValue({ ...row, polarProductId: "dollar" });
  m.account.mockResolvedValue({ ...account, refillSubscriptionId: null });
  m.live.mockResolvedValue(dollar);
  expect(await adRenewal("project")).toBeUndefined();
  m.live.mockResolvedValue({
    ...dollar,
    units: 1,
    amount: 20000,
    pending_update: { units: 376 },
  });
  expect(await adRenewal("project")).toBeUndefined();
});

it("never sends cent quantities to a pending dollar tier", async () => {
  m.subscription.mockResolvedValue({ ...row, pendingPolarProductId: "dollar" });
  m.live.mockResolvedValue({
    ...live,
    pending_update: { product_id: "dollar", units: 1 },
  });
  expect(await reconcileAdRefill("project", nearRenewal)).toBe(false);
  expect(m.units).not.toHaveBeenCalled();
});

it("defaults to plan only before the final hour without needing Zernio", async () => {
  await reconcileAdRefill("project", new Date(live.current_period_start));
  expect(m.units).toHaveBeenCalledExactlyOnceWith("sub", 1);
  expect(m.balance).not.toHaveBeenCalled();
});
it("charges nothing again during enrollment and counts one-time payments", async () => {
  m.account.mockResolvedValue({
    ...account,
    platformAdAccountId: null,
    nextTargetCents: 37500,
  });
  m.receipts.mockResolvedValue([
    { amountCents: 30000, paidAt: nearRenewal },
    { amountCents: 7500, paidAt: nearRenewal },
  ]);
  await reconcileAdRefill("project", nearRenewal);
  expect(m.units).toHaveBeenCalledExactlyOnceWith("sub", 1);
  expect(m.balance).not.toHaveBeenCalled();
});
it("clears a stale refill when spend cannot be confirmed", async () => {
  m.balance.mockRejectedValue(new Error("statement unavailable"));
  await expect(reconcileAdRefill("project", nearRenewal)).rejects.toThrow(
    "statement unavailable",
  );
  expect(m.units).toHaveBeenCalledExactlyOnceWith("sub", 1);
});
it("never restores another subscription's authorization", async () => {
  m.account.mockResolvedValue({ ...account, refillSubscriptionId: "old" });
  expect(await reconcileAdRefill("project", nearRenewal)).toBe(false);
  expect(m.units).not.toHaveBeenCalled();
});

it("cannot schedule cent quantities against a dollar price even at zero current units", async () => {
  m.live.mockResolvedValue({
    ...live,
    units: 1,
    amount: 20000,
    prices: [
      {
        ...live.prices[0],
        tiers: {
          type: "graduated",
          tiers: [
            { bound: 1, unit_amount: 20000 },
            { bound: 2501, unit_amount: 100 },
          ],
        },
      },
    ],
  });
  expect(await reconcileAdRefill("project", nearRenewal)).toBe(false);
  expect(m.units).not.toHaveBeenCalled();
});

it.each([true, false])(
  "refills reported spend during settlement unless reversed (%s)",
  async (paymentReversed) => {
    m.balance.mockResolvedValue({
      paymentReversed,
      funding: { balanceCents: 8766, holdReason: "settling" },
    });
    await reconcileAdRefill("project", nearRenewal);
    expect(m.units).toHaveBeenCalledExactlyOnceWith(
      "sub",
      paymentReversed ? 1 : 1235,
    );
  },
);
it("keeps a scheduled tier change when updating the refill", async () => {
  const pending = { product_id: "other-combined", units: 1 };
  m.subscription.mockResolvedValue({
    ...row,
    pendingPolarProductId: pending.product_id,
  });
  m.live.mockResolvedValue({ ...live, pending_update: pending });
  m.units.mockResolvedValue({
    ...live,
    pending_update: { ...pending, units: 1235 },
  });
  m.balance.mockResolvedValue({ funding: { balanceCents: 8766 } });
  expect(await reconcileAdRefill("project", nearRenewal)).toBe(true);
  expect(m.units).toHaveBeenCalledExactlyOnceWith("sub", 1235);
});

afterEach(() => vi.useRealTimers());
it("applies a last-minute edit before the next five-minute tick", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2099-01-02T23:57:00Z"));
  m.save.mockImplementation(({ data }) => ({ ...account, ...data }));
  m.live.mockResolvedValue({ ...live, pending_update: { units: 2001 } });
  m.balance.mockResolvedValue({ funding: { balanceCents: 27500 } });
  await scheduleAdRenewal("project", 37500);
  expect(m.units.mock.calls).toEqual([
    ["sub", 1],
    ["sub", 10001],
  ]);
  expect(m.save.mock.invocationCallOrder[0]).toBeLessThan(
    m.units.mock.invocationCallOrder[1] ?? 0,
  );
});
it("can still turn off a pending refill if the statement is unavailable", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(nearRenewal);
  m.balance.mockRejectedValue(new Error("offline"));
  await scheduleAdRenewal("project", 0);
  expect(m.units).toHaveBeenCalledExactlyOnceWith("sub", 1);
  expect(m.balance).not.toHaveBeenCalled();
});

it("retires a stale subscription without affecting the next project in the queue", async () => {
  const due = {
    refillCheckAt: new Date(),
    project: { polarSubscriptions: [{ polarSubscriptionId: "sub" }] },
  };
  m.due.mockResolvedValue([
    { ...due, projectId: "previous", refillSubscriptionId: "old" },
    { ...due, projectId: "project", refillSubscriptionId: "sub" },
  ]);
  expect(await syncAdRefills(() => true)).toEqual({ done: 1, failed: 0 });
  expect(m.check.mock.calls[0]?.[0]).toEqual({
    where: {
      projectId: "previous",
      refillSubscriptionId: "old",
      refillCheckAt: due.refillCheckAt,
    },
    data: { refillCheckAt: null },
  });
  expect(m.live).toHaveBeenCalledExactlyOnceWith("sub");
});
