import { beforeEach, expect, it, vi } from "vitest";
import { adRenewal, scheduleAdRenewal } from "./cmo-ad-renewal.service";

const m = vi.hoisted(() => ({
  subscription: vi.fn(),
  live: vi.fn(),
  units: vi.fn(),
  convert: vi.fn(),
  record: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: { polarSubscription: { findFirst: m.subscription } },
}));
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
      priceAmount: 20000,
      currency: "usd",
      tier: "starter",
      interval: "month",
    };
    return { plans: [base], adPlans: [{ ...base, productId: "combined" }] };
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
  units: 101,
  product_id: "combined",
  product: {
    metadata: {
      kind: "ad-plan",
      tier: "starter",
      credits: 1000,
      basePriceCents: "20000",
    },
  },
  status: "active",
  recurring_interval: "month",
  current_period_end: "2027-01-03T00:00:00Z",
};
beforeEach(() => {
  vi.resetAllMocks();
  m.subscription.mockResolvedValue(row);
  m.live.mockResolvedValue(live);
  m.units.mockImplementation(async (_id, units) => ({
    ...live,
    pending_update:
      units === live.units
        ? null
        : { units, applies_at: live.current_period_end },
  }));
});
it.each([0, 100, 3700, 37500, 250000])(
  "schedules %i with the current charge untouched",
  async (amount) => {
    expect(await scheduleAdRenewal("project", amount)).toMatchObject({
      currentCents: 10000,
      nextCents: amount,
      planCents: 20000,
    });
    expect(m.units).toHaveBeenCalledExactlyOnceWith("sub", amount / 100 + 1);
    expect(m.record).toHaveBeenCalledOnce();
  },
);
it("can undo a scheduled decrease and ignores duplicate requests", async () => {
  m.live.mockResolvedValue({ ...live, pending_update: { units: 51 } });
  await scheduleAdRenewal("project", 5000);
  expect(m.units).not.toHaveBeenCalled();
  expect(await scheduleAdRenewal("project", 10000)).toMatchObject({
    nextCents: 10000,
  });
  expect(m.units).toHaveBeenCalledExactlyOnceWith("sub", 101);
});
it("refuses other tier changes and invalid budgets", async () => {
  for (const amount of [-100, 1, 123, 250100])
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
  m.units.mockResolvedValue({ ...converted, pending_update: { units: 376 } });
  expect(await scheduleAdRenewal("project", 37500)).toMatchObject({
    currentCents: 0,
    nextCents: 37500,
  });
});
