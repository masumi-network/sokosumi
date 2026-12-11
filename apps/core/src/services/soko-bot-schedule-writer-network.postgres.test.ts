/**
 * Ticket 54, slice 15b: a schedule row is written to the table of the Network
 * its tag names, and to no other. Split layout, Preprod on: a Preprod turn's
 * follow-up lands in Preprod's table with its tag and generation; a Preprod
 * turn's update, delete and list reach Preprod's schedules only; a console
 * create, update or delete under a Preprod request lands in Mainnet's table;
 * a Job that exists in the other Network only is refused by the check before
 * the insert; a Preprod create while Preprod is off keeps `networkStamp`'s
 * refusal.
 */
// First: the `/v1` router needs `.openapi` on the schemas `@sokosumi/utils` exports.
import "@hono/zod-openapi";
import { randomUUID } from "node:crypto";
import { netTable, netType } from "@sokosumi/database/sql-tables";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import * as env from "@/config/env";
import { errorHandler } from "@/helpers/error-handler";
import { jsonInput } from "@/helpers/prisma-json";
import { DetachedNetworkRefusal } from "@/lib/soko-bot/detached-network-refusal";
import { onSplitLayout } from "@/test/split-layout";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres") &&
  onSplitLayout;
const GENERATION = 3;
const COLD_IMPORT_TIMEOUT_MS = 60_000;

