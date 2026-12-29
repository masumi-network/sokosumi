import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import {
  AgentJobStatus,
  BlobStatus,
  JobType,
  TaskStatus,
  TaskVisibility,
} from "@sokosumi/database";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  requireJobCollaboration,
  requireJobOwnership,
} from "@/helpers/access-control";
import { errorHandler } from "@/helpers/error-handler";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  preAuthenticatedRequests,
  type UserAuthenticationContext,
} from "@/middleware/auth";
import mountDeleteJobShare from "@/routes/v1/jobs/[id]/share/delete";
import mountPutJobShare from "@/routes/v1/jobs/[id]/share/put";
import mountGetShare from "@/routes/v1/share/[token]/get";
import mountPutTaskShare from "@/routes/v1/tasks/[id]/share/put";
import { publicSharedResourceResponseSchema } from "@/schemas/public-share.schema";
import { jobShareSchema, taskShareSchema } from "@/schemas/share.schema";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const CASE_TIMEOUT = 30_000;
const SETUP_TIMEOUT = 60_000;

describe.runIf(enabled)("Mainnet Job and Task shares on PostgreSQL", () => {
  const suffix = randomUUID().slice(0, 8);
  const ownerId = `share-owner-${suffix}`;
  const memberId = `share-member-${suffix}`;
  const outsiderId = `share-outsider-${suffix}`;
  const orgId = `share-org-${suffix}`;
  const ownerPersonalWorkspaceId = randomUUID();
  const memberPersonalWorkspaceId = randomUUID();
  const outsiderPersonalWorkspaceId = randomUUID();
  const orgWorkspaceId = randomUUID();
  const projectId = randomUUID();
  const agentId = `share-agent-${suffix}`;
  const agentPricingId = `share-pricing-${suffix}`;
  const transactionId = `share-txn-${suffix}`;

  const publicTaskId = `share-task-public-${suffix}`;
  const privateTaskId = `share-task-private-${suffix}`;
  const archivedTaskId = `share-task-archived-${suffix}`;
  const parkedTaskId = `share-task-parked-${suffix}`;
  const gscTaskId = `share-task-gsc-${suffix}`;

  const richJobId = `share-job-rich-${suffix}`;
  const privateTaskJobId = `share-job-private-${suffix}`;
  const archivedTaskJobId = `share-job-archived-${suffix}`;
  const parkedTaskJobId = `share-job-parked-${suffix}`;
  const gscTaskJobId = `share-job-gsc-${suffix}`;
  const putTargetJobId = `share-job-put-${suffix}`;

  const richShareToken = `share-token-rich-${suffix}`;
  const privateShareToken = `share-token-private-${suffix}`;
  const archivedShareToken = `share-token-archived-${suffix}`;
  const gscShareToken = `share-token-gsc-${suffix}`;

  const allJobIds = [
    richJobId,
    privateTaskJobId,
    archivedTaskJobId,
    parkedTaskJobId,
    gscTaskJobId,
    putTargetJobId,
  ];
  const allTaskIds = [
    publicTaskId,
    privateTaskId,
    archivedTaskId,
    parkedTaskId,
    gscTaskId,
  ];

  const app = new Hono();

  function send(
    method: "GET" | "PUT" | "DELETE",
    path: string,
    options: {
      auth?: UserAuthenticationContext;
      body?: unknown;
      headers?: Record<string, string>;
    } = {},
  ) {
    const headers: Record<string, string> = { ...options.headers };
    if (options.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    const req = new Request(`http://localhost${path}`, {
      method,
      headers,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    if (options.auth) {
      preAuthenticatedRequests.set(req, {
        isAuthenticated: true,
        authContext: options.auth,
      });
    }
    return app.fetch(req);
  }

  const ownerInOrg: UserAuthenticationContext = {
    actor: "user",
    userId: ownerId,
    organizationId: orgId,
    role: "user",
    authenticationMethod: "session",
  };
  const ownerWithoutOrg: UserAuthenticationContext = {
    actor: "user",
    userId: ownerId,
    organizationId: null,
    role: "user",
    authenticationMethod: "api_key",
  };
  const memberInOrg: UserAuthenticationContext = {
    actor: "user",
    userId: memberId,
    organizationId: orgId,
    role: "user",
    authenticationMethod: "session",
  };
  const outsider: UserAuthenticationContext = {
    actor: "user",
    userId: outsiderId,
    organizationId: null,
    role: "user",
    authenticationMethod: "session",
  };

  beforeAll(async () => {
    const jobsApp = new OpenAPIHonoWithAuth({
      includeWorkspaceContext: true,
      requireOrganizationProductSeat: true,
      mainnetOnly: [{ path: "/:id/share", methods: ["PUT", "DELETE"] }],
    });
    mountPutJobShare(jobsApp);
    mountDeleteJobShare(jobsApp);

    const tasksApp = new OpenAPIHonoWithAuth({
      includeWorkspaceContext: true,
      requireOrganizationProductSeat: true,
    });
    mountPutTaskShare(tasksApp);

    const shareApp = new OpenAPIHono();
    shareApp.onError(errorHandler);
    mountGetShare(shareApp);

    app.onError(errorHandler);
    app.route("/v1/jobs", jobsApp);
    app.route("/v1/tasks", tasksApp);
    app.route("/v1/share", shareApp);

    const now = new Date("2026-12-01T10:00:00.000Z");

    for (const [id, workspaceId] of [
      [ownerId, ownerPersonalWorkspaceId],
      [memberId, memberPersonalWorkspaceId],
      [outsiderId, outsiderPersonalWorkspaceId],
    ] as const) {
      await prisma.user.create({
        data: {
          id,
          name: `User ${id}`,
          email: `${id}@example.test`,
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
          workspace: { create: { id: workspaceId } },
        },
      });
    }

    await prisma.organization.create({
      data: {
        id: orgId,
        name: "Share Test Org",
        slug: `share-org-${suffix}`,
        createdAt: now,
        workspace: { create: { id: orgWorkspaceId } },
        members: {
          create: [
            {
              id: `share-mem-owner-${suffix}`,
              userId: ownerId,
              role: "owner",
              seatAssignedAt: now,
              createdAt: now,
            },
            {
              id: `share-mem-member-${suffix}`,
              userId: memberId,
              role: "member",
              seatAssignedAt: now,
              createdAt: now,
            },
          ],
        },
      },
    });

    await prisma.project.create({
      data: {
        id: projectId,
        workspaceId: orgWorkspaceId,
        name: "Share Test Project",
        createdAt: now,
        updatedAt: now,
      },
    });

    await prisma.task.createMany({
      data: [
        {
          id: publicTaskId,
          name: "Public Task",
          ownerId,
          organizationId: orgId,
          workspaceId: orgWorkspaceId,
          status: TaskStatus.READY,
          visibility: TaskVisibility.PUBLIC,
        },
        {
          id: privateTaskId,
          name: "Private Task",
          ownerId,
          organizationId: orgId,
          workspaceId: orgWorkspaceId,
          status: TaskStatus.READY,
          visibility: TaskVisibility.PRIVATE,
        },
        {
          id: archivedTaskId,
          name: "Archived Task",
          ownerId,
          organizationId: orgId,
          workspaceId: orgWorkspaceId,
          status: TaskStatus.READY,
          visibility: TaskVisibility.PUBLIC,
          archivedAt: now,
        },
        {
          id: parkedTaskId,
          name: "Parked Task",
          ownerId,
          organizationId: orgId,
          workspaceId: orgWorkspaceId,
          status: TaskStatus.GRANT_PENDING,
          visibility: TaskVisibility.PUBLIC,
        },
        {
          id: gscTaskId,
          name: "GSC Task",
          ownerId,
          organizationId: orgId,
          workspaceId: orgWorkspaceId,
          projectId,
          status: TaskStatus.COMPLETED,
          visibility: TaskVisibility.PUBLIC,
        },
      ],
    });

    await prisma.projectSeoAnalysis.create({
      data: {
        projectId,
        idempotencyKey: `gsc-${suffix}`,
        requestHash: `hash-${suffix}`,
        kind: "full_audit",
        taskId: gscTaskId,
        pageIds: [],
        request: {
          searchConsoleAccess: { propertyId: "sc-domain:example.com" },
        },
        requestedBy: ownerId,
      },
    });

    const mainnet = createNetworkScope("mainnet").networkDb;

    await mainnet.agent.create({
      data: {
        id: agentId,
        blockchainIdentifier: agentId,
        name: "Base Agent Name",
        description: "Share test agent",
        apiBaseUrl: "https://agent.example.com",
        isShown: true,
        lastUptimeCheck: now,
        uptimeCount: 1,
        uptimeCheckCount: 1,
        createdAt: now,
        updatedAt: now,
        pricing: { create: { id: agentPricingId, pricingType: "FREE" } },
        metadataOverride: {
          create: {
            id: `share-override-${suffix}`,
            name: "Overridden Agent Name",
          },
        },
      },
    });

    await mainnet.transaction.create({
      data: {
        id: transactionId,
        amount: -25000000000n,
        userId: ownerId,
        organizationId: orgId,
        createdAt: now,
        updatedAt: now,
      },
    });

    await mainnet.job.create({
      data: {
        id: richJobId,
        ownerId,
        organizationId: orgId,
        workspaceId: orgWorkspaceId,
        agentId,
        agentJobId: `agent-${richJobId}`,
        jobType: JobType.PAID,
        blockchainIdentifier: `bc-${richJobId}`,
        payByTime: now,
        submitResultTime: now,
        unlockTime: now,
        externalDisputeUnlockTime: now,
        sellerVkey: "vkey-share-test",
        identifierFromPurchaser: `purchaser-${richJobId}`,
        transactionId,
        name: "Rich Shared Job",
        createdAt: now,
        updatedAt: now,
        events: {
          create: {
            id: `share-evt-${suffix}`,
            status: AgentJobStatus.COMPLETED,
            result: "# Final Report",
            createdAt: now,
            updatedAt: now,
            blobs: {
              create: {
                id: `share-blob-${suffix}`,
                sourceUrl: "https://example.com/report.pdf",
                fileUrl: "https://blob.example.com/report.pdf",
                name: "report.pdf",
                mimeType: "application/pdf",
                size: 2048n,
                status: BlobStatus.READY,
              },
            },
            links: {
              create: {
                id: `share-link-${suffix}`,
                url: "https://example.com/source",
                title: "Reference",
              },
            },
          },
        },
      },
    });

    for (const [id, taskId, name] of [
      [privateTaskJobId, privateTaskId, "Private Task Job"],
      [archivedTaskJobId, archivedTaskId, "Archived Task Job"],
      [parkedTaskJobId, parkedTaskId, "Parked Task Job"],
      [gscTaskJobId, gscTaskId, "GSC Task Job"],
      [putTargetJobId, publicTaskId, "Put Target Job"],
    ] as const) {
      await mainnet.job.create({
        data: {
          id,
          ownerId,
          organizationId: orgId,
          workspaceId: orgWorkspaceId,
          agentId,
          agentJobId: `agent-${id}`,
          jobType: JobType.FREE,
          taskId,
          name,
          createdAt: now,
          updatedAt: now,
        },
      });
    }

    await prisma.publicShare.createMany({
      data: [
        {
          jobId: richJobId,
          token: richShareToken,
          allowSearchIndexing: true,
        },
        {
          jobId: privateTaskJobId,
          token: privateShareToken,
          allowSearchIndexing: false,
        },
        {
          jobId: archivedTaskJobId,
          token: archivedShareToken,
          allowSearchIndexing: false,
        },
        {
          jobId: gscTaskJobId,
          token: gscShareToken,
          allowSearchIndexing: false,
        },
      ],
    });
  }, SETUP_TIMEOUT);

  afterAll(async () => {
    const mainnet = createNetworkScope("mainnet").networkDb;
    await prisma.publicShare.deleteMany({
      where: {
        OR: [{ jobId: { in: allJobIds } }, { taskId: { in: allTaskIds } }],
      },
    });
    await prisma.projectSeoAnalysis.deleteMany({
      where: { taskId: { in: allTaskIds } },
    });
    await mainnet.job.deleteMany({ where: { id: { in: allJobIds } } });
    await mainnet.transaction.deleteMany({ where: { id: transactionId } });
    await mainnet.agentMetadataOverride.deleteMany({ where: { agentId } });
    await mainnet.agent.deleteMany({ where: { id: agentId } });
    await mainnet.agentPricing.deleteMany({ where: { id: agentPricingId } });
    await prisma.task.deleteMany({ where: { id: { in: allTaskIds } } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.member.deleteMany({ where: { organizationId: orgId } });
    await prisma.workspace.deleteMany({
      where: {
        id: {
          in: [
            ownerPersonalWorkspaceId,
            memberPersonalWorkspaceId,
            outsiderPersonalWorkspaceId,
            orgWorkspaceId,
          ],
        },
      },
    });
    await prisma.organization.deleteMany({ where: { id: orgId } });
    await prisma.user.deleteMany({
      where: { id: { in: [ownerId, memberId, outsiderId] } },
    });
    await prisma.$disconnect();
  }, SETUP_TIMEOUT);

  it(
    "resolves a public Mainnet Job share with full relations, agent override, blobs, links, and credits",
    async () => {
      const res = await send("GET", `/v1/share/${richShareToken}`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { data: unknown };
      const parsed = publicSharedResourceResponseSchema.parse(body.data);
      expect(parsed.kind).toBe("job");
      if (parsed.kind !== "job") return;
      expect(parsed.share).toMatchObject({
        jobId: richJobId,
        token: richShareToken,
        allowSearchIndexing: true,
      });
      expect(parsed.job).toMatchObject({
        id: richJobId,
        network: "mainnet",
        credits: 2.5,
        owner: { id: ownerId, name: `User ${ownerId}` },
        organization: { id: orgId, name: "Share Test Org" },
        workspace: { id: orgWorkspaceId },
        agent: {
          id: agentId,
          name: "Base Agent Name",
          overrideName: "Overridden Agent Name",
        },
        share: { token: richShareToken },
      });
      expect(parsed.job.events).toHaveLength(1);
      expect(parsed.job.events[0]?.blobs).toEqual([
        expect.objectContaining({
          jobId: richJobId,
          name: "report.pdf",
          size: 2048,
        }),
      ]);
      expect(parsed.job.events[0]?.links).toEqual([
        expect.objectContaining({
          jobId: richJobId,
          url: "https://example.com/source",
          title: "Reference",
        }),
      ]);
    },
    CASE_TIMEOUT,
  );

  it(
    "returns 404 for Job shares whose parent Task is private, archived, or holds Search Console data",
    async () => {
      for (const token of [
        privateShareToken,
        archivedShareToken,
        gscShareToken,
      ]) {
        const res = await send("GET", `/v1/share/${token}`);
        expect(res.status, token).toBe(404);
      }
    },
    CASE_TIMEOUT,
  );

  it(
    "enforces DELETE /v1/jobs/:id/share access rules and updates jobShare rows",
    async () => {
      async function seedShare(jobId: string) {
        const token = `del-${randomUUID()}`;
        await prisma.publicShare.upsert({
          where: { jobId },
          create: { jobId, token, allowSearchIndexing: false },
          update: { token, allowSearchIndexing: false },
        });
        return token;
      }

      // Non-member cannot delete: 404, row untouched.
      await seedShare(putTargetJobId);
      expect(
        (
          await send("DELETE", `/v1/jobs/${putTargetJobId}/share`, {
            auth: outsider,
          })
        ).status,
      ).toBe(404);
      expect(
        await prisma.publicShare.findUnique({
          where: { jobId: putTargetJobId },
        }),
      ).not.toBeNull();

      // Workspace member on another user's private parent Task: 404, row untouched.
      await seedShare(privateTaskJobId);
      expect(
        (
          await send("DELETE", `/v1/jobs/${privateTaskJobId}/share`, {
            auth: memberInOrg,
          })
        ).status,
      ).toBe(404);
      expect(
        await prisma.publicShare.findUnique({
          where: { jobId: privateTaskJobId },
        }),
      ).not.toBeNull();

      // Owner on a parked (GRANT_PENDING) parent Task: 403, row untouched.
      await seedShare(parkedTaskJobId);
      expect(
        (
          await send("DELETE", `/v1/jobs/${parkedTaskJobId}/share`, {
            auth: ownerInOrg,
          })
        ).status,
      ).toBe(403);
      expect(
        await prisma.publicShare.findUnique({
          where: { jobId: parkedTaskJobId },
        }),
      ).not.toBeNull();

      // Owner on an archived parent Task: 404, row untouched.
      await seedShare(archivedTaskJobId);
      expect(
        (
          await send("DELETE", `/v1/jobs/${archivedTaskJobId}/share`, {
            auth: ownerInOrg,
          })
        ).status,
      ).toBe(404);
      expect(
        await prisma.publicShare.findUnique({
          where: { jobId: archivedTaskJobId },
        }),
      ).not.toBeNull();

      // Org workspace member deletes a public-Task Job share: 200, row gone.
      expect(
        (
          await send("DELETE", `/v1/jobs/${putTargetJobId}/share`, {
            auth: memberInOrg,
          })
        ).status,
      ).toBe(200);
      expect(
        await prisma.publicShare.findUnique({
          where: { jobId: putTargetJobId },
        }),
      ).toBeNull();

      // Owner deletes own private-Task Job share: 200, row gone.
      expect(
        (
          await send("DELETE", `/v1/jobs/${privateTaskJobId}/share`, {
            auth: ownerInOrg,
          })
        ).status,
      ).toBe(200);
      expect(
        await prisma.publicShare.findUnique({
          where: { jobId: privateTaskJobId },
        }),
      ).toBeNull();

      // Owner without active org workspace (API key) deletes own org Job share: 200, row gone.
      await seedShare(putTargetJobId);
      expect(
        (
          await send("DELETE", `/v1/jobs/${putTargetJobId}/share`, {
            auth: ownerWithoutOrg,
          })
        ).status,
      ).toBe(200);
      expect(
        await prisma.publicShare.findUnique({
          where: { jobId: putTargetJobId },
        }),
      ).toBeNull();
    },
    CASE_TIMEOUT,
  );

  it(
    "creates and updates a Job share with PUT /v1/jobs/:id/share and refuses a private parent Task",
    async () => {
      await prisma.publicShare.deleteMany({
        where: { jobId: { in: [putTargetJobId, privateTaskJobId] } },
      });

      const created = await send("PUT", `/v1/jobs/${putTargetJobId}/share`, {
        auth: memberInOrg,
        body: { allowSearchIndexing: true },
      });
      expect(created.status).toBe(200);
      const createdShare = jobShareSchema.parse(
        ((await created.json()) as { data: unknown }).data,
      );
      expect(createdShare.jobId).toBe(putTargetJobId);
      expect(createdShare.allowSearchIndexing).toBe(true);

      const storedAfterCreate = await prisma.publicShare.findUnique({
        where: { jobId: putTargetJobId },
      });
      expect(storedAfterCreate).toMatchObject({
        jobId: putTargetJobId,
        token: createdShare.token,
        allowSearchIndexing: true,
      });

      const updated = await send("PUT", `/v1/jobs/${putTargetJobId}/share`, {
        auth: ownerInOrg,
        body: { allowSearchIndexing: false },
      });
      expect(updated.status).toBe(200);
      const updatedShare = jobShareSchema.parse(
        ((await updated.json()) as { data: unknown }).data,
      );
      expect(updatedShare.token).toBe(createdShare.token);
      expect(updatedShare.allowSearchIndexing).toBe(false);

      const storedAfterUpdate = await prisma.publicShare.findUnique({
        where: { jobId: putTargetJobId },
      });
      expect(storedAfterUpdate).toMatchObject({
        token: createdShare.token,
        allowSearchIndexing: false,
      });

      const refused = await send("PUT", `/v1/jobs/${privateTaskJobId}/share`, {
        auth: ownerInOrg,
        body: { allowSearchIndexing: true },
      });
      expect(refused.status).toBe(400);
      expect(
        await prisma.publicShare.findUnique({
          where: { jobId: privateTaskJobId },
        }),
      ).toBeNull();
    },
    CASE_TIMEOUT,
  );

  it(
    "creates and updates a Task share with PUT /v1/tasks/:id/share and refuses a private Task",
    async () => {
      await prisma.publicShare.deleteMany({
        where: { taskId: { in: [publicTaskId, privateTaskId] } },
      });

      const created = await send("PUT", `/v1/tasks/${publicTaskId}/share`, {
        auth: ownerInOrg,
        body: { allowSearchIndexing: true },
      });
      expect(created.status).toBe(200);
      const createdShare = taskShareSchema.parse(
        ((await created.json()) as { data: unknown }).data,
      );
      expect(createdShare.taskId).toBe(publicTaskId);
      expect(createdShare.allowSearchIndexing).toBe(true);

      const storedAfterCreate = await prisma.publicShare.findUnique({
        where: { taskId: publicTaskId },
      });
      expect(storedAfterCreate).toMatchObject({
        taskId: publicTaskId,
        jobId: null,
        token: createdShare.token,
        allowSearchIndexing: true,
      });

      const updated = await send("PUT", `/v1/tasks/${publicTaskId}/share`, {
        auth: ownerInOrg,
        body: { allowSearchIndexing: false },
      });
      expect(updated.status).toBe(200);
      const updatedShare = taskShareSchema.parse(
        ((await updated.json()) as { data: unknown }).data,
      );
      expect(updatedShare.token).toBe(createdShare.token);
      expect(updatedShare.allowSearchIndexing).toBe(false);

      const storedAfterUpdate = await prisma.publicShare.findUnique({
        where: { taskId: publicTaskId },
      });
      expect(storedAfterUpdate).toMatchObject({
        token: createdShare.token,
        allowSearchIndexing: false,
      });

      const refused = await send("PUT", `/v1/tasks/${privateTaskId}/share`, {
        auth: ownerInOrg,
        body: { allowSearchIndexing: true },
      });
      expect(refused.status).toBe(400);
      expect(
        await prisma.publicShare.findUnique({
          where: { taskId: privateTaskId },
        }),
      ).toBeNull();
    },
    CASE_TIMEOUT,
  );

  it(
    "lets an Owner act on a Job only while they belong to its Workspace",
    async () => {
      const scope = createNetworkScope("mainnet");
      const share = async () => {
        const response = await send("PUT", `/v1/jobs/${richJobId}/share`, {
          auth: ownerWithoutOrg,
          body: { allowSearchIndexing: true },
        });
        return response.status;
      };
      const userContext = { source: "session" as const, ...ownerWithoutOrg };
      const checks = [
        () => requireJobCollaboration(ownerWithoutOrg, richJobId, scope),
        () =>
          prisma.$transaction((sharedTx) =>
            requireJobCollaboration(ownerWithoutOrg, richJobId, scope, {
              sharedTx,
            }),
          ),
        () => requireJobOwnership(userContext, richJobId, scope),
        () =>
          prisma.$transaction((sharedTx) =>
            requireJobOwnership(userContext, richJobId, scope, sharedTx),
          ),
      ];

      expect(await share()).toBe(200);
      for (const check of checks) {
        await expect(check()).resolves.toMatchObject({ id: richJobId });
      }

      const membership = await prisma.member.delete({
        where: {
          userId_organizationId: { userId: ownerId, organizationId: orgId },
        },
      });
      try {
        expect(await share()).toBe(404);
        for (const check of checks) {
          await expect(check()).rejects.toThrow(
            "You can only access your own jobs",
          );
        }
      } finally {
        await prisma.member.create({ data: membership });
      }
    },
    CASE_TIMEOUT,
  );
});
