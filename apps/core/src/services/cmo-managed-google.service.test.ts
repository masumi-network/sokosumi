import { beforeEach, expect, it, vi } from "vitest";
import {
  managedGoogleAction,
  manageGoogle,
} from "./cmo-managed-google.service";

const m = vi.hoisted(() => ({
  renewal: vi.fn(),
  account: vi.fn(),
  update: vi.fn(),
  approval: vi.fn(),
  enroll: vi.fn(),
  cap: vi.fn(),
  stop: vi.fn(),
  funds: vi.fn(),
  budget: vi.fn(),
  checkout: vi.fn(),
}));
vi.mock("./cmo-ad-renewal.service", () => ({ adRenewal: m.renewal }));
vi.mock("./cmo-ads.service", () => ({
  requireAdsOwner: m.approval,
  withAdLock: async (_: string, run: () => Promise<unknown>) => run(),
}));
vi.mock("./cmo-managed-account.service", () => ({
  refreshEnrollment: m.enroll,
}));
vi.mock("./cmo-managed-spend.service", () => ({
  readBudget: m.budget,
  readAdFunds: m.funds,
  stopManagedSpend: m.stop,
}));
vi.mock("./cmo-managed-campaign.service", () => ({
  setManagedMonthlyCap: m.cap,
}));
vi.mock("./cmo-ad-payment.service", () => ({ createAdCheckout: m.checkout }));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    cmoManagedAds: {
      findUnique: m.account,
      findUniqueOrThrow: m.account,
      update: m.update,
    },
  },
}));
vi.mock("./cmo-cuso.service", () => ({
  CmoConflictError: class extends Error {},
}));
const target = { userId: "owner", projectId: "my-project" };
const account = {
  ...target,
  platformAdAccountId: "345",
  status: "ready",
  tracking: false,
  monthlyCapCents: 100000,
};
const payment = {
  action: "checkout" as const,
  requestId: "aaaa1111-1111-4111-8111-111111111111",
  amountCents: 5000,
  returnUrl: "https://cmo.xyz/ad-budget",
};
beforeEach(() => {
  vi.resetAllMocks();
  m.account.mockResolvedValue(account);
  m.approval.mockResolvedValue(target);
  m.update.mockImplementation(async ({ data }) => ({ ...account, ...data }));
  m.enroll.mockResolvedValue({ status: "ready" });
  m.funds.mockResolvedValue({
    remote: { monthlyCapCents: 5000, status: "paused_budget" },
    monthSpendCents: 4900,
    funding: { balanceCents: 2000, holdReason: null },
  });
  m.budget.mockResolvedValue({ remote: { monthlyCapCents: 5000 } });
});
it("never opens checkout or accepts project and provider ids from a client without approval", async () => {
  for (const field of [
    "projectId",
    "accountId",
    "userId",
    "platformAdAccountId",
  ])
    expect(
      managedGoogleAction.safeParse({ ...payment, [field]: "other" }).success,
    ).toBe(false);
  m.approval.mockRejectedValueOnce(new Error("denied"));
  await expect(manageGoogle(target, payment)).rejects.toThrow("denied");
  expect(m.account).not.toHaveBeenCalled();
  expect(m.checkout).not.toHaveBeenCalled();
});
it("does not start enrollment when the owner skips a new project", async () => {
  m.account.mockResolvedValue(null);
  expect(await manageGoogle(target, { action: "refresh" })).toEqual({
    status: "new",
    monthlyCapCents: null,
    tracking: false,
  });
  expect(m.enroll).not.toHaveBeenCalled();
});
it("cannot collect ad money while verification is pending", async () => {
  m.enroll.mockResolvedValue({ status: "documents" });
  await expect(manageGoogle(target, payment)).rejects.toThrow(/setting up/);
  expect(m.checkout).not.toHaveBeenCalled();
});
it("lowering a project limit never raises the provider cap above prepaid funds", async () => {
  await manageGoogle(target, { action: "limit", monthlyCapCents: 50000 });
  expect(m.stop).toHaveBeenCalledWith(target.projectId);
  expect(m.cap).not.toHaveBeenCalled();
});
it("reapplies only the funded amount after a budget pause and clears automatic resumes first", async () => {
  m.account.mockResolvedValue({ ...account, status: "paused" });
  await manageGoogle(target, { action: "limit", monthlyCapCents: 100000 });
  expect(m.stop).toHaveBeenCalledBefore(m.cap);
  expect(m.cap).toHaveBeenCalledWith("345", 6900);
});
it("leaves a failed stop retryable without changing the saved limit", async () => {
  m.stop.mockRejectedValue(new Error("still running"));
  await expect(
    manageGoogle(target, { action: "limit", monthlyCapCents: 100 }),
  ).rejects.toThrow(/running/);
  expect(m.update).not.toHaveBeenCalled();
  expect(m.cap).not.toHaveBeenCalled();
});

it("keeps renewal controls available if the Google provider is offline", async () => {
  const view = {
    maxAdBudgetCents: 250000,
    roundsUpToDollar: true,
    currentCents: 5000,
    nextCents: 5000,
    planCents: 20000,
    renewsAt: "2027-01-03T00:00:00Z",
  };
  m.renewal.mockResolvedValue({ view });
  m.enroll.mockRejectedValue(new Error("provider offline"));
  expect(await manageGoogle(target, { action: "refresh" })).toMatchObject({
    status: "failed",
    renewal: view,
  });
});