describe.skipIf(!enabled)("Soko Bot schedule writers by Network", () => {
  let prisma: typeof import("@/lib/db/prisma").default;
  let networkScope: typeof import("@/lib/db/network-scope");
  let control: typeof import("@/helpers/preprod-control");
  let service: typeof import("./soko-bot-schedule.service");
  let proactive: typeof import("./soko-bot-proactive.service");
  let dispatch: typeof import("./soko-bot-runtime/dispatch-schedules");
  let honoModule: typeof import("@/lib/hono");
  let sokoBotControlPlane: typeof import("./soko-bot-control-plane.service").sokoBotControlPlane;
  let savedControl: { key: string; cursorId: string | null }[] = [];
  let userId: string;
  let workspaceId: string;
  let botId: string;
  let turnId: string;
  const jobs: { network: "mainnet" | "preprod"; id: string }[] = [];
  const agents: { network: "mainnet" | "preprod"; id: string }[] = [];

  const db = (network: "mainnet" | "preprod") =>
    networkScope.createNetworkScope(network).networkDb;
  const rows = (network: "mainnet" | "preprod") =>
    db(network).sokoBotSchedule.findMany({
      where: { sokoBotId: botId },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });

  beforeAll(async () => {
    vi.stubEnv("NETWORK_PREPROD_ENABLED", "true");
    prisma = (await import("@/lib/db/prisma")).default;
    networkScope = await import("@/lib/db/network-scope");
    control = await import("@/helpers/preprod-control");
    service = await import("./soko-bot-schedule.service");
    proactive = await import("./soko-bot-proactive.service");
    dispatch = await import("./soko-bot-runtime/dispatch-schedules");
    honoModule = await import("@/lib/hono");
    ({ sokoBotControlPlane } = await import(
      "./soko-bot-control-plane.service"
    ));
    savedControl = await prisma.syncMetadata.findMany({
      where: {
        key: {
          in: [control.PREPROD_PAUSE_KEY, control.PREPROD_GENERATION_KEY],
        },
      },
      select: { key: true, cursorId: true },
    });
  }, COLD_IMPORT_TIMEOUT_MS);

  beforeEach(async () => {
    for (const [key, cursorId] of [
      [control.PREPROD_PAUSE_KEY, "open"],
      [control.PREPROD_GENERATION_KEY, String(GENERATION)],
    ] as const)
      await prisma.syncMetadata.upsert({
        where: { key },
        create: { key, cursorId, lastSyncedAt: new Date() },
        update: { cursorId },
      });
    userId = randomUUID();
    await prisma.user.create({
      data: {
        id: userId,
        name: "Network writer",
        email: `${userId}@example.test`,
        emailVerified: true,
        role: "admin",
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    workspaceId = (await prisma.workspace.create({ data: { userId } })).id;
    botId = (
      await prisma.sokoBot.create({
        data: { userId, workspaceId, proactiveDailyLimit: 10_000 },
      })
    ).id;
    turnId = (
      await prisma.sokoBotTurn.create({
        data: {
          sokoBotId: botId,
          requestedByUserId: userId,
          workspaceId,
          source: "CHAT",
          status: "RUNNING",
          clientTurnId: `chat:${randomUUID()}`,
          userMessage: "Follow up.",
          capabilityNames: [],
          deadlineAt: new Date(Date.now() + 3_600_000),
        },
      })
    ).id;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await prisma.sokoBotToolCall.deleteMany({ where: { turnId } });
    for (const network of ["mainnet", "preprod"] as const)
      await db(network).sokoBotSchedule.deleteMany({
        where: { sokoBotId: botId },
      });
    await prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: botId } });
    await prisma.sokoBot.deleteMany({ where: { id: botId } });
    for (const job of jobs.splice(0))
      await db(job.network).job.delete({ where: { id: job.id } });
    for (const agent of agents.splice(0)) {
      const scope = db(agent.network);
      const row = await scope.agent.delete({ where: { id: agent.id } });
      await scope.agentPricing.delete({ where: { id: row.pricingId } });
    }
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.syncMetadata.deleteMany({
      where: {
        key: {
          in: [control.PREPROD_PAUSE_KEY, control.PREPROD_GENERATION_KEY],
        },
      },
    });
    for (const row of savedControl)
      await prisma.syncMetadata.create({
        data: { ...row, lastSyncedAt: new Date() },
      });
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await prisma.$disconnect();
  });

  /** A Job in one Network's table; the other Network's table has none of this id. */
  async function seedJob(network: "mainnet" | "preprod") {
    const scope = networkScope.createNetworkScope(network);
    const agent = await scope.networkDb.agent.create({
      data: {
        blockchainIdentifier: randomUUID(),
        name: "Agent",
        isShown: true,
        lastUptimeCheck: new Date(),
        uptimeCount: 1,
        uptimeCheckCount: 1,
        pricing: { create: { pricingType: "FREE" } },
      },
    });
    agents.push({ network, id: agent.id });
    const id = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO ${netTable(network, "Job")} (
        "id", "updatedAt", "ownerId", "agentId", "agentJobId", "jobType", "workspaceId")
      VALUES (${id}, NOW(), ${userId}, ${agent.id}, 'remote',
        'FREE'::${netType(network, "JobType")}, ${workspaceId}::uuid)`;
    jobs.push({ network, id });
    return id;
  }

  const turnAuthorized = (
    provenance:
      | { network: "mainnet" }
      | { network: "preprod"; expectedPreprodGeneration: number },
    capabilities: string[],
  ) => {
    const nowSeconds = Math.floor(Date.now() / 1_000);
    return {
      scope: networkScope.createNetworkScope(provenance.network),
      provenance,
      askedByKind: "OWNER",
      classificationConfidence: 1,
      toolCallLimit: 40,
      reader: { userId, audience: "OWNER", sharedScope: null },
      grant: {
        issuer: "sokosumi-core",
        audience: "soko-bot-runtime",
        subject: userId,
        jwtId: randomUUID(),
        sokoBotId: botId,
        userId,
        workspaceId,
        sessionId: "sess-network",
        turnId,
        contextSnapshotId: randomUUID(),
        memoryRevisionId: null,
        memoryVersion: 1,
        capabilities,
        issuedAt: nowSeconds,
        expiresAt: nowSeconds + 3_600,
      },
      turn: {
        id: turnId,
        clientTurnId: `chat:${turnId}`,
        sokoBotId: botId,
        workspaceId,
        actingUserId: userId,
        requestedByUserId: userId,
        askedByUserId: null,
        parentTurnId: null,
        botProjectId: null,
        eveSessionId: "sess-network",
        versionId: "v36",
        modelId: null,
        source: "CHAT",
        chainDepth: 0,
        intentId: null,
        intentRevision: 0,
      },
    } as unknown as Parameters<typeof dispatch.dispatchSchedulesTools>[2];
  };

  const runtime = {
    requireMutationAuthority: async () => undefined,
    commitReceipt: async <T>(
      _authorized: unknown,
      _toolCallId: string,
      _targetId: string,
      result: T,
    ) => result,
  } as unknown as Parameters<typeof dispatch.dispatchSchedulesTools>[0];

  const tool = async (
    authorized: ReturnType<typeof turnAuthorized>,
    capability:
      | "create_schedule"
      | "update_schedule"
      | "delete_schedule"
      | "list_schedules",
    input: Record<string, unknown>,
  ) => {
    const toolCallId = `call-${randomUUID()}`;
    if (capability !== "list_schedules")
      await prisma.sokoBotToolCall.create({
        data: {
          turnId,
          toolCallId,
          capability,
          actorBotId: botId,
          inputHash: `hash-${toolCallId}`,
          input: {},
          status: "PENDING",
        },
      });
    return dispatch.dispatchSchedulesTools(
      runtime,
      { sessionId: "sess-network", turnId, capability, toolCallId, input },
      authorized,
    ) as Promise<Record<string, unknown>>;
  };

  const preprodTurn = () =>
    turnAuthorized(
      { network: "preprod", expectedPreprodGeneration: GENERATION },
      [
        "create_schedule",
        "update_schedule",
        "delete_schedule",
        "list_schedules",
      ],
    );
  const mainnetTurn = () =>
    turnAuthorized({ network: "mainnet" }, [
      "create_schedule",
      "update_schedule",
      "delete_schedule",
      "list_schedules",
    ]);
  const future = () => new Date(Date.now() + 86_400_000).toISOString();

  it("row 4: a Preprod turn's follow-up on a Preprod Job lands in Preprod's table, tagged and stamped", async () => {
    const jobId = await seedJob("preprod");
    const created = await tool(preprodTurn(), "create_schedule", {
      name: "Follow the Preprod Job",
      timezone: "UTC",
      runAt: future(),
      prompt: "Look at the result.",
      jobId,
    });
    expect(created.id).toEqual(expect.any(String));
    expect(await rows("mainnet")).toEqual([]);
    expect(await rows("preprod")).toMatchObject([
      {
        id: created.id,
        network: "preprod",
        preprodGeneration: GENERATION,
        jobId,
        sokoBotId: botId,
      },
    ]);
  });

  it("row 6: a Job that exists in the other Network only is refused by the check, in both directions", async () => {
    const mainnetJob = await seedJob("mainnet");
    const preprodJob = await seedJob("preprod");
    const input = (jobId: string) => ({
      name: "Follow",
      timezone: "UTC",
      runAt: future(),
      prompt: "Look.",
      jobId,
    });
    const refusal = /The Job to watch is not in this workspace/;
    await expect(
      tool(preprodTurn(), "create_schedule", input(mainnetJob)),
    ).rejects.toThrow(refusal);
    await expect(
      tool(mainnetTurn(), "create_schedule", input(preprodJob)),
    ).rejects.toThrow(refusal);
    // The check answered, not the database's key: nothing was inserted.
    expect(await rows("mainnet")).toEqual([]);
    expect(await rows("preprod")).toEqual([]);
    const created = await tool(
      mainnetTurn(),
      "create_schedule",
      input(mainnetJob),
    );
    expect((await rows("mainnet")).map((row) => row.id)).toEqual([created.id]);
  });

  it("row 5: a Preprod turn's update, delete and list reach Preprod's schedules only", async () => {
    const jobId = await seedJob("preprod");
    const mainnetRow = await service.createSokoBotSchedule({
      network: "mainnet",
      userId,
      workspaceId,
      sokoBotId: botId,
      name: "Same name",
      timezone: "UTC",
      cronExpression: "0 9 * * *",
      prompt: "Mainnet's.",
    });
    const preprodRow = await tool(preprodTurn(), "create_schedule", {
      name: "Same name",
      timezone: "UTC",
      runAt: future(),
      prompt: "Preprod's.",
      jobId,
    });
    const listed = (await tool(preprodTurn(), "list_schedules", {
      scope: "mine",
    })) as { schedules: { id: string }[] };
    expect(listed.schedules.map((row) => row.id)).toEqual([preprodRow.id]);
    const mainnetListed = (await tool(mainnetTurn(), "list_schedules", {
      scope: "mine",
    })) as { schedules: { id: string }[] };
    expect(mainnetListed.schedules.map((row) => row.id)).toEqual([
      mainnetRow.id,
    ]);

    // One name on both Networks is one schedule to each turn.
    await tool(preprodTurn(), "update_schedule", {
      scheduleName: "Same name",
      enabled: false,
    });
    expect((await rows("preprod"))[0]?.enabled).toBe(false);
    expect((await rows("mainnet"))[0]?.enabled).toBe(true);
    // A Preprod turn cannot reach Mainnet's schedule by its id.
    await expect(
      tool(preprodTurn(), "delete_schedule", { scheduleId: mainnetRow.id }),
    ).rejects.toThrow(/Schedule not found/);
    await tool(preprodTurn(), "delete_schedule", { scheduleName: "Same name" });
    expect(await rows("preprod")).toEqual([]);
    expect((await rows("mainnet")).map((row) => row.id)).toEqual([
      mainnetRow.id,
    ]);
  });

  /** The console's `/v1/soko-bots` routes, called under a Preprod request scope. */
  const preprodConsole = (
    ...mounts: ((
      app: ReturnType<typeof honoModule.createNestedOpenAPIHono>,
    ) => void)[]
  ) => {
    const app = honoModule.createNestedOpenAPIHono().onError(errorHandler);
    app.use("*", async (c, next) => {
      c.set("requestId", randomUUID());
      c.set("networkScope", networkScope.createNetworkScope("preprod"));
      c.set("authContext", {
        actor: "user",
        userId,
        role: "admin",
        organizationId: null,
      });
      c.set("workspaceContext", { workspaceId, organizationId: null, userId });
      await next();
    });
    const routes = honoModule.createNestedOpenAPIHono();
    for (const mount of mounts) mount(routes);
    app.route("/v1/soko-bots", routes);
    return app;
  };

  it("a console create under a Preprod request lands in Mainnet's table", async () => {
    const { default: mountPost } = await import(
      "@/routes/v1/soko-bots/me/schedules/post"
    );
    const app = preprodConsole(mountPost);
    const response = await app.request("/v1/soko-bots/me/schedules", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Console",
        timezone: "UTC",
        cronExpression: "0 9 * * *",
        prompt: "From a Preprod request.",
      }),
    });
    expect(response.status, await response.clone().text()).toBe(201);
    expect(await rows("preprod")).toEqual([]);
    expect(await rows("mainnet")).toMatchObject([
      { name: "Console", network: "mainnet", preprodGeneration: null },
    ]);
  });

  it("a console update and delete under a Preprod request change Mainnet's schedule only, on both route forms", async () => {
    const [{ default: mountPatch }, { default: mountDelete }, byId] =
      await Promise.all([
        import("@/routes/v1/soko-bots/me/schedules/[scheduleId]/patch"),
        import("@/routes/v1/soko-bots/me/schedules/[scheduleId]/delete"),
        import("@/routes/v1/soko-bots/by-id/schedules"),
      ]);
    const app = preprodConsole(
      mountPatch,
      mountDelete,
      byId.mountSokoBotScheduleByIdRoutes,
    );
    await tool(preprodTurn(), "create_schedule", {
      name: "Preprod",
      timezone: "UTC",
      runAt: future(),
      prompt: "Preprod.",
      jobId: await seedJob("preprod"),
    });
    const preprod = await rows("preprod");
    expect(preprod).toHaveLength(1);
    const mainnet = (name: string) =>
      service.createSokoBotSchedule({
        network: "mainnet",
        userId,
        workspaceId,
        sokoBotId: botId,
        name,
        timezone: "UTC",
        cronExpression: "0 9 * * *",
        prompt: "Console.",
      });
    const paths = [
      `/v1/soko-bots/me/schedules/${(await mainnet("By me")).id}`,
      `/v1/soko-bots/${botId}/schedules/${(await mainnet("By id")).id}`,
    ];
    for (const path of paths) {
      const response = await app.request(path, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      });
      expect(response.status, await response.clone().text()).toBe(200);
    }
    expect(await rows("mainnet")).toMatchObject([
      { name: "By id", enabled: false, network: "mainnet" },
      { name: "By me", enabled: false, network: "mainnet" },
    ]);
    expect(await rows("preprod")).toEqual(preprod);
    for (const path of paths) {
      const response = await app.request(path, { method: "DELETE" });
      expect(response.status, await response.clone().text()).toBe(200);
    }
    expect(await rows("mainnet")).toEqual([]);
    expect(await rows("preprod")).toEqual(preprod);
  });

  it("completeness: after every writer ran, Mainnet's table has no Preprod row and Preprod's only Preprod rows", async () => {
    const jobId = await seedJob("preprod");
    await tool(mainnetTurn(), "create_schedule", {
      name: "Mainnet by tool",
      timezone: "UTC",
      cronExpression: "0 9 * * *",
      prompt: "Mainnet.",
    });
    await tool(preprodTurn(), "create_schedule", {
      name: "Preprod by tool",
      timezone: "UTC",
      runAt: future(),
      prompt: "Preprod.",
      jobId,
    });
    await service.createSokoBotSchedule({
      network: "mainnet",
      userId,
      workspaceId,
      sokoBotId: botId,
      name: "Mainnet by service",
      timezone: "UTC",
      cronExpression: "0 10 * * *",
      prompt: "Service.",
    });
    await proactive.ensureSystemSchedules({
      id: botId,
      userId,
      workspaceId,
      ingestTimezone: "Europe/Berlin",
    });
    await proactive.retimeSystemSchedules(botId, "America/New_York");
    const mainnet = await rows("mainnet");
    const preprod = await rows("preprod");
    expect(mainnet.length).toBeGreaterThan(2);
    expect(mainnet.some((row) => row.network === "preprod")).toBe(false);
    expect(preprod.length).toBe(1);
    expect(preprod.every((row) => row.network === "preprod")).toBe(true);
    expect(mainnet.filter((row) => row.systemKey).length).toBeGreaterThan(0);
    expect(preprod.filter((row) => row.systemKey)).toEqual([]);
  });

  it("a name is read literally: `%` and `_` are not patterns, in a create and in a lookup", async () => {
    await proactive.ensureSystemSchedules({
      id: botId,
      userId,
      workspaceId,
      ingestTimezone: "UTC",
    });
    const [builtIn] = await db("mainnet").sokoBotSchedule.findMany({
      where: { sokoBotId: botId, systemKey: { not: null } },
    });
    const input = (name: string) => ({
      network: "mainnet" as const,
      userId,
      workspaceId,
      sokoBotId: botId,
      name,
      timezone: "UTC",
      cronExpression: "0 9 * * *",
      prompt: "Literal.",
    });
    // Neither is the built-in rhythm's name, whatever it matches as a pattern.
    await service.createSokoBotSchedule(input("%"));
    await service.createSokoBotSchedule(
      input(`${(builtIn?.name ?? "x").replace(/./, "_")}`),
    );
    await expect(
      service.createSokoBotSchedule(input((builtIn?.name ?? "").toUpperCase())),
    ).rejects.toThrow(/is a built-in rhythm/);
    await service.createSokoBotSchedule(input("50% off_deal"));
    await service.createSokoBotSchedule(input("50x offXdeal"));
    const edited = await service.updateSokoBotSchedule({
      network: "mainnet",
      userId,
      scheduleName: "50% OFF_deal",
      enabled: false,
    });
    expect(edited.name).toBe("50% off_deal");
    expect(
      (
        await db("mainnet").sokoBotSchedule.findUniqueOrThrow({
          where: { id: edited.id },
        })
      ).enabled,
    ).toBe(false);
    expect(
      (await rows("mainnet")).find((row) => row.name === "50x offXdeal")
        ?.enabled,
    ).toBe(true);
  });

  /** A schedule with a persisted authority and a run bound to a schedule turn, in Mainnet's tables. */
  async function seedAuthoredRun() {
    const created = await sokoBotControlPlane.createSchedule({
      network: "mainnet",
      userId,
      workspaceId,
      sokoBotId: botId,
      name: "Authored",
      timezone: "UTC",
      cronExpression: "0 9 * * *",
      prompt: "Authored.",
      stopRule: { mode: "never" },
    });
    const runTurn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: botId,
        requestedByUserId: userId,
        workspaceId,
        source: "SCHEDULE",
        status: "RUNNING",
        clientTurnId: `schedule:${created.id}:slot`,
        userMessage: "Work.",
        capabilityNames: [],
        deadlineAt: new Date(Date.now() + 3_600_000),
      },
    });
    await db("mainnet").sokoBotScheduleRun.create({
      data: {
        scheduleId: created.id,
        scheduledFor: new Date(),
        status: "CLAIMED",
        turnId: runTurn.id,
        prompt: "Authored.",
      },
    });
    return { created, runTurn };
  }

  it("a turn's own-schedule check reads the run of its turn in Mainnet's tables", async () => {
    const { created, runTurn } = await seedAuthoredRun();
    const { requireOwnScheduleScope } = await import(
      "./soko-bot-runtime/schedule-scope"
    );
    await prisma.$transaction(async (tx) => {
      await requireOwnScheduleScope(tx, runTurn.id, "delete_schedule", {
        scheduleId: created.id,
      });
      await expect(
        requireOwnScheduleScope(tx, runTurn.id, "delete_schedule", {
          scheduleId: randomUUID(),
        }),
      ).rejects.toThrow(/may only change its own schedule/);
    });
  });

  it("the authority and taint reads find a schedule and its run in Mainnet's tables, through the client they are given", async () => {
    const { runTurn } = await seedAuthoredRun();
    const { resolveSocialWriteOrigin } = await import(
      "@/lib/soko-bot/owner-authority"
    );
    const origin = await resolveSocialWriteOrigin({
      id: runTurn.id,
      sokoBotId: botId,
      source: "SCHEDULE",
      clientTurnId: runTurn.clientTurnId,
    });
    expect(origin.scheduleAuthority.kind).toBe("schedule");

    // The client a read is given is the one it reads on: a schedule and its
    // run written in a transaction still open are found there.
    const { isVerifiedOwnerScheduleTurn } = await import(
      "@/lib/soko-bot/owner-schedule-taint"
    );
    const openTurn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: botId,
        requestedByUserId: userId,
        workspaceId,
        source: "SCHEDULE",
        status: "RUNNING",
        clientTurnId: `schedule:${randomUUID()}:slot`,
        userMessage: "Work.",
        capabilityNames: [],
        deadlineAt: new Date(Date.now() + 3_600_000),
      },
    });
    await prisma.$transaction(async (tx) => {
      const scope = networkScope.createNetworkScope("mainnet");
      const row = await service.scheduleStatements.insertSchedule(scope, tx, {
        id: randomUUID(),
        network: "mainnet",
        preprodGeneration: null,
        sokoBotId: botId,
        requestedByUserId: userId,
        workspaceId,
        name: "Uncommitted",
        timezone: "UTC",
        cronExpression: "0 9 * * *",
        runOnce: false,
        prompt: "Uncommitted.",
        nextRunAt: new Date(Date.now() + 3_600_000),
        capabilityNames: [],
        taskId: null,
        jobId: null,
        authority: undefined,
      });
      await tx.$executeRaw`
        INSERT INTO ${netTable("mainnet", "soko_bot_schedule_run")}
          ("id", "updatedAt", "scheduleId", "scheduledFor", "turnId", "prompt")
        VALUES (${randomUUID()}::uuid, NOW(), ${row.id}::uuid, NOW(),
          ${openTurn.id}::uuid, 'Uncommitted.')`;
      const seen = await resolveSocialWriteOrigin(
        {
          id: openTurn.id,
          sokoBotId: botId,
          source: "SCHEDULE",
          clientTurnId: openTurn.clientTurnId,
        },
        tx,
      );
      expect(seen.scheduleAuthority.kind).not.toBe("unresolved");
      const { taintScheduleReads } = await import(
        "@/lib/soko-bot/owner-schedule-taint"
      );
      expect(
        (
          await taintScheduleReads.readTaintSchedule(tx, {
            id: row.id,
            sokoBotId: botId,
          })
        )?.name,
      ).toBe("Uncommitted");
      expect(await isVerifiedOwnerScheduleTurn(openTurn.id, tx)).toBe(false);
    });
  });

  it("row 9: a run that changed meanwhile is refused with 409, and the run changes of the Calendar work", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-01-07T00:30:00.000Z"));
    try {
      const recurring = await service.createSokoBotSchedule({
        network: "mainnet",
        userId,
        workspaceId,
        sokoBotId: botId,
        name: "Hourly",
        timezone: "UTC",
        cronExpression: "0 * * * *",
        prompt: "Hourly.",
      });
      const first = "2030-01-07T02:00:00.000Z";
      const change = (run: Record<string, unknown>) =>
        service.updateSokoBotSchedule({
          network: "mainnet",
          userId,
          scheduleId: recurring.id,
          run: run as never,
        });
      await expect(
        change({
          originalAt: first,
          expectedAt: "2030-01-07T05:00:00.000Z",
          action: "skip",
        }),
      ).rejects.toMatchObject({ status: 409 });
      await change({ originalAt: first, expectedAt: first, action: "skip" });
      await change({
        originalAt: first,
        expectedAt: null,
        action: "move",
        scheduledAt: "2030-01-07T02:30:00.000Z",
      });
      const changes = () =>
        db("mainnet").sokoBotScheduleRunChange.findMany({
          where: { scheduleId: recurring.id },
        });
      expect(await changes()).toMatchObject([
        { scheduledAt: new Date("2030-01-07T02:30:00.000Z") },
      ]);
      await change({
        originalAt: first,
        expectedAt: "2030-01-07T02:30:00.000Z",
        action: "restore",
      });
      expect(await changes()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a Preprod edit that meets its count stop rule fences only its own Network's runs, with the same schedule id in both", async () => {
    const mainnet = await sokoBotControlPlane.createSchedule({
      network: "mainnet",
      userId,
      workspaceId,
      sokoBotId: botId,
      name: "Bounded",
      timezone: "UTC",
      cronExpression: "0 9 * * *",
      prompt: "Bounded work.",
      stopRule: { mode: "ends_after_runs", maxRuns: 1 },
    });
    await db("mainnet").sokoBotSchedule.update({
      where: { id: mainnet.id },
      data: { completedRuns: 1 },
    });
    await db("preprod").sokoBotSchedule.create({
      data: {
        ...mainnet,
        authority: jsonInput(mainnet.authority),
        network: "preprod",
        preprodGeneration: GENERATION,
        completedRuns: 1,
      },
    });
    for (const network of ["mainnet", "preprod"] as const) {
      await db(network).sokoBotScheduleRun.create({
        data: {
          scheduleId: mainnet.id,
          scheduledFor: new Date(Date.now() + 60 * 60 * 1_000),
          status: "PENDING",
          prompt: "Queued work.",
        },
      });
    }
    const updated = await tool(preprodTurn(), "update_schedule", {
      scheduleId: mainnet.id,
      enabled: true,
    });
    expect(updated.enabled).toBe(false);
    const statuses = async (network: "mainnet" | "preprod") =>
      (
        await db(network).sokoBotScheduleRun.findMany({
          where: { scheduleId: mainnet.id },
        })
      ).map((run) => run.status);
    expect(await statuses("preprod")).toEqual(["DEAD_LETTER"]);
    expect(await statuses("mainnet")).toEqual(["PENDING"]);
  });

  it("a Preprod create while Preprod is off is refused as before the Network scope existed", async () => {
    vi.spyOn(env, "getEnv").mockReturnValue({
      ...env.getEnv(),
      NETWORK_PREPROD_ENABLED: false,
    });
    const refusal = await service
      .createSokoBotSchedule({
        network: "preprod",
        expectedPreprodGeneration: GENERATION,
        userId,
        workspaceId,
        sokoBotId: botId,
        name: "Off",
        timezone: "UTC",
        runAt: future(),
        prompt: "Nobody.",
      })
      .catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(DetachedNetworkRefusal);
    expect((refusal as DetachedNetworkRefusal).kind).toBe(
      CORE_API_ERROR_KINDS.PREPROD_OFF,
    );
    expect(await rows("mainnet")).toEqual([]);
  });
});
