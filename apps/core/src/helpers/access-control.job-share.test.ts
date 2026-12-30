import { type Prisma, TaskStatus } from "@sokosumi/database";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvVariables } from "@/lib/hono";
import type {
  CoworkerAuthenticationContext,
  SokoBotAuthenticationContext,
  UserAuthenticationContext,
} from "@/middleware/auth";
import type { WorkspaceContext } from "@/middleware/workspace";
import { testNetworkScope } from "@/test-fixtures/network-scope";

import { requireJobShareCollaboration } from "./access-control.job-share";

const { requireJobCollaborationMock, networkUsesSharedSchemaMock } = vi.hoisted(
  () => ({
    requireJobCollaborationMock: vi.fn(),
    networkUsesSharedSchemaMock: vi.fn(() => true),
  }),
);

vi.mock("@/lib/db/network-scope", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/db/network-scope")>();
  return {
    ...actual,
    networkUsesSharedSchema: networkUsesSharedSchemaMock,
  };
});

// Only the agent branch is mocked. The human branch below runs the helper's own
// query, so the asserted `where` clause is the real policy, not a stub.
vi.mock("./access-control", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./access-control")>();

  return {
    ...actual,
    requireJobCollaboration: requireJobCollaborationMock,
  };
});

const organizationWorkspaceId = "11111111-1111-7111-8111-111111111111";
const personalWorkspaceId = "22222222-2222-7222-8222-222222222222";

function createTransactionClient() {
  return {
    $queryRaw: vi.fn(),
    job: {
      findFirst: vi.fn(),
    },
    task: {
      findFirst: vi.fn(),
    },
    sokoBot: {
      findFirst: vi.fn(),
    },
    workspace: {
      findUnique: vi.fn().mockResolvedValue({ organizationId: "org_123" }),
    },
    member: {
      findUnique: vi.fn().mockResolvedValue({ id: "member_row" }),
    },
  } as unknown as Prisma.TransactionClient;
}

const memberAuthContext: UserAuthenticationContext = {
  actor: "user",
  userId: "member_456",
  organizationId: "org_123",
  role: "user",
};

const organizationWorkspaceContext: WorkspaceContext = {
  workspaceId: organizationWorkspaceId,
  userId: null,
  organizationId: "org_123",
};

const personalWorkspaceContext: WorkspaceContext = {
  workspaceId: personalWorkspaceId,
  userId: "member_456",
  organizationId: null,
};

function varsFor(
  workspaceContext: WorkspaceContext | null,
  authContext:
    | UserAuthenticationContext
    | SokoBotAuthenticationContext
    | CoworkerAuthenticationContext = memberAuthContext,
): EnvVariables["Variables"] {
  return {
    isAuthenticated: true,
    networkScope: testNetworkScope(),
    authContext,
    workspaceContext,
  };
}

