import {
  CoworkerGrantStatus,
  CoworkerSpendPolicy,
  TaskSpendApprovalRail,
  TaskSpendApprovalReason,
  TaskSpendApprovalStatus,
  TaskStatus,
  VendorTrustTier,
} from "@sokosumi/database";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CoworkerAuthenticationContext } from "@/middleware/auth";
import { testNetworkScope } from "@/test-fixtures/network-scope";

const {
  prismaTransactionMock,
  prismaApprovalUpdateManyMock,
  prismaApprovalFindFirstMock,
  createNotificationMock,
} = vi.hoisted(() => ({
  prismaTransactionMock: vi.fn(),
  prismaApprovalUpdateManyMock: vi.fn().mockResolvedValue({ count: 0 }),
  prismaApprovalFindFirstMock: vi.fn().mockResolvedValue(null),
  createNotificationMock: vi.fn().mockResolvedValue({ created: true }),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $transaction: prismaTransactionMock,
    taskSpendApproval: {
      updateMany: prismaApprovalUpdateManyMock,
      findFirst: prismaApprovalFindFirstMock,
    },
  },
}));

vi.mock("@/helpers/notifications", () => ({
  createNotification: createNotificationMock,
}));

vi.mock("@/helpers/task-notifications", () => ({
  dispatchTaskNotification: vi.fn().mockResolvedValue(undefined),
}));

import {
  assertCoworkerGrantActiveForSpend,
  assertCoworkerGrantNotBlocked,
  enforceCoworkerSpendGuard,
  preflightCoworkerSpendGuard,
} from "./coworker-spend-guard";

const CENTS = 10_000_000_000n;
const scope = testNetworkScope();

const thirdPartyAuth: CoworkerAuthenticationContext = {
  actor: "coworker",
  coworkerId: "cow_tp",
  vendorId: "vendor_tp",
  trustTier: VendorTrustTier.THIRD_PARTY,
  legacyUnrestricted: false,
};

