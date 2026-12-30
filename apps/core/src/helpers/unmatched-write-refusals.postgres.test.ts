/**
 * Money and access paths whose guarded write stops matching between the read
 * and the write. They must refuse or skip on Prisma 7, which throws, and on
 * Prisma 8, which answers null.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/helpers/unmatched-write-refusals.postgres.test.ts
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  captureException: vi.fn(),
  retrieveCustomer: vi.fn(),
  zernioRequest: vi.fn(),
  manageEnrollment: vi.fn(),
  dailyAdBudget: vi.fn(),
  listFiles: vi.fn(),
  readyAccount: vi.fn(),
  reserveAd: vi.fn(),
  createCampaign: vi.fn(),
  setStatus: vi.fn(),
  warn: vi.fn(),
  createUserCustomer: vi.fn(),
  createOrganizationCustomer: vi.fn(),
  createAdminInvoice: vi.fn(),
}));

vi.mock("@/lib/evlog", async (original) => ({
  ...(await original<typeof import("@/lib/evlog")>()),
  recordCoreWarning: mocks.warn,
}));
vi.mock("@sentry/node", async (original) => ({
  ...(await original<typeof import("@sentry/node")>()),
  captureException: mocks.captureException,
}));
vi.mock("@/clients/stripe.client", () => ({
  stripeClient: {
    retrieveCustomer: mocks.retrieveCustomer,
    createUserCustomer: mocks.createUserCustomer,
    createOrganizationCustomer: mocks.createOrganizationCustomer,
    createAdminInvoice: mocks.createAdminInvoice,
    isInvoicePaymentReturned: async () => false,
    getBaseCreditTopUpPrice: async () => ({ id: "price", currency: "eur" }),
    getAccountId: async () => "acct",
  },
}));
vi.mock("@/services/stripe-customer-billing.service", () => ({
  stripeCustomerBillingService: {
    getUserBillingDetails: async () => ({ address: { country: "DE" } }),
    getOrganizationBillingDetailsById: async () => ({
      address: { country: "DE" },
    }),
  },
}));
vi.mock("@/clients/zernio.client", () => ({
  zernioRequest: mocks.zernioRequest,
}));
vi.mock("@/services/cmo-managed-enrollment.service", () => ({
  manageEnrollment: mocks.manageEnrollment,
}));
vi.mock("@/services/cmo-ad-budget.service", () => ({
  dailyAdBudget: mocks.dailyAdBudget,
  requireAdBudgetRoom: vi.fn(),
  roundBudget: (value: number) => value,
}));
vi.mock("@/services/cmo-managed-account.service", async (original) => ({
  ...(await original<
    typeof import("@/services/cmo-managed-account.service")
  >()),
  readyManagedAccount: mocks.readyAccount,
}));
vi.mock("@/services/marketing-strategy.service", () => ({
  listMarketingStrategyFiles: mocks.listFiles,
}));
vi.mock("@/services/cmo-managed-campaign.service", () => ({
  createManagedCampaign: mocks.createCampaign,
  resolveManagedTargeting: async () => ({ locationIds: ["2276"] }),
  setManagedCampaignStatus: mocks.setStatus,
}));
vi.mock("@/services/cmo-managed-spend.service", () => ({
  reserveAd: mocks.reserveAd,
  requireNoReversal: vi.fn(),
  stopManagedSpend: vi.fn(),
}));

import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { refreshEnrollment } from "@/services/cmo-managed-account.service";
import { launchSearch } from "@/services/cmo-search-ads.service";
import { invoiceAdminService } from "@/services/invoice-admin.service";
import { refundJob } from "@/services/job-refund";
import { handleCustomerCreatedEvent } from "@/services/stripe-customer-created.service";
import {
  provisionOrganizationStripeCustomer,
  provisionUserStripeCustomer,
} from "@/services/stripe-customer-provision.service";
import { handleInvoicePaidEvent } from "@/services/stripe-invoice-credit.service";
import { markOutOfCreditsTasksAsToppedUp } from "@/services/task-topup.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

describe.skipIf(!enabled)("writes that match no row", () => {
  const userId = randomUUID();
  let workspaceId: string;
  let projectId: string;

  beforeEach(async () => {
    vi.resetAllMocks();
    if (workspaceId) return;
    await prisma.user.create({
      data: {
        id: userId,
        name: "Unmatched write fixture",
        email: `${userId}@example.test`,
        emailVerified: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    ({ id: workspaceId } = await prisma.workspace.create({
      data: { userId },
    }));
    ({ id: projectId } = await prisma.project.create({
      data: { workspaceId, name: "Unmatched write fixture" },
    }));
  });

  afterAll(async () => {
    await prisma.task.deleteMany({ where: { workspaceId } });
    await prisma.cmoAdReservation.deleteMany({
      where: { account: { projectId } },
    });
    await prisma.cmoManagedAds.deleteMany({ where: { projectId } });
    await prisma.marketingStrategy.deleteMany({ where: { projectId } });
    await prisma.fileResource.deleteMany({ where: { workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("skips a task that left OUT_OF_CREDITS before the top-up wrote it", async () => {
    const task = await prisma.task.create({
      data: {
        name: "Raced task",
        ownerId: userId,
        workspaceId,
        status: "OUT_OF_CREDITS",
      },
    });
    const notice = await prisma.notification.create({
      data: {
        userId,
        kind: "TASK",
        referenceId: task.id,
        eventId: randomUUID(),
        messageKey: "Notifications.Task.outOfCredits",
        messageParams: "{}",
      },
    });
    await prisma.$transaction(async (tx) => {
      await markOutOfCreditsTasksAsToppedUp({
        organizationId: null,
        userId,
        tx: {
          task: {
            findMany: async (args: Parameters<typeof tx.task.findMany>[0]) => {
              const found = await tx.task.findMany(args);
              await tx.task.update({
                where: { id: task.id },
                data: { status: "CANCELED" },
              });
              return found;
            },
            update: tx.task.update.bind(tx.task),
          },
          notification: tx.notification,
        } as unknown as typeof tx,
      });
    });
    const after = await prisma.task.findUniqueOrThrow({
      where: { id: task.id },
      include: { events: true },
    });
    expect(after.status).toBe("CANCELED");
    expect(after.events).toEqual([]);
    expect(
      await prisma.notification.findUniqueOrThrow({ where: { id: notice.id } }),
    ).toMatchObject({ isRead: false });
  });

  it.each(["user", "organization"])(
    "acknowledges a new Stripe customer whose %s is gone",
    async (customerType) => {
      const id = randomUUID();
      await expect(
        handleCustomerCreatedEvent({
          id: `cus_${id}`,
          metadata: { customerType, userId: id, organizationId: id },
        } as never),
      ).resolves.toBeUndefined();
      expect(mocks.warn).toHaveBeenCalled();
    },
  );

  it.each(["user", "organization"])(
    "grants nothing on an invoice whose %s is gone",
    async (customerType) => {
      const id = randomUUID();
      mocks.retrieveCustomer.mockResolvedValue({
        id: `cus_${id}`,
        metadata: { customerType, userId: id, organizationId: id },
      });
      await handleInvoicePaidEvent({
        id: `in_${id}`,
        customer: `cus_${id}`,
        amount_paid: 100,
        lines: { data: [] },
      } as never);
      expect(mocks.captureException).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({
          extra: expect.objectContaining({ reason: "owner_gone_p2025" }),
        }),
      );
    },
  );

  it("rolls a job refund back when the job row is gone", async () => {
    const jobId = randomUUID();
    const scope = createNetworkScope("mainnet");
    await expect(
      scope.netTransactionOnce(
        (tx) =>
          refundJob(scope, jobId, {
            job: {
              // The row the refund read, deleted before it links the refund.
              findUnique: async () => ({
                refundedTransaction: null,
                transaction: {
                  amount: -100n,
                  userId,
                  organizationId: null,
                  creditConsumptions: [],
                },
              }),
              update: tx.job.update.bind(tx.job),
            },
            transaction: tx.transaction,
          } as never),
        { timeout: 10_000 },
      ),
    ).rejects.toMatchObject({ code: "P2025" });
    expect(
      await scope.netTransactionOnce(
        (tx) => tx.creditBucket.count({ where: { referenceId: jobId } }),
        { timeout: 10_000 },
      ),
    ).toBe(0);
  });

  it.each([
    ["user", provisionUserStripeCustomer, mocks.createUserCustomer],
    [
      "organization",
      provisionOrganizationStripeCustomer,
      mocks.createOrganizationCustomer,
    ],
  ])(
    "reports a new Stripe customer it cannot save on a gone %s",
    async (_, provision, create) => {
      const id = randomUUID();
      create.mockResolvedValue({ id: `cus_${id}` });
      await expect(
        provision({ id, name: "Gone", email: "gone@example.test", slug: id }),
      ).rejects.toMatchObject({ code: "P2025" });
      expect(mocks.captureException).toHaveBeenCalled();
    },
  );

  it.each(["user", "organization"] as const)(
    "creates no admin invoice for a %s deleted while Stripe answered",
    async (targetType) => {
      const id = randomUUID();
      const email = `${id}@example.test`;
      const createdAt = new Date();
      if (targetType === "user") {
        await prisma.user.create({
          data: {
            id,
            name: "Gone",
            email,
            emailVerified: false,
            createdAt,
            updatedAt: createdAt,
          },
        });
      } else {
        await prisma.organization.create({
          data: { id, name: "Gone", slug: id, createdAt },
        });
      }
      const remove = async () => {
        if (targetType === "user") {
          await prisma.user.delete({ where: { id } });
        } else {
          await prisma.organization.delete({ where: { id } });
        }
        return { id: `cus_${id}` };
      };
      mocks.createUserCustomer.mockImplementation(remove);
      mocks.createOrganizationCustomer.mockImplementation(remove);
      mocks.createAdminInvoice.mockResolvedValue({
        id: "in",
        amount_due: 100,
      });

      await expect(
        invoiceAdminService.createInvoice({
          target: { targetType, targetId: id },
          credits: 10,
          grantedByUserId: "admin_1",
          ttlDays: null,
          priceId: null,
        }),
      ).rejects.toMatchObject({ code: "P2025" });
      expect(mocks.createAdminInvoice).not.toHaveBeenCalled();
    },
  );

  it("refuses a managed ad account that changed while Zernio answered", async () => {
    const account = await prisma.cmoManagedAds.create({ data: { projectId } });
    const cuso = { projectId, websiteUrl: "https://example.test" } as never;
    const refresh = () =>
      refreshEnrollment(cuso, account, {
        action: "apply",
      } as never);
    const read = () =>
      prisma.cmoManagedAds.findUniqueOrThrow({ where: { id: account.id } });

    mocks.zernioRequest.mockImplementation(async () => {
      await prisma.cmoManagedAds.update({
        where: { id: account.id },
        data: { profileId: "first" },
      });
      return { id: "second" };
    });
    await expect(refresh()).rejects.toMatchObject({ code: "P2025" });
    expect(mocks.manageEnrollment).not.toHaveBeenCalled();
    expect((await read()).profileId).toBe("first");

    mocks.zernioRequest.mockResolvedValue({ id: "profile" });
    await prisma.cmoManagedAds.update({
      where: { id: account.id },
      data: { profileId: null },
    });
    mocks.manageEnrollment.mockImplementation(async (input) => {
      await prisma.cmoManagedAds.update({
        where: { id: account.id },
        data: { platformAdAccountId: "theirs" },
      });
      await input.save({ platformAdAccountId: "ours" });
      return { status: "ready" };
    });
    await expect(refresh()).rejects.toMatchObject({ code: "P2025" });
    expect((await read()).platformAdAccountId).toBe("theirs");
    await prisma.cmoManagedAds.delete({ where: { id: account.id } });
  });

  it("does not start a search ad another launch already linked", async () => {
    await prisma.cmoManagedAds.deleteMany({ where: { projectId } });
    const account = await prisma.cmoManagedAds.create({
      data: { projectId, platformAdAccountId: "google-1" },
    });
    const strategy = await prisma.marketingStrategy.create({
      data: { projectId, plan: {} },
    });
    const file = await prisma.fileResource.create({
      data: {
        workspaceId,
        sourceKind: "DRIVE_UPLOAD",
        sourceScope: "USER",
        sourceId: randomUUID(),
        displayName: "ad",
        normalizedName: "ad",
      },
    });
    const searchAd = {
      keywords: ["internet"],
      headlines: ["Fast internet"],
      descriptions: ["Internet over the air."],
      finalUrl: "https://example.test",
      location: "Germany",
      language: "de",
    };
    const piece = await prisma.marketingStrategyFile.create({
      data: {
        marketingStrategyId: strategy.id,
        entryId: "g1",
        fileResourceId: file.id,
        searchAd,
      },
    });
    const hold = await prisma.cmoAdReservation.create({
      data: {
        accountId: account.id,
        strategyId: strategy.id,
        entryId: "g1",
        dailyCents: 500,
        reservedCents: 500,
        endDate: "2030-01-01",
      },
    });
    mocks.dailyAdBudget.mockResolvedValue({
      approved: strategy,
      perDay: 5,
      plan: { calendar: [{ id: "g1", title: "Ad", status: "planned" }] },
    });
    mocks.listFiles.mockResolvedValue(new Map([["g1", { searchAd }]]));
    mocks.readyAccount.mockResolvedValue(account);
    mocks.reserveAd.mockResolvedValue(hold);
    mocks.createCampaign.mockImplementation(async () => {
      await prisma.marketingStrategyFile.update({
        where: { id: piece.id },
        data: { adCampaignId: "other" },
      });
      return { id: "mine", providerId: "provider", reviewStatus: "approved" };
    });

    await expect(
      launchSearch({ projectId, userId, entryId: "g1" }, {
        projectId,
      } as never),
    ).rejects.toMatchObject({ code: "P2025" });
    expect(mocks.setStatus).not.toHaveBeenCalled();
    expect(
      await prisma.cmoAdReservation.findUniqueOrThrow({
        where: { id: hold.id },
      }),
    ).toMatchObject({ campaignId: null, providerId: null });
  });
});
