import { beforeEach, expect, it, vi } from "vitest";
import { completeRecentDaysRange } from "@/lib/ads/campaigns";
import {
  adDecisionSchema,
  decideCmoAdChange,
  storedSearchReviews,
  weeklySearchPacket,
} from "./cmo-ad-tuning.service";
import type { Cuso } from "./cmo-cuso.service";

const { find, update, read, managed, owner, lock } = vi.hoisted(() => ({
  find: vi.fn(),
  update: vi.fn(),
  read: vi.fn(),
  managed: vi.fn(),
  owner: vi.fn(),
  lock: vi.fn(async (_id: string, run: () => Promise<unknown>) => run()),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    marketingStrategyFile: { findMany: find, update },
    cmoManagedAds: { findUnique: managed },
  },
}));
vi.mock("./marketing-strategy.service", () => ({
  approvedMarketingStrategy: async () => ({ id: "approved" }),
}));
vi.mock("./project-test-copy", () => ({
  isTestCopyProject: async () => false,
}));
vi.mock("./cmo-ads.service", () => ({
  requireAdsOwner: owner,
  withAdLock: lock,
}));
vi.mock("./cmo-cuso.service", () => ({
  requireCuso: owner,
  CmoConflictError: class extends Error {},
}));
vi.mock("./cmo-managed-campaign.service", () => ({
  listManagedCampaignDailySeries: read,
}));

const target = { userId: "owner", projectId: "p" };
const cuso = { ...target, workspaceId: "ws" } as Cuso & typeof target;
const account = {
  id: "managed",
  platformAdAccountId: "123",
  currency: "USD",
  status: "ready",
};
const now = new Date();
const { since } = completeRecentDaysRange(7, now);
const days = Array.from({ length: 8 }, (_, index) => ({
  date: new Date(Date.parse(since) + (index - 1) * 86400000)
    .toISOString()
    .slice(0, 10),
  spend: index ? 3.25 : 999,
  conversions: index === 1 ? 2 : 0,
  clicks: 4,
  impressions: 50,
}));
const campaign = {
  campaignId: "1",
  campaignName: "Demo",
  dailyBudget: 5,
  status: "ACTIVE",
  days,
};
const file = {
  id: "f",
  adAccountId: account.id,
  adCampaignId: "1",
  searchAd: {},
  adReview: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  owner.mockResolvedValue(cuso);
  managed.mockResolvedValue(account);
  const draft = { ...file };
  find.mockResolvedValue([draft]);
  update.mockImplementation(async ({ data }) => Object.assign(draft, data));
  read.mockResolvedValue([campaign]);
});

it("stores the last seven complete days once without inventing qualified leads or proposals", async () => {
  const text = await weeklySearchPacket(cuso, now);
  expect(text).toContain('"spend":22.75');
  expect(text).toContain('"costPerConversion":11.375');
  expect(await weeklySearchPacket(cuso, now)).toBe(text);
  expect(read).toHaveBeenCalledExactlyOnceWith("123");
  expect(update).toHaveBeenCalledTimes(1);
  expect(await storedSearchReviews("p")).toMatchObject([
    {
      accountId: account.id,
      spend: 22.75,
      conversions: 2,
      clicks: 28,
      impressions: 350,
      qualifiedLeads: null,
      proposals: [],
    },
  ]);
});

it("does not fetch legacy accounts, even when an approved strategy still links a campaign", async () => {
  managed
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ ...account, status: "closed" });
  expect(await weeklySearchPacket(cuso, now)).toBe("");
  expect(await weeklySearchPacket(cuso, now)).toBe("");
  find.mockResolvedValueOnce([{ ...file, adAccountId: "legacy" }]);
  expect(await weeklySearchPacket(cuso, now)).toBe("");
  expect(read).not.toHaveBeenCalled();
});

it("reads once for several campaigns and skips missing or partial reports", async () => {
  find.mockResolvedValueOnce([
    file,
    { ...file, id: "f2", adCampaignId: "2" },
    { ...file, id: "f3", adCampaignId: "3" },
  ]);
  read.mockResolvedValueOnce([
    campaign,
    { ...campaign, campaignId: "2", days: days.slice(1, 5) },
  ]);
  expect(await weeklySearchPacket(cuso, now)).toContain(
    "incomplete daily data",
  );
  expect(read).toHaveBeenCalledTimes(1);
  expect(update).toHaveBeenCalledTimes(1);
});

it("serializes refreshes and only replaces the review read before fetching Google data", async () => {
  await weeklySearchPacket(cuso, new Date(now.getTime() - 86400000));
  const previous = update.mock.calls[0][0].data.adReview;
  lock.mockRejectedValueOnce(new Error("busy"));
  expect(await weeklySearchPacket(cuso, now)).toContain("could not be checked");
  expect(update).toHaveBeenCalledTimes(1);
  await weeklySearchPacket(cuso, now);
  expect(lock).toHaveBeenLastCalledWith(cuso.projectId, expect.any(Function));
  expect(update.mock.calls[1][0].where.adReview).toEqual({ equals: previous });
});

it.each(["apply", "dismiss"] as const)(
  "refuses %s for a legacy proposal without any mutation",
  async (decision) => {
    const request = {
      reviewId: "00000000-0000-4000-8000-000000000001",
      decision,
      index: 0,
    };
    expect(
      adDecisionSchema.safeParse({ ...request, campaignId: "other" }).success,
    ).toBe(false);
    await expect(decideCmoAdChange(target, request)).rejects.toThrow(
      "unavailable",
    );
    expect(owner).toHaveBeenCalledWith(target);
    expect(read).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  },
);

it("continues the weekly report when Google is unavailable", async () => {
  read.mockRejectedValueOnce(new Error("down"));
  expect(await weeklySearchPacket(cuso, now)).toContain("could not be checked");
  expect(update).not.toHaveBeenCalled();
});