function makeMainTx(overrides: Record<string, unknown> = {}) {
  return {
    $executeRaw: vi.fn().mockResolvedValue(1),
    $queryRaw: vi.fn().mockResolvedValue([{ spent24h: 0n, spent30d: 0n }]),
    coworkerGrant: {
      findUnique: vi.fn().mockResolvedValue(null),
    },
    task: {
      findUnique: vi.fn().mockResolvedValue({
        id: "tsk_1",
        ownerId: "user_1",
        organizationId: null,
        workspaceId: "ws_1",
        status: TaskStatus.RUNNING,
        maxCents: null,
        autoApproveSpendWithinCap: false,
      }),
    },
    workspace: {
      findFirst: vi.fn().mockResolvedValue({ id: "ws_1" }),
    },
    taskSpendApproval: {
      findUnique: vi.fn().mockResolvedValue(null),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    ...overrides,
  } as unknown as Parameters<typeof enforceCoworkerSpendGuard>[0]["tx"];
}

describe("enforceCoworkerSpendGuard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("bypasses non-restricted coworkers (FIRST_PARTY or legacyUnrestricted)", async () => {
    const tx = makeMainTx();
    const res = await enforceCoworkerSpendGuard({
      guard: {
        authContext: {
          ...thirdPartyAuth,
          trustTier: VendorTrustTier.FIRST_PARTY,
        },
        workspaceId: "ws_1",
        taskId: "tsk_1",
        rail: TaskSpendApprovalRail.JOB,
        agentId: "agent_1",
      },
      scope,
      quotedCents: 5n * CENTS,
      tx,
    });
    expect(res.consumeApprovalId).toBeNull();
    expect(tx.coworkerGrant.findUnique).not.toHaveBeenCalled();
  });

  it("rejects paused and NONE spend policy grants immediately", async () => {
    const tx = makeMainTx();
    vi.mocked(tx.coworkerGrant.findUnique).mockResolvedValueOnce({
      id: "g_1",
      status: CoworkerGrantStatus.GRANTED,
      pausedAt: new Date(),
      expiresAt: null,
      scopes: ["credits.spend_agents"],
      spendPolicy: CoworkerSpendPolicy.CAPPED,
    } as never);
    await expect(
      enforceCoworkerSpendGuard({
        guard: {
          authContext: thirdPartyAuth,
          workspaceId: "ws_1",
          taskId: "tsk_1",
          rail: TaskSpendApprovalRail.JOB,
          agentId: "agent_1",
        },
        scope,
        quotedCents: 2n * CENTS,
        tx,
      }),
    ).rejects.toMatchObject({
      status: 403,
      cause: { kind: CORE_API_ERROR_KINDS.COWORKER_GRANT_PAUSED },
    });

    vi.mocked(tx.coworkerGrant.findUnique).mockResolvedValueOnce({
      id: "g_1",
      status: CoworkerGrantStatus.GRANTED,
      pausedAt: null,
      expiresAt: null,
      scopes: ["credits.spend_agents"],
      spendPolicy: CoworkerSpendPolicy.NONE,
    } as never);
    await expect(
      enforceCoworkerSpendGuard({
        guard: {
          authContext: thirdPartyAuth,
          workspaceId: "ws_1",
          taskId: "tsk_1",
          rail: TaskSpendApprovalRail.JOB,
          agentId: "agent_1",
        },
        scope,
        quotedCents: 2n * CENTS,
        tx,
      }),
    ).rejects.toMatchObject({
      status: 403,
      cause: { kind: CORE_API_ERROR_KINDS.COWORKER_SPEND_DISABLED },
    });
  });

  it("parks a TaskSpendApproval in a committed side-tx under APPROVE_EACH and rejects duplicates", async () => {
    const sideTx = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn().mockResolvedValue([]),
      taskSpendApproval: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        findFirst: vi.fn().mockResolvedValueOnce(null),
        create: vi.fn().mockResolvedValueOnce({
          id: "apr_1",
          quotedCents: 35_000_000_000n,
          reason: TaskSpendApprovalReason.APPROVE_EACH,
        }),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: vi.fn().mockResolvedValueOnce({ id: "tsk_1" }),
      },
      taskEvent: {
        create: vi.fn().mockResolvedValueOnce({ id: "evt_1" }),
      },
    };
    prismaTransactionMock.mockImplementation(
      async (cb: (t: unknown) => unknown) => cb(sideTx),
    );

    const tx = makeMainTx();
    await expect(
      enforceCoworkerSpendGuard({
        guard: {
          authContext: thirdPartyAuth,
          workspaceId: "ws_1",
          taskId: "tsk_1",
          rail: TaskSpendApprovalRail.MASUMI_PAYMENT,
          agentId: "agent_1",
        },
        scope,
        quotedCents: 35_000_000_000n,
        tx,
      }),
    ).rejects.toMatchObject({
      status: 403,
      cause: {
        kind: CORE_API_ERROR_KINDS.SPEND_APPROVAL_REQUIRED,
        extensions: { approvalId: "apr_1" },
      },
    });
    expect(sideTx.task.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "tsk_1", status: TaskStatus.RUNNING, archivedAt: null },
        data: { status: TaskStatus.APPROVAL_REQUIRED },
      }),
    );

    // Duplicate while pending throws spend_approval_pending
    prismaApprovalFindFirstMock.mockResolvedValueOnce({
      id: "apr_1",
      idempotencyKey: "other_key",
      expiresAt: new Date(Date.now() + 60_000),
    });
    await expect(
      enforceCoworkerSpendGuard({
        guard: {
          authContext: thirdPartyAuth,
          workspaceId: "ws_1",
          taskId: "tsk_1",
          rail: TaskSpendApprovalRail.MASUMI_PAYMENT,
          agentId: "agent_1",
          idempotencyKey: "new_key",
        },
        scope,
        quotedCents: 35_000_000_000n,
        tx,
      }),
    ).rejects.toMatchObject({
      status: 403,
      cause: {
        kind: CORE_API_ERROR_KINDS.SPEND_APPROVAL_PENDING,
        extensions: { approvalId: "apr_1" },
      },
    });
  });

  it("allows opt-in Task autoApproveSpendWithinCap within task.maxCents even under APPROVE_EACH", async () => {
    const queryRawMock = vi
      .fn()
      // 2 FOR UPDATE locks
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      // getCoworkerRollingSpendCents
      .mockResolvedValueOnce([{ spent24h: 0n, spent30d: 0n }])
      // getTaskCoworkerSpentCents
      .mockResolvedValueOnce([{ spent: 2n * CENTS }]);

    const tx = makeMainTx({
      $queryRaw: queryRawMock,
      task: {
        findUnique: vi.fn().mockResolvedValue({
          id: "tsk_1",
          maxCents: 10n * CENTS,
          autoApproveSpendWithinCap: true,
        }),
      },
    });

    const result = await enforceCoworkerSpendGuard({
      guard: {
        authContext: thirdPartyAuth,
        workspaceId: "ws_1",
        taskId: "tsk_1",
        rail: TaskSpendApprovalRail.JOB,
        agentId: "agent_1",
      },
      scope,
      quotedCents: 5n * CENTS,
      tx,
    });

    expect(result.consumeApprovalId).toBeNull();
  });

  it("refuses autoApproveSpendWithinCap bypass under APPROVE_EACH when no explicit cap exists", async () => {
    const sideTx = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn().mockResolvedValue([]),
      taskSpendApproval: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        findFirst: vi.fn().mockResolvedValueOnce(null),
        create: vi.fn().mockResolvedValueOnce({
          id: "apr_uncapped",
          quotedCents: 5n * CENTS,
          reason: TaskSpendApprovalReason.APPROVE_EACH,
        }),
      },
      task: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: vi.fn().mockResolvedValueOnce({ id: "tsk_1" }),
      },
      taskEvent: {
        create: vi.fn().mockResolvedValueOnce({ id: "evt_uncapped" }),
      },
    };
    prismaTransactionMock.mockImplementationOnce(
      async (cb: (t: unknown) => unknown) => cb(sideTx),
    );

    const tx = makeMainTx({
      task: {
        findUnique: vi.fn().mockResolvedValue({
          id: "tsk_1",
          maxCents: null,
          autoApproveSpendWithinCap: true,
        }),
      },
    });

    await expect(
      enforceCoworkerSpendGuard({
        guard: {
          authContext: thirdPartyAuth,
          workspaceId: "ws_1",
          taskId: "tsk_1",
          rail: TaskSpendApprovalRail.X402_JOB,
          agentId: "agent_1",
        },
        scope,
        quotedCents: 5n * CENTS,
        tx,
      }),
    ).rejects.toMatchObject({
      status: 403,
      cause: {
        kind: CORE_API_ERROR_KINDS.SPEND_APPROVAL_REQUIRED,
        extensions: { approvalId: "apr_uncapped" },
      },
    });
  });

  it("assertCoworkerGrantNotBlocked blocks paused/revoked coworkers on VERIFIED x402 replay but allows spendPolicy=NONE", async () => {
    const tx = makeMainTx();
    vi.mocked(tx.coworkerGrant.findUnique).mockResolvedValueOnce({
      id: "g_paused",
      status: CoworkerGrantStatus.GRANTED,
      pausedAt: new Date("2026-12-01T00:00:00Z"),
      expiresAt: null,
      scopes: [],
      spendPolicy: CoworkerSpendPolicy.CAPPED,
    } as never);
    await expect(
      assertCoworkerGrantNotBlocked({
        authContext: thirdPartyAuth,
        workspaceId: "ws_1",
        network: "mainnet",
        tx,
      }),
    ).rejects.toMatchObject({
      status: 403,
      cause: { kind: CORE_API_ERROR_KINDS.COWORKER_GRANT_PAUSED },
    });

    vi.mocked(tx.coworkerGrant.findUnique).mockResolvedValueOnce({
      id: "g_none",
      status: CoworkerGrantStatus.GRANTED,
      pausedAt: null,
      expiresAt: null,
      scopes: [],
      spendPolicy: CoworkerSpendPolicy.NONE,
    } as never);
    await expect(
      assertCoworkerGrantNotBlocked({
        authContext: thirdPartyAuth,
        workspaceId: "ws_1",
        network: "mainnet",
        tx,
      }),
    ).resolves.toBeUndefined();
  });

  it("validates APPROVED voucher and rejects tampered agentId or higher quote", async () => {
    const future = new Date(Date.now() + 3_600_000);
    const tx = makeMainTx({
      $queryRaw: vi.fn().mockResolvedValue([{ id: "apr_ok" }]),
    });
    vi.mocked(tx.coworkerGrant.findUnique).mockResolvedValueOnce({
      id: "g_cap",
      status: CoworkerGrantStatus.GRANTED,
      pausedAt: null,
      expiresAt: null,
      scopes: ["credits.spend_agents"],
      spendPolicy: CoworkerSpendPolicy.APPROVE_EACH,
      maxPerChargeCents: null,
      maxDailyCents: 10n * CENTS,
      maxMonthlyCents: null,
    } as never);
    vi.mocked(tx.taskSpendApproval.findUnique).mockResolvedValueOnce({
      id: "apr_ok",
      taskId: "tsk_1",
      coworkerId: "cow_tp",
      workspaceId: "ws_1",
      network: "mainnet",
      rail: TaskSpendApprovalRail.JOB,
      agentId: "agent_1",
      quotedCents: 5n * CENTS,
      status: TaskSpendApprovalStatus.APPROVED,
      expiresAt: future,
    } as never);

    const ok = await enforceCoworkerSpendGuard({
      guard: {
        authContext: thirdPartyAuth,
        workspaceId: "ws_1",
        taskId: "tsk_1",
        rail: TaskSpendApprovalRail.JOB,
        agentId: "agent_1",
        approvalId: "apr_ok",
      },
      scope,
      quotedCents: 5n * CENTS,
      tx,
    });
    expect(ok.consumeApprovalId).toBe("apr_ok");
    expect(ok.capAlertCheck).toMatchObject({
      grantId: "g_cap",
      network: "mainnet",
      maxDailyCents: 10n * CENTS,
      spent24hAfterCents: 5n * CENTS,
    });

    // Tampered agentId fails with spend_approval_invalid
    vi.mocked(tx.taskSpendApproval.findUnique).mockResolvedValueOnce({
      id: "apr_bad",
      taskId: "tsk_1",
      coworkerId: "cow_tp",
      workspaceId: "ws_1",
      network: "mainnet",
      rail: TaskSpendApprovalRail.JOB,
      agentId: "agent_1",
      quotedCents: 5n * CENTS,
      status: TaskSpendApprovalStatus.APPROVED,
      expiresAt: future,
    } as never);

    await expect(
      enforceCoworkerSpendGuard({
        guard: {
          authContext: thirdPartyAuth,
          workspaceId: "ws_1",
          taskId: "tsk_1",
          rail: TaskSpendApprovalRail.JOB,
          agentId: "agent_evil",
          approvalId: "apr_bad",
        },
        scope,
        quotedCents: 5n * CENTS,
        tx,
      }),
    ).rejects.toMatchObject({
      status: 403,
      cause: { kind: CORE_API_ERROR_KINDS.SPEND_APPROVAL_INVALID },
    });

    // Higher quoted price than approved fails with spend_approval_invalid
    vi.mocked(tx.taskSpendApproval.findUnique).mockResolvedValueOnce({
      id: "apr_price",
      taskId: "tsk_1",
      coworkerId: "cow_tp",
      workspaceId: "ws_1",
      network: "mainnet",
      rail: TaskSpendApprovalRail.JOB,
      agentId: "agent_1",
      quotedCents: 5n * CENTS,
      status: TaskSpendApprovalStatus.APPROVED,
      expiresAt: future,
    } as never);

    await expect(
      enforceCoworkerSpendGuard({
        guard: {
          authContext: thirdPartyAuth,
          workspaceId: "ws_1",
          taskId: "tsk_1",
          rail: TaskSpendApprovalRail.JOB,
          agentId: "agent_1",
          approvalId: "apr_price",
        },
        scope,
        quotedCents: 6n * CENTS,
        tx,
      }),
    ).rejects.toMatchObject({
      status: 403,
      cause: { kind: CORE_API_ERROR_KINDS.SPEND_APPROVAL_INVALID },
    });
  });

  it("blocks paused, revoked, or NONE third-party coworkers before x402 outbound fetches or PENDING re-signs", async () => {
    const tx = makeMainTx();
    vi.mocked(tx.coworkerGrant.findUnique).mockResolvedValueOnce({
      id: "g_paused",
      status: CoworkerGrantStatus.GRANTED,
      pausedAt: new Date("2026-12-01T00:00:00Z"),
      expiresAt: null,
      scopes: ["credits.spend_agents"],
      spendPolicy: CoworkerSpendPolicy.CAPPED,
    } as never);
    await expect(
      assertCoworkerGrantActiveForSpend({
        authContext: thirdPartyAuth,
        workspaceId: "ws_1",
        network: "mainnet",
        tx,
      }),
    ).rejects.toMatchObject({
      status: 403,
      cause: { kind: CORE_API_ERROR_KINDS.COWORKER_GRANT_PAUSED },
    });

    vi.mocked(tx.coworkerGrant.findUnique).mockResolvedValueOnce({
      id: "g_none",
      status: CoworkerGrantStatus.GRANTED,
      pausedAt: null,
      expiresAt: null,
      scopes: [],
      spendPolicy: CoworkerSpendPolicy.NONE,
    } as never);
    await expect(
      assertCoworkerGrantActiveForSpend({
        authContext: thirdPartyAuth,
        workspaceId: "ws_1",
        network: "mainnet",
        tx,
      }),
    ).rejects.toMatchObject({
      status: 403,
      cause: { kind: CORE_API_ERROR_KINDS.COWORKER_SPEND_DISABLED },
    });
  });

  it("preflightCoworkerSpendGuard parks approval and throws before x402 signing without debiting", async () => {
    const preflightTx = makeMainTx();
    vi.mocked(preflightTx.coworkerGrant.findUnique).mockResolvedValueOnce({
      id: "g_approve",
      status: CoworkerGrantStatus.GRANTED,
      pausedAt: null,
      expiresAt: null,
      scopes: ["credits.spend_agents"],
      spendPolicy: CoworkerSpendPolicy.APPROVE_EACH,
    } as never);

    prismaTransactionMock
      .mockImplementationOnce(async (fn) => await fn(preflightTx))
      .mockImplementationOnce(
        async (fn) =>
          await fn({
            $executeRaw: vi.fn().mockResolvedValue(0),
            taskSpendApproval: {
              create: vi.fn().mockResolvedValue({ id: "apr_x402_preflight" }),
            },
            task: {
              updateMany: vi.fn().mockResolvedValue({ count: 1 }),
              findUniqueOrThrow: vi.fn().mockResolvedValue({
                id: "tsk_1",
                ownerId: "user_1",
                assigneeUserId: null,
                name: "Research",
                projectId: null,
                workspaceId: "ws_1",
                project: null,
                assignee: { name: "ThirdParty" },
                assigneeSokoBot: null,
              }),
            },
            taskEvent: {
              create: vi.fn().mockResolvedValue({ id: "evt_1" }),
            },
          }),
      );

    await expect(
      preflightCoworkerSpendGuard({
        guard: {
          authContext: thirdPartyAuth,
          workspaceId: "ws_1",
          taskId: "tsk_1",
          rail: TaskSpendApprovalRail.X402_JOB,
          agentId: "agent_x402",
          agentName: "Bazaar API",
          idempotencyKey: "x402-key-1",
        },
        scope,
        quotedCents: 2n * CENTS,
      }),
    ).rejects.toMatchObject({
      status: 403,
      cause: {
        kind: CORE_API_ERROR_KINDS.SPEND_APPROVAL_REQUIRED,
        extensions: {
          approvalId: "apr_x402_preflight",
          reason: TaskSpendApprovalReason.APPROVE_EACH.toLowerCase(),
        },
      },
    });
  });

  it("blocks explicit grant lacking credits.spend_agents scope even under UNLIMITED", async () => {
    const tx = makeMainTx();
    vi.mocked(tx.coworkerGrant.findUnique).mockResolvedValueOnce({
      id: "g_collab_only",
      status: CoworkerGrantStatus.GRANTED,
      pausedAt: null,
      expiresAt: null,
      scopes: ["tasks.collaborate"],
      spendPolicy: CoworkerSpendPolicy.UNLIMITED,
    } as never);

    await expect(
      enforceCoworkerSpendGuard({
        guard: {
          authContext: thirdPartyAuth,
          workspaceId: "ws_1",
          taskId: "tsk_1",
          rail: TaskSpendApprovalRail.JOB,
          agentId: "agent_1",
        },
        scope,
        quotedCents: 2n * CENTS,
        tx,
      }),
    ).rejects.toMatchObject({
      status: 403,
      cause: { kind: CORE_API_ERROR_KINDS.COWORKER_SPEND_DISABLED },
    });
  });

  it("rejects an APPROVE_EACH voucher when rolling daily cap was subsequently exhausted", async () => {
    const tx = makeMainTx();
    vi.mocked(tx.coworkerGrant.findUnique).mockResolvedValueOnce({
      id: "g_cap",
      status: CoworkerGrantStatus.GRANTED,
      pausedAt: null,
      expiresAt: null,
      scopes: ["tasks.collaborate", "credits.spend_agents"],
      spendPolicy: CoworkerSpendPolicy.APPROVE_EACH,
      maxPerChargeCents: null,
      maxDailyCents: 10n * CENTS,
      maxMonthlyCents: null,
    } as never);
    // 9 credits already spent in 24h; trying to redeem 5-credit APPROVE_EACH voucher exceeds daily cap.
    vi.mocked(tx.$queryRaw)
      .mockResolvedValueOnce([{ spent24h: 9n * CENTS, spent30d: 9n * CENTS }])
      .mockResolvedValueOnce([{ taskSpent: 0n }])
      .mockResolvedValueOnce([{ id: "apr_each_1" }]);
    vi.mocked(tx.taskSpendApproval.findUnique).mockResolvedValueOnce({
      id: "apr_each_1",
      status: TaskSpendApprovalStatus.APPROVED,
      expiresAt: new Date(Date.now() + 60_000),
      taskId: "tsk_1",
      coworkerId: thirdPartyAuth.coworkerId,
      workspaceId: "ws_1",
      network: "mainnet",
      rail: TaskSpendApprovalRail.JOB,
      agentId: "agent_1",
      quotedCents: 5n * CENTS,
      reason: TaskSpendApprovalReason.APPROVE_EACH,
      overageCents: null,
    } as never);

    await expect(
      enforceCoworkerSpendGuard({
        guard: {
          authContext: thirdPartyAuth,
          workspaceId: "ws_1",
          taskId: "tsk_1",
          rail: TaskSpendApprovalRail.JOB,
          agentId: "agent_1",
          approvalId: "apr_each_1",
        },
        scope,
        quotedCents: 5n * CENTS,
        tx,
      }),
    ).rejects.toMatchObject({
      status: 403,
      cause: { kind: CORE_API_ERROR_KINDS.SPEND_APPROVAL_INVALID },
    });
  });

  it("authorizes a moved Task against its billing workspace grant rather than destination workspace", async () => {
    const tx = makeMainTx({
      task: {
        findUnique: vi.fn().mockResolvedValue({
          id: "tsk_moved",
          ownerId: "user_1",
          organizationId: "org_billing",
          workspaceId: "ws_destination",
          maxCents: null,
          autoApproveSpendWithinCap: false,
        }),
      },
      workspace: {
        findFirst: vi.fn().mockResolvedValue({ id: "ws_billing" }),
      },
    });
    vi.mocked(tx.coworkerGrant.findUnique).mockImplementation((async (args: {
      where: { coworkerId_workspaceId: { workspaceId: string } };
    }) => {
      const wsId = args.where.coworkerId_workspaceId.workspaceId;
      if (wsId === "ws_billing") {
        return {
          id: "g_billing",
          status: CoworkerGrantStatus.GRANTED,
          pausedAt: null,
          expiresAt: null,
          scopes: ["tasks.collaborate", "credits.spend_agents"],
          spendPolicy: CoworkerSpendPolicy.NONE,
        };
      }
      return {
        id: "g_dest",
        status: CoworkerGrantStatus.GRANTED,
        pausedAt: null,
        expiresAt: null,
        scopes: ["tasks.collaborate", "credits.spend_agents"],
        spendPolicy: CoworkerSpendPolicy.UNLIMITED,
      };
    }) as never);

    await expect(
      enforceCoworkerSpendGuard({
        guard: {
          authContext: thirdPartyAuth,
          workspaceId: "ws_destination",
          taskId: "tsk_moved",
          rail: TaskSpendApprovalRail.JOB,
          agentId: "agent_1",
        },
        scope,
        quotedCents: 2n * CENTS,
        tx,
      }),
    ).rejects.toMatchObject({
      status: 403,
      cause: { kind: CORE_API_ERROR_KINDS.COWORKER_SPEND_DISABLED },
    });
  });

  it("rejects PENDING grants even when scopes and spendPolicy would otherwise allow spend", async () => {
    const tx = makeMainTx();
    const pendingGrant = {
      id: "g_pending",
      status: CoworkerGrantStatus.PENDING,
      pausedAt: null,
      expiresAt: null,
      scopes: ["tasks.collaborate", "credits.spend_agents"],
      spendPolicy: CoworkerSpendPolicy.UNLIMITED,
    } as never;

    vi.mocked(tx.coworkerGrant.findUnique).mockResolvedValueOnce(pendingGrant);
    await expect(
      assertCoworkerGrantActiveForSpend({
        authContext: thirdPartyAuth,
        workspaceId: "ws_1",
        network: "mainnet",
        tx,
      }),
    ).rejects.toMatchObject({
      status: 403,
      cause: { kind: CORE_API_ERROR_KINDS.COWORKER_SPEND_DISABLED },
    });

    vi.mocked(tx.coworkerGrant.findUnique).mockResolvedValueOnce(pendingGrant);
    await expect(
      enforceCoworkerSpendGuard({
        guard: {
          authContext: thirdPartyAuth,
          workspaceId: "ws_1",
          taskId: "tsk_1",
          rail: TaskSpendApprovalRail.JOB,
          agentId: "agent_1",
        },
        scope,
        quotedCents: 2n * CENTS,
        tx,
      }),
    ).rejects.toMatchObject({
      status: 403,
      cause: { kind: CORE_API_ERROR_KINDS.COWORKER_SPEND_DISABLED },
    });
  });

  it("retries preflightCoworkerSpendGuard in canonical lock order when a Task moves concurrently and the new workspace grant lock is contended", async () => {
    const activeGrant = {
      id: "g_active",
      status: CoworkerGrantStatus.GRANTED,
      pausedAt: null,
      expiresAt: null,
      scopes: ["tasks.collaborate", "credits.spend_agents"],
      spendPolicy: CoworkerSpendPolicy.CAPPED,
      maxPerChargeCents: null,
      maxDailyCents: 50n * CENTS,
      maxMonthlyCents: null,
    } as never;

    const tx1 = makeMainTx();
    vi.mocked(tx1.task.findUnique)
      .mockResolvedValueOnce({
        id: "tsk_1",
        ownerId: "user_1",
        organizationId: null,
        workspaceId: "ws_b",
        status: TaskStatus.RUNNING,
        archivedAt: null,
        assigneeId: "cow_tp",
        maxCents: null,
        autoApproveSpendWithinCap: false,
      } as never)
      .mockResolvedValueOnce({
        id: "tsk_1",
        ownerId: "user_1",
        organizationId: null,
        workspaceId: "ws_a",
        status: TaskStatus.RUNNING,
        archivedAt: null,
        assigneeId: "cow_tp",
        maxCents: null,
        autoApproveSpendWithinCap: false,
      } as never);
    // Non-blocking tryLock on ws_a reports contention -> triggers relock retry.
    vi.mocked(tx1.$queryRaw).mockResolvedValueOnce([{ locked: false }]);

    const tx2 = makeMainTx();
    vi.mocked(tx2.task.findUnique).mockResolvedValue({
      id: "tsk_1",
      ownerId: "user_1",
      organizationId: null,
      workspaceId: "ws_a",
      status: TaskStatus.RUNNING,
      archivedAt: null,
      assigneeId: "cow_tp",
      maxCents: null,
      autoApproveSpendWithinCap: false,
    } as never);
    vi.mocked(tx2.coworkerGrant.findUnique).mockResolvedValue(activeGrant);
    vi.mocked(tx2.$queryRaw)
      .mockResolvedValueOnce([{ spent24h: 0n, spent30d: 0n }])
      .mockResolvedValueOnce([{ taskSpent: 0n }]);

    prismaTransactionMock
      .mockImplementationOnce((fn: (tx: unknown) => Promise<unknown>) =>
        fn(tx1),
      )
      .mockImplementationOnce((fn: (tx: unknown) => Promise<unknown>) =>
        fn(tx2),
      );

    await expect(
      preflightCoworkerSpendGuard({
        guard: {
          authContext: thirdPartyAuth,
          workspaceId: "ws_b",
          taskId: "tsk_1",
          rail: TaskSpendApprovalRail.X402_JOB,
          agentId: "agent_1",
        },
        scope,
        quotedCents: 2n * CENTS,
      }),
    ).resolves.toBeUndefined();

    expect(prismaTransactionMock).toHaveBeenCalledTimes(2);
    // Attempt 2 acquired ws_1, ws_a (sorted) BEFORE task lock (3 advisory locks).
    expect(tx2.$executeRaw).toHaveBeenCalledTimes(3);
  });

  it("throws 409 conflict without blocking out-of-order when enforceCoworkerSpendGuard hits a contended concurrent workspace move", async () => {
    const tx = makeMainTx();
    vi.mocked(tx.task.findUnique)
      .mockResolvedValueOnce({
        id: "tsk_1",
        ownerId: "user_1",
        organizationId: null,
        workspaceId: "ws_1",
        status: TaskStatus.RUNNING,
        archivedAt: null,
        assigneeId: "cow_tp",
        maxCents: null,
        autoApproveSpendWithinCap: false,
      } as never)
      .mockResolvedValueOnce({
        id: "tsk_1",
        ownerId: "user_1",
        organizationId: null,
        workspaceId: "ws_0",
        status: TaskStatus.RUNNING,
        archivedAt: null,
        assigneeId: "cow_tp",
        maxCents: null,
        autoApproveSpendWithinCap: false,
      } as never);
    vi.mocked(tx.$queryRaw).mockResolvedValueOnce([{ locked: false }]);

    await expect(
      enforceCoworkerSpendGuard({
        guard: {
          authContext: thirdPartyAuth,
          workspaceId: "ws_1",
          taskId: "tsk_1",
          rail: TaskSpendApprovalRail.JOB,
          agentId: "agent_1",
        },
        scope,
        quotedCents: 2n * CENTS,
        tx,
      }),
    ).rejects.toMatchObject({
      status: 409,
    });
  });
});
