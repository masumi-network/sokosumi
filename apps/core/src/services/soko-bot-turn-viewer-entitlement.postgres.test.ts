import { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { errorHandler } from "@/helpers/error-handler";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { createNestedOpenAPIHono } from "@/lib/hono";
import {
  NETWORK_HEADER,
  networkScopeMiddleware,
  requestNetworkMiddleware,
} from "@/middleware/network-scope";
import mountAdminAction from "@/routes/v1/admin/soko-bots/[sokoBotId]/actions/post";
import mountAdminDetail from "@/routes/v1/admin/soko-bots/[sokoBotId]/get";
import mountAdminTurn from "@/routes/v1/admin/soko-bots/turns/[turnId]/get";
import mountGetBot, {
  mountById as mountGetBotById,
} from "@/routes/v1/soko-bots/me/get";
import mountGetTurn, {
  mountById as mountGetTurnById,
} from "@/routes/v1/soko-bots/me/turns/[turnId]/get";
import mountListTurns, {
  mountById as mountListTurnsById,
} from "@/routes/v1/soko-bots/me/turns/get";
import { sokoBotControlPlane } from "@/services/soko-bot-control-plane.service";
import { loadLabScenarioTurn } from "@/services/soko-bot-lab-scenario.service";
import { getSokoBotState } from "@/services/soko-bot-state.service";
import { networkStatementInspector } from "@/test/network-statement-invariants";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout } from "@/test/split-layout";
import { isControl, planOf } from "@/test/statement-log";
import { seedDecisionJob } from "@/test-fixtures/decision-job";
import { delegation, link, net, shared } from "@/test-fixtures/delegation-job";

const flag = vi.hoisted(() => ({
  on: process.env.DATABASE_SCHEMA_PREPROD === "preprod",
}));

vi.mock("@/lib/network", async (original) => {
  const network = await original<typeof import("@/lib/network")>();
  return {
    ...network,
    isPreprodOn: () => flag.on,
    canUsePreprodInWorkspace: (
      ...args: Parameters<typeof network.canUsePreprodInWorkspace>
    ) => (flag.on ? network.canUsePreprodInWorkspace(...args) : false),
    networksThatAreOn: () => (flag.on ? network.NETWORKS : ["mainnet"]),
    requireNetworkOn: (value: unknown) =>
      flag.on ? network.requireNetwork(value) : network.requireNetworkOn(value),
  };
});

vi.hoisted(() => {
  if (process.env.DATABASE_SCHEMA_PREPROD === "preprod")
    vi.stubEnv("NETWORK_PREPROD_ENABLED", "true");
});

interface CallerIdentity {
  userId: string;
  workspaceId: string;
  organizationId?: string | null;
  role?: string;
  authenticationMethod?: "session" | "api_key" | "oauth";
  oauthClientId?: string;
  impersonatedBy?: string;
}

const enabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "true";
const splitIt = it.runIf(onSplitLayout);

