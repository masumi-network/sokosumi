import {
  AgentJobStatus,
  type Prisma,
  TaskVisibility,
} from "@sokosumi/database";
import { jobListSummaryInclude } from "@sokosumi/database/types/job";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { NetworkScope } from "@/lib/db/network-scope";
import type { UserAuthenticationContext } from "@/middleware/auth";
import type { WorkspaceContext } from "@/middleware/workspace";

import { getUserJobs, type JobContext } from "./job";

function createTransactionClient() {
  return {
    job: {
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
    },
  } as unknown as Prisma.TransactionClient;
}

function jobListScope(tx: Prisma.TransactionClient) {
  return {
    networkDb: { job: tx.job },
    sharedDb: { coworker: tx.coworker },
  } as NetworkScope;
}

const orgAuthContext: UserAuthenticationContext = {
  actor: "user",
  userId: "user_123",
  organizationId: "org_123",
  role: "user",
};

const orgWorkspaceContext: WorkspaceContext = {
  workspaceId: "11111111-1111-7111-8111-111111111111",
  userId: null,
  organizationId: "org_123",
};

const orgJobContext: JobContext = {
  userContext: { source: "session", ...orgAuthContext },
  workspaceContext: orgWorkspaceContext,
};

const humanParentTaskVisibilityWhere = {
  OR: [
    { taskId: null },
    {
      task: {
        is: {
          OR: [
            { visibility: TaskVisibility.PUBLIC },
            {
              visibility: TaskVisibility.PRIVATE,
              ownerId: "user_123",
            },
          ],
        },
      },
    },
  ],
};

describe("getUserJobs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("filters jobs by active workspace and owner by default", async () => {
    const tx = createTransactionClient();

    await getUserJobs(jobListScope(tx), orgJobContext, {
      take: 20,
    });

    const query = vi.mocked(tx.job.findMany).mock.lastCall?.[0];
    expect(query).not.toHaveProperty("skip");
    expect(query).not.toHaveProperty("cursor");
    expect(tx.job.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            {
              ownerId: "user_123",
              workspaceId: orgWorkspaceContext.workspaceId,
            },
            humanParentTaskVisibilityWhere,
          ],
        },
        include: jobListSummaryInclude,
      }),
    );
  });

  it("omits the authenticated user when scope=workspace", async () => {
    const tx = createTransactionClient();

    await getUserJobs(jobListScope(tx), orgJobContext, {
      take: 20,
      scope: "workspace",
    });

    expect(tx.job.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            {
              workspaceId: orgWorkspaceContext.workspaceId,
            },
            humanParentTaskVisibilityWhere,
          ],
        },
      }),
    );
  });

  it("uses personal workspace context with owner scoping when organization is missing", async () => {
    const tx = createTransactionClient();
    const personalContext: UserAuthenticationContext = {
      actor: "user",
      userId: "user_123",
      organizationId: null,
      role: "user",
    };
    const personalWorkspaceContext: WorkspaceContext = {
      workspaceId: "22222222-2222-7222-8222-222222222222",
      userId: "user_123",
      organizationId: null,
    };

    await getUserJobs(
      jobListScope(tx),
      {
        userContext: { source: "session", ...personalContext },
        workspaceContext: personalWorkspaceContext,
      },
      {
        take: 20,
      },
    );

    expect(tx.job.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            {
              ownerId: "user_123",
              workspaceId: personalWorkspaceContext.workspaceId,
            },
            humanParentTaskVisibilityWhere,
          ],
        },
      }),
    );
  });

  it("accepts any agent job status query without throwing", async () => {
    const tx = createTransactionClient();

    await getUserJobs(jobListScope(tx), orgJobContext, {
      take: 20,
      status: AgentJobStatus.COMPLETED,
    });

    expect(tx.job.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            {
              ownerId: "user_123",
              workspaceId: orgWorkspaceContext.workspaceId,
            },
            humanParentTaskVisibilityWhere,
            {
              AND: [
                {
                  events: {
                    some: { status: { equals: AgentJobStatus.COMPLETED } },
                  },
                },
                // An interrupted X402 Job reads as FAILED only.
                {
                  NOT: {
                    jobType: "X402",
                    createdAt: { lt: expect.any(Date) },
                    events: {
                      none: { status: { not: AgentJobStatus.INITIATED } },
                    },
                  },
                },
              ],
            },
          ],
        },
      }),
    );
  });

  it("filters jobs by projectId", async () => {
    const tx = createTransactionClient();
    const projectId = "33333333-3333-4333-8333-333333333333";

    await getUserJobs(jobListScope(tx), orgJobContext, {
      take: 20,
      projectId,
    });

    expect(tx.job.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            {
              ownerId: "user_123",
              workspaceId: orgWorkspaceContext.workspaceId,
            },
            humanParentTaskVisibilityWhere,
            { projectId },
          ],
        },
      }),
    );
  });

  it("filters jobs unassigned to a project", async () => {
    const tx = createTransactionClient();

    await getUserJobs(jobListScope(tx), orgJobContext, {
      take: 20,
      projectId: null,
    });

    expect(tx.job.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            {
              ownerId: "user_123",
              workspaceId: orgWorkspaceContext.workspaceId,
            },
            humanParentTaskVisibilityWhere,
            { projectId: null },
          ],
        },
      }),
    );
  });

  it("restricts a delegated coworker to jobs assigned to its tasks", async () => {
    const tx = {
      coworker: {
        findFirst: vi.fn().mockResolvedValue({
          id: "cow_123",
          slug: "ops-agent",
          baseURL: null,
        }),
      },
      job: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
      },
    } as unknown as Prisma.TransactionClient;

    await getUserJobs(jobListScope(tx), orgJobContext, {
      take: 20,
      coworkerId: "cow_123",
      coworkerVendorId: "vendor_123",
    });

    expect(tx.coworker.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "cow_123",
          capabilities: { has: "tasks" },
        }),
      }),
    );
    expect(tx.job.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            {
              ownerId: "user_123",
              workspaceId: orgWorkspaceContext.workspaceId,
            },
            {
              task: {
                is: {
                  OR: [
                    { assigneeId: "cow_123" },
                    {
                      visibility: TaskVisibility.PRIVATE,
                      assignee: { vendorId: "vendor_123" },
                    },
                  ],
                },
              },
            },
          ],
        },
      }),
    );
  });

  it("rejects a delegated coworker without the tasks capability", async () => {
    const tx = {
      coworker: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
      job: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
      },
    } as unknown as Prisma.TransactionClient;

    await expect(
      getUserJobs(jobListScope(tx), orgJobContext, {
        take: 20,
        coworkerId: "cow_123",
      }),
    ).rejects.toThrow("Coworker is not allowed to use tasks");

    expect(tx.job.findMany).not.toHaveBeenCalled();
  });
});
