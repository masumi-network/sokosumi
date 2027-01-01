import type { CmoManagedAds } from "@sokosumi/database";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  adFunds,
  fundedPeriod,
  readAdFunds,
  reserveAd,
} from "./cmo-managed-spend.service";

const m = vi.hoisted(() => ({
  request: vi.fn(),
  payments: vi.fn(),
  holds: vi.fn(),
  existing: vi.fn(),
  all: vi.fn(),
  save: vi.fn(),
  cap: vi.fn(),
  release: vi.fn(),
}));
vi.mock("@/clients/zernio.client", () => ({ zernioRequest: m.request }));
vi.mock("./cmo-managed-campaign.service", () => ({
  setManagedMonthlyCap: m.cap,
}));
vi.mock("./sync-lock.service", () => ({
  syncLockService: {
    acquireLock: async () => ({ key: "pool", ownerToken: "token" }),
    releaseLock: m.release,
  },
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    cmoAdPayment: { findMany: m.payments },
    cmoAdReservation: {
      findMany: m.holds,
      findUnique: m.existing,
      aggregate: m.all,
      create: m.save,
    },
  },
}));
vi.mock("./cmo-cuso.service", () => ({
  CmoConflictError: class extends Error {},
}));
const now = new Date("2026-12-17T14:00:00Z");
const account = {
  id: "internal",
  projectId: "mine",
  profileId: "profile",
  managedAccountId: "managed",
  platformAdAccountId: "12345",
  adAccountId: "opaque",
  accountId: "connection",
  enrollmentId: "business",
  monthlyCapCents: 5000,
  refillSubscriptionId: null,
  targetPeriodStart: null,
  currentTargetCents: null,
  nextTargetCents: null,
  refillCheckAt: null,
  tracking: false,
  currency: "USD",
  status: "ready",
  createdAt: now,
  updatedAt: now,
} satisfies CmoManagedAds;
const remote = {
  id: "managed",
  profileId: "profile",
  accountId: "connection",
  platformAdAccountId: "12345",
  enrollmentId: "business",
  state: "open",
  platform: "googleads",
  transition: null,
  status: "active",
  monthlyCapCents: null,
  spendMonthCents: 200,
};
const budget = {
  currency: "usd",
  balanceCents: 8000,
  owedCents: 0,
  state: "active",
  feeBps: 0,
  accounts: [remote],
};
const statement = {
  currency: "usd",
  feeBps: 0,
  accounts: [
    {
      managedAdAccountId: "someone-else",
      enrollmentId: "unrelated",
      spendCents: 9000,
      feeCents: 0,
      days: [],
    },
    {
      managedAdAccountId: "managed",
      enrollmentId: "business",
      spendCents: 150,
      feeCents: 0,
      days: [{ day: "2026-12-16", spendCents: 150, final: false }],
    },
  ],
};
const input = { account, strategyId: "plan", entryId: "ad", dailyCents: 100 };

describe("ad spending in USD cents", () => {
  it("reserves two daily budgets per funded day, including today, never past the UTC month", () => {
    expect(fundedPeriod(now, 999, 100)).toEqual({
      reservedCents: 800,
      endDate: "2026-12-20",
    });
    expect(fundedPeriod(new Date("2028-02-28T23:59:59Z"), 5000, 100)).toEqual({
      reservedCents: 400,
      endDate: "2028-02-29",
    });
    expect(() => fundedPeriod(now, 199, 100)).toThrow();
  });
  it("does not release reported spend twice and carries settled unspent money forward", () => {
    const base = {
      paidCents: 5000,
      capCents: 4000,
      spendCents: 1200,
      monthSpendCents: 700,
      reservations: [{ reservedCents: 2000, endDate: "2026-12-30" }],
    };
    expect(adFunds({ ...base, now })).toEqual({
      balanceCents: 3800,
      reservedCents: 1300,
      availableCents: 2000,
    });
    expect(
      adFunds({ ...base, monthSpendCents: 0, now: new Date("2027-01-05") }),
    ).toEqual({ balanceCents: 3800, reservedCents: 0, availableCents: 3800 });
  });
});
describe("admission to the shared provider balance", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  beforeEach(() => {
    // `reserveAd` reads the clock; the statement's days are relative to `now`.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    vi.resetAllMocks();
    m.payments.mockResolvedValue([
      { amountCents: 5000, paidAt: now, reversedAt: null },
      { amountCents: 5000, paidAt: null, reversedAt: null },
    ]);
    m.holds.mockResolvedValue([]);
    m.all.mockResolvedValue({ _sum: { reservedCents: 0 } });
    m.existing.mockResolvedValue(null);
    m.request.mockImplementation(async (path: string) =>
      path === "/ads/managed-budget" ? budget : statement,
    );
  });
  it("uses only this project's receipts and the higher current charge, omitting the workspace balance", async () => {
    const { funding } = await readAdFunds(account, now);
    expect(funding).toEqual({
      balanceCents: 4800,
      availableCents: 4800,
      spendCents: 200,
      reservedCents: 0,
      holdReason: null,
      updatedAt: now.toISOString(),
    });
    expect(m.payments).toHaveBeenCalledWith(
      expect.objectContaining({ where: { projectId: "mine" } }),
    );
  });
  it("blocks a reversal even when other funds remain", async () => {
    m.payments.mockResolvedValue([
      { amountCents: 5000, paidAt: now, reversedAt: now },
      { amountCents: 5000, paidAt: now, reversedAt: null },
    ]);
    await expect(reserveAd(input)).rejects.toThrow(/reversed/);
    expect(m.save).not.toHaveBeenCalled();
  });
  it("holds the previous month until late charges settle", async () => {
    m.holds.mockResolvedValue([{ reservedCents: 2500, endDate: "2026-12-31" }]);
    const { funding } = await readAdFunds(
      account,
      new Date("2027-01-02T03:00:00Z"),
    );
    expect(funding.availableCents).toBe(0);
    expect(funding.holdReason).toMatch(/settling/);
  });
  it("refuses an account from a different profile or a different fee", async () => {
    for (const bad of [
      { ...budget, accounts: [{ ...remote, profileId: "their-profile" }] },
      { ...budget, feeBps: 500 },
    ]) {
      m.request.mockImplementation(async (path: string) =>
        path === "/ads/managed-budget" ? bad : statement,
      );
      await expect(reserveAd(input)).rejects.toThrow();
    }
    expect(m.cap).not.toHaveBeenCalled();
  });
  it("counts other pending reservations against the pool and releases the lock on refusal", async () => {
    m.all.mockResolvedValue({ _sum: { reservedCents: 7999 } });
    await expect(reserveAd(input)).rejects.toThrow(/funding/);
    expect(m.save).not.toHaveBeenCalled();
    expect(m.release).toHaveBeenCalledWith("pool", "token");
  });
  it("requires a confirmed cap before creating a hold", async () => {
    await expect(reserveAd(input)).rejects.toThrow(/confirm/);
    expect(m.save).not.toHaveBeenCalled();
    m.request.mockImplementation(async (path: string) =>
      path === "/ads/managed-budget"
        ? { ...budget, accounts: [{ ...remote, monthlyCapCents: 5000 }] }
        : statement,
    );
    await reserveAd(input);
    expect(m.save).toHaveBeenCalledTimes(1);
  });
});
