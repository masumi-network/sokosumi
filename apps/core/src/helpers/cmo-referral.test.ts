import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  applyPolarSubscriptionFreeMonthMock,
  extendPolarSubscriptionBillingPeriodMock,
  prismaMock,
  envMock,
} = vi.hoisted(() => ({
  applyPolarSubscriptionFreeMonthMock: vi.fn(),
  extendPolarSubscriptionBillingPeriodMock: vi.fn(),
  envMock: {
    CMO_WAITLIST_TABLE_ID: "01a111e2-9c09-7180-9552-44161a45e89d",
    CMO_WEBSITE_BASE_URL: "https://www.cmo.xyz",
    CMO_VIP_FREE_MONTH_DISCOUNT_ID: "FREEMONTH",
  },
  prismaMock: {
    dataTable: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    tableColumn: {
      create: vi.fn(),
      findMany: vi.fn(),
    },
    tableRow: {
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
    },
    member: {
      findMany: vi.fn(),
    },
    polarSubscription: {
      findFirst: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/config/env", () => ({ getEnv: () => envMock }));
vi.mock("@/lib/db/prisma", () => ({ default: prismaMock }));
vi.mock("@/clients/polar.client", () => ({
  applyPolarSubscriptionFreeMonth: applyPolarSubscriptionFreeMonthMock,
  extendPolarSubscriptionBillingPeriod:
    extendPolarSubscriptionBillingPeriodMock,
}));

import {
  claimCmoReferral,
  getOrCreateCmoReferral,
  rewardCmoReferrerForPaidOrder,
} from "./cmo-waitlist";

const COLS = [
  { id: "c_email", name: "Email" },
  { id: "c_url", name: "URL" },
  { id: "c_name", name: "Name" },
  { id: "c_status", name: "Status" },
  { id: "c_ref", name: "Referral Code" },
  { id: "c_ref_by", name: "Referred By" },
  { id: "c_card", name: "Cuso Card" },
  { id: "c_x", name: "Shared on X" },
  { id: "c_bonus", name: "Bonus Spots" },
  { id: "c_vip", name: "VIP Token" },
  { id: "c_inv_by", name: "Invited By" },
  { id: "c_inv_role", name: "Inviter Role" },
  { id: "c_inv_avatar", name: "Inviter Avatar" },
  { id: "c_vip_note", name: "VIP Note" },
  { id: "c_claimed", name: "Claimed User ID" },
  { id: "c_referrer", name: "Referrer User ID" },
  { id: "c_rewarded", name: "Referral Rewarded Order ID" },
];

const TABLE = {
  id: envMock.CMO_WAITLIST_TABLE_ID,
  archivedAt: null,
  columns: COLS,
};

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.dataTable.findUnique.mockResolvedValue(TABLE);
  prismaMock.$transaction.mockImplementation((run) => run(prismaMock));
});

describe("CMO in-app referrals", () => {
  it("provisions a pricing share URL and counts invited + rewarded friends", async () => {
    const now = new Date("2026-12-01T10:00:00Z");
    prismaMock.user.findUnique.mockResolvedValue({
      email: "alice@acme.io",
      emailVerified: true,
      name: "Alice",
    });
    prismaMock.tableRow.findMany.mockResolvedValue([
      {
        id: "r1",
        values: {
          c_email: "alice@acme.io",
          c_status: "registered",
          c_ref: "cmo_alice123",
          c_claimed: "user-alice",
        },
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "r2",
        values: {
          c_email: "bob@beta.io",
          c_status: "registered",
          c_ref_by: "cmo_alice123",
          c_referrer: "user-alice",
          c_claimed: "user-bob",
          c_rewarded: "order_paid_1",
        },
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "r3",
        values: {
          c_email: "carol@gamma.io",
          c_status: "registered",
          c_ref_by: "cmo_alice123",
          c_referrer: "user-alice",
          c_claimed: "user-carol",
        },
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const summary = await getOrCreateCmoReferral("user-alice");
    expect(summary).toEqual({
      referralCode: "cmo_alice123",
      shareUrl: "https://www.cmo.xyz/pricing?ref=cmo_alice123",
      referralsCount: 2,
      rewardedCount: 1,
    });
  });

  it("claims a referral for a recipient, unlocks VIP free month, and blocks self-referral", async () => {
    const now = new Date("2026-12-01T10:00:00Z");
    prismaMock.tableRow.findMany.mockResolvedValue([
      {
        id: "r1",
        values: {
          c_email: "alice@acme.io",
          c_status: "registered",
          c_ref: "cmo_alice123",
          c_claimed: "user-alice",
        },
        createdAt: now,
        updatedAt: now,
      },
    ]);

    prismaMock.user.findUnique.mockResolvedValueOnce({
      email: "alice@acme.io",
      emailVerified: true,
      name: "Alice",
    });
    await expect(
      claimCmoReferral("user-alice", "cmo_alice123"),
    ).rejects.toThrow("You cannot use your own referral link");

    prismaMock.user.findUnique.mockResolvedValueOnce({
      email: "bob@beta.io",
      emailVerified: true,
      name: "Bob",
    });
    prismaMock.tableRow.create.mockResolvedValue({ id: "r2" });

    const claimed = await claimCmoReferral("user-bob", "cmo_alice123");
    expect(claimed).toEqual({ claimed: true, alreadyClaimed: false });
    expect(prismaMock.tableRow.create).toHaveBeenCalledWith({
      data: {
        tableId: TABLE.id,
        values: expect.objectContaining({
          c_email: "bob@beta.io",
          c_status: "registered",
          c_ref_by: "cmo_alice123",
          c_referrer: "user-alice",
          c_claimed: "user-bob",
          c_vip: expect.stringMatching(/^vip_/),
        }),
      },
    });
  });

  it("rewards a monthly referrer via Polar free-month discount once per recipient", async () => {
    const now = new Date("2026-12-01T10:00:00Z");
    prismaMock.tableRow.findMany.mockResolvedValue([
      {
        id: "r2",
        values: {
          c_email: "bob@beta.io",
          c_status: "registered",
          c_ref_by: "cmo_alice123",
          c_referrer: "user-alice",
          c_claimed: "user-bob",
        },
        createdAt: now,
        updatedAt: now,
      },
    ]);
    prismaMock.member.findMany.mockResolvedValue([{ organizationId: "org-1" }]);
    prismaMock.polarSubscription.findFirst.mockResolvedValue({
      polarSubscriptionId: "sub_alice",
      interval: "month",
      currentPeriodEnd: new Date("2027-01-01T00:00:00Z"),
    });
    applyPolarSubscriptionFreeMonthMock.mockResolvedValue(true);

    const res = await rewardCmoReferrerForPaidOrder({
      recipientUserId: "user-bob",
      polarOrderId: "order_bob_1",
    });

    expect(res).toEqual({ rewarded: true, method: "discount" });
    expect(prismaMock.tableRow.update).toHaveBeenCalledWith({
      where: { id: "r2" },
      data: {
        values: expect.objectContaining({ c_rewarded: "order_bob_1" }),
        version: { increment: 1 },
      },
    });
    expect(applyPolarSubscriptionFreeMonthMock).toHaveBeenCalledWith(
      "sub_alice",
      "FREEMONTH",
    );
  });

  it("extends a yearly referrer's billing period by 1 month", async () => {
    const now = new Date("2026-12-01T10:00:00Z");
    const periodEnd = new Date("2027-06-15T00:00:00Z");
    prismaMock.tableRow.findMany.mockResolvedValue([
      {
        id: "r2",
        values: {
          c_status: "registered",
          c_referrer: "user-alice",
          c_claimed: "user-bob",
        },
        createdAt: now,
        updatedAt: now,
      },
    ]);
    prismaMock.member.findMany.mockResolvedValue([{ organizationId: "org-1" }]);
    prismaMock.polarSubscription.findFirst.mockResolvedValue({
      polarSubscriptionId: "sub_alice_yr",
      interval: "year",
      currentPeriodEnd: periodEnd,
    });
    extendPolarSubscriptionBillingPeriodMock.mockResolvedValue(true);

    const res = await rewardCmoReferrerForPaidOrder({
      recipientUserId: "user-bob",
      polarOrderId: "order_bob_2",
    });

    expect(res).toEqual({ rewarded: true, method: "period_extension" });
    expect(applyPolarSubscriptionFreeMonthMock).not.toHaveBeenCalled();
    expect(extendPolarSubscriptionBillingPeriodMock).toHaveBeenCalledWith(
      "sub_alice_yr",
      new Date("2027-07-15T00:00:00.000Z"),
    );
  });

  describe("when Polar gives no free month", () => {
    const now = new Date("2026-12-01T10:00:00Z");
    let rows: Array<{ id: string; values: Record<string, string> }>;
    const reward = () =>
      rewardCmoReferrerForPaidOrder({
        recipientUserId: "user-bob",
        polarOrderId: "order_bob_3",
      });

    beforeEach(() => {
      rows = [
        { id: "r1", values: { c_claimed: "user-alice" } },
        {
          id: "r2",
          values: { c_referrer: "user-alice", c_claimed: "user-bob" },
        },
      ];
      prismaMock.tableRow.findMany.mockImplementation(async () =>
        rows.map((row) => ({
          ...row,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
        })),
      );
      prismaMock.tableRow.update.mockImplementation(async ({ where, data }) => {
        const row = rows.find((r) => r.id === where.id);
        if (row) row.values = data.values;
      });
      prismaMock.member.findMany.mockResolvedValue([
        { organizationId: "org-1" },
      ]);
    });

    it("gives nothing else after an error, which may hide an applied discount", async () => {
      prismaMock.polarSubscription.findFirst.mockResolvedValue({
        polarSubscriptionId: "sub_alice",
        interval: "month",
        currentPeriodEnd: now,
      });
      applyPolarSubscriptionFreeMonthMock.mockRejectedValue(
        new Error("timed out"),
      );

      await expect(reward()).rejects.toThrow("timed out");
      await expect(reward()).resolves.toEqual({ rewarded: false });

      expect(applyPolarSubscriptionFreeMonthMock).toHaveBeenCalledOnce();
      expect(extendPolarSubscriptionBillingPeriodMock).not.toHaveBeenCalled();
      expect(rows.map((row) => row.values)).toEqual([
        { c_claimed: "user-alice" },
        {
          c_referrer: "user-alice",
          c_claimed: "user-bob",
          c_rewarded: "order_bob_3",
        },
      ]);
    });

    it("writes the token once when nothing was sent to Polar", async () => {
      prismaMock.polarSubscription.findFirst.mockResolvedValue({
        polarSubscriptionId: "sub_alice",
        interval: "year",
        currentPeriodEnd: now,
      });
      extendPolarSubscriptionBillingPeriodMock.mockResolvedValue(false);

      await expect(reward()).resolves.toEqual({
        rewarded: true,
        method: "signup_credit",
      });
      const token = rows[0]?.values.c_vip;
      expect(token).toMatch(/^vip_/);
      await expect(reward()).resolves.toEqual({ rewarded: false });
      expect(rows[0]?.values.c_vip).toBe(token);
      expect(extendPolarSubscriptionBillingPeriodMock).toHaveBeenCalledOnce();
    });
  });
});
