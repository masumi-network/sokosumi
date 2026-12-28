import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  publicSharedResourceResponseSchema,
  publicSharedTaskSchema,
} from "@/schemas/public-share.schema";

import { getPublicSharedResourceByToken } from "./public-share";

const {
  publicShareFindUniqueMock,
  taskFindFirstMock,
  taskCountMock,
  projectFindUniqueMock,
  projectSeoAnalysisFindUniqueMock,
  transactionMock,
} = vi.hoisted(() => ({
  transactionMock: vi.fn(),
  publicShareFindUniqueMock: vi.fn(),
  taskFindFirstMock: vi.fn(),
  taskCountMock: vi.fn(),
  projectFindUniqueMock: vi.fn(),
  projectSeoAnalysisFindUniqueMock: vi.fn(),
}));

const splitRead = vi.hoisted(() => ({
  shared: vi.fn(() => true),
  jobs: vi.fn(),
  jobFindUnique: vi.fn(),
  jobShares: vi.fn(),
  workspaceFindMany: vi.fn(),
  organizationFindMany: vi.fn(),
  userFindMany: vi.fn(),
  coworkerFindMany: vi.fn(),
  sokoBotFindMany: vi.fn(),
}));
vi.mock("@/lib/db/network-scope", async (load) => ({
  ...(await load<typeof import("@/lib/db/network-scope")>()),
  networkUsesSharedSchema: splitRead.shared,
  createNetworkScope: () => ({
    network: "mainnet",
    networkDb: {
      job: {
        findMany: splitRead.jobs,
        findUnique: splitRead.jobFindUnique,
      },
    },
    sharedDb: {
      workspace: { findMany: splitRead.workspaceFindMany },
      organization: { findMany: splitRead.organizationFindMany },
      user: { findMany: splitRead.userFindMany },
      coworker: { findMany: splitRead.coworkerFindMany },
      sokoBot: { findMany: splitRead.sokoBotFindMany },
    },
  }),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $transaction: (...args: unknown[]) => transactionMock(...args),
    publicShare: {
      findMany: splitRead.jobShares,
      findUnique: (...args: unknown[]) => publicShareFindUniqueMock(...args),
    },
    task: {
      findFirst: (...args: unknown[]) => taskFindFirstMock(...args),
      count: (...args: unknown[]) => taskCountMock(...args),
    },
    project: {
      findUnique: (...args: unknown[]) => projectFindUniqueMock(...args),
    },
    projectSeoAnalysis: {
      findUnique: (...args: unknown[]) =>
        projectSeoAnalysisFindUniqueMock(...args),
    },
  },
}));