describe("requireJobShareCollaboration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    networkUsesSharedSchemaMock.mockReturnValue(true);
  });

  it("admits the owner or any member of the active workspace", async () => {
    const tx = createTransactionClient();
    vi.mocked(tx.job.findFirst).mockResolvedValueOnce({
      id: "job_123",
      ownerId: "other_member_789",
      workspaceId: organizationWorkspaceId,
      taskId: null,
    } as never);

    await expect(
      requireJobShareCollaboration(
        varsFor(organizationWorkspaceContext),
        "job_123",
        tx,
      ),
    ).resolves.toMatchObject({ id: "job_123" });

    // Owner OR workspace member, and parent Task must be readable (SOK-1046).
    expect(tx.job.findFirst).toHaveBeenCalledWith({
      where: {
        id: "job_123",
        AND: [
          {
            OR: [
              { ownerId: "member_456" },
              { workspaceId: organizationWorkspaceId },
            ],
          },
          {
            OR: [
              { taskId: null },
              {
                task: {
                  is: {
                    OR: [
                      { visibility: "PUBLIC" },
                      { visibility: "PRIVATE", ownerId: "member_456" },
                    ],
                  },
                },
              },
            ],
          },
        ],
      },
    });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it("denies a job outside the active workspace", async () => {
    const tx = createTransactionClient();
    // A job in another organization's workspace does not match the filter.
    vi.mocked(tx.job.findFirst).mockResolvedValueOnce(null);

    await expect(
      requireJobShareCollaboration(
        varsFor(organizationWorkspaceContext),
        "job_other_org",
        tx,
      ),
    ).rejects.toThrow("Job not found");
  });

  it("scopes a personal workspace to that workspace only", async () => {
    const tx = createTransactionClient();
    vi.mocked(tx.job.findFirst).mockResolvedValueOnce(null);

    await expect(
      requireJobShareCollaboration(
        varsFor(personalWorkspaceContext),
        "job_of_another_user",
        tx,
      ),
    ).rejects.toThrow("Job not found");

    expect(tx.job.findFirst).toHaveBeenCalledWith({
      where: {
        id: "job_of_another_user",
        AND: [
          {
            OR: [
              { ownerId: "member_456" },
              { workspaceId: personalWorkspaceId },
            ],
          },
          {
            OR: [
              { taskId: null },
              {
                task: {
                  is: {
                    OR: [
                      { visibility: "PUBLIC" },
                      { visibility: "PRIVATE", ownerId: "member_456" },
                    ],
                  },
                },
              },
            ],
          },
        ],
      },
    });
  });

  // API key and OAuth callers carry `organizationId: null`, so they can reach
  // this helper with no organization workspace. They must keep sharing the jobs
  // they own.
  it("falls back to ownership when there is no workspace context", async () => {
    const tx = createTransactionClient();
    vi.mocked(tx.job.findFirst).mockResolvedValueOnce({
      id: "job_123",
      ownerId: "member_456",
      workspaceId: organizationWorkspaceId,
      taskId: null,
    } as never);

    await expect(
      requireJobShareCollaboration(varsFor(null), "job_123", tx),
    ).resolves.toMatchObject({ id: "job_123" });

    expect(tx.job.findFirst).toHaveBeenCalledWith({
      where: {
        id: "job_123",
        AND: [
          {
            OR: [{ ownerId: "member_456" }],
          },
          {
            OR: [
              { taskId: null },
              {
                task: {
                  is: {
                    OR: [
                      { visibility: "PUBLIC" },
                      { visibility: "PRIVATE", ownerId: "member_456" },
                    ],
                  },
                },
              },
            ],
          },
        ],
      },
    });
  });

  it("denies sharing a job under another member's private task", async () => {
    const tx = createTransactionClient();
    vi.mocked(tx.job.findFirst).mockResolvedValueOnce(null);

    await expect(
      requireJobShareCollaboration(
        varsFor(organizationWorkspaceContext),
        "job_under_private_task",
        tx,
      ),
    ).rejects.toThrow("Job not found");
  });

  it("denies a non-owner with no workspace context", async () => {
    const tx = createTransactionClient();
    vi.mocked(tx.job.findFirst).mockResolvedValueOnce(null);

    await expect(
      requireJobShareCollaboration(varsFor(null), "job_of_another_user", tx),
    ).rejects.toThrow("Job not found");
  });

  it("lets an owner share a job outside their active workspace", async () => {
    const tx = createTransactionClient();
    vi.mocked(tx.job.findFirst).mockResolvedValueOnce({
      id: "job_123",
      ownerId: "member_456",
      workspaceId: organizationWorkspaceId,
      taskId: null,
    } as never);

    await expect(
      requireJobShareCollaboration(
        varsFor(personalWorkspaceContext),
        "job_123",
        tx,
      ),
    ).resolves.toMatchObject({ id: "job_123" });
  });

  it("denies a job whose parent task is parked", async () => {
    const tx = createTransactionClient();
    vi.mocked(tx.job.findFirst).mockResolvedValueOnce({
      id: "job_123",
      ownerId: "other_member_789",
      workspaceId: organizationWorkspaceId,
      taskId: "tsk_123",
    } as never);
    vi.mocked(tx.task.findFirst).mockResolvedValueOnce({
      status: TaskStatus.GRANT_PENDING,
    } as never);

    await expect(
      requireJobShareCollaboration(
        varsFor(organizationWorkspaceContext),
        "job_123",
        tx,
      ),
    ).rejects.toThrow();
  });

  it("allows a job whose parent task is not parked", async () => {
    const tx = createTransactionClient();
    vi.mocked(tx.job.findFirst).mockResolvedValueOnce({
      id: "job_123",
      ownerId: "other_member_789",
      workspaceId: organizationWorkspaceId,
      taskId: "tsk_123",
    } as never);
    vi.mocked(tx.task.findFirst).mockResolvedValueOnce({
      status: TaskStatus.COMPLETED,
    } as never);

    await expect(
      requireJobShareCollaboration(
        varsFor(organizationWorkspaceContext),
        "job_123",
        tx,
      ),
    ).resolves.toMatchObject({ id: "job_123" });
  });
  it("leaves Soko Bot access to the existing collaboration rules", async () => {
    const tx = createTransactionClient();
    const sokoBotAuthContext = {
      actor: "sokoBot",
      sokoBotId: "bot_123",
      userId: "member_456",
      organizationId: "org_123",
      workspaceId: organizationWorkspaceId,
    } as unknown as SokoBotAuthenticationContext;

    requireJobCollaborationMock.mockResolvedValueOnce({ id: "job_123" });

    await expect(
      requireJobShareCollaboration(
        varsFor(organizationWorkspaceContext, sokoBotAuthContext),
        "job_123",
        tx,
      ),
    ).resolves.toMatchObject({ id: "job_123" });

    // SOK-1030 widens human access only. Agent policy is unchanged.
    expect(requireJobCollaborationMock).toHaveBeenCalledWith(
      sokoBotAuthContext,
      "job_123",
      expect.objectContaining({ network: "mainnet" }),
      { sharedTx: tx },
    );
    expect(tx.job.findFirst).not.toHaveBeenCalled();
  });
  it("leaves coworker access to the existing collaboration rules", async () => {
    const tx = createTransactionClient();
    const coworkerAuthContext: CoworkerAuthenticationContext = {
      actor: "coworker",
      coworkerId: "cow_123",
      vendorId: "01960001-0001-7001-8001-000000000001",
      context: {
        userId: "member_456",
        organizationId: "org_123",
      },
    };

    requireJobCollaborationMock.mockResolvedValueOnce({ id: "job_123" });

    await expect(
      requireJobShareCollaboration(
        varsFor(organizationWorkspaceContext, coworkerAuthContext),
        "job_123",
        tx,
      ),
    ).resolves.toMatchObject({ id: "job_123" });

    // A coworker still needs the tasks capability and a task assigned to it.
    expect(requireJobCollaborationMock).toHaveBeenCalledWith(
      coworkerAuthContext,
      "job_123",
      expect.objectContaining({ network: "mainnet" }),
      { sharedTx: tx },
    );
    expect(tx.job.findFirst).not.toHaveBeenCalled();
  });

  describe("on the split layout", () => {
    beforeEach(() => {
      networkUsesSharedSchemaMock.mockReturnValue(false);
    });

    it("queries the qualified Mainnet Job and shared Task without touching tx.job", async () => {
      const tx = createTransactionClient();
      vi.mocked(tx.$queryRaw).mockResolvedValueOnce([
        {
          id: "job_123",
          ownerId: "other_member_789",
          workspaceId: organizationWorkspaceId,
          taskId: "tsk_123",
        },
      ]);
      vi.mocked(tx.task.findFirst).mockResolvedValueOnce({
        status: TaskStatus.COMPLETED,
      } as never);

      await expect(
        requireJobShareCollaboration(
          varsFor(organizationWorkspaceContext),
          "job_123",
          tx,
        ),
      ).resolves.toMatchObject({
        id: "job_123",
        ownerId: "other_member_789",
        taskId: "tsk_123",
      });

      expect(tx.$queryRaw).toHaveBeenCalled();
      expect(tx.job.findFirst).not.toHaveBeenCalled();
      expect(tx.task.findFirst).toHaveBeenCalledWith({
        where: { id: "tsk_123", archivedAt: null },
        select: { status: true },
      });
    });

    it("returns not found when the split-layout query finds no reachable job", async () => {
      const tx = createTransactionClient();
      vi.mocked(tx.$queryRaw).mockResolvedValueOnce([]);

      await expect(
        requireJobShareCollaboration(varsFor(null), "job_missing", tx),
      ).rejects.toThrow("Job not found");
      expect(tx.job.findFirst).not.toHaveBeenCalled();
    });

    it("rejects a job whose parent task is parked on the split layout", async () => {
      const tx = createTransactionClient();
      vi.mocked(tx.$queryRaw).mockResolvedValueOnce([
        {
          id: "job_123",
          ownerId: "member_456",
          taskId: "tsk_parked",
        },
      ]);
      vi.mocked(tx.task.findFirst).mockResolvedValueOnce({
        status: TaskStatus.GRANT_PENDING,
      } as never);

      await expect(
        requireJobShareCollaboration(
          varsFor(organizationWorkspaceContext),
          "job_123",
          tx,
        ),
      ).rejects.toThrow();
    });
  });
});
