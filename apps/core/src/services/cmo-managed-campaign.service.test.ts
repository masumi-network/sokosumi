import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { zernioRequest } from "@/clients/zernio.client";
import {
  createManagedCampaign,
  listManagedCampaignDailySeries,
  listManagedCampaigns,
  resolveManagedTargeting,
  setManagedCampaignStatus,
  setManagedMonthlyCap,
} from "./cmo-managed-campaign.service";

vi.mock("@/clients/zernio.client", async (original) => ({
  ...(await original<typeof import("@/clients/zernio.client")>()),
  zernioRequest: vi.fn(),
}));

const request = vi.mocked(zernioRequest);
const accountId = "4051249478";
const campaignId = "9007199254740993";
const providerId = "674b1f0c9d2e3a4b5c6d7e90";
const endDate = "2026-12-31";
const start = {
  accountId,
  campaignId,
  status: "ACTIVE" as const,
  dailyBudget: 1.15,
  endDate,
};
const campaign = {
  id: providerId,
  platform: "google",
  platformCampaignId: campaignId,
  platformAdAccountId: accountId,
  status: "paused",
  platformStatus: "PAUSED",
  channelType: "SEARCH",
  origin: "zernio",
  reviewStatus: null,
  currency: "USD",
  budgetScheduleEnabled: false,
  budget: { type: "daily", amount: 1.15 },
  schedule: { endDate },
};
const creative = {
  accountId,
  dailyBudget: 1.15,
  idempotencyKey: "private-marketing-strategy-entry",
  tracking: true,
  name: "Shoes",
  google: {
    type: "SEARCH" as const,
    endDate,
    locationIds: ["US"],
    languageIds: ["en"],
    keywords: [{ text: "new shoes", matchType: "PHRASE" as const }],
    negativeKeywords: ["jobs"],
    maxCpc: 0.3,
    headlines: ["New shoes", "Shop today", "Try new shoes"],
    descriptions: ["Order today.", "Free shipping."],
    finalUrl:
      "https://example.com/shoes?size=9%201%2F2&utm_source=search&gclid={gclid}#blue",
  },
};
const job = {
  id: "job",
  type: "ad_create",
  status: "succeeded",
  result: {
    campaignId: providerId,
    platformCampaignId: campaignId,
    ads: [{ adId: "z-ad" }],
    managedReview: { status: "pending", reason: null },
  },
};
const metrics = {
  clicks: 4,
  impressions: 80,
  spend: 1.14,
  conversions: 0.75,
  ctr: 5,
};
const listing = { ...campaign, campaignName: "Shoes", metrics };
const page = {
  data: [listing],
  pagination: { hasMore: false, nextCursor: null },
  meta: { stale: false, backfillPending: false },
};

beforeEach(() => {
  request.mockReset();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-17T17:00:00Z"));
});
afterEach(() => vi.useRealTimers());