describe("getPublicSharedResourceByToken", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    splitRead.shared.mockReturnValue(true);
    projectSeoAnalysisFindUniqueMock.mockResolvedValue(null);
  });

  it("backfills jobId for shared job event blobs and links", async () => {
    publicShareFindUniqueMock.mockResolvedValue({
      id: "share_job_123",
      taskId: null,
      jobId: "job_123",
      token: "public-job-token",
      allowSearchIndexing: false,
      createdAt: new Date("2026-03-30T10:00:00.000Z"),
      updatedAt: new Date("2026-03-30T10:00:00.000Z"),
      task: null,
      job: {
        id: "job_123",
        createdAt: new Date("2026-03-30T10:00:00.000Z"),
        updatedAt: new Date("2026-03-30T10:05:00.000Z"),
        completedAt: null,
        agentId: "agent_123",
        ownerId: "user_123",
        userId: "user_123",
        organizationId: null,
        taskId: null,
        name: "Shared job",
        jobType: "FREE",
        transaction: null,
        transactionId: null,
        purchase: null,
        purchaseId: null,
        refundedTransaction: null,
        refundedTransactionId: null,
        blockchainIdentifier: null,
        payByTime: null,
        submitResultTime: null,
        unlockTime: null,
        externalDisputeUnlockTime: null,
        sellerVkey: null,
        identifierFromPurchaser: null,
        agentJobId: null,
        inputSchema: null,
        input: null,
        inputHash: null,
        resultHash: null,
        workspace: {
          id: "11111111-1111-7111-8111-111111111111",
          organizationId: null,
          organization: null,
        },
        share: {
          id: "share_job_123",
          jobId: "job_123",
          taskId: null,
          token: "public-job-token",
          allowSearchIndexing: false,
          createdAt: new Date("2026-03-30T10:00:00.000Z"),
          updatedAt: new Date("2026-03-30T10:00:00.000Z"),
        },
        events: [
          {
            id: "job_event_123",
            createdAt: new Date("2026-03-30T10:01:00.000Z"),
            updatedAt: new Date("2026-03-30T10:02:00.000Z"),
            status: "COMPLETED",
            inputSchema: null,
            input: null,
            result: "# Result",
            blobs: [
              {
                id: "blob_123",
                createdAt: new Date("2026-03-30T10:01:30.000Z"),
                updatedAt: new Date("2026-03-30T10:01:30.000Z"),
                eventId: "job_event_123",
                sourceUrl: "https://example.com/result.pdf",
                name: "result.pdf",
                status: "READY",
                size: 1024n,
                mimeType: "application/pdf",
                fileUrl: "https://blob.example.com/result.pdf",
              },
            ],
            links: [
              {
                id: "link_123",
                createdAt: new Date("2026-03-30T10:01:45.000Z"),
                updatedAt: new Date("2026-03-30T10:01:45.000Z"),
                eventId: "job_event_123",
                url: "https://example.com/source",
                title: "Source",
              },
            ],
          },
        ],
        agent: {
          id: "agent_123",
          name: "Research Agent",
          icon: null,
          image: null,
          legalPrivacyPolicy: null,
          legalTerms: null,
          legalDpa: null,
          legalOther: null,
          metadataOverride: null,
        },
        owner: {
          id: "user_123",
          name: "Ada Lovelace",
          image: null,
        },
        user: {
          id: "user_123",
          name: "Ada Lovelace",
          image: null,
        },
        organization: null,
      },
    });

    const resource = await getPublicSharedResourceByToken("public-job-token");

    expect(resource).toMatchObject({
      kind: "job",
      job: {
        id: "job_123",
        events: [
          {
            id: "job_event_123",
            blobs: [
              expect.objectContaining({
                id: "blob_123",
                jobId: "job_123",
              }),
            ],
            links: [
              expect.objectContaining({
                id: "link_123",
                jobId: "job_123",
              }),
            ],
          },
        ],
      },
    });
    expect(splitRead.jobFindUnique).not.toHaveBeenCalled();
  });

  describe("Job shares on the split layout", () => {
    const shareRow = {
      id: "share_split_job",
      taskId: null,
      projectId: null,
      jobId: "job_split_1",
      token: "split-job-token",
      allowSearchIndexing: true,
      createdAt: new Date("2026-03-30T10:00:00.000Z"),
      updatedAt: new Date("2026-03-30T10:00:00.000Z"),
    };

    const networkJob = {
      id: "job_split_1",
      createdAt: new Date("2026-03-30T10:00:00.000Z"),
      updatedAt: new Date("2026-03-30T10:05:00.000Z"),
      completedAt: null,
      agentId: "agent_123",
      ownerId: "user_123",
      creatorUserId: null,
      creatorCoworkerId: null,
      creatorSokoBotId: null,
      organizationId: null,
      workspaceId: "11111111-1111-7111-8111-111111111111",
      projectId: null,
      taskId: null,
      name: "Split shared job",
      jobType: "FREE",
      transaction: null,
      transactionId: null,
      purchase: null,
      purchaseId: null,
      refundedTransaction: null,
      refundedTransactionId: null,
      blockchainIdentifier: null,
      payByTime: null,
      submitResultTime: null,
      unlockTime: null,
      externalDisputeUnlockTime: null,
      sellerVkey: null,
      identifierFromPurchaser: null,
      agentJobId: "agent_job_1",
      events: [
        {
          id: "job_event_split",
          createdAt: new Date("2026-03-30T10:01:00.000Z"),
          updatedAt: new Date("2026-03-30T10:02:00.000Z"),
          status: "COMPLETED",
          inputSchema: null,
          input: null,
          result: "# Split result",
          blobs: [
            {
              id: "blob_split",
              createdAt: new Date("2026-03-30T10:01:30.000Z"),
              updatedAt: new Date("2026-03-30T10:01:30.000Z"),
              eventId: "job_event_split",
              sourceUrl: "https://example.com/split.pdf",
              name: "split.pdf",
              status: "READY",
              size: 512n,
              mimeType: "application/pdf",
              fileUrl: "https://blob.example.com/split.pdf",
            },
          ],
          links: [
            {
              id: "link_split",
              createdAt: new Date("2026-03-30T10:01:45.000Z"),
              updatedAt: new Date("2026-03-30T10:01:45.000Z"),
              eventId: "job_event_split",
              url: "https://example.com/source",
              title: "Source",
            },
          ],
        },
      ],
      agent: {
        id: "agent_123",
        name: "Research Agent",
        icon: null,
        image: null,
        legalPrivacyPolicy: null,
        legalTerms: null,
        legalDpa: null,
        legalOther: null,
        metadataOverride: null,
      },
    };

    beforeEach(() => {
      splitRead.shared.mockReturnValue(false);
      splitRead.workspaceFindMany.mockResolvedValue([
        {
          id: "11111111-1111-7111-8111-111111111111",
          organizationId: null,
          organization: null,
        },
      ]);
      splitRead.organizationFindMany.mockResolvedValue([]);
      splitRead.userFindMany.mockResolvedValue([
        { id: "user_123", name: "Ada Lovelace", image: null },
      ]);
      splitRead.coworkerFindMany.mockResolvedValue([]);
      splitRead.sokoBotFindMany.mockResolvedValue([]);
    });

    it("reads the Job from mainnet and hydrates shared relations", async () => {
      publicShareFindUniqueMock.mockResolvedValueOnce({
        ...shareRow,
        task: null,
      });
      splitRead.jobFindUnique.mockResolvedValueOnce(networkJob);

      const resource = await getPublicSharedResourceByToken("split-job-token");

      expect(splitRead.jobFindUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "job_split_1" } }),
      );
      expect(resource).toMatchObject({
        kind: "job",
        share: { id: "share_split_job", jobId: "job_split_1" },
        job: {
          id: "job_split_1",
          network: "mainnet",
          owner: { id: "user_123", name: "Ada Lovelace", image: null },
          events: [
            {
              id: "job_event_split",
              blobs: [
                expect.objectContaining({
                  id: "blob_split",
                  jobId: "job_split_1",
                }),
              ],
              links: [
                expect.objectContaining({
                  id: "link_split",
                  jobId: "job_split_1",
                }),
              ],
            },
          ],
        },
      });
    });

    it("throws the same missing-target error as today's layout when the Mainnet Job is absent", async () => {
      splitRead.shared.mockReturnValueOnce(true);
      publicShareFindUniqueMock.mockResolvedValueOnce({
        ...shareRow,
        job: null,
        task: null,
      });
      const todayError = await getPublicSharedResourceByToken(
        "split-job-token",
      ).catch((error: unknown) => error);

      splitRead.shared.mockReturnValueOnce(false);
      publicShareFindUniqueMock.mockResolvedValueOnce({
        ...shareRow,
        task: null,
      });
      splitRead.jobFindUnique.mockResolvedValueOnce(null);
      const splitError = await getPublicSharedResourceByToken(
        "split-job-token",
      ).catch((error: unknown) => error);

      expect(todayError).toBeInstanceOf(Error);
      expect(splitError).toBeInstanceOf(Error);
      expect((splitError as Error).constructor).toBe(
        (todayError as Error).constructor,
      );
      expect((splitError as Error).message).toBe(
        `Public share ${shareRow.id} is missing a target resource`,
      );
      expect((splitError as Error).message).toBe((todayError as Error).message);
      expect(splitRead.workspaceFindMany).not.toHaveBeenCalled();
    });

    it("returns null when the parent Task is private, archived, or holds Search Console data", async () => {
      for (const parentTask of [
        {
          id: "tsk_hidden",
          description: null,
          visibility: "PRIVATE",
          archivedAt: null,
        },
        {
          id: "tsk_hidden",
          description: null,
          visibility: "PUBLIC",
          archivedAt: new Date("2026-03-30T11:00:00.000Z"),
        },
        {
          id: "tsk_hidden",
          description: "Audit",
          visibility: "PUBLIC",
          archivedAt: null,
        },
      ]) {
        publicShareFindUniqueMock.mockResolvedValueOnce({
          ...shareRow,
          task: null,
        });
        splitRead.jobFindUnique.mockResolvedValueOnce({
          ...networkJob,
          taskId: "tsk_hidden",
        });
        taskFindFirstMock.mockResolvedValueOnce(parentTask);
        projectSeoAnalysisFindUniqueMock.mockResolvedValue(
          parentTask.description === "Audit"
            ? {
                request: {
                  searchConsoleAccess: { propertyId: "sc-domain:example.com" },
                },
              }
            : null,
        );

        await expect(
          getPublicSharedResourceByToken("split-job-token"),
        ).resolves.toBeNull();
      }
      expect(splitRead.workspaceFindMany).not.toHaveBeenCalled();
    });
  });

  it("maps shared task jobs to safe public summaries", async () => {
    publicShareFindUniqueMock.mockResolvedValue({
      id: "share_123",
      taskId: "tsk_123",
      jobId: null,
      token: "public-share-token",
      allowSearchIndexing: true,
      createdAt: new Date("2026-03-30T10:00:00.000Z"),
      updatedAt: new Date("2026-03-30T10:00:00.000Z"),
      job: null,
      task: {
        id: "tsk_123",
        createdAt: new Date("2026-03-30T10:00:00.000Z"),
        updatedAt: new Date("2026-03-30T10:10:00.000Z"),
        name: "Shared Task",
        description: "Task description",
        status: "READY",
        assignee: {
          id: "cow_123",
          name: "Ops Agent",
          slug: "ops-agent",
          image: null,
        },
        jobs: [
          {
            id: "job_123",
            createdAt: new Date("2026-03-30T10:00:00.000Z"),
            updatedAt: new Date("2026-03-30T10:05:00.000Z"),
            completedAt: null,
            agentId: "agent_123",
            ownerId: "user_123",
            organizationId: null,
            taskId: "tsk_123",
            name: "Nested job",
            jobType: "FREE",
            transaction: null,
            transactionId: null,
            purchase: null,
            purchaseId: null,
            refundedTransaction: null,
            refundedTransactionId: null,
            blockchainIdentifier: null,
            payByTime: null,
            submitResultTime: null,
            unlockTime: null,
            externalDisputeUnlockTime: null,
            sellerVkey: null,
            identifierFromPurchaser: null,
            agentJobId: null,
            inputSchema: null,
            input: null,
            share: {
              id: "share_job_123",
              jobId: "job_123",
              taskId: null,
              token: "job-share-token",
              allowSearchIndexing: false,
              createdAt: new Date("2026-03-30T10:02:00.000Z"),
              updatedAt: new Date("2026-03-30T10:02:00.000Z"),
            },
            events: [
              {
                id: "job_event_123",
                createdAt: new Date("2026-03-30T10:01:00.000Z"),
                updatedAt: new Date("2026-03-30T10:01:00.000Z"),
                status: "RUNNING",
                inputSchema: null,
                input: null,
                result: null,
                blobs: [],
                links: [],
              },
            ],
            agent: {
              id: "agent_123",
              name: "Research Agent",
              metadataOverride: null,
              icon: null,
              image: null,
            },
          },
          {
            id: "job_456",
            createdAt: new Date("2026-03-30T10:06:00.000Z"),
            updatedAt: new Date("2026-03-30T10:08:00.000Z"),
            completedAt: new Date("2026-03-30T10:08:00.000Z"),
            agentId: "agent_456",
            ownerId: "user_123",
            organizationId: null,
            taskId: "tsk_123",
            name: null,
            jobType: "FREE",
            transaction: null,
            transactionId: null,
            purchase: null,
            purchaseId: null,
            refundedTransaction: null,
            refundedTransactionId: null,
            blockchainIdentifier: null,
            payByTime: null,
            submitResultTime: null,
            unlockTime: null,
            externalDisputeUnlockTime: null,
            sellerVkey: null,
            identifierFromPurchaser: null,
            agentJobId: null,
            inputSchema: null,
            input: null,
            share: null,
            events: [
              {
                id: "job_event_456",
                createdAt: new Date("2026-03-30T10:08:00.000Z"),
                updatedAt: new Date("2026-03-30T10:08:00.000Z"),
                status: "COMPLETED",
                inputSchema: null,
                input: null,
                result: "# Result",
                blobs: [],
                links: [],
              },
            ],
            agent: {
              id: "agent_456",
              name: "Finisher Agent",
              metadataOverride: { name: "Closer" },
              icon: null,
              image: null,
            },
          },
        ],
        files: [
          {
            id: "tfile_123",
            name: "brief.pdf",
            fileUrl: "https://blob.example.com/tasks/tsk_123/brief.pdf",
            mimeType: "application/pdf",
            size: 4096n,
            createdAt: new Date("2026-03-30T10:03:00.000Z"),
          },
        ],
        events: [
          {
            id: "evt_123",
            createdAt: new Date("2026-03-30T10:00:00.000Z"),
            updatedAt: new Date("2026-03-30T10:05:00.000Z"),
            channel: "SOKOSUMI",
            status: "RUNNING",
            comment: null,
            cents: null,
            network: "mainnet",
            user: null,
            coworker: {
              name: "Ops Agent",
              image: "https://example.com/coworker.png",
            },
            sokoBot: null,
            charge: {
              transactionId: "txn_settled_123",
              transaction: {
                amount: -15000000000n,
              },
            },
          },
          {
            id: "evt_comment",
            createdAt: new Date("2026-03-30T10:06:00.000Z"),
            updatedAt: new Date("2026-03-30T10:06:00.000Z"),
            channel: "EMAIL",
            status: null,
            comment: "Customer added context",
            agentName: "Claude Code",
            cents: null,
            network: null,
            user: {
              name: "Ada Lovelace",
              image: "https://example.com/user.png",
            },
            coworker: null,
            sokoBot: null,
            charge: null,
          },
          {
            id: "evt_auth",
            createdAt: new Date("2026-03-30T10:07:00.000Z"),
            updatedAt: new Date("2026-03-30T10:07:00.000Z"),
            channel: "SOKOSUMI",
            status: "AUTHENTICATION_REQUIRED",
            comment: null,
            cents: null,
            network: null,
            user: null,
            coworker: null,
            sokoBot: null,
            charge: null,
          },
          {
            id: "evt_attempted",
            createdAt: new Date("2026-03-30T10:07:30.000Z"),
            updatedAt: new Date("2026-03-30T10:07:30.000Z"),
            channel: "SOKOSUMI",
            status: "OUT_OF_CREDITS",
            comment: null,
            cents: 2100000000000n,
            network: null,
            user: {
              name: "Ada Lovelace",
              image: "https://example.com/user.png",
            },
            coworker: null,
            sokoBot: null,
            charge: null,
          },
          {
            id: "evt_empty",
            createdAt: new Date("2026-03-30T10:08:00.000Z"),
            updatedAt: new Date("2026-03-30T10:08:00.000Z"),
            channel: "SOKOSUMI",
            status: null,
            comment: "   ",
            cents: null,
            network: null,
            user: null,
            coworker: null,
            sokoBot: null,
            charge: null,
          },
          {
            id: "evt_credit_only",
            createdAt: new Date("2026-03-30T10:08:30.000Z"),
            updatedAt: new Date("2026-03-30T10:08:30.000Z"),
            channel: "SOKOSUMI",
            status: null,
            comment: null,
            cents: 1250000000000n,
            // A charge from before the link: its column alone is no charge.
            transactionId: "txn_old",
            network: null,
            user: {
              name: "Ada Lovelace",
              image: "https://example.com/user.png",
            },
            coworker: null,
            sokoBot: null,
            charge: null,
          },
          {
            id: "evt_cents_prefers_over_spend",
            createdAt: new Date("2026-03-30T10:08:45.000Z"),
            updatedAt: new Date("2026-03-30T10:08:45.000Z"),
            channel: "SOKOSUMI",
            status: null,
            comment: null,
            // Prefer cents over spend amount (auth mapTaskEvent parity).
            cents: 50000000000n,
            network: "mainnet",
            user: {
              name: "Ada Lovelace",
              image: "https://example.com/user.png",
            },
            coworker: null,
            sokoBot: null,
            charge: {
              transactionId: "txn_partial_mismatch",
              transaction: {
                amount: -20000000000n,
              },
            },
          },
          {
            id: "evt_orch",
            createdAt: new Date("2026-03-30T10:09:00.000Z"),
            updatedAt: new Date("2026-03-30T10:09:00.000Z"),
            channel: "SOKOSUMI",
            status: "COMPLETED",
            comment: "Done by Hermes",
            cents: null,
            network: null,
            user: null,
            coworker: null,
            sokoBot: {
              name: "Hermes",
            },
            charge: null,
          },
        ],
      },
    });

    const resource = await getPublicSharedResourceByToken("public-share-token");

    expect(publicShareFindUniqueMock).toHaveBeenCalledWith({
      where: { token: "public-share-token" },
      include: expect.any(Object),
    });
    expect(resource).toMatchObject({
      kind: "task",
      share: {
        id: "share_123",
        taskId: "tsk_123",
      },
      task: {
        id: "tsk_123",
        assignee: {
          id: "cow_123",
          name: "Ops Agent",
          slug: "ops-agent",
          image: null,
        },
        coworker: {
          id: "cow_123",
          name: "Ops Agent",
          slug: "ops-agent",
          image: null,
        },
        jobs: [
          {
            id: "job_123",
            name: "Nested job",
            status: "processing",
            agentName: "Research Agent",
            shareToken: "job-share-token",
          },
          {
            id: "job_456",
            name: null,
            status: "completed",
            agentName: "Closer",
            shareToken: null,
          },
        ],
        files: [
          {
            id: "tfile_123",
            name: "brief.pdf",
            fileUrl: "https://blob.example.com/tasks/tsk_123/brief.pdf",
            mimeType: "application/pdf",
            size: 4096,
            createdAt: new Date("2026-03-30T10:03:00.000Z"),
          },
        ],
        events: [
          {
            id: "evt_123",
            status: "RUNNING",
            credits: 1.5,
            comment: null,
            transactionId: "txn_settled_123",
            actorName: "Ops Agent",
            actorImage: "https://example.com/coworker.png",
          },
          {
            id: "evt_comment",
            status: null,
            comment: "Customer added context",
            agentName: "Claude Code",
            credits: null,
            transactionId: null,
            actorName: "Ada Lovelace",
            actorImage: "https://example.com/user.png",
          },
          {
            id: "evt_auth",
            status: "AUTHENTICATION_REQUIRED",
            comment: null,
            credits: null,
            transactionId: null,
            actorName: null,
            actorImage: null,
          },
          {
            id: "evt_attempted",
            status: "OUT_OF_CREDITS",
            comment: null,
            credits: 210,
            transactionId: null,
            actorName: "Ada Lovelace",
            actorImage: "https://example.com/user.png",
          },
          {
            id: "evt_credit_only",
            status: null,
            comment: null,
            credits: 125,
            transactionId: null,
            actorName: "Ada Lovelace",
            actorImage: "https://example.com/user.png",
          },
          {
            id: "evt_cents_prefers_over_spend",
            status: null,
            comment: null,
            credits: 5,
            transactionId: "txn_partial_mismatch",
            actorName: "Ada Lovelace",
            actorImage: "https://example.com/user.png",
          },
          {
            id: "evt_orch",
            status: "COMPLETED",
            comment: "Done by Hermes",
            credits: null,
            transactionId: null,
            actorName: "Hermes",
            actorImage: null,
          },
        ],
      },
    });

    if (!resource || resource.kind !== "task") {
      throw new Error("Expected a shared task response");
    }

    expect(() => publicSharedTaskSchema.parse(resource.task)).not.toThrow();
    expect(publicSharedTaskSchema.parse(resource.task).assignee).toEqual({
      id: "cow_123",
      name: "Ops Agent",
      slug: "ops-agent",
      image: null,
    });

    expect(resource.task.jobs[0]).not.toHaveProperty("result");
    expect(resource.task.jobs[0]).not.toHaveProperty("agent");
    expect(resource.task.jobs[0]?.createdAt).toEqual(
      new Date("2026-03-30T10:00:00.000Z"),
    );
    expect(resource.task.jobs[0]?.completedAt).toBeNull();
    expect(resource.task.jobs[1]?.completedAt).toEqual(
      new Date("2026-03-30T10:08:00.000Z"),
    );
    expect(resource.task.events).toHaveLength(7);
    expect(
      resource.task.events.find((event) => event.id === "evt_orch"),
    ).toMatchObject({
      actorName: "Hermes",
      transactionId: null,
    });
  });

  it("maps settled credit-only milestones with transactionId and cents", async () => {
    publicShareFindUniqueMock.mockResolvedValue({
      id: "share_credit_only",
      taskId: "tsk_credit_only",
      jobId: null,
      token: "credit-only-token",
      allowSearchIndexing: false,
      createdAt: new Date("2026-03-30T10:00:00.000Z"),
      updatedAt: new Date("2026-03-30T10:00:00.000Z"),
      job: null,
      task: {
        id: "tsk_credit_only",
        archivedAt: null,
        createdAt: new Date("2026-03-30T10:00:00.000Z"),
        updatedAt: new Date("2026-03-30T10:10:00.000Z"),
        name: "Credit-only shared task",
        description: null,
        status: "RUNNING",
        assignee: {
          id: "cow_123",
          name: "Ops Agent",
          slug: "ops-agent",
          image: null,
        },
        jobs: [],
        files: [],
        events: [
          {
            id: "evt_settled_credit_only",
            createdAt: new Date("2026-03-30T10:05:00.000Z"),
            updatedAt: new Date("2026-03-30T10:05:00.000Z"),
            channel: "SOKOSUMI",
            status: null,
            comment: null,
            cents: 50000000000n,
            network: "mainnet",
            user: null,
            coworker: {
              name: "Ops Agent",
              image: null,
            },
            sokoBot: null,
            charge: {
              transactionId: "txn_settled_credit_only",
              transaction: {
                amount: -50000000000n,
              },
            },
          },
        ],
      },
    });

    const resource = await getPublicSharedResourceByToken("credit-only-token");

    expect(resource).toMatchObject({
      kind: "task",
      task: {
        events: [
          {
            id: "evt_settled_credit_only",
            status: null,
            comment: null,
            credits: 5,
            transactionId: "txn_settled_credit_only",
            actorName: "Ops Agent",
          },
        ],
      },
    });
    if (!resource || resource.kind !== "task") {
      throw new Error("Expected a shared task response");
    }
    expect(() => publicSharedTaskSchema.parse(resource.task)).not.toThrow();
  });

  it("leaves the creation event out of the public milestones", async () => {
    const at = (iso: string) => new Date(iso);
    const event = (
      id: string,
      createdAt: Date,
      status: "CREATED" | "DRAFT",
    ) => ({
      id,
      createdAt,
      updatedAt: createdAt,
      channel: "SOKOSUMI",
      comment: null,
      cents: null,
      transactionId: null,
      network: null,
      user: { name: "Ada Lovelace", image: null },
      coworker: null,
      sokoBot: null,
      transaction: null,
      status,
    });
    publicShareFindUniqueMock.mockResolvedValue({
      id: "share_created",
      taskId: "tsk_created",
      jobId: null,
      token: "created-token",
      allowSearchIndexing: false,
      createdAt: at("2026-03-30T10:00:00.000Z"),
      updatedAt: at("2026-03-30T10:00:00.000Z"),
      job: null,
      task: {
        id: "tsk_created",
        archivedAt: null,
        createdAt: at("2026-03-30T10:00:00.000Z"),
        updatedAt: at("2026-03-30T10:00:00.000Z"),
        name: "Fresh task",
        description: null,
        status: "DRAFT",
        assignee: {
          id: "cow_123",
          name: "Ops Agent",
          slug: "ops-agent",
          image: null,
        },
        jobs: [],
        files: [],
        events: [
          event("evt_created", at("2026-03-30T10:00:00.000Z"), "CREATED"),
          event("evt_draft", at("2026-03-30T10:00:00.001Z"), "DRAFT"),
        ],
      },
    });

    const resource = await getPublicSharedResourceByToken("created-token");

    if (!resource || resource.kind !== "task") {
      throw new Error("Expected a shared task response");
    }
    expect(resource.task.events.map((event) => event.id)).toEqual([
      "evt_draft",
    ]);
    expect(() => publicSharedTaskSchema.parse(resource.task)).not.toThrow();
  });

  it("validates a human-assigned shared task with a null slug", async () => {
    publicShareFindUniqueMock.mockResolvedValue({
      id: "share_human_task",
      taskId: "tsk_human",
      jobId: null,
      token: "human-task-token",
      allowSearchIndexing: false,
      createdAt: new Date("2026-03-30T10:00:00.000Z"),
      updatedAt: new Date("2026-03-30T10:00:00.000Z"),
      job: null,
      task: {
        id: "tsk_human",
        archivedAt: null,
        createdAt: new Date("2026-03-30T10:00:00.000Z"),
        updatedAt: new Date("2026-03-30T10:10:00.000Z"),
        name: "Human shared task",
        description:
          'Full SEO audit of 2 selected pages:\n\nseo_audit: {"version":1}',
        status: "READY",
        assignee: null,
        assigneeUser: {
          id: "user_123",
          name: "Bob",
          image: null,
        },
        jobs: [],
        files: [],
        events: [],
      },
    });

    const resource = await getPublicSharedResourceByToken("human-task-token");

    if (!resource || resource.kind !== "task") {
      throw new Error("Expected a shared task response");
    }

    expect(() => publicSharedTaskSchema.parse(resource.task)).not.toThrow();
    // The SEO request line and its price terms stay out of the public response.
    expect(resource.task.description).toBe(
      "Full SEO audit of 2 selected pages:",
    );
    expect(publicSharedTaskSchema.parse(resource.task).assignee).toEqual({
      id: "user_123",
      name: "Bob",
      slug: null,
      image: null,
    });
  });

  it("returns null for private shared tasks", async () => {
    publicShareFindUniqueMock.mockResolvedValue({
      id: "share_private_task",
      taskId: "tsk_private",
      jobId: null,
      token: "private-task-token",
      allowSearchIndexing: false,
      createdAt: new Date("2026-03-30T10:00:00.000Z"),
      updatedAt: new Date("2026-03-30T10:00:00.000Z"),
      job: null,
      task: {
        id: "tsk_private",
        visibility: "PRIVATE",
        archivedAt: null,
        createdAt: new Date("2026-03-30T10:00:00.000Z"),
        updatedAt: new Date("2026-03-30T10:10:00.000Z"),
        name: "Private shared task",
        description: null,
        status: "READY",
        assignee: null,
        jobs: [],
        files: [],
        events: [],
      },
    });

    await expect(
      getPublicSharedResourceByToken("private-task-token"),
    ).resolves.toBeNull();
  });

  it("returns null for jobs whose parent task is private", async () => {
    publicShareFindUniqueMock.mockResolvedValue({
      id: "share_private_parent_job",
      taskId: null,
      jobId: "job_private_parent",
      token: "private-parent-job-token",
      allowSearchIndexing: false,
      createdAt: new Date("2026-03-30T10:00:00.000Z"),
      updatedAt: new Date("2026-03-30T10:00:00.000Z"),
      task: null,
      job: {
        id: "job_private_parent",
        taskId: "tsk_private",
        createdAt: new Date("2026-03-30T10:00:00.000Z"),
        updatedAt: new Date("2026-03-30T10:05:00.000Z"),
        completedAt: null,
        agentId: "agent_123",
        ownerId: "user_123",
        userId: "user_123",
        organizationId: null,
        name: "Job under private task",
        jobType: "FREE",
        transaction: null,
        transactionId: null,
        purchase: null,
        purchaseId: null,
        refundedTransaction: null,
        refundedTransactionId: null,
        blockchainIdentifier: null,
        payByTime: null,
        submitResultTime: null,
        unlockTime: null,
        externalDisputeUnlockTime: null,
        sellerVkey: null,
        identifierFromPurchaser: null,
        agentJobId: null,
        inputSchema: null,
        input: null,
        inputHash: null,
        resultHash: null,
        workspace: {
          id: "11111111-1111-7111-8111-111111111111",
          organizationId: null,
          organization: null,
        },
        share: {
          id: "share_private_parent_job",
          jobId: "job_private_parent",
          taskId: null,
          token: "private-parent-job-token",
          allowSearchIndexing: false,
          createdAt: new Date("2026-03-30T10:00:00.000Z"),
          updatedAt: new Date("2026-03-30T10:00:00.000Z"),
        },
        events: [],
        owner: { id: "user_123", name: "Ada", image: null },
        organization: null,
        agent: {
          id: "agent_123",
          name: "Agent",
          description: null,
          image: null,
          author: null,
          authorWebsite: null,
          authorEmail: null,
          authorImage: null,
          authorTwitter: null,
          authorGithub: null,
          authorLinkedin: null,
          authorYoutube: null,
          authorInstagram: null,
          authorTiktok: null,
          authorDiscord: null,
          authorTelegram: null,
          authorMastodon: null,
          authorBluesky: null,
          authorThreads: null,
          authorOther: null,
        },
      },
    });
    taskFindFirstMock.mockResolvedValue({
      id: "tsk_private",
      description: null,
      visibility: "PRIVATE",
      archivedAt: null,
    });

    await expect(
      getPublicSharedResourceByToken("private-parent-job-token"),
    ).resolves.toBeNull();
    expect(taskFindFirstMock).toHaveBeenCalledWith({
      where: { id: "tsk_private" },
      select: {
        id: true,
        description: true,
        visibility: true,
        archivedAt: true,
      },
    });
  });

  it("returns null for archived shared tasks", async () => {
    publicShareFindUniqueMock.mockResolvedValue({
      id: "share_archived_task",
      taskId: "tsk_archived",
      jobId: null,
      token: "archived-task-token",
      allowSearchIndexing: true,
      createdAt: new Date("2026-03-30T10:00:00.000Z"),
      updatedAt: new Date("2026-03-30T10:00:00.000Z"),
      job: null,
      task: {
        id: "tsk_archived",
        archivedAt: new Date("2026-03-30T11:00:00.000Z"),
        createdAt: new Date("2026-03-30T10:00:00.000Z"),
        updatedAt: new Date("2026-03-30T10:10:00.000Z"),
        name: "Archived shared task",
        description: null,
        status: "READY",
        assignee: null,
        jobs: [],
        files: [],
        events: [],
      },
    });

    await expect(
      getPublicSharedResourceByToken("archived-task-token"),
    ).resolves.toBeNull();
  });

  describe("a Project's client progress link", () => {
    beforeEach(() => {
      transactionMock.mockImplementation(async (reads: Promise<unknown>[]) =>
        Promise.all(reads),
      );
    });

    const projectShare = {
      id: "share_project_123",
      jobId: null,
      taskId: null,
      projectId: "11111111-1111-4111-8111-111111111111",
      token: "public-project-token",
      allowSearchIndexing: false,
      createdAt: new Date("2026-11-29T10:00:00.000Z"),
      updatedAt: new Date("2026-11-29T10:00:00.000Z"),
      job: null,
      task: null,
    };

    it("lists only public, unarchived Tasks with name, status, due day and last change", async () => {
      publicShareFindUniqueMock.mockResolvedValue(projectShare);
      taskCountMock.mockResolvedValueOnce(2).mockResolvedValueOnce(0);
      projectFindUniqueMock.mockResolvedValue({
        name: "Spring launch",
        tasks: [
          {
            id: "tsk_1",
            name: "Homepage copy",
            status: "RUNNING",
            dueOn: new Date("2026-12-04T00:00:00.000Z"),
            updatedAt: new Date("2026-11-28T09:00:00.000Z"),
          },
          {
            id: "tsk_2",
            name: "Launch post",
            status: "DRAFT",
            dueOn: null,
            updatedAt: new Date("2026-11-27T09:00:00.000Z"),
          },
        ],
      });

      const resource = await getPublicSharedResourceByToken(
        "public-project-token",
      );

      // Private and archived Tasks never leave Core.
      expect(projectFindUniqueMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: projectShare.projectId },
          select: expect.objectContaining({
            tasks: expect.objectContaining({
              where: { visibility: "PUBLIC", archivedAt: null },
              select: {
                id: true,
                name: true,
                status: true,
                dueOn: true,
                updatedAt: true,
              },
            }),
          }),
        }),
      );
      const parsed = publicSharedResourceResponseSchema.parse(resource);
      expect(parsed.kind).toBe("project");
      if (parsed.kind !== "project") return;
      expect(parsed.project).toEqual({
        name: "Spring launch",
        taskCount: 2,
        doneTaskCount: 0,
        tasks: [
          {
            id: "tsk_1",
            name: "Homepage copy",
            status: "RUNNING",
            dueOn: "2026-12-04",
            updatedAt: "2026-11-28T09:00:00.000Z",
          },
          {
            id: "tsk_2",
            name: "Launch post",
            status: "DRAFT",
            dueOn: null,
            updatedAt: "2026-11-27T09:00:00.000Z",
          },
        ],
      });
      expect(parsed.share.allowSearchIndexing).toBe(false);
    });

    it("counts every public Task when the list stops at 500", async () => {
      publicShareFindUniqueMock.mockResolvedValue(projectShare);
      taskCountMock.mockResolvedValueOnce(501).mockResolvedValueOnce(120);
      projectFindUniqueMock.mockResolvedValue({
        name: "Big launch",
        tasks: Array.from({ length: 500 }, (_, index) => ({
          id: `tsk_${index}`,
          name: `Task ${index}`,
          status: "COMPLETED",
          dueOn: null,
          updatedAt: new Date("2026-11-28T09:00:00.000Z"),
        })),
      });

      const resource = await getPublicSharedResourceByToken(
        "public-project-token",
      );

      expect(projectFindUniqueMock).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({
            tasks: expect.objectContaining({ take: 500 }),
          }),
        }),
      );
      const scope = {
        projectId: projectShare.projectId,
        visibility: "PUBLIC",
        archivedAt: null,
      };
      expect(taskCountMock).toHaveBeenCalledWith({ where: scope });
      expect(taskCountMock).toHaveBeenCalledWith({
        where: { ...scope, status: { in: ["COMPLETED", "CANCELED"] } },
      });
      // The list and both counts come from one snapshot, so done never
      // exceeds total and a short list never looks capped.
      expect(transactionMock).toHaveBeenCalledWith(expect.any(Array), {
        isolationLevel: "RepeatableRead",
      });
      expect(transactionMock.mock.calls[0][0]).toHaveLength(3);
      const parsed = publicSharedResourceResponseSchema.parse(resource);
      if (parsed.kind !== "project") throw new Error("not a project");
      expect(parsed.project.tasks).toHaveLength(500);
      expect(parsed.project.taskCount).toBe(501);
      expect(parsed.project.doneTaskCount).toBe(120);
    });

    it("returns null when the Project is gone", async () => {
      publicShareFindUniqueMock.mockResolvedValue(projectShare);
      projectFindUniqueMock.mockResolvedValue(null);

      await expect(
        getPublicSharedResourceByToken("public-project-token"),
      ).resolves.toBeNull();
    });
  });
});

