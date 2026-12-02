import "@hono/zod-openapi";

import { randomUUID } from "node:crypto";
import type { Job } from "@sokosumi/database";
import type { SokoBotRuntime } from "@sokosumi/soko-bot";
import { Client } from "pg";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { serviceUnavailable } from "@/helpers/error";
import { adminRetryOperationKey } from "@/lib/soko-bot/admin-action-record";
import { expectCoreLog } from "@/test/core-log";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

const flag = vi.hoisted(() => ({ on: false }));
vi.mock("@/lib/network", async (original) => {
  const network = await original<typeof import("@/lib/network")>();
  return {
    ...network,
    isPreprodOn: () => flag.on,
    requireNetworkOn: (value: unknown) =>
      flag.on ? network.requireNetwork(value) : network.requireNetworkOn(value),
  };
});
vi.mock("@/lib/ably/client", async () =>
  (await import("@/test/ably-client")).fakeAblyClientModule(),
);

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");
const staleKind = "soko_bot_network_stale";
const staleWarning = "Disabled a stale Soko Bot schedule";

describe.skipIf(!enabled)("detached schedules on PostgreSQL", () => {
  let prisma: typeof import("@/lib/db/prisma").default;
  let control: typeof import("@/helpers/preprod-control");
  let controlPlane: typeof import("./soko-bot-control-plane.service").sokoBotControlPlane;
  let cron: typeof import("./soko-bot-schedules-sync.service").sokoBotSchedulesSyncService;
  let createPersonalWorkspace: typeof import("@/helpers/personal-workspace").createPersonalWorkspace;
  let createNetworkScope: typeof import("@/lib/db/network-scope").createNetworkScope;
  let makeControl: typeof import("./soko-bot-control-plane.service").SokoBotControlPlane;
  let presetClassificationResult: typeof import("@/lib/soko-bot/classifier").presetClassificationResult;

  beforeAll(async () => {
    flag.on = onSplitLayout;
    vi.stubEnv("NETWORK_PREPROD_ENABLED", String(onSplitLayout));
    ({ default: prisma } = await import("@/lib/db/prisma"));
    ({ createPersonalWorkspace } = await import(
      "@/helpers/personal-workspace"
    ));
    ({ createNetworkScope } = await import("@/lib/db/network-scope"));
    ({ sokoBotControlPlane: controlPlane, SokoBotControlPlane: makeControl } =
      await import("./soko-bot-control-plane.service"));
    ({ sokoBotSchedulesSyncService: cron } = await import(
      "./soko-bot-schedules-sync.service"
    ));
    ({ presetClassificationResult } = await import(
      "@/lib/soko-bot/classifier"
    ));
    control = await import("@/helpers/preprod-control");
  }, 60_000);

  afterAll(() => vi.unstubAllEnvs());

  function keys() {
    return [control.PREPROD_PAUSE_KEY, control.PREPROD_GENERATION_KEY];
  }

  /**
   * The scope whose tables hold a schedule of this tag: Preprod's on the
   * split layout; on today's layout there is one table, Mainnet's.
   */
  function scopeOf(tag: string | null) {
    return createNetworkScope(
      onSplitLayout && tag === "preprod" ? "preprod" : "mainnet",
    );
  }

  async function setControl(pause = "open", generation = "7") {
    const before = await prisma.syncMetadata.findMany({
      where: { key: { in: keys() } },
    });
    onTestFinished(async () => {
      await prisma.syncMetadata.deleteMany({ where: { key: { in: keys() } } });
      await prisma.syncMetadata.createMany({ data: before });
    });
    for (const [index, cursorId] of [pause, generation].entries()) {
      const key = keys()[index];
      await prisma.syncMetadata.upsert({
        where: { key },
        create: { key, cursorId, lastSyncedAt: new Date() },
        update: { cursorId },
      });
    }
  }

  async function seed(options: {
    network: "mainnet" | "preprod" | null;
    job?: "mainnet" | "both";
    run?: "FAILED" | "PENDING";
    /** The tag whose Network's tables hold the rows; the row's own by default. */
    table?: "mainnet";
  }) {
    const table = options.table ?? options.network;
    const userId = randomUUID();
    await prisma.user.create({
      data: {
        id: userId,
        email: `${userId}@example.test`,
        name: "Schedule resume owner",
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    const mainnet = createNetworkScope("mainnet").networkDb;
    const jobs: Array<{
      network: "mainnet" | "preprod";
      jobId: string;
      agentId: string;
      pricingId: string;
    }> = [];
    onTestFinished(async () => {
      await prisma.$transaction(async (tx) => {
        // The audit is append-only, including when its user is erased.
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.sokoBotAdminAction.deleteMany({
          where: { operatorId: userId },
        });
      });
      await scopeOf(table).networkDb.sokoBotSchedule.deleteMany({
        where: { requestedByUserId: userId },
      });
      for (const job of jobs) {
        const db = createNetworkScope(job.network).networkDb;
        await db.job.delete({ where: { id: job.jobId } });
        await db.agent.delete({ where: { id: job.agentId } });
        await db.agentPricing.delete({ where: { id: job.pricingId } });
      }
      await mainnet.sokoBotUsage.deleteMany({ where: { userId } });
      await mainnet.creditBucket.deleteMany({ where: { userId } });
      await mainnet.transaction.deleteMany({ where: { userId } });
      await prisma.subscription.deleteMany({ where: { referenceId: userId } });
      await prisma.chatRoom.deleteMany({ where: { createdByUserId: userId } });
      await prisma.user.delete({ where: { id: userId } });
    });
    const { id: workspaceId } = await createPersonalWorkspace(userId);
    const bot = await prisma.sokoBot.create({
      data: { userId, workspaceId, proactiveDailyLimit: 100 },
    });
    const jobId = options.job ? randomUUID() : null;
    let mainnetJob: Job | null = null;
    if (jobId) {
      const networks =
        options.job === "both" && onSplitLayout
          ? (["mainnet", "preprod"] as const)
          : (["mainnet"] as const);
      // The split fixture's shared FK still points at Mainnet (ticket 54).
      for (const network of networks) {
        const db = createNetworkScope(network).networkDb;
        const agent = await db.agent.create({
          data: {
            blockchainIdentifier: randomUUID(),
            name: `Schedule agent ${network}`,
            isShown: false,
            lastUptimeCheck: new Date(),
            uptimeCount: 1,
            uptimeCheckCount: 1,
            pricing: { create: { pricingType: "FREE" } },
          },
        });
        const job = await db.job.create({
          data: {
            id: jobId,
            workspaceId,
            ownerId: userId,
            agentId: agent.id,
            agentJobId: randomUUID(),
            jobType: "FREE",
            name: `Schedule Job ${network}`,
          },
        });
        if (network === "mainnet") mainnetJob = job;
        jobs.push({
          network,
          jobId,
          agentId: agent.id,
          pricingId: agent.pricingId,
        });
      }
    }
    const schedules = scopeOf(table).networkDb;
    const schedule = await schedules.sokoBotSchedule.create({
      data: {
        sokoBotId: bot.id,
        workspaceId,
        requestedByUserId: userId,
        name: "Schedule test",
        cronExpression: "0 * * * *",
        timezone: "UTC",
        prompt: "Check the board.",
        runOnce: true,
        enabled: options.run === undefined,
        nextRunAt: new Date(Date.now() - 60_000),
        jobId,
        network: options.network,
        preprodGeneration: options.network === "preprod" ? 7 : null,
      },
    });
    const run = options.run
      ? await schedules.sokoBotScheduleRun.create({
          data: {
            scheduleId: schedule.id,
            scheduledFor: schedule.nextRunAt,
            prompt: schedule.prompt,
            status: options.run,
            attempt: 1,
            completedAt: options.run === "FAILED" ? new Date() : null,
          },
        })
      : null;
    return {
      bot,
      userId,
      workspaceId,
      schedule,
      run,
      mainnet,
      mainnetJob,
      table,
    };
  }

  type Fixture = Awaited<ReturnType<typeof seed>>;

  /** One tick of the cron of the Network whose tables hold this tag. */
  function tick(tag: string | null, scheduleId?: string) {
    return cron.syncDueSchedules(scopeOf(tag), {
      scheduleId,
      shouldContinue: () => true,
    });
  }

  function scheduleOf(fixture: Fixture) {
    return scopeOf(fixture.table).networkDb.sokoBotSchedule.findUniqueOrThrow({
      where: { id: fixture.schedule.id },
    });
  }

  function runsOf(fixture: Fixture) {
    return scopeOf(fixture.table).networkDb.sokoBotScheduleRun.findMany({
      where: { scheduleId: fixture.schedule.id },
      orderBy: { scheduledFor: "asc" },
    });
  }

  async function expectNoCharges(fixture: Fixture) {
    expect(
      await fixture.mainnet.transaction.count({
        where: { userId: fixture.userId, amount: { lt: 0 } },
      }),
    ).toBe(0);
    if (fixture.mainnetJob) {
      expect(
        await fixture.mainnet.job.findUnique({
          where: { id: fixture.mainnetJob.id },
        }),
      ).toEqual(fixture.mainnetJob);
    }
  }

  async function fund(fixture: Fixture) {
    const grant = await fixture.mainnet.transaction.create({
      data: { userId: fixture.userId, amount: 100_000n * 10_000_000_000n },
    });
    await fixture.mainnet.creditBucket.create({
      data: {
        userId: fixture.userId,
        sourceTransactionId: grant.id,
        amount: grant.amount,
      },
    });
  }

  /** A deterministic runtime and classifier for the complete public admission. */
  function publicTurnStarter() {
    const runtime: SokoBotRuntime = {
      createSession: async () => ({
        sessionId: randomUUID(),
        runtimeVersion: "test",
        acceptedAt: new Date().toISOString(),
      }),
      streamEvents: () => {
        throw new Error("This fixture stops at admission");
      },
      cancelTurn: async () => undefined,
      resetSession: async () => undefined,
      inspectSession: async () => ({
        healthy: true,
        runtimeVersion: "test",
        sessionStatus: "waiting",
      }),
    };
    return new makeControl(runtime, undefined, {
      classify: async (message) =>
        presetClassificationResult(message, {
          route: "DIRECT_RESPONSE",
          reason: "Fixture without a model call",
        }),
    });
  }

  /** Split proof stops at startTurn's shared-client reads (ticket 30). */
  function stubTurnStart(service = controlPlane) {
    const spy = vi
      .spyOn(service, "startTurn")
      .mockImplementation(async (input) => {
        if (!input.sokoBotId) throw new Error("Expected a scheduled bot");
        const turn = await prisma.sokoBotTurn.create({
          data: {
            sokoBotId: input.sokoBotId,
            workspaceId: input.workspaceId,
            requestedByUserId: input.userId,
            source: input.source ?? "SCHEDULE",
            status: "FAILED",
            clientTurnId: input.clientTurnId,
            userMessage: input.message,
            capabilityNames: [],
            deadlineAt: new Date(),
            network: input.network,
            preprodGeneration: input.expectedPreprodGeneration ?? null,
          },
        });
        return {
          turnId: turn.id,
          sokoBotId: turn.sokoBotId,
          sessionId: "fixture",
          status: "FAILED",
          errorKind: "turn_deadline_exceeded",
          route: "DIRECT_RESPONSE",
          capabilities: [],
          duplicate: true,
        };
      });
    onTestFinished(() => spy.mockRestore());
    return spy;
  }

  function capture<T>(operation: () => Promise<T>) {
    const recorder = recordStatements();
    return operation()
      .finally(recorder.restore)
      .then((result) => {
        expect(recorder.statements.flat()).not.toContain(keys()[0]);
        expect(recorder.statements.flat()).not.toContain(keys()[1]);
        return { result, count: recorder.statements.length };
      });
  }

  function retry(
    service: typeof controlPlane,
    fixture: Fixture,
    operationId = randomUUID(),
  ) {
    if (!fixture.run) throw new Error("Expected a seeded run");
    return service.performAdminAction({
      sokoBotId: fixture.bot.id,
      operatorId: fixture.userId,
      action: "RETRY_SCHEDULE_RUN",
      targetId: fixture.run.id,
      operationId,
      reason: "Test retry",
    });
  }

  it.each(["mainnet", "preprod"] as const)(
    "counts an unrelated 503 as a schedule failure on %s",
    async (network) => {
      if (network === "preprod") {
        flag.on = true;
        onTestFinished(() => {
          flag.on = onSplitLayout;
        });
      }
      await setControl(network === "mainnet" ? "paused" : "open");
      const fixture = await seed({
        network,
        job: network === "preprod" ? "both" : "mainnet",
      });
      const start = stubTurnStart().mockRejectedValueOnce(
        serviceUnavailable("Blob storage is not configured"),
      );
      const run = () => tick(fixture.schedule.network, fixture.schedule.id);
      const measured = network === "mainnet" ? await capture(run) : null;
      const result = measured?.result ?? (await run());
      expect(result).toMatchObject({ claimed: 1, failed: 1, deferred: 0 });
      expect(start).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining(
          network === "preprod"
            ? { network, expectedPreprodGeneration: 7 }
            : { network },
        ),
      );
      expect(await scheduleOf(fixture)).toMatchObject({
        enabled: false,
        lastRunAt: fixture.schedule.nextRunAt,
        consecutiveFailures: 1,
      });
      expect(await runsOf(fixture)).toEqual([
        expect.objectContaining({
          status: "FAILED",
          errorKind: "schedule_failed",
          attempt: 1,
          turnId: null,
          leaseToken: null,
        }),
      ]);
      expect(
        await prisma.sokoBotTurn.count({
          where: { sokoBotId: fixture.bot.id },
        }),
      ).toBe(0);
      await expectNoCharges(fixture);
      // The split layout's pick is an id read, then the row and its bot.
      // Custom schedule pickup adds 2 queries (last delivered lookup + lease-fenced run.prompt update).
      if (measured) expect(measured.count).toBe(onSplitLayout ? 20 : 26);
    },
  );

  it("refuses an untagged Job-linked schedule in every pickup path", async () => {
    const due = await seed({ network: null, job: "mainnet" });
    const recovering = await seed({
      network: null,
      job: "mainnet",
      run: "PENDING",
    });
    const admin = await seed({ network: null, job: "mainnet", run: "FAILED" });
    const start = stubTurnStart();
    expectCoreLog("warn", staleWarning, 1);
    for (const fixture of [due, recovering]) {
      await expect(
        tick(fixture.schedule.network, fixture.schedule.id),
      ).resolves.toMatchObject({
        claimed: 0,
      });
    }
    await expect(retry(controlPlane, admin)).rejects.toMatchObject({
      status: 409,
      cause: { kind: staleKind },
    });
    expect(start).not.toHaveBeenCalled();
    expect(await runsOf(due)).toEqual([]);
    for (const fixture of [due, recovering, admin]) {
      expect(await scheduleOf(fixture)).toMatchObject({
        enabled: false,
        consecutiveFailures: 0,
      });
      if (fixture.run)
        expect(await runsOf(fixture)).toEqual([
          expect.objectContaining({
            status: "FAILED",
            errorKind: staleKind,
            attempt: 1,
          }),
        ]);
      await expectNoCharges(fixture);
    }
  });

  it.each([null, "mainnet"] as const)(
    "keeps Mainnet pickup parity for schedule tag %s",
    async (network) => {
      await setControl("paused", "8");
      const fixture = await seed({
        network,
        ...(network ? { job: "mainnet" } : {}),
      });
      const service = publicTurnStarter();
      const start = onSplitLayout
        ? stubTurnStart()
        : vi
            .spyOn(controlPlane, "startTurn")
            .mockImplementation((input) => service.startTurn(input));
      onTestFinished(() => start.mockRestore());
      if (!onSplitLayout) await fund(fixture);
      const { result, count } = await capture(() =>
        tick(fixture.schedule.network, fixture.schedule.id),
      );
      expect(start).toHaveBeenCalledOnce();
      expect(start).toHaveBeenCalledWith(
        expect.objectContaining({ network: "mainnet" }),
      );
      // Custom schedule pickup adds 2 queries (last delivered lookup + lease-fenced run.prompt update).
      expect(count).toBe(onSplitLayout ? 20 : network === null ? 208 : 207);
      expect(result).toMatchObject({
        claimed: 1,
        ...(onSplitLayout ? { failed: 1 } : { deferred: 1 }),
      });
      expect(await scheduleOf(fixture)).toMatchObject({
        enabled: false,
        lastRunAt: fixture.schedule.nextRunAt,
        consecutiveFailures: 0,
      });
      expect(await runsOf(fixture)).toEqual([
        expect.objectContaining({
          status: onSplitLayout ? "FAILED" : "RUNNING",
          attempt: 1,
          scheduledFor: fixture.schedule.nextRunAt,
        }),
      ]);
      const turns = await prisma.sokoBotTurn.findMany({
        where: { sokoBotId: fixture.bot.id },
      });
      if (onSplitLayout)
        expect(turns).toEqual([
          expect.objectContaining({ network: "mainnet", status: "FAILED" }),
        ]);
      else
        expect(turns).toEqual([
          expect.objectContaining({
            source: "SCHEDULE",
            network: "mainnet",
            status: "RUNNING",
          }),
        ]);
      await expectNoCharges(fixture);
    },
  );

  it.each([null, "mainnet"] as const)(
    "keeps Mainnet admin retry parity for schedule tag %s",
    async (network) => {
      await setControl("paused", "8");
      const fixture = await seed({
        network,
        run: "FAILED",
        ...(network ? { job: "mainnet" } : {}),
      });
      const service = publicTurnStarter();
      if (onSplitLayout) {
        stubTurnStart(service);
      } else await fund(fixture);

      const { count } = await capture(() => retry(service, fixture));
      // The public admin detail loads one batch of delegation Job links.
      expect(count).toBe(onSplitLayout ? 23 : 133);
      expect(
        await prisma.sokoBotAdminAction.findMany({
          where: { sokoBotId: fixture.bot.id },
          orderBy: { createdAt: "asc" },
          select: { status: true },
        }),
      ).toEqual([{ status: "ATTEMPTED" }, { status: "SUCCEEDED" }]);
      expect(await runsOf(fixture)).toEqual([
        expect.objectContaining(
          onSplitLayout
            ? { status: "FAILED", attempt: 1 }
            : { status: "RUNNING", attempt: 2 },
        ),
      ]);
      const turns = await prisma.sokoBotTurn.findMany({
        where: { sokoBotId: fixture.bot.id },
      });
      if (onSplitLayout)
        expect(turns).toEqual([
          expect.objectContaining({ network: "mainnet", status: "FAILED" }),
        ]);
      else
        expect(turns).toEqual([
          expect.objectContaining({
            source: "ADMIN_RETRY",
            network: "mainnet",
            status: "RUNNING",
          }),
        ]);
      await expectNoCharges(fixture);
    },
  );

  it.skipIf(!onSplitLayout).each([false, true])(
    "starts open Preprod Job work once at pickup, including a pending run (%s)",
    async (recover) => {
      await setControl();
      const fixture = await seed({
        network: "preprod",
        job: "both",
        ...(recover ? { run: "PENDING" as const } : {}),
      });
      const start = stubTurnStart();
      const perTick = [];
      for (let index = 0; index < 4; index++)
        perTick.push(
          (await tick(fixture.schedule.network, fixture.schedule.id)).claimed,
        );
      expect(perTick).toEqual([1, 0, 0, 0]);
      expect(start).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          network: "preprod",
          expectedPreprodGeneration: 7,
          source: "SCHEDULE",
        }),
      );
      // A recovering run was claimed once before: this is its second attempt.
      expect(await runsOf(fixture)).toEqual([
        expect.objectContaining({ status: "FAILED", attempt: recover ? 2 : 1 }),
      ]);
      await expectNoCharges(fixture);
    },
  );

  it.skipIf(!onSplitLayout)(
    "claims an open Preprod Job occurrence once, and its real start is refused at the Mainnet bind",
    async () => {
      await setControl("open", "7");
      const fixture = await seed({
        network: "preprod",
        job: "both",
        run: "PENDING",
      });
      const run = await scopeOf("preprod").networkDb.sokoBotScheduleRun.update({
        where: { id: fixture.run!.id },
        data: { attempt: 0 },
      });
      await fund(fixture);
      await prisma.user.update({
        where: { id: fixture.userId },
        data: { preprodEnabled: true },
      });
      const service = publicTurnStarter();
      const start = vi
        .spyOn(controlPlane, "startTurn")
        .mockImplementation((input) => service.startTurn(input));
      onTestFinished(() => start.mockRestore());

      // Until 30-5 a turn's start binds its run in Mainnet's tables (cut a),
      // and a Preprod tick claims the run in Preprod's: the bind finds no
      // run, the start is refused, and the occurrence fails as any refused
      // start does. 30-5 binds in Preprod's tables and admits it once.
      const perTick = [];
      for (let index = 0; index < 4; index++)
        perTick.push(
          (await tick(fixture.schedule.network, fixture.schedule.id)).claimed,
        );
      expect(perTick).toEqual([1, 0, 0, 0]);
      expect(start).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          network: "preprod",
          expectedPreprodGeneration: 7,
          scheduleReservation: expect.objectContaining({ runId: run.id }),
        }),
      );
      expect(
        await prisma.sokoBotTurn.count({
          where: { sokoBotId: fixture.bot.id },
        }),
      ).toBe(0);
      expect(await runsOf(fixture)).toEqual([
        expect.objectContaining({
          id: run.id,
          status: "FAILED",
          errorKind: "schedule_failed",
          attempt: 1,
          turnId: null,
          leaseToken: null,
        }),
      ]);
      expect(await scheduleOf(fixture)).toMatchObject({
        consecutiveFailures: 1,
      });
      await expectNoCharges(fixture);
    },
  );

  it.skipIf(!onSplitLayout)(
    "refuses a Preprod Job link that resolves only in Mainnet",
    async () => {
      await setControl();
      // Only Mainnet's table can hold this row: Preprod's key points at
      // Preprod's Jobs (the case below). Mainnet's table takes either tag,
      // so the Mainnet tick's refusal is what keeps it from running.
      const fixture = await seed({
        network: "preprod",
        job: "mainnet",
        table: "mainnet",
      });
      expectCoreLog("warn", staleWarning, 1);
      const start = stubTurnStart();
      await expect(tick("mainnet", fixture.schedule.id)).resolves.toMatchObject(
        {
          claimed: 0,
        },
      );
      expect(start).not.toHaveBeenCalled();
      expect(await scheduleOf(fixture)).toMatchObject({ enabled: false });
      expect(await runsOf(fixture)).toEqual([]);
      await expectNoCharges(fixture);
    },
  );

  it.skipIf(!onSplitLayout)(
    "keeps a Preprod schedule out of Preprod's table when its Job is only in Mainnet",
    async () => {
      const fixture = await seed({ network: "mainnet", job: "mainnet" });
      const { schedule } = fixture;
      await expect(
        scopeOf("preprod").networkDb.sokoBotSchedule.create({
          data: {
            sokoBotId: schedule.sokoBotId,
            workspaceId: schedule.workspaceId,
            name: schedule.name,
            cronExpression: schedule.cronExpression,
            timezone: schedule.timezone,
            prompt: schedule.prompt,
            nextRunAt: schedule.nextRunAt,
            jobId: schedule.jobId,
            network: "preprod",
            preprodGeneration: 7,
          },
        }),
      ).rejects.toThrow(/soko_bot_schedule_jobId_fkey/);
    },
  );

  const refusals = [
    {
      label: "off",
      pause: "open",
      generation: "7",
      status: 403,
      kind: "preprod_off",
    },
    {
      label: "paused",
      pause: "paused",
      generation: "7",
      status: 503,
      kind: "preprod_paused",
    },
    {
      label: "unavailable",
      pause: "open",
      generation: "bad",
      status: 503,
      kind: "preprod_control_unavailable",
    },
    {
      label: "stale",
      pause: "open",
      generation: "8",
      status: 409,
      kind: staleKind,
    },
    {
      label: "stale while paused",
      pause: "paused",
      generation: "8",
      status: 409,
      kind: staleKind,
    },
  ];
  it.skipIf(!onSplitLayout).each(refusals)(
    "handles $label for due pickup, recoverable pickup and admin retry",
    async (state) => {
      const due = await seed({ network: "preprod", job: "both" });
      const recovering = await seed({
        network: "preprod",
        job: "both",
        run: "PENDING",
      });
      const admin = await seed({
        network: "preprod",
        job: "both",
        run: "FAILED",
      });
      await setControl(state.pause, state.generation);
      if (state.label === "unavailable") {
        expectCoreLog(
          "error",
          "Could not read the Preprod pause and generation",
          2,
        );
      }
      if (state.status === 409) expectCoreLog("warn", staleWarning, 1);
      flag.on = state.label !== "off";
      onTestFinished(() => {
        flag.on = true;
      });
      const start = stubTurnStart();
      const operationId = randomUUID();
      for (const fixture of [due, recovering]) {
        await expect(
          tick(fixture.schedule.network, fixture.schedule.id),
        ).resolves.toMatchObject({
          claimed: 0,
        });
      }
      // The admin console does not see a Preprod schedule yet (ticket 30-5):
      // its retry finds no run, whatever the Preprod pause says.
      await expect(retry(controlPlane, admin, operationId)).rejects.toThrow(
        "Recoverable Soko Bot schedule run not found",
      );
      expect(start).not.toHaveBeenCalled();
      expect(await runsOf(due)).toEqual([]);
      for (const fixture of [due, recovering]) {
        if (state.status === 409) {
          expect(await scheduleOf(fixture)).toMatchObject({
            enabled: false,
            consecutiveFailures: 0,
          });
          if (fixture.run)
            expect(await runsOf(fixture)).toEqual([
              expect.objectContaining({
                status: "FAILED",
                errorKind: staleKind,
                attempt: 1,
              }),
            ]);
        } else {
          expect(await scheduleOf(fixture)).toEqual(fixture.schedule);
          if (fixture.run) expect(await runsOf(fixture)).toEqual([fixture.run]);
        }
        await expectNoCharges(fixture);
      }
      await expectNoCharges(admin);
      expect(await scheduleOf(admin)).toEqual(admin.schedule);
      expect(await runsOf(admin)).toEqual([admin.run]);
      expect(
        await prisma.sokoBotAdminAction.findMany({
          where: { operationId },
          select: { status: true, errorKind: true },
          orderBy: { createdAt: "asc" },
        }),
      ).toEqual([
        { status: "ATTEMPTED", errorKind: null },
        { status: "FAILED", errorKind: "not_found" },
      ]);

      flag.on = true;
      if (state.label === "paused") {
        await prisma.syncMetadata.update({
          where: { key: control.PREPROD_PAUSE_KEY },
          data: { cursorId: "open" },
        });
        await expect(retry(controlPlane, admin, operationId)).rejects.toThrow(
          "Recoverable Soko Bot schedule run not found",
        );
        expect(start).not.toHaveBeenCalled();
      }
    },
  );

  it.runIf(onSplitLayout).each(["paused", "open"] as const)(
    "one tick per Network: Mainnet's picks up the legacy row, Preprod's its own when %s",
    async (state) => {
      await setControl(state);
      const preprod = await seed({ network: "preprod", job: "both" });
      const legacy = await seed({ network: null });
      const start = stubTurnStart();
      await expect(tick("mainnet")).resolves.toMatchObject({ claimed: 1 });
      expect(start).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          sokoBotId: legacy.bot.id,
          network: "mainnet",
        }),
      );
      expect(await scheduleOf(preprod)).toEqual(preprod.schedule);
      await expect(tick("preprod")).resolves.toMatchObject({
        claimed: state === "open" ? 1 : 0,
      });
      if (state === "paused") {
        expect(start).toHaveBeenCalledOnce();
        expect(await scheduleOf(preprod)).toEqual(preprod.schedule);
      } else
        expect(start).toHaveBeenLastCalledWith(
          expect.objectContaining({
            sokoBotId: preprod.bot.id,
            network: "preprod",
            expectedPreprodGeneration: 7,
          }),
        );
    },
  );

  it("settles an observed stale turn without counting a schedule failure", async () => {
    flag.on = true;
    onTestFinished(() => {
      flag.on = onSplitLayout;
    });
    await setControl();
    const fixture = await seed({
      network: "preprod",
      job: "both",
      run: "PENDING",
    });
    const turn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: fixture.bot.id,
        workspaceId: fixture.workspaceId,
        requestedByUserId: fixture.userId,
        source: "SCHEDULE",
        status: "FAILED",
        userMessage: fixture.schedule.prompt,
        clientTurnId: randomUUID(),
        capabilityNames: [],
        deadlineAt: new Date(),
        network: "preprod",
        preprodGeneration: 7,
        errorKind: staleKind,
      },
    });
    await scopeOf("preprod").networkDb.sokoBotScheduleRun.update({
      where: { id: fixture.run!.id },
      data: { turnId: turn.id },
    });
    await scopeOf("preprod").networkDb.sokoBotSchedule.update({
      where: { id: fixture.schedule.id },
      data: {
        enabled: true,
        runOnce: false,
        nextRunAt: new Date(Date.now() + 60_000),
      },
    });
    expectCoreLog("warn", staleWarning, 1);
    await expect(
      tick(fixture.schedule.network, fixture.schedule.id),
    ).resolves.toMatchObject({
      failed: 1,
    });
    expect(await runsOf(fixture)).toEqual([
      expect.objectContaining({ status: "FAILED", errorKind: staleKind }),
    ]);
    expect(await scheduleOf(fixture)).toMatchObject({
      enabled: false,
      consecutiveFailures: 0,
    });
    await expectNoCharges(fixture);
  });

  it("fails a stale bound admin replay and disables its schedule after losing the run CAS", async () => {
    flag.on = true;
    onTestFinished(() => {
      flag.on = onSplitLayout;
    });
    await setControl();
    const fixture = await seed({
      network: "preprod",
      job: "both",
      run: "FAILED",
    });
    if (!fixture.run) throw new Error("Expected the seeded run");
    const operationId = randomUUID();
    await scopeOf("preprod").networkDb.sokoBotSchedule.update({
      where: { id: fixture.schedule.id },
      data: { enabled: true, runOnce: false },
    });
    await prisma.sokoBotAdminAction.create({
      data: {
        operationId,
        sokoBotId: fixture.bot.id,
        userId: fixture.userId,
        operatorId: fixture.userId,
        action: "RETRY_SCHEDULE_RUN",
        targetId: fixture.run.id,
        reason: "Test retry",
        status: "ATTEMPTED",
        before: {},
      },
    });
    const reserved = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: fixture.bot.id,
        workspaceId: fixture.workspaceId,
        requestedByUserId: fixture.userId,
        source: "ADMIN_RETRY",
        status: "STARTING",
        errorKind: "runtime_start_ambiguous",
        clientTurnId: `admin-schedule-retry:${fixture.run.id}:${adminRetryOperationKey(operationId)}`,
        userMessage: fixture.schedule.prompt,
        capabilityNames: [],
        deadlineAt: new Date(Date.now() + 300_000),
        network: "preprod",
        preprodGeneration: 7,
      },
    });
    await scopeOf("preprod").networkDb.sokoBotScheduleRun.update({
      where: { id: fixture.run.id },
      data: { status: "RUNNING", attempt: 2, turnId: reserved.id },
    });
    const recover = controlPlane.recoverStartingTurn.bind(controlPlane);
    const spy = vi
      .spyOn(controlPlane, "recoverStartingTurn")
      .mockImplementationOnce(async (id) => {
        await control.raisePreprodGeneration();
        return recover(id);
      });
    onTestFinished(() => spy.mockRestore());
    if (onSplitLayout) {
      // The admin console does not see a Preprod schedule yet (ticket 30-5):
      // the bound replay finds its run superseded and changes nothing.
      await expect(retry(controlPlane, fixture, operationId)).rejects.toThrow(
        "Admin schedule retry was superseded by a later retry",
      );
      expect(spy).not.toHaveBeenCalled();
      expect(await scheduleOf(fixture)).toMatchObject({
        enabled: true,
        consecutiveFailures: 0,
      });
      expect(await runsOf(fixture)).toEqual([
        expect.objectContaining({ status: "RUNNING", attempt: 2 }),
      ]);
    } else {
      expectCoreLog("warn", staleWarning, 1);
      await expect(
        retry(controlPlane, fixture, operationId),
      ).rejects.toMatchObject({
        status: 409,
        cause: { kind: staleKind },
      });
      expect(spy).toHaveBeenCalledWith(reserved.id);
      expect(await scheduleOf(fixture)).toMatchObject({
        enabled: false,
        consecutiveFailures: 0,
      });
      expect(await runsOf(fixture)).toEqual([
        expect.objectContaining({
          status: "FAILED",
          errorKind: staleKind,
          attempt: 2,
        }),
      ]);
    }
    expect(
      await prisma.sokoBotAdminAction.findMany({
        where: { operationId },
        orderBy: { createdAt: "asc" },
        select: { status: true },
      }),
    ).toEqual([{ status: "ATTEMPTED" }, { status: "FAILED" }]);
    await expectNoCharges(fixture);
  });

  it.each(["pause", "raise"] as const)(
    "preserves provenance at the existing turn stamp when %s follows pickup",
    async (operation) => {
      flag.on = true;
      onTestFinished(() => {
        flag.on = onSplitLayout;
      });
      await setControl();
      const fixture = await seed({ network: "preprod", job: "both" });
      if (!onSplitLayout) await fund(fixture);
      const realStarter = publicTurnStarter();
      const input = {
        network: "preprod" as const,
        expectedPreprodGeneration: 7,
        sokoBotId: fixture.bot.id,
        userId: fixture.userId,
        workspaceId: fixture.workspaceId,
        source: "SCHEDULE" as const,
        clientTurnId: randomUUID(),
        message: "Previously picked up",
      };
      if (operation === "raise") await control.raisePreprodGeneration();
      else
        await prisma.syncMetadata.update({
          where: { key: control.PREPROD_PAUSE_KEY },
          data: { cursorId: "paused" },
        });
      await expect(realStarter.startTurn(input)).rejects.toMatchObject({
        kind: operation === "raise" ? staleKind : "preprod_paused",
      });
      expect(
        await prisma.sokoBotTurn.count({
          where: { sokoBotId: fixture.bot.id },
        }),
      ).toBe(0);
      await expectNoCharges(fixture);
    },
  );

  it.skipIf(!onSplitLayout).each(["pause", "raise"] as const)(
    "orders %s against pickup on two PostgreSQL sessions",
    async (operation) => {
      await setControl();
      if (operation === "raise") expectCoreLog("warn", staleWarning, 1);
      const loser = await seed({ network: "preprod", job: "both" });
      const winner = await seed({ network: "preprod", job: "both" });
      const start = stubTurnStart();
      const operator = new Client({
        connectionString: process.env.DATABASE_URL,
      });
      await operator.connect();
      onTestFinished(() => operator.end());
      const schema = testSchemaNames().DATABASE_SCHEMA_SHARED;
      const update = async () => {
        await operator.query("BEGIN");
        await operator.query(
          `UPDATE "${schema}".sync_metadata SET "cursorId" = $1 WHERE "key" = $2`,
          [
            operation === "pause" ? "paused" : "open",
            control.PREPROD_PAUSE_KEY,
          ],
        );
        if (operation === "raise") {
          await operator.query(
            `UPDATE "${schema}".sync_metadata SET "cursorId" = '8' WHERE "key" = $1`,
            [control.PREPROD_GENERATION_KEY],
          );
        }
      };
      const loaded = Promise.withResolvers<void>();
      const continuePickup = Promise.withResolvers<void>();
      // The split pick reads the due row's bot from the shared client after
      // the row.
      const rows = scopeOf("preprod").sharedDb.sokoBot;
      const findUnique = rows.findUnique.bind(rows);
      const gate = vi
        .spyOn(rows, "findUnique")
        .mockImplementationOnce((args) => {
          const result = (async () => {
            const schedule = await findUnique(args);
            loaded.resolve();
            await continuePickup.promise;
            return schedule;
          })();
          return result as ReturnType<typeof findUnique>;
        });
      onTestFinished(() => gate.mockRestore());

      const losingPickup = tick("preprod", loser.schedule.id);
      await loaded.promise;
      try {
        await update();
        await operator.query("COMMIT");
      } finally {
        continuePickup.resolve();
      }
      await expect(losingPickup).resolves.toMatchObject({ claimed: 0 });
      expect(await runsOf(loser)).toEqual([]);
      expect(await scheduleOf(loser)).toMatchObject({
        enabled: operation === "pause",
      });

      await operator.query(
        `UPDATE "${schema}".sync_metadata SET "cursorId" = CASE WHEN "key" = $1 THEN 'open' ELSE '7' END WHERE "key" IN ($1, $2)`,
        keys(),
      );
      // The operator holds the pause row while the winner is picked up: the
      // real start's stamp waits for it, then reads what it committed.
      start.mockRestore();
      await fund(winner);
      await prisma.user.update({
        where: { id: winner.userId },
        data: { preprodEnabled: true },
      });
      const service = publicTurnStarter();
      vi.spyOn(controlPlane, "startTurn").mockImplementation((input) =>
        service.startTurn(input),
      );
      await update();
      let committed = false;
      const pickup = tick("preprod", winner.schedule.id);
      try {
        for (let waited = 0; waited < 200; waited++) {
          const { rows } = await operator.query(
            `SELECT count(*)::int AS waiting FROM pg_stat_activity
             WHERE wait_event_type = 'Lock' AND datname = current_database()`,
          );
          if (rows[0].waiting > 0) break;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        await operator.query("COMMIT");
        committed = true;
      } finally {
        if (!committed) await operator.query("ROLLBACK");
      }
      await expect(pickup).resolves.toMatchObject({ claimed: 1 });
      expect(
        await prisma.sokoBotTurn.count({ where: { sokoBotId: winner.bot.id } }),
      ).toBe(0);
      expect(await runsOf(winner)).toEqual(
        operation === "pause"
          ? [expect.objectContaining({ status: "PENDING", attempt: 0 })]
          : [
              expect.objectContaining({
                status: "FAILED",
                errorKind: staleKind,
              }),
            ],
      );
      await expectNoCharges(loser);
      await expectNoCharges(winner);
    },
    30_000,
  );
});
