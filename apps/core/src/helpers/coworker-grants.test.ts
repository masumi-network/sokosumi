import {
  CoworkerGrantStatus,
  CoworkerSpendPolicy,
  type Prisma,
  TaskScheduleState,
  TaskSpendApprovalStatus,
  TaskStatus,
  ThirdPartyCoworkerTaskPolicy,
  VendorTrustTier,
} from "@sokosumi/database";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { describe, expect, it, vi } from "vitest";
import { testNetworkScope } from "@/test-fixtures/network-scope";
import {
  assertWorkspaceThirdPartyTaskAddAllowed,
  boundTaskCapForActor,
  ceilCentsToCleanStep,
  computeSuggestedTaskCapCents,
  pauseCoworkerGrant,
  revokeCoworkerGrant,
  upsertCoworkerGrant,
} from "./coworker-grants";

const CENTS_PER_CREDIT = 10_000_000_000n;

function makeTx(overrides: Record<string, unknown> = {}) {
  return {
    $executeRaw: vi.fn().mockResolvedValue(1),
    coworker: {
      findFirst: vi.fn(),
    },
    workspace: {
      findUnique: vi.fn(),
    },
    coworkerGrant: {
      findUnique: vi.fn(),
      create: vi.fn(),
      upsert: vi.fn(),
      update: vi.fn(),
    },
    taskSpendApproval: {
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    taskSchedule: {
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    task: {
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    ...overrides,
  } as unknown as Prisma.TransactionClient;
}

describe("coworker-grants", () => {
  describe("ceilCentsToCleanStep & computeSuggestedTaskCapCents", () => {
    it("rounds uplifted historical peak to clean credit steps", () => {
      // 3.5 credits * 1.25 = 4.375 -> 4.5 credits
      expect(ceilCentsToCleanStep(43_750_000_000n)).toBe(45_000_000_000n);
      // 11 credits -> 12 credits (step of 1 for 5..25)
      expect(ceilCentsToCleanStep(111_000_000_000n)).toBe(120_000_000_000n);
      // 31 credits -> 35 credits (step of 5 for 25..100)
      expect(ceilCentsToCleanStep(310_000_000_000n)).toBe(350_000_000_000n);
      // 112 credits -> 120 credits (step of 10 for >100)
      expect(ceilCentsToCleanStep(1_120_000_000_000n)).toBe(1_200_000_000_000n);
    });

    it("suggests workspace history max +25%, falling back to defaultTaskMaxCents then 10 credits", async () => {
      const scope = testNetworkScope();
      const withHistory = await computeSuggestedTaskCapCents(
        {
          coworkerId: "cow_1",
          workspaceId: "ws_1",
          defaultTaskMaxCents: 20n * CENTS_PER_CREDIT,
          networkScope: scope,
        },
        {
          $queryRaw: vi
            .fn()
            .mockResolvedValue([{ maxCharge: 8n * CENTS_PER_CREDIT }]),
        } as unknown as Prisma.TransactionClient,
      );
      // 8 * 1.25 = 10 credits
      expect(withHistory).toBe(10n * CENTS_PER_CREDIT);

      const fallbackGrantDefault = await computeSuggestedTaskCapCents(
        {
          coworkerId: "cow_1",
          workspaceId: "ws_1",
          defaultTaskMaxCents: 25n * CENTS_PER_CREDIT,
          networkScope: scope,
        },
        {
          $queryRaw: vi.fn().mockResolvedValue([{ maxCharge: null }]),
        } as unknown as Prisma.TransactionClient,
      );
      expect(fallbackGrantDefault).toBe(25n * CENTS_PER_CREDIT);

      const fallbackGlobalDefault = await computeSuggestedTaskCapCents(
        {
          coworkerId: "cow_1",
          workspaceId: "ws_1",
          defaultTaskMaxCents: null,
          networkScope: scope,
        },
        {
          $queryRaw: vi.fn().mockResolvedValue([{ maxCharge: 0n }]),
        } as unknown as Prisma.TransactionClient,
      );
      expect(fallbackGlobalDefault).toBe(10n * CENTS_PER_CREDIT);
    });
  });

  describe("upsertCoworkerGrant", () => {
    it("rejects credits.charge_usage for THIRD_PARTY vendors with 422", async () => {
      const tx = makeTx();
      vi.mocked(tx.coworker.findFirst).mockResolvedValueOnce({
        id: "cow_tp",
        vendor: { trustTier: VendorTrustTier.THIRD_PARTY },
      } as never);

      await expect(
        upsertCoworkerGrant(
          {
            coworkerId: "cow_tp",
            workspaceId: "ws_1",
            actorUserId: "user_1",
            status: CoworkerGrantStatus.GRANTED,
            scopes: ["tasks.collaborate", "credits.charge_usage"],
            spendPolicy: CoworkerSpendPolicy.APPROVE_EACH,
          },
          tx,
        ),
      ).rejects.toMatchObject({
        status: 422,
        cause: { kind: CORE_API_ERROR_KINDS.COWORKER_BILLING_NOT_ALLOWED },
      });
      expect(tx.coworkerGrant.upsert).not.toHaveBeenCalled();
    });

    it("allows credits.charge_usage for VERIFIED vendors", async () => {
      const tx = makeTx();
      vi.mocked(tx.coworker.findFirst).mockResolvedValueOnce({
        id: "cow_v",
        vendor: { trustTier: VendorTrustTier.VERIFIED },
      } as never);
      vi.mocked(tx.coworkerGrant.upsert).mockResolvedValueOnce({
        id: "grant_1",
      } as never);

      await upsertCoworkerGrant(
        {
          coworkerId: "cow_v",
          workspaceId: "ws_1",
          actorUserId: "user_1",
          status: CoworkerGrantStatus.GRANTED,
          scopes: ["credits.charge_usage"],
          spendPolicy: CoworkerSpendPolicy.CAPPED,
        },
        tx,
      );

      expect(tx.coworkerGrant.upsert).toHaveBeenCalledTimes(1);
    });
  });

  describe("assertWorkspaceThirdPartyTaskAddAllowed", () => {
    it("blocks all third-party assignments under BLOCK_THIRD_PARTY", async () => {
      const tx = makeTx();
      vi.mocked(tx.coworker.findFirst).mockResolvedValueOnce({
        id: "cow_tp",
        legacyUnrestricted: false,
        vendor: { trustTier: VendorTrustTier.THIRD_PARTY },
      } as never);
      vi.mocked(tx.workspace.findUnique).mockResolvedValueOnce({
        thirdPartyCoworkerTaskPolicy:
          ThirdPartyCoworkerTaskPolicy.BLOCK_THIRD_PARTY,
      } as never);
      vi.mocked(tx.coworkerGrant.findUnique).mockResolvedValueOnce(null);

      await expect(
        assertWorkspaceThirdPartyTaskAddAllowed(
          { workspaceId: "ws_1", coworkerId: "cow_tp", actorKind: "user" },
          tx,
        ),
      ).rejects.toMatchObject({
        status: 403,
        cause: { kind: CORE_API_ERROR_KINDS.THIRD_PARTY_COWORKER_BLOCKED },
      });
    });

    it("blocks Soko Bot and coworkers from auto-adding a non-granted third-party coworker even under APPROVE_EACH_TASK", async () => {
      const tx = makeTx();
      vi.mocked(tx.coworker.findFirst).mockResolvedValue({
        id: "cow_tp",
        legacyUnrestricted: false,
        vendor: { trustTier: VendorTrustTier.THIRD_PARTY },
      } as never);
      vi.mocked(tx.workspace.findUnique).mockResolvedValue({
        thirdPartyCoworkerTaskPolicy:
          ThirdPartyCoworkerTaskPolicy.APPROVE_EACH_TASK,
      } as never);
      vi.mocked(tx.coworkerGrant.findUnique).mockResolvedValue(null);

      await expect(
        assertWorkspaceThirdPartyTaskAddAllowed(
          { workspaceId: "ws_1", coworkerId: "cow_tp", actorKind: "soko_bot" },
          tx,
        ),
      ).rejects.toMatchObject({
        status: 403,
        cause: { kind: CORE_API_ERROR_KINDS.THIRD_PARTY_COWORKER_BLOCKED },
      });

      await expect(
        assertWorkspaceThirdPartyTaskAddAllowed(
          { workspaceId: "ws_1", coworkerId: "cow_tp", actorKind: "coworker" },
          tx,
        ),
      ).rejects.toMatchObject({
        status: 403,
        cause: { kind: CORE_API_ERROR_KINDS.THIRD_PARTY_COWORKER_BLOCKED },
      });
    });

    it("rejects paused and revoked grants with specific error kinds", async () => {
      const tx = makeTx();
      vi.mocked(tx.coworker.findFirst).mockResolvedValue({
        id: "cow_tp",
        legacyUnrestricted: false,
        vendor: { trustTier: VendorTrustTier.THIRD_PARTY },
      } as never);
      vi.mocked(tx.workspace.findUnique).mockResolvedValue({
        thirdPartyCoworkerTaskPolicy:
          ThirdPartyCoworkerTaskPolicy.APPROVE_EACH_TASK,
      } as never);

      vi.mocked(tx.coworkerGrant.findUnique).mockResolvedValueOnce({
        status: CoworkerGrantStatus.GRANTED,
        pausedAt: new Date("2026-12-01T00:00:00Z"),
        expiresAt: null,
      } as never);
      await expect(
        assertWorkspaceThirdPartyTaskAddAllowed(
          { workspaceId: "ws_1", coworkerId: "cow_tp", actorKind: "user" },
          tx,
        ),
      ).rejects.toMatchObject({
        status: 403,
        cause: { kind: CORE_API_ERROR_KINDS.COWORKER_GRANT_PAUSED },
      });

      vi.mocked(tx.coworkerGrant.findUnique).mockResolvedValueOnce({
        status: CoworkerGrantStatus.REVOKED,
        pausedAt: null,
        expiresAt: null,
      } as never);
      await expect(
        assertWorkspaceThirdPartyTaskAddAllowed(
          { workspaceId: "ws_1", coworkerId: "cow_tp", actorKind: "user" },
          tx,
        ),
      ).rejects.toMatchObject({
        status: 403,
        cause: { kind: CORE_API_ERROR_KINDS.COWORKER_GRANT_REVOKED },
      });
    });

    it("requires GRANTED status under GRANTED_COWORKERS policy", async () => {
      const tx = makeTx();
      vi.mocked(tx.coworker.findFirst).mockResolvedValue({
        id: "cow_tp",
        legacyUnrestricted: false,
        vendor: { trustTier: VendorTrustTier.THIRD_PARTY },
      } as never);
      vi.mocked(tx.workspace.findUnique).mockResolvedValue({
        thirdPartyCoworkerTaskPolicy:
          ThirdPartyCoworkerTaskPolicy.GRANTED_COWORKERS,
      } as never);

      vi.mocked(tx.coworkerGrant.findUnique).mockResolvedValueOnce(null);
      await expect(
        assertWorkspaceThirdPartyTaskAddAllowed(
          { workspaceId: "ws_1", coworkerId: "cow_tp", actorKind: "user" },
          tx,
        ),
      ).rejects.toMatchObject({
        status: 403,
        cause: { kind: CORE_API_ERROR_KINDS.THIRD_PARTY_COWORKER_BLOCKED },
      });

      vi.mocked(tx.coworkerGrant.findUnique).mockResolvedValueOnce({
        status: CoworkerGrantStatus.GRANTED,
        pausedAt: null,
        expiresAt: null,
      } as never);
      const allowed = await assertWorkspaceThirdPartyTaskAddAllowed(
        { workspaceId: "ws_1", coworkerId: "cow_tp", actorKind: "user" },
        tx,
      );
      expect(allowed.isThirdPartyRestricted).toBe(true);
    });
  });

  describe("pauseCoworkerGrant & revokeCoworkerGrant kill switches", () => {
    it("pauses active schedules and cancels pending spend approvals", async () => {
      const tx = makeTx();
      vi.mocked(tx.coworker.findFirst).mockResolvedValue({
        id: "cow_tp",
      } as never);
      vi.mocked(tx.coworkerGrant.findUnique).mockResolvedValue(null);
      vi.mocked(tx.coworkerGrant.create).mockResolvedValue({
        id: "grant_1",
        status: CoworkerGrantStatus.GRANTED,
      } as never);
      vi.mocked(tx.coworkerGrant.upsert).mockResolvedValue({
        id: "grant_1",
        status: CoworkerGrantStatus.REVOKED,
      } as never);

      await pauseCoworkerGrant(
        { coworkerId: "cow_tp", workspaceId: "ws_1", actorUserId: "user_1" },
        tx,
      );
      expect(tx.taskSchedule.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { state: TaskScheduleState.PAUSED, nextRunAt: null },
        }),
      );

      vi.mocked(tx.taskSpendApproval.findMany).mockResolvedValueOnce([
        { taskId: "tsk_parked" },
      ] as never);

      await revokeCoworkerGrant(
        { coworkerId: "cow_tp", workspaceId: "ws_1", actorUserId: "user_1" },
        tx,
      );
      expect(tx.taskSpendApproval.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            coworkerId: "cow_tp",
            workspaceId: "ws_1",
            status: {
              in: [
                TaskSpendApprovalStatus.PENDING,
                TaskSpendApprovalStatus.APPROVED,
              ],
            },
          }),
          data: { status: TaskSpendApprovalStatus.CANCELED },
        }),
      );
      expect(tx.task.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: { in: ["tsk_parked"] },
            status: TaskStatus.APPROVAL_REQUIRED,
          }),
          data: { status: TaskStatus.READY },
        }),
      );
    });
  });

  describe("boundTaskCapForActor", () => {
    it("bounds non-admin cap to the strictest configured grant cap and blocks uncapped auto-approve when no ceiling exists", async () => {
      const tx = makeTx();
      vi.mocked(tx.coworkerGrant.findUnique).mockResolvedValueOnce({
        defaultTaskMaxCents: null,
        maxDailyCents: null,
        maxMonthlyCents: 20n * CENTS_PER_CREDIT,
        maxPerChargeCents: 5n * CENTS_PER_CREDIT,
      } as never);

      const bounded = await boundTaskCapForActor(
        {
          coworkerId: "cow_tp",
          billingWorkspaceId: "ws_1",
          isWorkspaceAdmin: false,
          maxCents: 50n * CENTS_PER_CREDIT,
          autoApproveSpendWithinCap: true,
        },
        tx,
      );
      expect(bounded).toBe(5n * CENTS_PER_CREDIT);

      vi.mocked(tx.coworkerGrant.findUnique).mockResolvedValueOnce({
        defaultTaskMaxCents: null,
        maxDailyCents: null,
        maxMonthlyCents: null,
        maxPerChargeCents: null,
      } as never);

      await expect(
        boundTaskCapForActor(
          {
            coworkerId: "cow_tp",
            billingWorkspaceId: "ws_1",
            isWorkspaceAdmin: false,
            maxCents: 100n * CENTS_PER_CREDIT,
            autoApproveSpendWithinCap: true,
          },
          tx,
        ),
      ).rejects.toMatchObject({ status: 403 });
    });
  });
});