describe("managed Google Search", () => {
  it("creates a paused campaign, keeps the query as written, and reuses the same key on retry", async () => {
    request
      .mockResolvedValueOnce(job)
      .mockResolvedValueOnce(campaign)
      .mockResolvedValueOnce(job)
      .mockResolvedValueOnce(campaign);
    for (let i = 0; i < 2; i++) {
      await expect(createManagedCampaign(creative)).resolves.toMatchObject({
        id: campaignId,
        providerId,
      });
    }
    const [url, options] = request.mock.calls[0];
    expect(url).toBe("/ad-accounts/4051249478/ads");
    expect(options).toEqual(request.mock.calls[2][1]);
    expect(options).toMatchObject({
      method: "POST",
      idempotencyKey: expect.any(String),
      body: {
        campaignStatus: "PAUSED",
        adSetStatus: "ACTIVE",
        adStatus: "ACTIVE",
        countries: ["US"],
        languages: ["en"],
        locationTargetingType: "presence",
        manualCpc: { maxCpc: 0.3 },
        budgetAmount: 1.15,
        endDate,
        keywords: [{ text: "new shoes", matchType: "phrase" }],
        negativeKeywords: [{ text: "jobs", matchType: "phrase" }],
        linkUrl: expect.stringMatching(
          /^https:\/\/example\.com\/shoes\?size=9%201%2F2&utm_source=search&gclid=\{gclid\}&utm_medium=cpc&utm_campaign=cmo-[a-f0-9]+#blue$/,
        ),
      },
    });
    expect(JSON.stringify(options?.body)).not.toContain(
      creative.idempotencyKey,
    );
  });

  it("leaves URLs untouched unless tracking was requested", async () => {
    request.mockResolvedValueOnce(job).mockResolvedValueOnce(campaign);
    await createManagedCampaign({ ...creative, tracking: false });
    expect(request.mock.calls[0][1]?.body).toMatchObject({
      linkUrl: creative.google.finalUrl,
    });
  });

  it("refuses ambiguous places and never falls back to default targeting", async () => {
    request.mockResolvedValueOnce({
      results: [
        {
          id: "1",
          name: "Portland",
          type: "city",
          path: ["Maine", "United States"],
        },
        {
          id: "2",
          name: "Portland",
          type: "city",
          path: ["Oregon", "United States"],
        },
      ],
    });
    await expect(
      resolveManagedTargeting(accountId, { location: "Portland" }),
    ).rejects.toThrow();
    await expect(
      createManagedCampaign({
        ...creative,
        google: { ...creative.google, locationIds: [] },
      }),
    ).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([
    { platformAdAccountId: "9999999999" },
    { platform: "meta" },
    { origin: "external" },
    { currency: "EUR" },
    { budget: { amount: 1.16, type: "daily" } },
    { budget: { amount: 1.15, type: "daily", sharedBudgetId: "123" } },
    { budgetScheduleEnabled: true },
    { platformStatus: "REMOVED" },
    { schedule: null },
    { schedule: { endDate: "2027-01-01" } },
    { reviewStatus: "rejected" },
  ])("blocks unsafe starts against %o", async (change) => {
    request.mockResolvedValueOnce({ ...campaign, ...change });
    await expect(setManagedCampaignStatus(start)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("pauses immediately if activation confirms a different budget", async () => {
    request
      .mockResolvedValueOnce(campaign)
      .mockResolvedValueOnce({
        ...campaign,
        status: "active",
        platformStatus: "ENABLED",
        budget: { amount: 2, type: "daily" },
      })
      .mockResolvedValueOnce(campaign);
    await expect(
      setManagedCampaignStatus({ ...start, providerId }),
    ).rejects.toThrow("paused");
    expect(
      request.mock.calls.slice(1).map(([, options]) => options?.body),
    ).toEqual([{ status: "active" }, { status: "paused" }]);
  });

  it("cannot use an aggregate workspace account to access results", async () => {
    await expect(listManagedCampaigns("all", "LAST_7_DAYS")).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it("excludes ended campaigns from the active daily total even when the Google switch stayed enabled", async () => {
    request.mockResolvedValueOnce(page).mockResolvedValueOnce({
      ...campaign,
      platformStatus: "ENABLED",
      schedule: { endDate: "2026-12-16" },
    });
    const [row] = await listManagedCampaigns(accountId, "LAST_7_DAYS");
    expect(row.status).toBe("ENDED");
  });

  it("reports an unavailable rate when impressions are zero", async () => {
    request
      .mockResolvedValueOnce({
        ...page,
        data: [
          { ...listing, metrics: { ...metrics, impressions: 0, clicks: 0 } },
        ],
      })
      .mockResolvedValueOnce(campaign);
    const [row] = await listManagedCampaigns(accountId, "LAST_7_DAYS");
    expect(row.ctr).toBeNull();
    expect(row.cpc).toBeNull();
  });

  it("still lets the owner pause a rejected or expired campaign", async () => {
    const expired = {
      ...campaign,
      status: "active",
      platformStatus: "ENABLED",
      reviewStatus: "rejected",
      schedule: null,
    };
    request.mockResolvedValueOnce(expired).mockResolvedValueOnce(campaign);
    await setManagedCampaignStatus({ accountId, campaignId, status: "PAUSED" });
    expect(request).toHaveBeenLastCalledWith(
      `/campaigns/${providerId}`,
      expect.objectContaining({ method: "PATCH", body: { status: "paused" } }),
    );
  });

  it("sends integer cents and rejects an unconfirmed cap", async () => {
    await expect(setManagedMonthlyCap(accountId, 99)).rejects.toThrow();
    await expect(setManagedMonthlyCap(accountId, 125.5)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    request.mockResolvedValueOnce({
      platformAdAccountId: accountId,
      platform: "googleads",
      monthlyCapCents: 750,
    });
    await expect(setManagedMonthlyCap(accountId, 500)).rejects.toThrow();
    expect(request.mock.calls[0][1]?.body).toEqual({ monthlyCapCents: 500 });
  });

  it("reads each page, computes CTR as a ratio and preserves native ids as strings", async () => {
    request
      .mockResolvedValueOnce({
        ...page,
        data: [],
        pagination: { hasMore: true, nextCursor: "p+2" },
      })
      .mockResolvedValueOnce(page)
      .mockResolvedValueOnce(campaign);
    const rows = await listManagedCampaigns(accountId, "LAST_7_DAYS");
    expect(request.mock.calls[1][0]).toContain("cursor=p%2B2");
    expect(rows).toMatchObject([
      {
        id: campaignId,
        providerId,
        dailyBudget: 1.15,
        objective: "SEARCH",
        ctr: 0.05,
        conversions: 0.75,
        status: "PAUSED",
      },
    ]);
  });

  it("keeps unavailable conversions distinct from a measured zero", async () => {
    request
      .mockResolvedValueOnce({
        ...page,
        data: [
          {
            ...listing,
            daily: [
              { ...metrics, date: "2026-12-16", conversions: undefined },
              { ...metrics, date: "2026-12-15", conversions: 0 },
            ],
          },
        ],
      })
      .mockResolvedValueOnce(campaign);
    const [series] = await listManagedCampaignDailySeries(accountId);
    expect(series.days[0]).not.toHaveProperty("conversionsMissing");
    expect(series.days[1]).toMatchObject({
      incomplete: true,
      conversionsMissing: true,
    });
  });

  it("reports 14 complete days with gaps distinct from measured zero and no partial current day", async () => {
    request
      .mockResolvedValueOnce({
        ...page,
        data: [
          {
            ...listing,
            daily: [
              { ...metrics, date: "2026-12-16", conversions: 0.125 },
              { ...metrics, date: "2026-12-17" },
              { ...metrics, date: "2026-12-03", clicks: 0, impressions: 0 },
            ],
          },
        ],
      })
      .mockResolvedValueOnce(campaign);
    const [series] = await listManagedCampaignDailySeries(accountId);
    expect(request.mock.calls[0][0]).toContain("fromDate=2026-12-03");
    expect(request.mock.calls[0][0]).toContain("toDate=2026-12-16");
    expect(series).toMatchObject({
      campaignId,
      status: "PAUSED",
      objective: "SEARCH",
      days: [
        { date: "2026-12-03", impressions: 0 },
        { date: "2026-12-16", conversions: 0.125 },
      ],
    });
    expect(series.missingDates).toHaveLength(12);
    expect(series.missingDates[0]).toBe("2026-12-04");
  });
});