describe.runIf(enabled)("Preprod workspace entitlement", () => {
  let db: Client;
  let blocker: Client;
  let world: Awaited<ReturnType<typeof seedDecisionJob>>;

  beforeAll(async () => {
    db = new Client({ connectionString: process.env.DATABASE_URL });
    blocker = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    await blocker.connect();
  });

  beforeEach(async () => {
    flag.on = onSplitLayout;
    world = await seedDecisionJob(db);
    if (onSplitLayout) {
      await db.query(
        `DELETE FROM ${shared("sync_metadata")} WHERE key IN ('network-pause:preprod', 'network-generation:preprod')`,
      );
      await db.query(
        `INSERT INTO ${shared("sync_metadata")} (id, key, "cursorId", "lastSyncedAt", "updatedAt")
         VALUES ($1, 'network-pause:preprod', 'open', now(), now()),
                ($2, 'network-generation:preprod', '1', now(), now())`,
        [uuidv7(), uuidv7()],
      );
    }
    return () => world.cleanup();
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    try {
      if (onSplitLayout) {
        await db?.query(
          `DELETE FROM ${shared("sync_metadata")} WHERE key IN ('network-pause:preprod', 'network-generation:preprod')`,
        );
      }
    } finally {
      await blocker?.end();
      await db?.end();
      await prisma.$disconnect();
    }
  });

  function makeApp(caller: CallerIdentity) {
    const app = createNestedOpenAPIHono().onError(errorHandler);
    app.use("*", requestNetworkMiddleware);
    app.use("*", async (c, next) => {
      c.set("requestId", "019af099-0000-7000-8000-000000000010");
      c.set("isAuthenticated", true);
      c.set("authContext", {
        actor: "user",
        userId: caller.userId,
        organizationId: caller.organizationId ?? null,
        role: caller.role ?? "user",
        authenticationMethod: caller.authenticationMethod ?? "session",
        ...(caller.oauthClientId
          ? { oauthClientId: caller.oauthClientId }
          : {}),
        ...(caller.impersonatedBy
          ? { impersonatedBy: caller.impersonatedBy }
          : {}),
      });
      c.set("workspaceContext", {
        workspaceId: caller.workspaceId,
        userId: caller.userId,
        organizationId: caller.organizationId ?? null,
      });
      await next();
    });
    app.use("*", networkScopeMiddleware);
    mountGetBot(app);
    mountListTurns(app);
    mountGetTurn(app);
    const admin = createNestedOpenAPIHono().onError(errorHandler);
    admin.use("*", async (c, next) => {
      const ctx = c.get("authContext");
      if (ctx?.actor !== "user" || ctx.role !== "admin") {
        return c.json({ error: "Forbidden", message: "Admin required" }, 403);
      }
      return await next();
    });
    mountAdminDetail(admin);
    mountAdminAction(admin);
    mountAdminTurn(admin);
    app.route("/admin/soko-bots", admin);
    mountListTurnsById(app);
    mountGetTurnById(app);
    mountGetBotById(app);
    return app;
  }

  async function seedRichMixedOrgFixture() {
    const orgId = uuidv7();
    const orgWorkspaceId = uuidv7();
    const entitledUser = uuidv7();
    const deniedUser = uuidv7();
    const outsiderUser = uuidv7();
    const outsiderWorkspace = uuidv7();
    const adminUser = uuidv7();
    const adminWorkspace = uuidv7();
    const sharedBotId = uuidv7();
    const preprodTurnId = uuidv7();
    const mainnetTurnId = uuidv7();
    const solePreprodTurnId = uuidv7();
    const preprodJobId = uuidv7();
    const foreignPreprodJobId = uuidv7();
    const mainnetJobId = uuidv7();
    const taskId = uuidv7();
    const jobInputId = uuidv7();
    const previewSnapshotId = uuidv7();
    const foreignPreviewId = uuidv7();
    const solePreviewId = uuidv7();
    const scheduleId = uuidv7();
    const preprodAgentPriceMarker = 987654;
    const preprodSpentCreditsMarker = 543219;
    const preprodErrorDetail = `Preprod tool detail ${uuidv7()}`;
    const now = new Date("2026-12-02T11:00:00.000Z");
    const nowPlus1 = new Date("2026-12-02T11:01:00.000Z");
    const nowPlus2 = new Date("2026-12-02T11:02:00.000Z");
    const future = new Date("2099-12-03T11:00:00.000Z");

    for (const [uid, preprod, role] of [
      [entitledUser, false, "user"],
      [deniedUser, false, "user"],
      [outsiderUser, true, "user"],
      [adminUser, false, "admin"],
    ] as const) {
      await db.query(
        `INSERT INTO ${shared("user")} (id, name, email, "emailVerified", "preprodEnabled", role, "createdAt", "updatedAt")
         VALUES ($1, 'Viewer', $1 || '@example.invalid', true, $2, $3, $4, $4)`,
        [uid, preprod, role, now],
      );
    }
    await db.query(
      `INSERT INTO ${shared("workspace")} (id, "updatedAt", "userId") VALUES ($1, $2, $3), ($4, $2, $5)`,
      [outsiderWorkspace, now, outsiderUser, adminWorkspace, adminUser],
    );
    await db.query(
      `INSERT INTO ${shared("organization")} (id, name, slug, "preprodEnabled", "createdAt")
       VALUES ($1, 'Preprod Org', $1, true, $2)`,
      [orgId, now],
    );
    await db.query(
      `INSERT INTO ${shared("workspace")} (id, "updatedAt", "organizationId") VALUES ($1, $2, $3)`,
      [orgWorkspaceId, now, orgId],
    );
    const entitledMemberId = uuidv7();
    const deniedMemberId = uuidv7();
    await db.query(
      `INSERT INTO ${shared("member")} (id, "organizationId", "userId", role, "createdAt")
       VALUES ($1, $2, $3, 'member', $5), ($4, $2, $6, 'member', $5)`,
      [entitledMemberId, orgId, entitledUser, deniedMemberId, now, deniedUser],
    );

    await prisma.sokoBot.create({
      data: {
        id: sharedBotId,
        workspaceId: orgWorkspaceId,
        userId: null,
        projectId: null,
      },
    });

    const mainnetDb = createNetworkScope("mainnet").networkDb;
    const preprodDb = createNetworkScope("preprod").networkDb;
    await mainnetDb.job.create({
      data: {
        id: mainnetJobId,
        agentId: world.ids.agent,
        agentJobId: `main-${mainnetJobId}`,
        jobType: "FREE",
        workspaceId: orgWorkspaceId,
        ownerId: entitledUser,
      },
    });
    for (const pid of [preprodJobId, foreignPreprodJobId]) {
      await preprodDb.job.create({
        data: {
          id: pid,
          agentId: world.ids.agent,
          agentJobId: `prep-${pid}`,
          jobType: "FREE",
          workspaceId: orgWorkspaceId,
          ownerId: entitledUser,
        },
      });
    }
    await prisma.task.create({
      data: {
        id: taskId,
        workspaceId: orgWorkspaceId,
        ownerId: entitledUser,
        name: "Shared Mainnet Task",
        status: "RUNNING",
      },
    });

    // 1. Preprod turn with Preprod & Mainnet items
    await prisma.sokoBotTurn.create({
      data: {
        id: preprodTurnId,
        sokoBotId: sharedBotId,
        workspaceId: orgWorkspaceId,
        requestedByUserId: entitledUser,
        askedByUserId: entitledUser,
        source: "CHAT",
        status: "COMPLETED",
        network: "preprod",
        preprodGeneration: 1,
        clientTurnId: `rich:${preprodTurnId}`,
        userMessage: "Inspect delegated jobs",
        finalAnswer: "Completed inspection",
        createdAt: now,
        capabilityNames: [
          "find_agents",
          "hire_agent",
          "provide_job_input",
          "get_job_status",
          "read_context",
          "refresh_context",
          "preview_result",
          "list_schedules",
          "create_schedule",
          "list_tasks",
        ],
        deadlineAt: future,
        startedAt: now,
        completedAt: now,
        contextSnapshot: {
          create: {
            generatedAt: now,
            schemaVersion: 1,
            hash: "rich-packet",
            packet: {
              memory: { version: 0 },
              agents: [
                {
                  id: world.ids.agent,
                  name: "Preprod Agent",
                  price: preprodAgentPriceMarker,
                },
              ],
              jobs: [
                {
                  id: preprodJobId,
                  status: "running",
                  name: "Preprod Job",
                  spentCredits: preprodSpentCreditsMarker,
                },
              ],
              tasks: [{ id: taskId, status: "RUNNING" }],
              counts: { jobs: 1, agents: 1, tasks: 1, pendingDecisions: 1 },
              pendingDecisions: [
                {
                  id: uuidv7(),
                  toolName: "provide_job_input",
                  reason: `Send approved input to Agent Job ${preprodJobId}`,
                  expiresAt: future.toISOString(),
                  createdAt: now.toISOString(),
                },
              ],
            },
            byteSize: 128,
            tokenEstimate: 32,
            counts: { jobs: 1, agents: 1, tasks: 1 },
            omissions: {},
          },
        },
      },
    });

    const hireDecision = await prisma.sokoBotPendingDecision.create({
      data: {
        turnId: preprodTurnId,
        sokoBotId: sharedBotId,
        workspaceId: orgWorkspaceId,
        requestedByUserId: entitledUser,
        toolName: "hire_agent",
        status: "ACCEPTED",
        reason: "Hire Preprod agent",
        expiresAt: future,
        resultingEntityId: preprodJobId,
        proposal: {
          agentId: world.ids.agent,
          name: "Preprod hire",
          inputSchema: { input_data: [] },
          inputData: {},
          maxCredits: 5,
        },
      },
    });
    const inputDecision = await prisma.sokoBotPendingDecision.create({
      data: {
        turnId: preprodTurnId,
        sokoBotId: sharedBotId,
        workspaceId: orgWorkspaceId,
        requestedByUserId: entitledUser,
        toolName: "provide_job_input",
        status: "ACCEPTED",
        reason: `Send approved input to Agent Job ${preprodJobId}`,
        expiresAt: future,
        resultingEntityId: jobInputId,
        proposal: {
          eventId: world.eventId,
          jobId: preprodJobId,
          inputData: { note: "ok" },
        },
      },
    });

    const preDelId = uuidv7();
    const mainDelId = uuidv7();
    await db.query(
      `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "preprodGeneration", "taskId", outcome)
       VALUES ($1, $5, $3, $4, 'JOB', 'hire_agent', 'preprod', 1, NULL, 'accepted'),
              ($2, $5, $3, 'call:main-job', 'JOB', 'hire_agent', 'mainnet', NULL, $6, 'accepted')`,
      [
        preDelId,
        mainDelId,
        preprodTurnId,
        `decision:${hireDecision.id}`,
        now,
        taskId,
      ],
    );
    await db.query(
      `INSERT INTO ${link("preprod")} ("delegationId", network, "jobId") VALUES ($1, 'preprod', $2)`,
      [preDelId, preprodJobId],
    );
    await db.query(
      `INSERT INTO ${link("mainnet")} ("delegationId", network, "jobId") VALUES ($1, 'mainnet', $2)`,
      [mainDelId, mainnetJobId],
    );

    const toolCallsData = [
      {
        toolCallId: "call:find_agents",
        capability: "find_agents",
        inputHash: "h0",
        input: { query: "agent" },
        status: "COMPLETED" as const,
        result: {
          agents: [{ id: world.ids.agent, price: preprodAgentPriceMarker }],
        },
      },
      {
        toolCallId: `decision:${hireDecision.id}`,
        capability: "hire_agent",
        inputHash: "h1",
        input: { agentId: world.ids.agent },
        status: "COMPLETED" as const,
        targetId: preprodJobId,
        errorDetail: preprodErrorDetail,
        result: {
          executed: true,
          status: "ACCEPTED",
          resultingEntityId: preprodJobId,
        },
      },
      {
        toolCallId: `decision:${inputDecision.id}`,
        capability: "provide_job_input",
        inputHash: "h2",
        input: { eventId: world.eventId, jobId: preprodJobId, inputData: {} },
        status: "COMPLETED" as const,
        targetId: jobInputId,
        result: {
          executed: true,
          status: "ACCEPTED",
          resultingEntityId: jobInputId,
        },
      },
      {
        toolCallId: "call:status",
        capability: "get_job_status",
        inputHash: "h3",
        input: { jobId: preprodJobId },
        status: "COMPLETED" as const,
        result: {
          id: preprodJobId,
          status: "running",
          url: `/agents/${world.ids.agent}/jobs/${preprodJobId}`,
        },
      },
      {
        toolCallId: "call:read_ctx",
        capability: "read_context",
        inputHash: "h4",
        input: { section: "jobs" },
        status: "COMPLETED" as const,
        result: {
          jobs: [{ id: preprodJobId, status: "running" }],
          next: `2026-12-02T11:00:00.000Z|${preprodJobId}`,
        },
      },
      {
        toolCallId: "call:refresh_ctx",
        capability: "refresh_context",
        inputHash: "h5",
        input: {},
        status: "COMPLETED" as const,
        result: {
          jobs: [{ id: preprodJobId, status: "running" }],
          agents: [{ id: world.ids.agent, price: preprodAgentPriceMarker }],
          tasks: [{ id: taskId }],
          next: `2026-12-02T11:00:00.000Z|${preprodJobId}`,
        },
      },
      {
        toolCallId: "call:preview_job",
        capability: "preview_result",
        inputHash: "h6",
        input: { reference: { kind: "job", id: preprodJobId } },
        status: "COMPLETED" as const,
        result: {
          reference: { kind: "job", id: preprodJobId },
          network: "preprod",
          capturedAt: now.toISOString(),
          data: {
            id: previewSnapshotId,
            kind: "job",
            state: "available",
            title: "Preprod Job",
            status: "running",
            summary: null,
            capturedAt: now.toISOString(),
            sourceHref: `/agents/${world.ids.agent}/jobs/${preprodJobId}`,
            outputs: [
              {
                name: "Output",
                contentType: "text/plain",
                sizeBytes: 10,
                openHref: `/api/jobs/${preprodJobId}/files/file-1`,
                previewHref: `/api/jobs/${preprodJobId}/files/file-1`,
                downloadHref: `/api/jobs/${preprodJobId}/files/file-1?download=1`,
              },
            ],
          },
        },
      },
      {
        toolCallId: "call:list_sched",
        capability: "list_schedules",
        inputHash: "h7",
        input: {},
        status: "COMPLETED" as const,
        result: {
          schedules: [{ id: scheduleId, watchesJobId: preprodJobId }],
        },
      },
      {
        toolCallId: "call:create_sched",
        capability: "create_schedule",
        inputHash: "h8",
        input: {
          jobId: preprodJobId,
          stopRule: {
            mode: "when_target_settled",
            targetKind: "job",
            targetId: preprodJobId,
          },
        },
        status: "COMPLETED" as const,
        result: {
          id: scheduleId,
          jobId: preprodJobId,
          authority: {
            stopRule: {
              mode: "when_target_settled",
              targetKind: "job",
              targetId: preprodJobId,
            },
          },
        },
      },
      {
        toolCallId: "call:list_tasks",
        capability: "list_tasks",
        inputHash: "h9",
        input: {},
        status: "COMPLETED" as const,
        result: { tasks: [{ id: taskId }] },
      },
    ];
    for (const tc of toolCallsData) {
      await prisma.sokoBotToolCall.create({
        data: { turnId: preprodTurnId, ...tc },
      });
    }

    await prisma.sokoBotEvent.createMany({
      data: [
        {
          turnId: preprodTurnId,
          eveEventId: `ev-1-${preprodTurnId}`,
          eveStartIndex: 1,
          sequence: 1,
          type: "actions.requested",
          toolName: "get_job_status",
          toolCallId: "call:status",
          payload: { input: JSON.stringify({ jobId: preprodJobId }) },
        },
        {
          turnId: preprodTurnId,
          eveEventId: `ev-2-${preprodTurnId}`,
          eveStartIndex: 2,
          sequence: 2,
          type: "action.result",
          toolName: "hire_agent",
          toolCallId: `decision:${hireDecision.id}`,
          payload: {
            output: JSON.stringify({ resultingEntityId: preprodJobId }),
          },
        },
        {
          turnId: preprodTurnId,
          eveEventId: `ev-3-${preprodTurnId}`,
          eveStartIndex: 3,
          sequence: 3,
          type: "action.result",
          toolName: "list_tasks",
          toolCallId: "call:list_tasks",
          payload: { output: JSON.stringify({ tasks: [{ id: taskId }] }) },
        },
      ],
    });

    // 2. Mainnet turn with an attached Preprod Job (foreign Preprod delegation, unmatched toolCalls, events, packet, pendingDecisions, preview)
    await prisma.sokoBotTurn.create({
      data: {
        id: mainnetTurnId,
        sokoBotId: sharedBotId,
        workspaceId: orgWorkspaceId,
        requestedByUserId: entitledUser,
        askedByUserId: entitledUser,
        source: "CHAT",
        status: "COMPLETED",
        network: "mainnet",
        clientTurnId: `rich-main:${mainnetTurnId}`,
        userMessage: "Mainnet turn with mixed work",
        finalAnswer: "Done",
        createdAt: nowPlus1,
        capabilityNames: [
          "hire_agent",
          "get_job_status",
          "read_context",
          "preview_result",
          "create_task",
        ],
        deadlineAt: future,
        startedAt: nowPlus1,
        completedAt: nowPlus1,
        contextSnapshot: {
          create: {
            generatedAt: nowPlus1,
            schemaVersion: 1,
            hash: "mainnet-mixed-packet",
            packet: {
              memory: { version: 0 },
              jobs: [
                {
                  id: foreignPreprodJobId,
                  status: "running",
                  name: "Foreign Preprod Job",
                  spentCredits: preprodSpentCreditsMarker,
                },
                {
                  id: mainnetJobId,
                  status: "completed",
                  name: "Mainnet Job",
                  spentCredits: 3,
                },
              ],
              tasks: [{ id: taskId, status: "RUNNING" }],
              counts: { jobs: 2, agents: 0, tasks: 1, pendingDecisions: 2 },
              pendingDecisions: [],
            },
            byteSize: 128,
            tokenEstimate: 32,
            counts: { jobs: 2, agents: 0, tasks: 1 },
            omissions: {},
          },
        },
      },
    });

    const foreignHireDecision = await prisma.sokoBotPendingDecision.create({
      data: {
        turnId: mainnetTurnId,
        sokoBotId: sharedBotId,
        workspaceId: orgWorkspaceId,
        requestedByUserId: entitledUser,
        toolName: "hire_agent",
        status: "ACCEPTED",
        reason: "Foreign Preprod hire",
        expiresAt: future,
        resultingEntityId: foreignPreprodJobId,
        proposal: {
          agentId: world.ids.agent,
          name: "Foreign Preprod hire",
          inputSchema: { input_data: [] },
          inputData: {},
          maxCredits: 5,
        },
      },
    });
    const foreignPendingInputDecision =
      await prisma.sokoBotPendingDecision.create({
        data: {
          turnId: mainnetTurnId,
          sokoBotId: sharedBotId,
          workspaceId: orgWorkspaceId,
          requestedByUserId: entitledUser,
          toolName: "provide_job_input",
          status: "PENDING",
          reason: `Send approved input to Agent Job ${foreignPreprodJobId}`,
          expiresAt: future,
          proposal: {
            eventId: world.eventId,
            jobId: foreignPreprodJobId,
            inputData: { note: "pending" },
          },
        },
      });
    const mainnetTaskDecision = await prisma.sokoBotPendingDecision.create({
      data: {
        turnId: mainnetTurnId,
        sokoBotId: sharedBotId,
        workspaceId: orgWorkspaceId,
        requestedByUserId: entitledUser,
        toolName: "create_task",
        status: "PENDING",
        reason: "Create Mainnet Task",
        expiresAt: future,
        proposal: { name: "Mainnet Task" },
      },
    });
    await prisma.sokoBotContextSnapshot.update({
      where: { turnId: mainnetTurnId },
      data: {
        packet: {
          memory: { version: 0 },
          jobs: [
            {
              id: foreignPreprodJobId,
              status: "running",
              name: "Foreign Preprod Job",
              spentCredits: preprodSpentCreditsMarker,
            },
            {
              id: mainnetJobId,
              status: "completed",
              name: "Mainnet Job",
              spentCredits: 3,
            },
          ],
          tasks: [{ id: taskId, status: "RUNNING" }],
          counts: { jobs: 2, agents: 0, tasks: 1, pendingDecisions: 2 },
          pendingDecisions: [
            {
              id: foreignPendingInputDecision.id,
              toolName: "provide_job_input",
              reason: `Send approved input to Agent Job ${foreignPreprodJobId}`,
              expiresAt: future.toISOString(),
              createdAt: nowPlus1.toISOString(),
            },
            {
              id: mainnetTaskDecision.id,
              toolName: "create_task",
              reason: "Create Mainnet Task",
              expiresAt: future.toISOString(),
              createdAt: nowPlus1.toISOString(),
            },
          ],
        },
      },
    });

    const foreignDelId = uuidv7();
    const mainnetTurnMainDelId = uuidv7();
    await db.query(
      `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "preprodGeneration", "taskId", outcome)
       VALUES ($1, $5, $3, $4, 'JOB', 'hire_agent', 'preprod', 1, NULL, 'accepted'),
              ($2, $5, $3, 'call:main-turn-job', 'JOB', 'hire_agent', 'mainnet', NULL, NULL, 'accepted')`,
      [
        foreignDelId,
        mainnetTurnMainDelId,
        mainnetTurnId,
        `decision:${foreignHireDecision.id}`,
        nowPlus1,
      ],
    );
    await db.query(
      `INSERT INTO ${link("preprod")} ("delegationId", network, "jobId") VALUES ($1, 'preprod', $2)`,
      [foreignDelId, foreignPreprodJobId],
    );
    await db.query(
      `INSERT INTO ${link("mainnet")} ("delegationId", network, "jobId") VALUES ($1, 'mainnet', $2)`,
      [mainnetTurnMainDelId, mainnetJobId],
    );

    await prisma.sokoBotToolCall.createMany({
      data: [
        {
          turnId: mainnetTurnId,
          toolCallId: `decision:${foreignHireDecision.id}`,
          capability: "hire_agent",
          inputHash: "mh1",
          input: { agentId: world.ids.agent },
          status: "COMPLETED",
          targetId: foreignPreprodJobId,
          result: {
            executed: true,
            status: "ACCEPTED",
            resultingEntityId: foreignPreprodJobId,
          },
        },
        {
          turnId: mainnetTurnId,
          toolCallId: "call:unmatched-foreign-status",
          capability: "get_job_status",
          inputHash: "mh2",
          input: { jobId: foreignPreprodJobId },
          status: "COMPLETED",
          errorDetail: preprodErrorDetail,
          result: {
            id: foreignPreprodJobId,
            status: "running",
            url: `/agents/${world.ids.agent}/jobs/${foreignPreprodJobId}`,
          },
        },
        {
          turnId: mainnetTurnId,
          toolCallId: "call:mainnet-read-ctx",
          capability: "read_context",
          inputHash: "mh3",
          input: { section: "jobs" },
          status: "COMPLETED",
          result: {
            jobs: [
              { id: foreignPreprodJobId, status: "running" },
              { id: mainnetJobId, status: "completed" },
            ],
            next: `2026-12-02T11:01:00.000Z|${foreignPreprodJobId}`,
          },
        },
        {
          turnId: mainnetTurnId,
          toolCallId: "call:mainnet-preview-foreign",
          capability: "preview_result",
          inputHash: "mh4",
          input: { reference: { kind: "job", id: foreignPreprodJobId } },
          status: "COMPLETED",
          result: {
            reference: { kind: "job", id: foreignPreprodJobId },
            network: "preprod",
            capturedAt: nowPlus1.toISOString(),
            data: {
              id: foreignPreviewId,
              kind: "job",
              state: "available",
              title: "Foreign Preprod Job",
              status: "running",
              summary: null,
              capturedAt: nowPlus1.toISOString(),
              sourceHref: `/agents/${world.ids.agent}/jobs/${foreignPreprodJobId}`,
              outputs: [],
            },
          },
        },
        {
          turnId: mainnetTurnId,
          toolCallId: "call:main-turn-status",
          capability: "get_job_status",
          inputHash: "mh5",
          input: { jobId: mainnetJobId },
          status: "COMPLETED",
          result: { id: mainnetJobId, status: "completed" },
        },
      ],
    });
    await prisma.sokoBotEvent.createMany({
      data: [
        {
          turnId: mainnetTurnId,
          eveEventId: `ev-m1-${mainnetTurnId}`,
          eveStartIndex: 1,
          sequence: 1,
          type: "actions.requested",
          toolName: "get_job_status",
          toolCallId: "call:unmatched-foreign-status",
          payload: { input: JSON.stringify({ jobId: foreignPreprodJobId }) },
        },
        {
          turnId: mainnetTurnId,
          eveEventId: `ev-m2-${mainnetTurnId}`,
          eveStartIndex: 2,
          sequence: 2,
          type: "action.result",
          toolName: "get_job_status",
          toolCallId: "call:main-turn-status",
          payload: { output: JSON.stringify({ id: mainnetJobId }) },
        },
      ],
    });

    // 3. Turn whose only delegation, decision, and preview belong to Preprod (matches main's no-delegation / no-preview shape)
    await prisma.sokoBotTurn.create({
      data: {
        id: solePreprodTurnId,
        sokoBotId: sharedBotId,
        workspaceId: orgWorkspaceId,
        requestedByUserId: entitledUser,
        askedByUserId: entitledUser,
        source: "CHAT",
        status: "COMPLETED",
        network: "preprod",
        preprodGeneration: 1,
        clientTurnId: `rich-sole:${solePreprodTurnId}`,
        userMessage: "Single Preprod hire",
        finalAnswer: "Done",
        createdAt: nowPlus2,
        capabilityNames: ["hire_agent", "preview_result"],
        deadlineAt: future,
        startedAt: nowPlus2,
        completedAt: nowPlus2,
      },
    });
    const solePendingHireDecision = await prisma.sokoBotPendingDecision.create({
      data: {
        turnId: solePreprodTurnId,
        sokoBotId: sharedBotId,
        workspaceId: orgWorkspaceId,
        requestedByUserId: entitledUser,
        toolName: "hire_agent",
        status: "PENDING",
        reason: "Sole Preprod pending hire",
        expiresAt: future,
        proposal: {
          agentId: world.ids.agent,
          name: "Sole Preprod",
          inputSchema: { input_data: [] },
          inputData: {},
          maxCredits: 5,
        },
      },
    });
    const soleDelId = uuidv7();
    await db.query(
      `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "preprodGeneration", "taskId", outcome)
       VALUES ($1, $4, $2, $3, 'JOB', 'hire_agent', 'preprod', 1, NULL, 'accepted')`,
      [
        soleDelId,
        solePreprodTurnId,
        `decision:${solePendingHireDecision.id}`,
        nowPlus2,
      ],
    );
    await db.query(
      `INSERT INTO ${link("preprod")} ("delegationId", network, "jobId") VALUES ($1, 'preprod', $2)`,
      [soleDelId, preprodJobId],
    );
    await prisma.sokoBotToolCall.create({
      data: {
        turnId: solePreprodTurnId,
        toolCallId: "call:sole-preview",
        capability: "preview_result",
        inputHash: "sh1",
        input: { reference: { kind: "job", id: preprodJobId } },
        status: "COMPLETED",
        result: {
          reference: { kind: "job", id: preprodJobId },
          network: "preprod",
          capturedAt: nowPlus2.toISOString(),
          data: {
            id: solePreviewId,
            kind: "job",
            state: "available",
            title: "Sole Preprod Job",
            status: "running",
            summary: null,
            capturedAt: nowPlus2.toISOString(),
            sourceHref: `/agents/${world.ids.agent}/jobs/${preprodJobId}`,
            outputs: [],
          },
        },
      },
    });

    async function cleanupRich() {
      await db.query(
        `DELETE FROM ${net("preprod", "Job")} WHERE id IN ($1, $2)`,
        [preprodJobId, foreignPreprodJobId],
      );
      await db.query(`DELETE FROM ${net("mainnet", "Job")} WHERE id = $1`, [
        mainnetJobId,
      ]);
      await db.query(`DELETE FROM ${shared("task")} WHERE id = $1`, [taskId]);
      await db.query(`DELETE FROM ${shared("soko_bot")} WHERE id = $1`, [
        sharedBotId,
      ]);
      await db.query(
        `DELETE FROM ${shared("workspace")} WHERE id IN ($1, $2, $3)`,
        [orgWorkspaceId, outsiderWorkspace, adminWorkspace],
      );
      await db.query(`DELETE FROM ${shared("organization")} WHERE id = $1`, [
        orgId,
      ]);
      await db.query(
        `DELETE FROM ${shared("user")} WHERE id IN ($1, $2, $3, $4)`,
        [entitledUser, deniedUser, outsiderUser, adminUser],
      );
    }

    return {
      orgId,
      orgWorkspaceId,
      entitledUser,
      deniedUser,
      deniedMemberId,
      outsiderUser,
      outsiderWorkspace,
      adminUser,
      adminWorkspace,
      sharedBotId,
      preprodTurnId,
      mainnetTurnId,
      solePreprodTurnId,
      preprodJobId,
      foreignPreprodJobId,
      mainnetJobId,
      taskId,
      jobInputId,
      previewSnapshotId,
      foreignPreviewId,
      solePreviewId,
      scheduleId,
      preprodAgentPriceMarker,
      preprodSpentCreditsMarker,
      preprodErrorDetail,
      mainnetTaskDecisionId: mainnetTaskDecision.id,
      foreignPendingInputDecisionId: foreignPendingInputDecision.id,
      solePendingHireDecisionId: solePendingHireDecision.id,
      cleanupRich,
    };
  }

  splitIt("includes Preprod fields only with workspace access", async () => {
    const rich = await seedRichMixedOrgFixture();
    const serialize = (val: unknown) =>
      JSON.stringify(val, (_, v) => (typeof v === "bigint" ? String(v) : v));

    function expectNoPreprodMarkers(text: string, label: string) {
      for (const marker of [
        rich.preprodJobId,
        rich.foreignPreprodJobId,
        rich.previewSnapshotId,
        rich.foreignPreviewId,
        rich.solePreviewId,
        rich.jobInputId,
        rich.scheduleId,
        rich.preprodErrorDetail,
        String(rich.preprodAgentPriceMarker),
        String(rich.preprodSpentCreditsMarker),
        rich.foreignPendingInputDecisionId,
        rich.solePendingHireDecisionId,
      ]) {
        expect(text, `${label} marker ${marker}`).not.toContain(marker);
      }
    }

    try {
      // Entitled org member sees Preprod and Mainnet fields across bot state, turn list, and turn detail, even while Preprod is paused.
      await db.query(
        `UPDATE ${shared("sync_metadata")} SET "cursorId" = 'paused' WHERE key = 'network-pause:preprod'`,
      );

      const entitledApp = makeApp({
        userId: rich.entitledUser,
        workspaceId: rich.orgWorkspaceId,
        organizationId: rich.orgId,
      });

      const entitledBotRes = await entitledApp.request(`/${rich.sharedBotId}`, {
        headers: { [NETWORK_HEADER]: "mainnet" },
      });
      expect(entitledBotRes.status).toBe(200);
      const entitledBotText = await entitledBotRes.text();
      expect(entitledBotText).toContain(rich.foreignPreprodJobId);
      expect(entitledBotText).toContain(rich.solePendingHireDecisionId);
      expect(entitledBotText).toContain(rich.mainnetTaskDecisionId);

      const entitledListRes = await entitledApp.request(
        `/${rich.sharedBotId}/turns`,
        { headers: { [NETWORK_HEADER]: "mainnet" } },
      );
      expect(entitledListRes.status).toBe(200);
      const entitledListText = await entitledListRes.text();
      expect(entitledListText).toContain(rich.preprodJobId);
      expect(entitledListText).toContain(rich.foreignPreprodJobId);
      expect(entitledListText).toContain(rich.mainnetJobId);

      for (const [tid, expectedPreprodId] of [
        [rich.preprodTurnId, rich.preprodJobId],
        [rich.mainnetTurnId, rich.foreignPreprodJobId],
        [rich.solePreprodTurnId, rich.preprodJobId],
      ] as const) {
        const res = await entitledApp.request(
          `/${rich.sharedBotId}/turns/${tid}`,
          { headers: { [NETWORK_HEADER]: "mainnet" } },
        );
        expect(res.status).toBe(200);
        expect(await res.text()).toContain(expectedPreprodId);
      }

      // Platform admin sees Preprod and Mainnet fields on admin detail and admin action routes.
      const adminApp = makeApp({
        userId: rich.adminUser,
        workspaceId: rich.adminWorkspace,
        role: "admin",
      });
      const adminDetailRes = await adminApp.request(
        `/admin/soko-bots/${rich.sharedBotId}`,
      );
      expect(adminDetailRes.status).toBe(200);
      const adminDetailText = await adminDetailRes.text();
      expect(adminDetailText).toContain(rich.preprodJobId);
      expect(adminDetailText).toContain(rich.foreignPreprodJobId);
      expect(adminDetailText).toContain(rich.preprodErrorDetail);

      const adminActionRes = await adminApp.request(
        `/admin/soko-bots/${rich.sharedBotId}/actions`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            operationId: `op-admin-entitled:${uuidv7()}`,
            action: "PAUSE",
            reason: "Check entitled admin readback",
          }),
        },
      );
      expect(adminActionRes.status).toBe(200);
      const adminActionText = await adminActionRes.text();
      expect(adminActionText).toContain(rich.preprodJobId);
      expect(adminActionText).toContain(rich.foreignPreprodJobId);
      await adminApp.request(`/admin/soko-bots/${rich.sharedBotId}/actions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          operationId: `op-admin-resume:${uuidv7()}`,
          action: "RESUME",
          reason: "Resume after check",
        }),
      });

      // Disable organization Preprod access: Preprod-owned entries are absent across every reader while Mainnet fields stay unchanged.
      await db.query(
        `UPDATE ${shared("user")} SET "preprodEnabled" = true WHERE id = $1`,
        [rich.entitledUser],
      );
      await db.query(
        `UPDATE ${shared("organization")} SET "preprodEnabled" = false WHERE id = $1`,
        [rich.orgId],
      );

      // 1. Bot state route (GET /:sokoBotId) and direct getSokoBotState
      const deniedBotRes = await entitledApp.request(`/${rich.sharedBotId}`, {
        headers: { [NETWORK_HEADER]: "preprod" },
      });
      expect(deniedBotRes.status).toBe(200);
      const deniedBotText = await deniedBotRes.text();
      expectNoPreprodMarkers(deniedBotText, "GET /:sokoBotId");
      expect(deniedBotText).toContain(rich.mainnetTaskDecisionId);

      // 2. Turn list route (GET /:sokoBotId/turns): Preprod delegations and resultPreviews absent, Mainnet intact
      const deniedListRes = await entitledApp.request(
        `/${rich.sharedBotId}/turns`,
        { headers: { [NETWORK_HEADER]: "preprod" } },
      );
      expect(deniedListRes.status).toBe(200);
      const deniedListRaw = await deniedListRes.text();
      expectNoPreprodMarkers(deniedListRaw, "GET /:sokoBotId/turns");
      expect(deniedListRaw).toContain(rich.mainnetJobId);
      expect(deniedListRaw).toContain(rich.taskId);
      expect(deniedListRaw).toContain(rich.mainnetTaskDecisionId);
      const deniedListJson = JSON.parse(deniedListRaw) as {
        data: Array<{
          id: string;
          delegations: Array<{ id: string; jobId: string | null }>;
          pendingDecisions: Array<{ id: string }>;
          resultPreviews?: unknown[];
        }>;
      };
      const soleInList = deniedListJson.data.find(
        (t) => t.id === rich.solePreprodTurnId,
      )!;
      expect(soleInList.delegations).toEqual([]);
      expect(soleInList.pendingDecisions).toEqual([]);
      expect("resultPreviews" in soleInList).toBe(false);

      // 3. Turn detail route (GET /:sokoBotId/turns/:turnId) on Preprod turn, Mainnet turn with Preprod Job, and sole-Preprod turn
      for (const tid of [
        rich.preprodTurnId,
        rich.mainnetTurnId,
        rich.solePreprodTurnId,
      ]) {
        const res = await entitledApp.request(
          `/${rich.sharedBotId}/turns/${tid}`,
          { headers: { [NETWORK_HEADER]: "preprod" } },
        );
        expect(res.status).toBe(200);
        const raw = await res.text();
        expectNoPreprodMarkers(raw, `GET /:sokoBotId/turns/${tid}`);
        if (tid === rich.preprodTurnId) {
          expect(raw).toContain(rich.mainnetJobId);
          expect(raw).toContain(rich.taskId);
          const parsed = JSON.parse(raw) as {
            data: {
              resultPreviews: unknown[];
              contextSummary: {
                jobs: number;
                agents: number;
                tasks: number;
              };
              contextPacket: {
                jobs: unknown[];
                agents: unknown[];
                pendingDecisions: unknown[];
              };
            };
          };
          expect(parsed.data.resultPreviews).toEqual([]);
          expect(parsed.data.contextSummary).toMatchObject({
            jobs: 0,
            agents: 0,
            tasks: 1,
          });
          expect(parsed.data.contextPacket.jobs).toEqual([]);
          expect(parsed.data.contextPacket.agents).toEqual([]);
          expect(parsed.data.contextPacket.pendingDecisions).toEqual([]);
        } else if (tid === rich.mainnetTurnId) {
          expect(raw).toContain(rich.mainnetJobId);
          expect(raw).toContain(rich.taskId);
          expect(raw).toContain(rich.mainnetTaskDecisionId);
          const parsed = JSON.parse(raw) as {
            data: {
              delegations: Array<{ jobId: string | null }>;
              pendingDecisions: Array<{ id: string }>;
              toolCalls: Array<{
                capability: string;
                result: Record<string, unknown> | null;
              }>;
              resultPreviews: unknown[];
              contextSummary: { jobs: number; tasks: number };
              contextPacket: {
                jobs: Array<{ id: string }>;
                pendingDecisions: Array<{ id: string }>;
              };
            };
          };
          expect(parsed.data.delegations).toEqual([
            expect.objectContaining({ jobId: rich.mainnetJobId }),
          ]);
          expect(parsed.data.pendingDecisions.map((d) => d.id)).toEqual([
            rich.mainnetTaskDecisionId,
          ]);
          expect(parsed.data.resultPreviews).toEqual([]);
          expect(parsed.data.contextSummary).toMatchObject({
            jobs: 1,
            tasks: 1,
          });
          expect(parsed.data.contextPacket.jobs).toEqual([
            expect.objectContaining({ id: rich.mainnetJobId }),
          ]);
          expect(
            parsed.data.contextPacket.pendingDecisions.map((d) => d.id),
          ).toEqual([rich.mainnetTaskDecisionId]);
          const readCtx = parsed.data.toolCalls.find(
            (c) => c.capability === "read_context",
          )!;
          expect(readCtx.result).toEqual({
            jobs: [{ id: rich.mainnetJobId, status: "completed" }],
          });
          expect("next" in (readCtx.result ?? {})).toBe(false);
        } else {
          const parsed = JSON.parse(raw) as {
            data: {
              delegations: unknown[];
              pendingDecisions: unknown[];
              resultPreviews: unknown[];
            };
          };
          expect(parsed.data.delegations).toEqual([]);
          expect(parsed.data.pendingDecisions).toEqual([]);
          expect(parsed.data.resultPreviews).toEqual([]);
        }
      }

      // Re-enable org Preprod, then verify MCP token without oauthClientId, live DB role check, revoked member, wrong workspace, lab, and trace.
      await db.query(
        `UPDATE ${shared("organization")} SET "preprodEnabled" = true WHERE id = $1`,
        [rich.orgId],
      );

      // MCP OAuth token without oauthClientId receives no Preprod fields on bot state, turn list, turn detail, or admin routes.
      const mcpApp = makeApp({
        userId: rich.entitledUser,
        workspaceId: rich.orgWorkspaceId,
        organizationId: rich.orgId,
        authenticationMethod: "oauth",
      });
      for (const path of [
        `/${rich.sharedBotId}`,
        `/${rich.sharedBotId}/turns`,
        `/${rich.sharedBotId}/turns/${rich.preprodTurnId}`,
        `/${rich.sharedBotId}/turns/${rich.mainnetTurnId}`,
      ]) {
        const mcpRes = await mcpApp.request(path);
        expect(mcpRes.status).toBe(200);
        expectNoPreprodMarkers(await mcpRes.text(), `MCP ${path}`);
      }
      const mcpAdminApp = makeApp({
        userId: rich.adminUser,
        workspaceId: rich.adminWorkspace,
        role: "admin",
        authenticationMethod: "oauth",
      });
      const mcpAdminDetail = await mcpAdminApp.request(
        `/admin/soko-bots/${rich.sharedBotId}`,
      );
      expect(mcpAdminDetail.status).toBe(200);
      expectNoPreprodMarkers(await mcpAdminDetail.text(), "MCP admin detail");

      // Live DB role check: if DB role is downgraded from admin to user while session still passes admin, workspace rules apply.
      await db.query(
        `UPDATE ${shared("user")} SET role = 'user' WHERE id = $1`,
        [rich.adminUser],
      );
      const downgradedAdminDetail = await adminApp.request(
        `/admin/soko-bots/${rich.sharedBotId}`,
      );
      expect(downgradedAdminDetail.status).toBe(200);
      expectNoPreprodMarkers(
        await downgradedAdminDetail.text(),
        "downgraded admin detail",
      );
      await db.query(
        `UPDATE ${shared("user")} SET role = 'admin' WHERE id = $1`,
        [rich.adminUser],
      );

      // Revoked org member gets 404/403 on routes, and outsider with personal Preprod in another workspace sees no Preprod fields here.
      await db.query(`DELETE FROM ${shared("member")} WHERE id = $1`, [
        rich.deniedMemberId,
      ]);
      const revokedApp = makeApp({
        userId: rich.deniedUser,
        workspaceId: rich.orgWorkspaceId,
        organizationId: rich.orgId,
      });
      expect(
        (await revokedApp.request(`/${rich.sharedBotId}/turns`)).status,
      ).toBe(404);
      expect(
        (await revokedApp.request(`/admin/soko-bots/${rich.sharedBotId}`))
          .status,
      ).toBe(403);

      const wrongWsAdminView = await sokoBotControlPlane.getForAdmin(
        rich.sharedBotId,
        { userId: rich.outsiderUser },
      );
      expectNoPreprodMarkers(serialize(wrongWsAdminView), "wrongWsAdminView");

      // Unverified callers (getForAdmin without viewer, getSokoBotState with null viewer, loadLabScenarioTurn, and soko-bot-trace.mts)
      const unverifiedAdmin = await sokoBotControlPlane.getForAdmin(
        rich.sharedBotId,
      );
      const unverifiedAdminText = serialize(unverifiedAdmin);
      expectNoPreprodMarkers(unverifiedAdminText, "unverifiedAdmin");
      expect(unverifiedAdminText).toContain(rich.mainnetJobId);
      expect(unverifiedAdminText).toContain(rich.mainnetTaskDecisionId);

      const unverifiedState = await getSokoBotState(
        rich.entitledUser,
        rich.orgWorkspaceId,
        { kind: "id", sokoBotId: rich.sharedBotId },
        null,
      );
      expectNoPreprodMarkers(serialize(unverifiedState), "unverifiedState");
      expect(serialize(unverifiedState)).toContain(rich.mainnetTaskDecisionId);

      for (const tid of [
        rich.preprodTurnId,
        rich.mainnetTurnId,
        rich.solePreprodTurnId,
      ]) {
        const labTurn = await loadLabScenarioTurn(tid);
        const labText = serialize(labTurn);
        expectNoPreprodMarkers(labText, `loadLabScenarioTurn ${tid}`);
        if (tid !== rich.solePreprodTurnId) {
          expect(labText).toContain(rich.mainnetJobId);
          expect(labText).toContain(rich.taskId);
        } else {
          expect(labTurn.delegations).toEqual([]);
          expect(labTurn.decisions).toEqual([]);
        }
      }

      const argv = process.argv;
      const traceLines: string[] = [];
      const out = vi
        .spyOn(console, "log")
        .mockImplementation((...args) => traceLines.push(args.join(" ")));
      try {
        process.argv = [...argv.slice(0, 2), rich.preprodTurnId];
        // biome-ignore lint/plugin/no-dynamic-import-in-try: The finally block cleans up the test fixture even when the import fails.
        const traceModule = (await import(
          "../../scripts/soko-bot-trace.mjs"
        )) as {
          traceTurn: (id: string) => Promise<void>;
        };
        await traceModule.traceTurn(rich.mainnetTurnId);
        await traceModule.traceTurn(rich.solePreprodTurnId);
        const fullStdout = traceLines.join("\n");
        expectNoPreprodMarkers(fullStdout, "soko-bot-trace.mts");
        expect(fullStdout).toContain(`job=${rich.mainnetJobId}`);
      } finally {
        process.argv = argv;
        out.mockRestore();
      }

      // Ticket-41 wipe clears Preprod pending decisions before Preprod is turned off; historical shared turns still scrub without touching Preprod tables.
      await prisma.sokoBotPendingDecision.deleteMany({
        where: {
          sokoBotId: rich.sharedBotId,
          id: { not: rich.mainnetTaskDecisionId },
        },
      });
      flag.on = false;
      try {
        const offRec = recordStatements();
        try {
          for (const path of [
            `/${rich.sharedBotId}`,
            `/${rich.sharedBotId}/turns`,
            `/${rich.sharedBotId}/turns/${rich.preprodTurnId}`,
            `/${rich.sharedBotId}/turns/${rich.mainnetTurnId}`,
          ]) {
            const offRes = await entitledApp.request(path);
            expect(offRes.status).toBe(200);
            expectNoPreprodMarkers(await offRes.text(), `off ${path}`);
          }
          const offAdmin = await adminApp.request(
            `/admin/soko-bots/${rich.sharedBotId}`,
          );
          expect(offAdmin.status).toBe(200);
          expectNoPreprodMarkers(await offAdmin.text(), "off admin");

          const offLab = await loadLabScenarioTurn(rich.mainnetTurnId);
          expectNoPreprodMarkers(serialize(offLab), "off lab");
          expect(serialize(offLab)).toContain(rich.mainnetJobId);

          offRec.restore();
          const inspectStatements = networkStatementInspector();
          await inspectStatements(offRec, "mainnet");
        } finally {
          offRec.restore();
        }
      } finally {
        flag.on = true;
      }
    } finally {
      await rich.cleanupRich();
    }
  });

  splitIt("handles personal, impersonation, twins, and batching", async () => {
    const { ids } = world;
    const sameId = ids.job;
    await prisma.task.create({
      data: {
        id: sameId,
        workspaceId: ids.workspace,
        ownerId: ids.user,
        name: "Same-ID Mainnet Task",
        status: "RUNNING",
      },
    });
    await db.query(
      `INSERT INTO ${link("mainnet")} ("delegationId", network, "jobId") VALUES ($1, 'mainnet', $2)`,
      [ids.mainnet, sameId],
    );
    await db.query(
      `INSERT INTO ${link("preprod")} ("delegationId", network, "jobId") VALUES ($1, 'preprod', $2)`,
      [ids.preprod, sameId],
    );
    await prisma.sokoBotTurn.update({
      where: { id: ids.turn },
      data: {
        network: "preprod",
        preprodGeneration: 1,
      },
    });
    const hireDec = await world.decision("hire_agent", "PENDING");
    await prisma.sokoBotPendingDecision.update({
      where: { id: hireDec.id },
      data: { status: "ACCEPTED", resultingEntityId: sameId },
    });
    const inputDec = await world.decision("provide_job_input", "PENDING");
    await prisma.sokoBotPendingDecision.update({
      where: { id: inputDec.id },
      data: {
        status: "ACCEPTED",
        resultingEntityId: sameId,
        proposal: { eventId: world.eventId, jobId: sameId, inputData: {} },
      },
    });
    const mainTaskDec = await prisma.sokoBotPendingDecision.create({
      data: {
        turnId: ids.turn,
        sokoBotId: ids.bot,
        workspaceId: ids.workspace,
        requestedByUserId: ids.user,
        toolName: "create_task",
        status: "ACCEPTED",
        reason: "Create same-ID Task",
        expiresAt: new Date(Date.now() + 86_400_000),
        resultingEntityId: sameId,
        proposal: { name: "Same-ID Mainnet Task" },
      },
    });
    const taskDelId = uuidv7();
    await db.query(
      `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "taskId", outcome)
       VALUES ($1, now(), $2, 'call:same-task', 'TASK', 'create_task', 'mainnet', $3, 'accepted')`,
      [taskDelId, ids.turn, sameId],
    );

    try {
      // Impersonated non-Preprod personal owner: Preprod items are absent while same-ID Mainnet Job and Task stay intact,
      // and reads complete without waiting on Preprod table locks.
      const impersonatedApp = makeApp({
        userId: ids.user,
        workspaceId: ids.workspace,
        role: "user",
        impersonatedBy: uuidv7(),
      });

      await blocker.query("BEGIN");
      let checkBlocked: Client | undefined;
      try {
        await blocker.query(
          `LOCK TABLE ${net("preprod", "Job")}, ${link("preprod")} IN ACCESS EXCLUSIVE MODE`,
        );
        checkBlocked = new Client({
          connectionString: process.env.DATABASE_URL,
        });
        await checkBlocked.connect();
        const blockedQuery = checkBlocked
          .query(`SELECT count(*) FROM ${link("preprod")}`)
          .catch(() => null);
        let blocking: number[] = [];
        for (let i = 0; i < 50 && blocking.length === 0; i++) {
          const r = await db.query<{ pids: number[] }>(
            `SELECT pg_blocking_pids(pid) AS pids FROM pg_stat_activity WHERE query LIKE '%soko_bot_delegation_job%' AND pid <> pg_backend_pid()`,
          );
          blocking = r.rows.flatMap((row) => row.pids);
          if (blocking.length === 0)
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(blocking.length).toBeGreaterThan(0);

        const withDeadline = async <T>(work: Promise<T>, label: string) => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            return await Promise.race([
              work,
              new Promise<never>((_, reject) => {
                timer = setTimeout(
                  () => reject(new Error(`${label} waited on Preprod lock`)),
                  2_000,
                );
              }),
            ]);
          } finally {
            clearTimeout(timer);
          }
        };

        const botPending = Promise.resolve(impersonatedApp.request("/me"));
        let listPending: Promise<Response> | undefined;
        let detailPending: Promise<Response> | undefined;
        try {
          const botRes = await withDeadline(botPending, "GET /me");
          expect(botRes.status).toBe(200);
          listPending = Promise.resolve(impersonatedApp.request("/me/turns"));
          const listRes = await withDeadline(listPending, "GET /me/turns");
          expect(listRes.status).toBe(200);
          detailPending = Promise.resolve(
            impersonatedApp.request(`/me/turns/${ids.turn}`),
          );
          const detailRes = await withDeadline(
            detailPending,
            "GET /me/turns/:turnId",
          );
          expect(detailRes.status).toBe(200);
          const detailJson = (await detailRes.json()) as {
            data: {
              delegations: Array<{
                id: string;
                taskId: string | null;
                jobId: string | null;
              }>;
              pendingDecisions: Array<{
                id: string;
                toolName: string;
                resultingEntityId: string | null;
              }>;
            };
          };
          const delById = new Map(
            detailJson.data.delegations.map((d) => [d.id, d]),
          );
          expect(delById.has(ids.preprod)).toBe(false);
          expect(delById.get(ids.mainnet)?.jobId).toBe(sameId);
          expect(delById.get(taskDelId)?.taskId).toBe(sameId);

          const decById = new Map(
            detailJson.data.pendingDecisions.map((d) => [d.id, d]),
          );
          expect(decById.has(hireDec.id)).toBe(false);
          expect(decById.has(inputDec.id)).toBe(false);
          expect(decById.get(mainTaskDec.id)?.resultingEntityId).toBe(sameId);
        } finally {
          await blocker.query("ROLLBACK").catch(() => {});
          await blockedQuery;
          await botPending.catch(() => {});
          await listPending?.catch(() => {});
          await detailPending?.catch(() => {});
        }
      } finally {
        await blocker.query("ROLLBACK").catch(() => {});
        await checkBlocked?.end().catch(() => {});
      }

      // Enable personal Preprod flag: /admin/soko-bots/turns/:turnId includes Preprod delegation when on, and omits it when off.
      await prisma.user.update({
        where: { id: ids.user },
        data: { preprodEnabled: true, role: "admin" },
      });
      const adminLabApp = makeApp({
        userId: ids.user,
        workspaceId: ids.workspace,
        role: "admin",
      });
      const labRes = await adminLabApp.request(
        `/admin/soko-bots/turns/${ids.turn}`,
      );
      expect(labRes.status).toBe(200);
      const labJson = (await labRes.json()) as {
        data: { delegations: Array<{ id: string; jobId: string | null }> };
      };
      expect(
        labJson.data.delegations.find((d) => d.id === ids.preprod)?.jobId,
      ).toBe(sameId);

      flag.on = false;
      const offRes = await adminLabApp.request(
        `/admin/soko-bots/turns/${ids.turn}`,
      );
      expect(offRes.status).toBe(200);
      const offJson = (await offRes.json()) as {
        data: { delegations: Array<{ id: string; jobId: string | null }> };
      };
      expect(offJson.data.delegations.some((d) => d.id === ids.preprod)).toBe(
        false,
      );
      expect(
        offJson.data.delegations.find((d) => d.id === ids.mainnet)?.jobId,
      ).toBe(sameId);
      flag.on = true;

      // Batching rule: no growth in link-table reads between a 1-turn and a 10-turn list.
      const planner = new Client({
        connectionString: process.env.DATABASE_URL,
      });
      await planner.connect();
      try {
        const countReads = async (texts: readonly string[]) => {
          const counts = new Map<string, number>();
          for (const text of texts) {
            if (isControl(text)) continue;
            const plan = await planOf(process.env.DATABASE_URL!, text, {
              client: planner,
            });
            expect(plan.writes).toEqual([]);
            for (const rel of new Set(plan.reads)) {
              counts.set(rel, (counts.get(rel) ?? 0) + 1);
            }
          }
          return counts;
        };

        const oneTurnTrace = recordStatements();
        try {
          const oneListed = await sokoBotControlPlane.listTurns(
            ids.user,
            ids.workspace,
            { take: 20 },
          );
          expect(oneListed.turns).toHaveLength(1);
        } finally {
          oneTurnTrace.restore();
        }
        const oneTurnReads = await countReads(oneTurnTrace.texts);
        expect(
          oneTurnReads.get("preprod.soko_bot_delegation_job"),
        ).toBeGreaterThan(0);
        expect(
          oneTurnReads.get("mainnet.soko_bot_delegation_job"),
        ).toBeGreaterThan(0);

        const seededTurnIds = [ids.turn];
        for (let i = 0; i < 9; i++) {
          const extraTurn = await prisma.sokoBotTurn.create({
            data: {
              sokoBotId: ids.bot,
              workspaceId: ids.workspace,
              requestedByUserId: ids.user,
              source: "CHAT",
              status: "COMPLETED",
              network: "preprod",
              preprodGeneration: 1,
              clientTurnId: `batch:${i}`,
              userMessage: "Batch turn",
              capabilityNames: [],
              deadlineAt: new Date(Date.now() + 60_000),
            },
          });
          seededTurnIds.push(extraTurn.id);
          const extraPreDel = uuidv7();
          const extraMainDel = uuidv7();
          await db.query(
            `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, outcome)
             VALUES ($1, now(), $3, 'call:pre', 'JOB', 'hire_agent', 'preprod', 'accepted'),
                    ($2, now(), $3, 'call:main', 'JOB', 'hire_agent', 'mainnet', 'accepted')`,
            [extraPreDel, extraMainDel, extraTurn.id],
          );
          await db.query(
            `INSERT INTO ${link("preprod")} ("delegationId", network, "jobId") VALUES ($1, 'preprod', $2)`,
            [extraPreDel, sameId],
          );
          await db.query(
            `INSERT INTO ${link("mainnet")} ("delegationId", network, "jobId") VALUES ($1, 'mainnet', $2)`,
            [extraMainDel, sameId],
          );
        }

        const tenTurnTrace = recordStatements();
        let listed: Awaited<ReturnType<typeof sokoBotControlPlane.listTurns>>;
        try {
          listed = await sokoBotControlPlane.listTurns(
            ids.user,
            ids.workspace,
            { take: 20 },
          );
        } finally {
          tenTurnTrace.restore();
        }

        expect(listed.turns.length).toBeGreaterThanOrEqual(10);
        for (const tid of seededTurnIds) {
          const found = listed.turns.find((t) => t.id === tid);
          expect(found?.delegations.some((d) => d.jobId === sameId)).toBe(true);
        }

        const tenTurnReads = await countReads(tenTurnTrace.texts);
        expect(tenTurnReads.get("preprod.soko_bot_delegation_job")).toBe(
          oneTurnReads.get("preprod.soko_bot_delegation_job"),
        );
        expect(tenTurnReads.get("mainnet.soko_bot_delegation_job")).toBe(
          oneTurnReads.get("mainnet.soko_bot_delegation_job"),
        );
      } finally {
        await planner.end();
      }
    } finally {
      await db.query(`DELETE FROM ${shared("task")} WHERE id = $1`, [sameId]);
    }
  });

  it("issues no extra statements with Preprod off when a bot has pending hire and input decisions", async () => {
    const { ids } = world;
    await db.query(`DELETE FROM ${delegation} WHERE id = $1`, [ids.preprod]);
    await db.query(
      `INSERT INTO ${link("mainnet")} ("delegationId", network, "jobId") VALUES ($1, 'mainnet', $2)`,
      [ids.mainnet, ids.job],
    );
    flag.on = false;

    const future = new Date(Date.now() + 3_600_000);
    // Seed 50 newer Mainnet turns so ids.turn sits outside getForAdmin's 50-turn window.
    await prisma.sokoBotTurn.createMany({
      data: Array.from({ length: 50 }, (_, i) => ({
        sokoBotId: ids.bot,
        workspaceId: ids.workspace,
        requestedByUserId: ids.user,
        source: "CHAT" as const,
        status: "COMPLETED" as const,
        network: "mainnet",
        clientTurnId: `off-win:${i}`,
        userMessage: "Mainnet turn",
        createdAt: new Date(Date.now() + (i + 1) * 1_000),
        capabilityNames: [],
        deadlineAt: future,
      })),
    });

    const decHire = await prisma.sokoBotPendingDecision.create({
      data: {
        turnId: ids.turn,
        sokoBotId: ids.bot,
        workspaceId: ids.workspace,
        requestedByUserId: ids.user,
        toolName: "create_task",
        status: "PENDING",
        reason: "Baseline task decision A",
        expiresAt: future,
        proposal: { name: "Task A" },
      },
    });
    const decInput = await prisma.sokoBotPendingDecision.create({
      data: {
        turnId: ids.turn,
        sokoBotId: ids.bot,
        workspaceId: ids.workspace,
        requestedByUserId: ids.user,
        toolName: "create_task",
        status: "PENDING",
        reason: "Baseline task decision B",
        expiresAt: future,
        proposal: { name: "Task B" },
      },
    });

    const baselineState = recordStatements();
    try {
      await getSokoBotState(ids.user, ids.workspace);
    } finally {
      baselineState.restore();
    }
    const baselineAdmin = recordStatements();
    try {
      await sokoBotControlPlane.getForAdmin(ids.bot);
    } finally {
      baselineAdmin.restore();
    }

    await prisma.sokoBotPendingDecision.update({
      where: { id: decHire.id },
      data: {
        toolName: "hire_agent",
        reason: "Pending Mainnet hire",
        proposal: {
          agentId: ids.agent,
          name: "Mainnet hire",
          inputSchema: { input_data: [] },
          inputData: {},
          maxCredits: 5,
        },
      },
    });
    await prisma.sokoBotPendingDecision.update({
      where: { id: decInput.id },
      data: {
        toolName: "provide_job_input",
        reason: `Send approved input to Agent Job ${ids.job}`,
        proposal: {
          eventId: world.eventId,
          jobId: ids.job,
          inputData: { note: "ok" },
        },
      },
    });

    const jobState = recordStatements();
    let stateResult: Awaited<ReturnType<typeof getSokoBotState>>;
    try {
      stateResult = await getSokoBotState(ids.user, ids.workspace);
    } finally {
      jobState.restore();
    }
    const jobAdmin = recordStatements();
    let adminResult: Awaited<
      ReturnType<typeof sokoBotControlPlane.getForAdmin>
    >;
    try {
      adminResult = await sokoBotControlPlane.getForAdmin(ids.bot);
    } finally {
      jobAdmin.restore();
    }

    expect(stateResult?.pendingDecisions.map((d) => d.id).sort()).toEqual(
      [decHire.id, decInput.id].sort(),
    );
    expect(adminResult.pendingDecisions.map((d) => d.id).sort()).toEqual(
      [decHire.id, decInput.id].sort(),
    );
    expect([...jobState.texts].sort()).toEqual([...baselineState.texts].sort());
    expect([...jobAdmin.texts].sort()).toEqual([...baselineAdmin.texts].sort());

    const inspect = networkStatementInspector();
    await inspect(jobState, "mainnet");
    await inspect(jobAdmin, "mainnet");
  });
});
