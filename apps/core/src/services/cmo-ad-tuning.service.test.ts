import { beforeEach, expect, it, vi } from "vitest";
import {
  adDecisionSchema,
  decideCmoAdChange,
  weeklySearchPacket,
} from "./cmo-ad-tuning.service";
import type { Cuso } from "./cmo-cuso.service";

const { find, update, read, apply, room, owner, lock } = vi.hoisted(() => ({
  find: vi.fn(),
  update: vi.fn(),
  read: vi.fn(),
  apply: vi.fn(),
  room: vi.fn(),
  owner: vi.fn(),
  lock: vi.fn(async (_id: string, run: () => Promise<unknown>) => run()),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: { marketingStrategyFile: { findMany: find, update } },
}));
vi.mock("./marketing-strategy.service", () => ({
  approvedMarketingStrategy: async () => ({ id: "approved" }),
}));
vi.mock("./project-test-copy", () => ({
  isTestCopyProject: async () => false,
}));
vi.mock("./project-ad-accounts.service", () => ({
  requireActiveAdAccount: async () => ({
    externalAccountId: "123",
    currency: "eur",
    connected: {},
  }),
}));
vi.mock("./cmo-ads.service", () => ({
  requireAdsOwner: owner,
  requireAdBudgetRoom: room,
  dailyAdBudget: async () => ({ currency: "EUR" }),
  withAdLock: lock,
}));
vi.mock("./cmo-cuso.service", () => ({
  requireCuso: owner,
  CmoConflictError: class extends Error {},
}));
vi.mock("@/lib/ads/google-ads", async (original) => ({
  ...(await original<typeof import("@/lib/ads/google-ads")>()),
  reviewGoogleSearch: read,
  applyGoogleSearchProposal: apply,
}));
const target = { userId: "owner", projectId: "p" };
const cuso = { ...target, workspaceId: "ws" } as Cuso & typeof target;
const metrics = {
  clicks: 10,
  impressions: 15,
  spend: 8,
  conversions: 0,
  costPerConversion: null,
};
const proposal = {
  ...metrics,
  text: "free jobs",
  criterion: null,
  action: "exclude",
  fromMicros: null,
  toMicros: null,
};
const report = {
  ...metrics,
  campaignId: "1",
  name: "Demo",
  currency: "EUR",
  dailyBudget: 5,
  qualifiedLeads: 0,
  costPerQualifiedLead: null,
  terms: [],
  keywords: [],
  proposals: [proposal],
};
beforeEach(() => {
  vi.clearAllMocks();
  owner.mockResolvedValue(cuso);
  const file = {
    id: "f",
    adAccountId: "acc",
    adCampaignId: "1",
    searchAd: {},
    adReview: null,
  };
  find.mockResolvedValue([file]);
  update.mockImplementation(async ({ data }) => Object.assign(file, data));
  read.mockResolvedValue(report);
});
it.each(["apply", "dismiss"] as const)(
  "stores the weekly proposal, handles %s once and rejects replay",
  async (decision) => {
    const now = new Date();
    expect(await weeklySearchPacket(cuso, now)).toContain("free jobs");
    await weeklySearchPacket(cuso, now);
    expect(read).toHaveBeenCalledTimes(1);
    expect(apply).not.toHaveBeenCalled();
    const request = {
      reviewId: update.mock.calls[0][0].data.adReview.id,
      decision,
      index: 0,
    };
    const [review] = await decideCmoAdChange(target, request);
    expect(review.decisions).toEqual([{ decision, index: 0, userId: "owner" }]);
    await expect(decideCmoAdChange(target, request)).rejects.toThrow(/already/);
    expect(room).toHaveBeenCalledTimes(decision === "apply" ? 1 : 0);
    expect(apply).toHaveBeenCalledTimes(decision === "apply" ? 1 : 0);
    if (decision === "apply")
      expect(apply).toHaveBeenCalledWith(
        expect.objectContaining({
          campaignId: "1",
          customerId: "123",
          currency: "EUR",
          proposal,
        }),
      );
  },
);
it("serializes refreshes and only replaces the review read before fetching Google data", async () => {
  const now = new Date();
  await weeklySearchPacket(cuso, new Date(now.getTime() - 86400000));
  const previous = update.mock.calls[0][0].data.adReview;
  expect(read).toHaveBeenCalledWith(
    expect.objectContaining({ currency: "EUR" }),
  );
  lock.mockRejectedValueOnce(new Error("busy"));
  expect(await weeklySearchPacket(cuso, now)).toContain("could not be checked");
  expect(update).toHaveBeenCalledTimes(1);
  await weeklySearchPacket(cuso, now);
  expect(lock).toHaveBeenLastCalledWith(cuso.projectId, expect.any(Function));
  expect(update.mock.calls[1][0].where.adReview).toEqual({ equals: previous });
});
it("accepts a saved currency with different casing and denies a changed currency", async () => {
  const now = new Date();
  read.mockResolvedValueOnce({ ...report, currency: "usd" });
  await weeklySearchPacket(cuso, new Date(now.getTime() - 86400000));
  const decide = () =>
    decideCmoAdChange(target, {
      reviewId: update.mock.calls.at(-1)?.[0].data.adReview.id,
      index: 0,
      decision: "apply",
    });
  await expect(decide()).rejects.toThrow(/currency changed/);
  expect(apply).not.toHaveBeenCalled();
  read.mockResolvedValueOnce({ ...report, currency: "eur" });
  await weeklySearchPacket(cuso, now);
  await decide();
  expect(apply).toHaveBeenCalledTimes(1);
});
it("fails closed on stale, over-budget and forged proposals", async () => {
  await weeklySearchPacket(cuso, new Date());
  const request = {
    reviewId: update.mock.calls[0][0].data.adReview.id,
    decision: "apply" as const,
    index: 0,
  };
  expect(
    adDecisionSchema.safeParse({ ...request, campaignId: "other" }).success,
  ).toBe(false);
  await expect(
    decideCmoAdChange(target, { ...request, index: 4 }),
  ).rejects.toThrow(/expired/);
  room.mockRejectedValueOnce(new Error("cap"));
  await expect(decideCmoAdChange(target, request)).rejects.toThrow("cap");
  expect(apply).not.toHaveBeenCalled();
  expect(update).toHaveBeenCalledTimes(1);
});
it("continues the weekly report when Google is unavailable", async () => {
  read.mockRejectedValueOnce(new Error("down"));
  expect(await weeklySearchPacket(cuso, new Date())).toContain(
    "could not be checked",
  );
  expect(update).not.toHaveBeenCalled();
});