describe("public share of a Task that holds Search Console data", () => {
  const AUDIT_LINE = 'seo_audit: {"price":{"kind":"cost_plus"}}';

  function sharedTask(description: string | null) {
    return {
      id: "tsk_seo",
      createdAt: new Date("2026-03-30T10:00:00.000Z"),
      updatedAt: new Date("2026-03-30T10:10:00.000Z"),
      name: "SEO audit",
      description,
      status: "COMPLETED",
      assignee: null,
      jobs: [
        {
          id: "job_seo",
          createdAt: new Date("2026-03-30T10:00:00.000Z"),
          updatedAt: new Date("2026-03-30T10:05:00.000Z"),
          completedAt: null,
          agentId: "agent_123",
          ownerId: "user_123",
          organizationId: null,
          taskId: "tsk_seo",
          name: "Report job",
          jobType: "FREE",
          transaction: null,
          transactionId: null,
          purchase: null,
          purchaseId: null,
          refundedTransaction: null,
          refundedTransactionId: null,
          blockchainIdentifier: null,
          payByTime: null,
          submitResultTime: null,
          unlockTime: null,
          externalDisputeUnlockTime: null,
          sellerVkey: null,
          identifierFromPurchaser: null,
          agentJobId: null,
          inputSchema: null,
          input: null,
          share: {
            id: "share_job_seo",
            jobId: "job_seo",
            taskId: null,
            token: "seo-job-token",
            allowSearchIndexing: false,
            createdAt: new Date("2026-03-30T10:02:00.000Z"),
            updatedAt: new Date("2026-03-30T10:02:00.000Z"),
          },
          events: [],
          agent: {
            id: "agent_123",
            name: "Agent",
            metadataOverride: null,
            icon: null,
            image: null,
          },
        },
      ],
      files: [
        {
          id: "tfile_seo",
          name: "report.pdf",
          fileUrl: "https://blob.example.com/tasks/tsk_seo/report.pdf",
          mimeType: "application/pdf",
          size: 4096n,
          createdAt: new Date("2026-03-30T10:03:00.000Z"),
        },
      ],
      events: [],
    };
  }

  function mockTaskShare(description: string | null) {
    publicShareFindUniqueMock.mockResolvedValue({
      id: "share_seo",
      projectId: null,
      taskId: "tsk_seo",
      jobId: null,
      token: "seo-share-token",
      allowSearchIndexing: false,
      createdAt: new Date("2026-03-30T10:00:00.000Z"),
      updatedAt: new Date("2026-03-30T10:00:00.000Z"),
      job: null,
      task: sharedTask(description),
    });
  }

  async function readTask() {
    const resource = await getPublicSharedResourceByToken("seo-share-token");
    if (resource?.kind !== "task") throw new Error("expected a task");
    return resource.task;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    splitRead.shared.mockReturnValue(true);
    projectSeoAnalysisFindUniqueMock.mockResolvedValue(null);
  });

  // The analysis is read by taskId, so an Audit-owned and a Project-owned row
  // answer the same way.
  it.each([
    ["audit-owned", { auditId: "aud_1", projectId: null }],
    ["project-owned", { auditId: null, projectId: "prj_1" }],
  ])("hides files, Job links and the request line (%s)", async (_, owner) => {
    projectSeoAnalysisFindUniqueMock.mockResolvedValue({
      ...owner,
      request: { searchConsoleAccess: { propertyId: "sc-domain:example.com" } },
    });
    mockTaskShare(`Audit my site.\n${AUDIT_LINE}`);

    const task = await readTask();

    expect(projectSeoAnalysisFindUniqueMock).toHaveBeenCalledWith(
      expect.objectContaining({ where: { taskId: "tsk_seo" } }),
    );
    expect(task.files).toEqual([]);
    expect(task.jobs.map((job) => job.shareToken)).toEqual([null]);
    expect(task.description).not.toContain("seo_audit");
    expect(JSON.stringify(task)).not.toContain("report.pdf");
    expect(JSON.stringify(task)).not.toContain("seo-job-token");
  });

  it("also removes the Job token joined from the network database on split layouts", async () => {
    splitRead.shared.mockReturnValueOnce(false);
    const task = sharedTask(AUDIT_LINE);
    splitRead.jobs.mockResolvedValueOnce(
      task.jobs.map(({ share, ...job }) => job),
    );
    splitRead.jobShares.mockResolvedValueOnce(
      task.jobs.map((job) => job.share),
    );
    projectSeoAnalysisFindUniqueMock.mockResolvedValue({
      request: { searchConsoleAccess: { propertyId: "sc-domain:example.com" } },
    });
    mockTaskShare(AUDIT_LINE);
    const visible = await readTask();
    expect(visible.files).toEqual([]);
    expect(visible.jobs.map((job) => job.shareToken)).toEqual([null]);
  });
  it("keeps files and Job links for an explicit limited audit", async () => {
    projectSeoAnalysisFindUniqueMock.mockResolvedValue({
      request: { searchConsoleAccess: null },
    });
    mockTaskShare("Audit my site.");

    const task = await readTask();

    expect(task.files).toHaveLength(1);
    expect(task.jobs[0]?.shareToken).toBe("seo-job-token");
  });

  it.each([
    ["with a limited Search Console audit", { searchConsoleAccess: null }],
    ["without Search Console", {}],
  ])("hides files and Job links for a GA4 grant (%s)", async (_, request) => {
    projectSeoAnalysisFindUniqueMock.mockResolvedValue({
      request: {
        ...request,
        analyticsAccess: {
          propertyId: "properties/123456",
          connectionVersion: "a".repeat(64),
        },
      },
    });
    mockTaskShare("Audit my site.");

    const task = await readTask();

    expect(task.files).toEqual([]);
    expect(task.jobs.map((job) => job.shareToken)).toEqual([null]);
  });

  it("keeps files for a Task with no SEO analysis and no request line", async () => {
    mockTaskShare("Plain Task.");

    const task = await readTask();

    expect(task.files).toHaveLength(1);
    expect(task.jobs[0]?.shareToken).toBe("seo-job-token");
  });

  it("hides when the analysis row is gone but the request line remains", async () => {
    mockTaskShare(`Audit my site.\n${AUDIT_LINE}`);

    const task = await readTask();

    expect(task.files).toEqual([]);
    expect(task.jobs[0]?.shareToken).toBeNull();
  });

  it("hides when the stored request is not an object", async () => {
    projectSeoAnalysisFindUniqueMock.mockResolvedValue({ request: "broken" });
    mockTaskShare("Audit my site.");

    const task = await readTask();

    expect(task.files).toEqual([]);
  });

  it("returns null for a Job link under such a Task", async () => {
    publicShareFindUniqueMock.mockResolvedValue({
      id: "share_job_seo",
      taskId: null,
      jobId: "job_seo",
      token: "seo-job-token",
      allowSearchIndexing: false,
      createdAt: new Date("2026-03-30T10:00:00.000Z"),
      updatedAt: new Date("2026-03-30T10:00:00.000Z"),
      task: null,
      job: { id: "job_seo", taskId: "tsk_seo" },
    });
    taskFindFirstMock.mockResolvedValue({
      id: "tsk_seo",
      description: "Audit my site.",
      visibility: "PUBLIC",
      archivedAt: null,
    });
    projectSeoAnalysisFindUniqueMock.mockResolvedValue({
      request: { searchConsoleAccess: { propertyId: "sc-domain:example.com" } },
    });

    await expect(
      getPublicSharedResourceByToken("seo-job-token"),
    ).resolves.toBeNull();
  });
});
