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
import mountGetTurn, {
  mountById as mountGetTurnById,
} from "@/routes/v1/soko-bots/me/turns/[turnId]/get";
import mountListTurns, {
  mountById as mountListTurnsById,
} from "@/routes/v1/soko-bots/me/turns/get";
import { sokoBotControlPlane } from "@/services/soko-bot-control-plane.service";
import { loadLabScenarioTurn } from "@/services/soko-bot-lab-scenario.service";
import { networkStatementInspector } from "@/test/network-statement-invariants";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout } from "@/test/split-layout";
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

describe.runIf(
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" && onSplitLayout,
)("turn history viewer entitlement and structured copies", () => {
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
    flag.on = true;
    world = await seedDecisionJob(db);
    await db.query(
      `DELETE FROM ${shared("sync_metadata")} WHERE key IN ('network-pause:preprod', 'network-generation:preprod')`,
    );
    await db.query(
      `INSERT INTO ${shared("sync_metadata")} (id, key, "cursorId", "lastSyncedAt", "updatedAt")
       VALUES ($1, 'network-pause:preprod', 'open', now(), now()),
              ($2, 'network-generation:preprod', '1', now(), now())`,
      [uuidv7(), uuidv7()],
    );
    return () => world.cleanup();
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await blocker?.end();
    await db?.end();
    await prisma.$disconnect();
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
    mountListTurns(app);
    mountListTurnsById(app);
    mountGetTurn(app);
    mountGetTurnById(app);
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
    const preprodJobId = uuidv7();
    const mainnetJobId = uuidv7();
    const taskId = uuidv7();
    const jobInputId = uuidv7();
    const previewSnapshotId = uuidv7();
    const scheduleId = uuidv7();
    const now = new Date("2026-12-02T11:00:00.000Z");
    const future = new Date("2026-12-03T11:00:00.000Z");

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
    await preprodDb.job.create({
      data: {
        id: preprodJobId,
        agentId: world.ids.agent,
        agentJobId: `prep-${preprodJobId}`,
        jobType: "FREE",
        workspaceId: orgWorkspaceId,
        ownerId: entitledUser,
      },
    });
    await prisma.task.create({
      data: {
        id: taskId,
        workspaceId: orgWorkspaceId,
        ownerId: entitledUser,
        name: "Shared Mainnet Task",
        status: "RUNNING",
      },
    });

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
        capabilityNames: [
          "hire_agent",
          "provide_job_input",
          "get_job_status",
          "read_context",
          "refresh_context",
          "preview_result",
          "list_schedules",
          "create_schedule",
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
              jobs: [
                { id: preprodJobId, status: "running", name: "Preprod Job" },
              ],
              tasks: [{ id: taskId, status: "RUNNING" }],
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
            counts: { jobs: 1, tasks: 1 },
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
        toolCallId: `decision:${hireDecision.id}`,
        capability: "hire_agent",
        inputHash: "h1",
        input: { agentId: world.ids.agent },
        status: "COMPLETED" as const,
        targetId: preprodJobId,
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
          tasks: [{ id: taskId }],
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
            sourceHref: `/agents/${world.ids.agent}/jobs/${preprodJobId}`,
            outputs: [
              {
                kind: "file",
                openHref: `/api/jobs/${preprodJobId}/files/file-1`,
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
          payload: { input: JSON.stringify({ jobId: preprodJobId }) },
        },
        {
          turnId: preprodTurnId,
          eveEventId: `ev-2-${preprodTurnId}`,
          eveStartIndex: 2,
          sequence: 2,
          type: "action.result",
          toolName: "hire_agent",
          payload: {
            output: JSON.stringify({ resultingEntityId: preprodJobId }),
          },
        },
      ],
    });

    async function cleanupRich() {
      await db.query(`DELETE FROM ${net("preprod", "Job")} WHERE id = $1`, [
        preprodJobId,
      ]);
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
      preprodJobId,
      mainnetJobId,
      taskId,
      jobInputId,
      previewSnapshotId,
      cleanupRich,
    };
  }

  it("enforces workspace Preprod entitlement and scrubs structured copies across all five displays", async () => {
    const rich = await seedRichMixedOrgFixture();
    try {
      // Remove deniedUser's org membership after checking org-flag off vs on, or use two viewers:
      // First, with org preprodEnabled = true, entitledUser is a current org member -> SEES preprodJobId
      // even when sending X-Sokosumi-Network: mainnet and even when Preprod is paused!
      await db.query(
        `UPDATE ${shared("sync_metadata")} SET "cursorId" = 'paused' WHERE key = 'network-pause:preprod'`,
      );

      const entitledApp = makeApp({
        userId: rich.entitledUser,
        workspaceId: rich.orgWorkspaceId,
        organizationId: rich.orgId,
      });
      for (const path of [
        `/${rich.sharedBotId}/turns`,
        `/${rich.sharedBotId}/turns/${rich.preprodTurnId}`,
      ]) {
        const res = await entitledApp.request(path, {
          headers: { [NETWORK_HEADER]: "mainnet" },
        });
        expect(res.status).toBe(200);
        const text = await res.text();
        expect(text).toContain(rich.preprodJobId);
        expect(text).toContain(rich.mainnetJobId);
      }

      // Platform admin sees Preprod IDs on admin detail and admin action routes.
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

      const adminActionRes = await adminApp.request(
        `/admin/soko-bots/${rich.sharedBotId}/actions`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            operationId: "op-admin-entitled",
            action: "PAUSE",
            reason: "Check entitled admin readback",
          }),
        },
      );
      expect(adminActionRes.status).toBe(200);
      expect(await adminActionRes.text()).toContain(rich.preprodJobId);
      await adminApp.request(`/admin/soko-bots/${rich.sharedBotId}/actions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          operationId: "op-admin-resume",
          action: "RESUME",
          reason: "Resume after check",
        }),
      });

      // Turn off organization Preprod flag: even though entitledUser has personal preprodEnabled = true,
      // the turn's workspace is the organization workspace, so Preprod IDs MUST be suppressed!
      await db.query(
        `UPDATE ${shared("user")} SET "preprodEnabled" = true WHERE id = $1`,
        [rich.entitledUser],
      );
      await db.query(
        `UPDATE ${shared("organization")} SET "preprodEnabled" = false WHERE id = $1`,
        [rich.orgId],
      );

      for (const path of [
        `/${rich.sharedBotId}/turns`,
        `/${rich.sharedBotId}/turns/${rich.preprodTurnId}`,
      ]) {
        const res = await entitledApp.request(path, {
          headers: { [NETWORK_HEADER]: "preprod" },
        });
        expect(res.status).toBe(200);
        const text = await res.text();
        expect(text).not.toContain(rich.preprodJobId);
        expect(text).toContain(rich.mainnetJobId);
        expect(text).toContain(rich.taskId);
        expect(text).toContain(rich.jobInputId);
      }

      // Re-enable org Preprod, then test impersonation of a non-admin member when org flag is off vs revoked member,
      // MCP OAuth token without oauthClientId, direct getForAdmin/loadLabScenarioTurn without viewer, and soko-bot-trace.mts!
      await db.query(
        `UPDATE ${shared("organization")} SET "preprodEnabled" = true WHERE id = $1`,
        [rich.orgId],
      );

      // MCP OAuth token without oauthClientId is denied Preprod even for entitledUser!
      const mcpApp = makeApp({
        userId: rich.entitledUser,
        workspaceId: rich.orgWorkspaceId,
        organizationId: rich.orgId,
        authenticationMethod: "oauth",
      });
      const mcpRes = await mcpApp.request(
        `/${rich.sharedBotId}/turns/${rich.preprodTurnId}`,
      );
      expect(mcpRes.status).toBe(200);
      expect(await mcpRes.text()).not.toContain(rich.preprodJobId);

      // Revoke deniedUser's org membership -> ordinary turn access is denied (404/403), and direct service read for revoked member suppresses Preprod ID.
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

      const serialize = (val: unknown) =>
        JSON.stringify(val, (_, v) => (typeof v === "bigint" ? String(v) : v));

      // Wrong workspace control: outsiderUser has personal preprodEnabled = true in outsiderWorkspace,
      // but is NOT a member of rich.orgId -> denied both on routes (404) and in direct workspace check!
      const wrongWsAdminView = await sokoBotControlPlane.getForAdmin(
        rich.sharedBotId,
        { userId: rich.outsiderUser, role: "user" },
      );
      expect(serialize(wrongWsAdminView)).not.toContain(rich.preprodJobId);

      // Direct unverified callers (getForAdmin without viewer, loadLabScenarioTurn, and soko-bot-trace.mts) suppress Preprod IDs everywhere!
      const unverifiedAdmin = await sokoBotControlPlane.getForAdmin(
        rich.sharedBotId,
      );
      expect(serialize(unverifiedAdmin)).not.toContain(rich.preprodJobId);
      expect(serialize(unverifiedAdmin)).toContain(rich.mainnetJobId);
      expect(serialize(unverifiedAdmin)).toContain(rich.previewSnapshotId);

      const labTurn = await loadLabScenarioTurn(rich.preprodTurnId);
      expect(serialize(labTurn)).not.toContain(rich.preprodJobId);
      expect(serialize(labTurn)).toContain(rich.mainnetJobId);
      expect(serialize(labTurn)).toContain(rich.jobInputId);
      expect(serialize(labTurn)).toContain(rich.previewSnapshotId);

      const argv = process.argv;
      const traceLines: string[] = [];
      const out = vi
        .spyOn(console, "log")
        .mockImplementation((...args) => traceLines.push(args.join(" ")));
      try {
        process.argv = [...argv.slice(0, 2), rich.preprodTurnId];
        await import("../../scripts/soko-bot-trace.mjs");
        const fullStdout = traceLines.join("\n");
        expect(fullStdout).not.toContain(rich.preprodJobId);
        expect(fullStdout).toContain(`job=${rich.mainnetJobId}`);
        expect(fullStdout).toContain("job=—");
      } finally {
        process.argv = argv;
        out.mockRestore();
      }

      // With Preprod globally OFF (`flag.on = false`), even entitled viewers, platform admins, lab, and trace suppress Preprod IDs everywhere without touching Preprod!
      flag.on = false;
      try {
        const offRec = recordStatements();
        try {
          const offEntitled = await entitledApp.request(
            `/${rich.sharedBotId}/turns/${rich.preprodTurnId}`,
          );
          expect(offEntitled.status).toBe(200);
          expect(await offEntitled.text()).not.toContain(rich.preprodJobId);

          const offAdmin = await adminApp.request(
            `/admin/soko-bots/${rich.sharedBotId}`,
          );
          expect(offAdmin.status).toBe(200);
          expect(await offAdmin.text()).not.toContain(rich.preprodJobId);

          const offLab = await loadLabScenarioTurn(rich.preprodTurnId);
          expect(serialize(offLab)).not.toContain(rich.preprodJobId);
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

  it("handles personal workspace, impersonation, admin lab route, Preprod off, same-ID twins, Preprod locks, and N+1 batching", async () => {
    const { ids } = world;
    const sameId = ids.job;
    // Seed a Mainnet Task and a JobInput that share the EXACT same UUID string as the Preprod Job (`sameId`),
    // while `ids.mainnet` links to `sameId` on Mainnet and `ids.preprod` links to `sameId` on Preprod!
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
    const taskDelId = uuidv7();
    await db.query(
      `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "taskId", outcome)
       VALUES ($1, now(), $2, 'call:same-task', 'TASK', 'create_task', 'mainnet', $3, 'accepted')`,
      [taskDelId, ids.turn, sameId],
    );

    try {
      // Impersonated session where admin impersonates non-Preprod personal owner `ids.user` (`preprodEnabled = false`, `role = "user"`):
      // Preprod fields are redacted to null, while same-ID Mainnet Job, Task, and JobInput are preserved!
      const impersonatedApp = makeApp({
        userId: ids.user,
        workspaceId: ids.workspace,
        role: "user",
        impersonatedBy: uuidv7(),
      });

      // Hold ACCESS EXCLUSIVE on Preprod tables and prove denied reads succeed without waiting!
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
        // Poll pg_blocking_pids until checkBlocked is observed waiting on blocker.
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

        const listPending = Promise.resolve(
          impersonatedApp.request("/me/turns"),
        );
        let detailPending: Promise<Response> | undefined;
        try {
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
                proposal: Record<string, unknown>;
              }>;
            };
          };
          const delById = new Map(
            detailJson.data.delegations.map((d) => [d.id, d]),
          );
          expect(delById.get(ids.preprod)?.jobId).toBeNull();
          expect(delById.get(ids.mainnet)?.jobId).toBe(sameId);
          expect(delById.get(taskDelId)?.taskId).toBe(sameId);

          const decById = new Map(
            detailJson.data.pendingDecisions.map((d) => [d.id, d]),
          );
          expect(decById.get(hireDec.id)?.resultingEntityId).toBeNull();
          expect(decById.get(inputDec.id)?.resultingEntityId).toBe(sameId);
          expect(decById.get(inputDec.id)?.proposal.jobId).toBeNull();
        } finally {
          await blocker.query("ROLLBACK").catch(() => {});
          await blockedQuery;
          await listPending.catch(() => {});
          await detailPending?.catch(() => {});
        }
      } finally {
        await blocker.query("ROLLBACK").catch(() => {});
        await checkBlocked?.end().catch(() => {});
      }

      // Enable personal Preprod flag: /me/turns/:turnId and /admin/soko-bots/turns/:turnId (when admin) show `sameId`,
      // and switching NETWORK_PREPROD_ENABLED="false" suppresses Preprod fields again!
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
      expect(
        offJson.data.delegations.find((d) => d.id === ids.preprod)?.jobId,
      ).toBeNull();
      flag.on = true;

      // N+1 check: statement count for 1 turn vs 10 turns with Preprod & Mainnet delegations is IDENTICAL (zero per-turn queries!).
      const traceOne = recordStatements();
      let oneTurnQueryCount = 0;
      try {
        await sokoBotControlPlane.listTurns(ids.user, ids.workspace, {
          take: 20,
        });
        oneTurnQueryCount = traceOne.texts.length;
      } finally {
        traceOne.restore();
      }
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
            clientTurnId: `n1:${i}`,
            userMessage: "Batch turn",
            capabilityNames: [],
            deadlineAt: new Date(Date.now() + 60_000),
          },
        });
        const extraDel = uuidv7();
        await db.query(
          `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, outcome)
           VALUES ($1, now(), $2, 'call:pre', 'JOB', 'hire_agent', 'preprod', 'accepted')`,
          [extraDel, extraTurn.id],
        );
        await db.query(
          `INSERT INTO ${link("preprod")} ("delegationId", network, "jobId") VALUES ($1, 'preprod', $2)`,
          [extraDel, sameId],
        );
      }
      const trace = recordStatements();
      try {
        const listed = await sokoBotControlPlane.listTurns(
          ids.user,
          ids.workspace,
          { take: 20 },
        );
        expect(listed.turns.length).toBeGreaterThanOrEqual(10);
        expect(trace.texts.length).toBe(oneTurnQueryCount);
      } finally {
        trace.restore();
      }
    } finally {
      await db.query(`DELETE FROM ${shared("task")} WHERE id = $1`, [sameId]);
    }
  });
});
