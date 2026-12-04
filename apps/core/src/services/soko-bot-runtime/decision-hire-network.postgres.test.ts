import "@hono/zod-openapi";
import { ssrfSafeFetch } from "@sokosumi/net";
import { Client } from "pg";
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
import { errorHandler } from "@/helpers/error-handler";
import * as jobs from "@/helpers/job";
import * as control from "@/helpers/preprod-control";
import * as catalog from "@/lib/agent-catalog/hire";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { createNestedOpenAPIHono } from "@/lib/hono";
import {
  NETWORK_HEADER,
  networkScopeMiddleware,
} from "@/middleware/network-scope";
import mountDecision from "@/routes/v1/soko-bots/me/decisions/[decisionId]/post";
import { sokoBotRuntimeService as runtime } from "@/services/soko-bot-runtime.service";
import { expectCoreLog } from "@/test/core-log";
import { stubMasumiSyncHttp } from "@/test/masumi-sync-http";
import {
  expectFencedWrites,
  networkStatementInspector,
} from "@/test/network-statement-invariants";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout } from "@/test/split-layout";
import {
  decisionSellerResponse,
  seedDecisionJob,
} from "@/test-fixtures/decision-job";
import { link, shared } from "@/test-fixtures/delegation-job";
import { heldRaise, waiterOn } from "@/test-fixtures/preprod-task-payment";
import { prepareDecision } from "./decision-claim";
import {
  createSellerReservationMarker,
  serializeSellerReservationMarker,
} from "./seller-recovery";

await vi.hoisted(async () => {
  if (process.env.DATABASE_SCHEMA_PREPROD !== "preprod") {
    // Collecting a skipped suite must not seed OAuth resources on the worker.
    vi.doMock("@/lib/auth", () => ({ auth: {} }));
    return;
  }
  vi.stubEnv("NETWORK_PREPROD_ENABLED", "true");
  await (
    await import("@/test-fixtures/delegation-job-history")
  ).useDelegationTestCopy();
});
vi.mock("@sokosumi/net", async (original) => ({
  ...(await original<typeof import("@sokosumi/net")>()),
  ssrfSafeFetch: vi.fn(),
}));

const inspect = networkStatementInspector();
const generation = 3;
type World = Awaited<ReturnType<typeof seedDecisionJob>>;
type Decision = Awaited<ReturnType<World["decision"]>>;

describe.runIf(
  onSplitLayout && process.env.RUN_DATABASE_INTEGRATION_TESTS === "true",
)("hires approved on a Preprod turn", () => {
  let world: World;
  let db: Client;
  let node: ReturnType<typeof stubMasumiSyncHttp>;
  const scope = () => createNetworkScope("preprod");
  const prepare = (
    hire: Decision,
    resolver = world.ids.user,
    confirmation?: { id: string; network: string; preprodGeneration: number },
  ) =>
    prepareDecision(
      runtime["operations"],
      resolver,
      hire.id,
      true,
      true,
      confirmation,
      scope(),
    );
  async function expireProcessing(id: string) {
    const changed = await db.query(
      `UPDATE ${shared("soko_bot_pending_decision")} SET status='EXPIRED' WHERE id=$1 AND status='PROCESSING' RETURNING id`,
      [id],
    );
    expect(changed.rows).toEqual([{ id }]);
  }
  async function setControl(key: string, value: string) {
    await prisma.syncMetadata.upsert({
      where: { key },
      update: { cursorId: value },
      create: { key, cursorId: value, lastSyncedAt: new Date() },
    });
  }
  const pause = () => setControl(control.PREPROD_PAUSE_KEY, "paused");
  const raise = () => control.raisePreprodGeneration();
  const revoke = () =>
    prisma.user.update({
      where: { id: world.ids.user },
      data: { preprodEnabled: false },
    });
  beforeAll(async () => {
    db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
  });
  beforeEach(async () => {
    world = await seedDecisionJob(db);
    node = stubMasumiSyncHttp();
    node.purchaseId = (input) => `purchase-${input.identifierFromPurchaser}`;
    vi.mocked(ssrfSafeFetch)
      .mockReset()
      .mockImplementation(async (url, init) =>
        decisionSellerResponse(world.ids.agent, url, init.body),
      );
    await setControl(control.PREPROD_PAUSE_KEY, "open");
    await setControl(control.PREPROD_GENERATION_KEY, String(generation));
    await prisma.user.update({
      where: { id: world.ids.user },
      data: { preprodEnabled: true },
    });
    await prisma.sokoBotTurn.update({
      where: { id: world.ids.turn },
      data: { network: "preprod", preprodGeneration: generation },
    });
    const dbPre = scope().networkDb;
    await dbPre.agent.update({
      where: { id: world.ids.agent },
      data: {
        apiBaseUrl: `https://seller.example.invalid/preprod/${world.ids.agent}/`,
        paymentType: "WEB3_CARDANO_V1",
      },
    });
    await dbPre.creditCost.upsert({
      where: { unit: "lovelace" },
      create: { unit: "lovelace", centsPerUnit: 10000n },
      update: { centsPerUnit: 10000n },
    });
    await dbPre.agentPricing.update({
      where: { id: world.ids.agent },
      data: {
        pricingType: "FIXED",
        fixedPricing: {
          create: {
            amounts: { create: { unit: "lovelace", amount: 5000000n } },
          },
        },
      },
    });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await world.cleanup();
  });
  afterAll(async () => {
    try {
      await prisma.syncMetadata.deleteMany({
        where: {
          key: {
            in: [control.PREPROD_PAUSE_KEY, control.PREPROD_GENERATION_KEY],
          },
        },
      });
    } finally {
      await db?.end();
      await prisma.$disconnect();
      vi.unstubAllEnvs();
    }
  });

  async function assertEffects(
    hire: Decision,
    accepted: boolean,
    disposition: "UNKNOWN" | "REJECTED" | "APPLIED" | null = accepted
      ? "APPLIED"
      : null,
  ) {
    const job = await scope().networkDb.job.findFirst({
      where: { creatorSokoBotId: world.ids.bot },
    });
    const row = await hire.reservation();
    const effectCount = accepted ? 1 : 0;
    expect(Boolean(job)).toBe(accepted);
    expect(
      await world.scope.networkDb.job.count({
        where: { creatorSokoBotId: world.ids.bot },
      }),
    ).toBe(0);
    expect(
      await world.scope.networkDb.transaction.count({
        where: { userId: world.ids.user, amount: { lt: 0n } },
      }),
    ).toBe(0);
    expect(
      await scope().networkDb.transaction.count({
        where: { userId: world.ids.user },
      }),
    ).toBe(effectCount);
    for (const [network, target] of [
      ["mainnet", world.scope],
      ["preprod", scope()],
    ] as const) {
      expect(
        await target.networkDb.jobPurchase.count({
          where: { job: { creatorSokoBotId: world.ids.bot } },
        }),
      ).toBe(network === "preprod" ? effectCount : 0);
    }
    expect(await hire.links()).toEqual([]);
    const links = await db.query(
      `SELECT "jobId" FROM ${link("preprod")} WHERE "delegationId"=$1`,
      [row?.id ?? null],
    );
    expect(links.rows).toEqual(accepted ? [{ jobId: job?.id }] : []);
    expect(node.requests.map(({ url }) => url)).toEqual(
      accepted ? ["https://preprod.example.com/payment/purchase"] : [],
    );
    const receipts = await prisma.sokoBotToolCall.findMany({
      where: hire.key,
      select: { disposition: true },
    });
    expect(receipts).toEqual(disposition ? [{ disposition }] : []);
    return job;
  }
  it("checks current access after the reservation commits", async () => {
    const hire = await world.decision("hire_agent");
    const stamp = control.networkStamp;
    vi.spyOn(control, "networkStamp").mockImplementationOnce(
      async (...args) => {
        const current = await stamp(...args);
        await revoke();
        return current;
      },
    );
    await expect(hire.resolve()).rejects.toMatchObject({
      kind: "preprod_access_required",
    });
    expect(ssrfSafeFetch).not.toHaveBeenCalled();
    expect((await hire.read()).status).toBe("EXPIRED");
    expect(await hire.reservation()).toMatchObject({
      outcome: "failed",
      network: "preprod",
      preprodGeneration: generation,
    });
    await assertEffects(hire, false, "REJECTED");
  });

  it("retains a dispatched hire when access changes after the final check", async () => {
    const hire = await world.decision("hire_agent");
    const create = jobs.createAgentJobForUser;
    vi.spyOn(jobs, "createAgentJobForUser").mockImplementationOnce((input) =>
      create({
        ...input,
        beforeSellerStart: async () => {
          await input.beforeSellerStart?.();
          expect(await hire.reservation()).toMatchObject({
            outcome: "processing",
          });
          await revoke();
        },
      }),
    );
    await expect(hire.resolve()).rejects.toMatchObject({
      kind: "preprod_access_required",
    });
    expect((await hire.read()).status).toBe("PROCESSING");
    expect(await hire.reservation()).toMatchObject({
      outcome: "ambiguous",
      network: "preprod",
      preprodGeneration: generation,
    });
    await assertEffects(hire, false, "UNKNOWN");
    expect(ssrfSafeFetch).toHaveBeenCalledOnce();
  });

  it.each(["pause", "raise"] as const)(
    "settles a reserved hire before dispatch on %s",
    async (event) => {
      const hire = await world.decision("hire_agent");
      const gate = control.requirePreprodTurnMayProceed;
      vi.spyOn(control, "requirePreprodTurnMayProceed").mockImplementation(
        async (...args) => {
          if ((await hire.reservation())?.outcome === "processing")
            await { pause, raise }[event]();
          return gate(...args);
        },
      );
      await expect(hire.resolve()).rejects.toMatchObject({
        kind: event === "pause" ? "preprod_paused" : "soko_bot_network_stale",
      });
      expect((await hire.read()).status).toBe(
        event === "pause" ? "PENDING" : "EXPIRED",
      );
      expect(await hire.reservation()).toMatchObject({
        outcome: "failed",
        network: "preprod",
        preprodGeneration: generation,
      });
      expect(ssrfSafeFetch).not.toHaveBeenCalled();
      await assertEffects(hire, false, "REJECTED");
      if (event === "raise") return;
      vi.mocked(control.requirePreprodTurnMayProceed).mockRestore();
      await setControl(control.PREPROD_PAUSE_KEY, "open");
      expect((await hire.resolve()).status).toBe("ACCEPTED");
      expect(ssrfSafeFetch).toHaveBeenCalledOnce();
      await assertEffects(hire, true);
    },
  );
  it("keeps a concurrent expiry when it settles a refused reservation", async () => {
    const hire = await world.decision("hire_agent");
    const holder = new Client({ connectionString: process.env.DATABASE_URL });
    await holder.connect();
    const pid = (await holder.query("SELECT pg_backend_pid() AS pid")).rows[0]
      .pid;
    const gate = control.requirePreprodTurnMayProceed;
    let expired: Promise<unknown> | undefined;
    vi.spyOn(control, "requirePreprodTurnMayProceed").mockImplementation(
      async (...args) => {
        if (!expired && (await hire.reservation())?.outcome === "processing") {
          await pause();
          await holder.query("BEGIN");
          await holder.query(
            `UPDATE ${shared("soko_bot_pending_decision")} SET status='EXPIRED' WHERE id=$1`,
            [hire.id],
          );
          // The expiry commits once the settling transaction waits for it.
          expired = waiterOn(db, pid).finally(() => holder.query("COMMIT"));
        }
        return gate(...args);
      },
    );
    try {
      await expect(hire.resolve()).rejects.toMatchObject({
        kind: "preprod_paused",
      });
      expect(expired).toBeDefined();
      await expired;
      expect((await hire.read()).status).toBe("EXPIRED");
      expect(await hire.reservation()).toMatchObject({ outcome: "failed" });
      expect(ssrfSafeFetch).not.toHaveBeenCalled();
      await assertEffects(hire, false, "REJECTED");
    } finally {
      await expired?.catch(() => undefined);
      await holder.end();
    }
  });
  /**
   * Commits `change` once the reservation is committed: before the last access
   * decision's first read, or right after that read.
   */
  function atLastAccessDecision(
    hire: Decision,
    change: () => Promise<unknown>,
    when: "before" | "after its first read" = "before",
  ) {
    const gate = control.requirePreprodTurnMayProceed;
    let done = false;
    vi.spyOn(control, "requirePreprodTurnMayProceed").mockImplementation(
      async (...args) => {
        if (done || (await hire.reservation())?.outcome !== "processing")
          return gate(...args);
        done = true;
        if (when === "before") await change();
        const admitted = await gate(...args);
        if (when !== "before") await change();
        return admitted;
      },
    );
  }
  /**
   * Makes a write that records a refusal fail in the database, and counts the
   * tries: the receipt's or the reservation's write, every time or only the
   * first `failures` times, as a constraint or as a serialization failure.
   */
  async function refusalSettlementFault({
    failures = 2 ** 31 - 1,
    on = "receipt" as "receipt" | "reservation",
    serialization = false,
  } = {}) {
    const counter = shared("refusal_settlement_fault_seq");
    const passes = shared("refusal_settlement_fault");
    const [table, untouched] =
      on === "receipt"
        ? [shared("soko_bot_tool_call"), `"disposition"::text <> 'REJECTED'`]
        : [shared("soko_bot_delegation"), `"outcome"::text = 'processing'`];
    await db.query(`CREATE SEQUENCE ${counter}`);
    await db.query(
      `CREATE FUNCTION ${passes}() RETURNS boolean LANGUAGE plpgsql AS $$ BEGIN
        IF nextval('${counter}') > ${failures} THEN RETURN true; END IF;
        ${serialization ? "RAISE EXCEPTION 'injected' USING ERRCODE = '40001';" : "RETURN false;"}
      END $$`,
    );
    await db.query(
      `ALTER TABLE ${table} ADD CONSTRAINT "refusal_settlement_fault" CHECK (${untouched} OR ${passes}()) NOT VALID`,
    );
    return {
      tries: async () => {
        const { rows } = await db.query(
          `SELECT last_value::int AS n, is_called FROM ${counter}`,
        );
        return rows[0].is_called ? rows[0].n : 0;
      },
      clear: async () => {
        await db.query(
          `ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS "refusal_settlement_fault"`,
        );
        await db.query(`DROP FUNCTION IF EXISTS ${passes}()`);
        await db.query(`DROP SEQUENCE IF EXISTS ${counter}`);
      },
    };
  }
  type Fault = Awaited<ReturnType<typeof refusalSettlementFault>>;
  it.each([1, 2])(
    "answers the refusal when recording it commits after %i failed attempts",
    async (failures) => {
      const hire = await world.decision("hire_agent");
      let fault: Fault | undefined;
      atLastAccessDecision(hire, async () => {
        await pause();
        fault = await refusalSettlementFault({ failures });
      });
      try {
        await expect(hire.resolve()).rejects.toMatchObject({
          kind: "preprod_paused",
        });
      } finally {
        await fault?.clear();
      }
      expect((await hire.read()).status).toBe("PENDING");
      expect(await hire.reservation()).toMatchObject({ outcome: "failed" });
      expect(ssrfSafeFetch).not.toHaveBeenCalled();
      await assertEffects(hire, false, "REJECTED");
    },
  );
  it.each([
    ["the receipt cannot be written", { on: "receipt" }, "ambiguous"],
    ["the reservation cannot be written", { on: "reservation" }, "processing"],
    ["every try fails to serialize", { serialization: true }, "ambiguous"],
  ] as const)(
    "keeps a refusal's outcome unresolved after three tries when %s",
    async (_, options, outcome) => {
      const hire = await world.decision("hire_agent");
      let fault: Fault | undefined;
      let tries = 0;
      atLastAccessDecision(hire, async () => {
        await pause();
        fault = await refusalSettlementFault(options);
      });
      try {
        await expect(hire.resolve()).rejects.toThrow(
          "Pending decision processing outcome is ambiguous",
        );
        tries = (await fault?.tries()) ?? 0;
      } finally {
        await fault?.clear();
      }
      // The reservation fault also meets the last write that marks it.
      expect(tries).toBeGreaterThan(0);
      expect(tries).toBeLessThanOrEqual(
        "on" in options && options.on === "reservation" ? 4 : 3,
      );
      expect((await hire.read()).status).toBe("PROCESSING");
      expect(await hire.reservation()).toMatchObject({ outcome });
      expect(ssrfSafeFetch).not.toHaveBeenCalled();
      await assertEffects(hire, false, "UNKNOWN");
    },
    30_000,
  );
  it("takes the last access decision from one moment", async () => {
    const hire = await world.decision("hire_agent");
    atLastAccessDecision(hire, revoke, "after its first read");
    await expect(hire.resolve()).rejects.toMatchObject({
      kind: "preprod_access_required",
    });
    expect(ssrfSafeFetch).toHaveBeenCalledOnce();
    expect((await hire.read()).status).toBe("PROCESSING");
    expect(await hire.reservation()).toMatchObject({ outcome: "ambiguous" });
    await assertEffects(hire, false, "UNKNOWN");
  });
  it.each(["network", "attempt", "outcome", "receipt"] as const)(
    "settles only its own open attempt after a seller rejection (changed %s)",
    async (changed) => {
      const hire = await world.decision("hire_agent");
      let replacement: Awaited<ReturnType<Decision["reservation"]>> | null =
        null;
      vi.mocked(ssrfSafeFetch).mockImplementationOnce(async () => {
        if (changed === "receipt") {
          await prisma.sokoBotToolCall.updateMany({
            where: hire.key,
            data: { disposition: "APPLIED" },
          });
        } else {
          await prisma.sokoBotDelegation.update({
            where: { turnId_toolCallId: hire.key },
            data:
              changed === "network"
                ? { network: "mainnet" }
                : changed === "outcome"
                  ? { outcome: "ambiguous" }
                  : {
                      error: serializeSellerReservationMarker(
                        createSellerReservationMarker(
                          "hire_agent",
                          (await hire.read()).proposal,
                        ),
                      ),
                    },
          });
        }
        replacement = await hire.reservation();
        return new Response(null, { status: 400 });
      });
      if (changed === "receipt")
        expectCoreLog("warn", "A seller's start_job call failed", 1);
      await expect(hire.resolve()).rejects.toThrow();
      expect(ssrfSafeFetch).toHaveBeenCalledOnce();
      if (changed === "receipt") {
        expect(await hire.reservation()).toMatchObject({ outcome: "failed" });
        await assertEffects(hire, false, "APPLIED");
        return;
      }
      expect(await hire.reservation()).toEqual(replacement);
      expect((await hire.read()).status).toBe("PROCESSING");
      await assertEffects(hire, false, "UNKNOWN");
    },
  );
  it.each([false, true])(
    "requires the acting member's Workspace membership at the last check (platform role %s)",
    async (platform) => {
      const org = await organization();
      const hire = await world.decision("hire_agent");
      const actor = await prisma.user.create({
        data: {
          name: "Acting member",
          email: world.ids.user + "-acts@example.invalid",
          emailVerified: true,
          preprodEnabled: true,
          ...(platform ? { role: "admin" } : {}),
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      const membership = { userId: actor.id, organizationId: org.id };
      await prisma.member.create({
        data: { ...membership, role: "member", seatAssignedAt: new Date() },
      });
      await prisma.sokoBot.update({
        where: { id: world.ids.bot },
        data: { userId: null },
      });
      await prisma.sokoBotPendingDecision.update({
        where: { id: hire.id },
        data: { requestedByUserId: actor.id },
      });
      await prisma.sokoBotTurn.update({
        where: { id: world.ids.turn },
        data: { askedByUserId: world.ids.user },
      });
      atLastAccessDecision(hire, () =>
        prisma.member.deleteMany({ where: membership }),
      );
      await expect(hire.resolve()).rejects.toMatchObject({
        kind: "preprod_access_required",
      });
      expect(ssrfSafeFetch).not.toHaveBeenCalled();
      expect((await hire.read()).status).toBe("EXPIRED");
      expect(await hire.reservation()).toMatchObject({ outcome: "failed" });
      await assertEffects(hire, false, "REJECTED");
    },
  );
  it.each(["membership removed", "role lowered"] as const)(
    "requires that the approving member may still answer at the last check (%s)",
    async (change) => {
      const org = await organization();
      const approver = await prisma.user.create({
        data: {
          name: "Approver",
          email: world.ids.user + "-answers@example.invalid",
          emailVerified: true,
          role: "admin",
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      const membership = { userId: approver.id, organizationId: org.id };
      await prisma.member.create({ data: { ...membership, role: "admin" } });
      const hire = await world.decision("hire_agent");
      atLastAccessDecision(hire, () =>
        change === "role lowered"
          ? prisma.member.updateMany({
              where: membership,
              data: { role: "member" },
            })
          : prisma.member.deleteMany({ where: membership }),
      );
      await expect(
        runtime.resolveDecision(
          approver.id,
          hire.id,
          true,
          true,
          undefined,
          scope(),
        ),
      ).rejects.toThrow();
      expect(ssrfSafeFetch).not.toHaveBeenCalled();
      expect((await hire.read()).status).toBe("PENDING");
      expect(await hire.reservation()).toMatchObject({ outcome: "failed" });
      await assertEffects(hire, false, "REJECTED");
    },
  );
  async function organization() {
    const org = await prisma.organization.create({
      data: {
        name: "Hire workspace",
        slug: world.ids.workspace,
        preprodEnabled: true,
        members: {
          create: {
            userId: world.ids.user,
            role: "owner",
            seatAssignedAt: new Date(),
          },
        },
      },
    });
    await prisma.workspace.update({
      where: { id: world.ids.workspace },
      data: { userId: null, organizationId: org.id },
    });
    return org;
  }
  it.each([false, true])(
    "commits the reservation before dispatch and records the quoted hire on the turn's Network (named Project %s)",
    async (named) => {
      const hire = await world.decision("hire_agent");
      const org = await organization();
      const project = await prisma.project.create({
        data: { workspaceId: world.ids.workspace, name: "Bot Project" },
      });
      await prisma.sokoBot.update({
        where: { id: world.ids.bot },
        data: { userId: null, projectId: project.id },
      });
      if (named) {
        const proposed = (await hire.read()).proposal as Record<string, string>;
        await prisma.sokoBotPendingDecision.update({
          where: { id: hire.id },
          data: { proposal: { ...proposed, projectId: project.id } },
        });
      }
      const charge = vi.spyOn(jobs, "createAgentJobForUser");
      const trace = recordStatements();
      vi.mocked(ssrfSafeFetch).mockImplementationOnce(async (url, init) => {
        expect(String(url)).toContain(`/preprod/${world.ids.agent}/`);
        const open = new Set<Client>();
        for (const [i, text] of trace.texts.entries()) {
          if (text === "BEGIN") open.add(trace.clients[i]);
          if (text === "COMMIT" || text === "ROLLBACK")
            open.delete(trace.clients[i]);
        }
        expect(open.size).toBe(0);
        expect(await hire.reservation()).toMatchObject({
          outcome: "processing",
          network: "preprod",
          preprodGeneration: generation,
        });
        return decisionSellerResponse(world.ids.agent, url, init.body);
      });
      const result = await hire.resolve().finally(trace.restore);
      expect(result.status).toBe("ACCEPTED");
      expect(charge).toHaveBeenCalledWith(
        expect.objectContaining({ creditProjectId: project.id }),
      );
      expect(ssrfSafeFetch).toHaveBeenCalledOnce();
      const entries = await inspect(trace, "preprod");
      expectFencedWrites(entries, "shared.sync_metadata", [
        "preprod.Job",
        "preprod.soko_bot_delegation_job",
        "preprod.jobInput",
      ]);
      const job = await assertEffects(hire, true);
      expect(job).toMatchObject({
        id: result.resultingEntityId,
        ownerId: world.ids.user,
        projectId: named ? project.id : null,
      });
      const debit = await scope().networkDb.transaction.findUniqueOrThrow({
        where: { id: job!.transactionId! },
        include: { creditConsumptions: true },
      });
      expect(debit).toMatchObject({
        amount: -50000000000n,
        userId: world.ids.user,
        organizationId: org.id,
        creditConsumptions: [],
      });
      expect(
        await scope().networkDb.jobPurchase.count({
          where: { jobId: job!.id },
        }),
      ).toBe(1);
      expect(
        await prisma.sokoBotToolCall.findUnique({
          where: { turnId_toolCallId: hire.key },
        }),
      ).toMatchObject({ targetId: job!.id, disposition: "APPLIED" });
    },
  );
  for (const state of ["PENDING", "PROCESSING"] as const) {
    it.each([
      "pause",
      "raise",
      "revoke",
      "confirmation",
      "unreadable",
    ] as const)(`checks %s before claiming a ${state} hire`, async (event) => {
      const hire = await world.decision("hire_agent", state);
      if (state === "PROCESSING")
        await prisma.sokoBotDelegation.create({
          data: {
            ...hire.key,
            kind: "JOB",
            action: "hire_agent",
            network: "preprod",
            preprodGeneration: generation,
            outcome: "failed",
            error: "previous attempt",
          },
        });
      const row = await hire.reservation();
      if (event === "pause") await pause();
      if (event === "raise") await raise();
      if (event === "revoke") await revoke();
      if (event === "unreadable") {
        expectCoreLog(
          "error",
          "Could not read the Preprod pause and generation",
          1,
        );
        await setControl(control.PREPROD_GENERATION_KEY, "invalid");
      }
      await expect(
        prepare(
          hire,
          world.ids.user,
          event === "confirmation"
            ? {
                id: world.ids.turn,
                network: "preprod",
                preprodGeneration: generation - 1,
              }
            : undefined,
        ),
      ).rejects.toMatchObject({
        kind:
          event === "pause"
            ? "preprod_paused"
            : event === "revoke"
              ? "preprod_access_required"
              : event === "unreadable"
                ? "preprod_control_unavailable"
                : "soko_bot_network_stale",
      });
      expect((await hire.read()).status).toBe(
        event === "raise" || event === "revoke" ? "EXPIRED" : state,
      );
      expect(await hire.reservation()).toEqual(row);
      expect(ssrfSafeFetch).not.toHaveBeenCalled();
      await assertEffects(hire, false);
    });
  }
  it.each(["PENDING", "PROCESSING"] as const)(
    "keeps a %s decision when only its resolver loses access",
    async (state) => {
      const org = await organization();
      await prisma.user.update({
        where: { id: world.ids.user },
        data: { role: "admin" },
      });
      const resolver = await prisma.user.create({
        data: {
          name: "Approver",
          email: world.ids.user + "-resolver@example.invalid",
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      await prisma.member.create({
        data: { userId: resolver.id, organizationId: org.id, role: "admin" },
      });
      await prisma.organization.update({
        where: { id: org.id },
        data: { preprodEnabled: false },
      });
      const hire = await world.decision("hire_agent", state);
      if (state === "PROCESSING")
        await prisma.sokoBotDelegation.create({
          data: {
            ...hire.key,
            kind: "JOB",
            action: "hire_agent",
            network: "preprod",
            preprodGeneration: generation,
            outcome: "failed",
            error: "previous attempt",
          },
        });
      const before = await hire.reservation();
      await expect(prepare(hire, resolver.id)).rejects.toMatchObject({
        status: 403,
        cause: { kind: "preprod_access_required" },
      });
      expect((await hire.read()).status).toBe(state);
      expect(await hire.reservation()).toEqual(before);
      expect(ssrfSafeFetch).not.toHaveBeenCalled();
      await assertEffects(hire, false);
    },
  );
  it.each(["claim", "reservation", "seller response"] as const)(
    "checks the acting member's organization membership at %s",
    async (boundary) => {
      const org = await organization();
      const hire = await world.decision("hire_agent");
      const remove = () =>
        prisma.member.deleteMany({
          where: { userId: world.ids.user, organizationId: org.id },
        });
      if (boundary === "claim") await remove();
      if (boundary === "reservation") {
        const open = control.requireOpenPreprod;
        vi.spyOn(control, "requireOpenPreprod")
          .mockImplementationOnce(open)
          .mockImplementationOnce(async (network) => {
            const value = await open(network);
            await remove();
            return value!;
          });
      }
      if (boundary === "seller response") {
        vi.mocked(ssrfSafeFetch).mockImplementationOnce(async (url, init) => {
          await remove();
          return decisionSellerResponse(world.ids.agent, url, init.body);
        });
      }
      await expect(hire.resolve()).rejects.toThrow();
      const dispatched = boundary === "seller response";
      expect(await hire.read()).toMatchObject({
        status: dispatched ? "PROCESSING" : "EXPIRED",
      });
      expect(ssrfSafeFetch).toHaveBeenCalledTimes(dispatched ? 1 : 0);
      await assertEffects(hire, false, dispatched ? "UNKNOWN" : null);
    },
  );
  it.each(["reservation", "dispatch", "seller response"] as const)(
    "checks the approving member's access at %s",
    async (boundary) => {
      const org = await organization();
      await prisma.user.update({
        where: { id: world.ids.user },
        data: { role: "admin" },
      });
      const resolver = await prisma.user.create({
        data: {
          name: "Approver",
          email: world.ids.user + "-approver@example.invalid",
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      await prisma.member.create({
        data: { userId: resolver.id, organizationId: org.id, role: "admin" },
      });
      const revokeResolver = () =>
        prisma.organization.update({
          where: { id: org.id },
          data: { preprodEnabled: false },
        });
      const hire = await world.decision("hire_agent");
      if (boundary === "reservation") {
        const open = control.requireOpenPreprod;
        vi.spyOn(control, "requireOpenPreprod")
          .mockImplementationOnce(open)
          .mockImplementationOnce(async (network) => {
            const value = await open(network);
            await revokeResolver();
            return value!;
          });
      } else if (boundary === "dispatch") {
        const gate = control.requirePreprodTurnMayProceed;
        vi.spyOn(control, "requirePreprodTurnMayProceed").mockImplementation(
          async (...args) => {
            if ((await hire.reservation())?.outcome === "processing")
              await revokeResolver();
            return gate(...args);
          },
        );
      } else {
        vi.mocked(ssrfSafeFetch).mockImplementationOnce(async (url, init) => {
          await revokeResolver();
          return decisionSellerResponse(world.ids.agent, url, init.body);
        });
      }
      await expect(
        runtime.resolveDecision(
          resolver.id,
          hire.id,
          true,
          true,
          undefined,
          scope(),
        ),
      ).rejects.toThrow();
      const dispatched = boundary === "seller response";
      expect(await hire.read()).toMatchObject({
        status: dispatched ? "PROCESSING" : "PENDING",
      });
      expect(ssrfSafeFetch).toHaveBeenCalledTimes(dispatched ? 1 : 0);
      if (boundary === "dispatch")
        expect(await hire.reservation()).toMatchObject({ outcome: "failed" });
      await assertEffects(
        hire,
        false,
        dispatched ? "UNKNOWN" : boundary === "dispatch" ? "REJECTED" : null,
      );
    },
  );
  it("refuses an acting member who lost access while the turn's asker remains entitled", async () => {
    const org = await organization();
    const hire = await world.decision("hire_agent");
    const actor = await prisma.user.create({
      data: {
        name: "Acting member",
        email: world.ids.user + "-actor@example.invalid",
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    await prisma.sokoBotPendingDecision.update({
      where: { id: hire.id },
      data: { requestedByUserId: actor.id },
    });
    await prisma.sokoBotTurn.update({
      where: { id: world.ids.turn },
      data: { askedByUserId: world.ids.user },
    });
    expect(
      await prisma.member.count({
        where: { userId: actor.id, organizationId: org.id },
      }),
    ).toBe(0);
    await expect(hire.resolve()).rejects.toMatchObject({
      kind: "preprod_access_required",
    });
    expect((await hire.read()).status).toBe("EXPIRED");
    expect(ssrfSafeFetch).not.toHaveBeenCalled();
    await assertEffects(hire, false);
  });
  it("requires the decision to remain processing before reserving a hire", async () => {
    const hire = await world.decision("hire_agent");
    const read = catalog.requireAgentForHire;
    vi.spyOn(catalog, "requireAgentForHire").mockImplementationOnce(
      async (...args) => {
        const offer = await read(...args);
        await expireProcessing(hire.id);
        return offer;
      },
    );
    await expect(hire.resolve()).rejects.toThrow(
      "Agent hire is no longer processing",
    );
    expect((await hire.read()).status).toBe("EXPIRED");
    expect(await hire.reservation()).toBeNull();
    expect(ssrfSafeFetch).not.toHaveBeenCalled();
    await assertEffects(hire, false);
  });
  it("checks the quoted price against the Preprod catalog before dispatch", async () => {
    const hire = await world.decision("hire_agent");
    const proposal = (await hire.read()).proposal as Record<string, string>;
    await prisma.sokoBotPendingDecision.update({
      where: { id: hire.id },
      data: { proposal: { ...proposal, maxCredits: 1 } },
    });
    await expect(hire.resolve()).rejects.toThrow(
      "Credit cost exceeds maximum accepted credits",
    );
    expect((await hire.read()).status).toBe("PENDING");
    expect(await hire.reservation()).toBeNull();
    expect(ssrfSafeFetch).not.toHaveBeenCalled();
    await assertEffects(hire, false);
  });
  it("refuses a generation raised after claim before reading the hire catalog", async () => {
    const hire = await world.decision("hire_agent");
    const read = vi.spyOn(catalog, "requireAgentForHire");
    const open = control.requireOpenPreprod;
    vi.spyOn(control, "requireOpenPreprod").mockImplementationOnce(
      async (network) => {
        await raise();
        return (await open(network))!;
      },
    );
    await expect(hire.resolve()).rejects.toMatchObject({ status: 409 });
    expect((await hire.read()).status).toBe("EXPIRED");
    expect(read).not.toHaveBeenCalled();
    expect(await hire.reservation()).toBeNull();
    expect(ssrfSafeFetch).not.toHaveBeenCalled();
    await assertEffects(hire, false);
  });
  it.each(["pause", "raise"] as const)(
    "refuses %s after reading the catalog before reserving",
    async (event) => {
      const hire = await world.decision("hire_agent");
      const read = catalog.requireAgentForHire;
      vi.spyOn(catalog, "requireAgentForHire").mockImplementationOnce(
        async (...args) => {
          const result = await read(...args);
          await { pause, raise }[event]();
          return result;
        },
      );
      await expect(hire.resolve()).rejects.toMatchObject({
        status: event === "pause" ? 503 : 409,
      });
      expect((await hire.read()).status).toBe(
        event === "pause" ? "PENDING" : "EXPIRED",
      );
      expect(await hire.reservation()).toBeNull();
      expect(ssrfSafeFetch).not.toHaveBeenCalled();
      await assertEffects(hire, false);
    },
  );
  it.each(["pause", "raise", "revoke"] as const)(
    "refuses %s at the reservation transaction",
    async (event) => {
      const hire = await world.decision("hire_agent");
      const open = control.requireOpenPreprod;
      vi.spyOn(control, "requireOpenPreprod")
        .mockImplementationOnce(open)
        .mockImplementationOnce(async (network) => {
          const current = await open(network);
          await { pause, raise, revoke }[event]();
          return current!;
        });
      await expect(hire.resolve()).rejects.toMatchObject({
        kind:
          event === "raise"
            ? "soko_bot_network_stale"
            : event === "pause"
              ? "preprod_paused"
              : "preprod_access_required",
      });
      expect((await hire.read()).status).toBe(
        event === "pause" ? "PENDING" : "EXPIRED",
      );
      expect(await hire.reservation()).toBeNull();
      expect(ssrfSafeFetch).not.toHaveBeenCalled();
      await assertEffects(hire, false);
    },
  );
  it("waits for the held pause before committing a reservation", async () => {
    const hire = await world.decision("hire_agent");
    const holder = new Client({ connectionString: process.env.DATABASE_URL });
    await holder.connect();
    const pid = (await holder.query("SELECT pg_backend_pid() AS pid")).rows[0]
      .pid;
    const stamp = control.networkStamp;
    let observed = "no wait";
    vi.spyOn(control, "networkStamp").mockImplementationOnce(
      async (...args) => {
        await holder.query("BEGIN");
        await holder.query(
          `UPDATE ${shared("sync_metadata")} SET "cursorId"='paused' WHERE key=$1`,
          [control.PREPROD_PAUSE_KEY],
        );
        const pending = stamp(...args);
        try {
          observed = await Promise.race([
            waiterOn(db, pid).then(() => "pause blocked reservation"),
            pending.then(() => "reservation passed"),
          ]);
        } finally {
          await holder.query("COMMIT");
        }
        return pending;
      },
    );
    try {
      const result = await hire.resolve().catch((error: unknown) => error);
      expect(observed).toBe("pause blocked reservation");
      expect(result).toMatchObject({ kind: "preprod_paused" });
      expect(await hire.reservation()).toBeNull();
      expect(ssrfSafeFetch).not.toHaveBeenCalled();
      await assertEffects(hire, false);
    } finally {
      await holder.end();
    }
  });
  it.each(["stamp first", "raise first"] as const)(
    "serializes the Job with the generation raise, %s",
    async (order) => {
      const hire = await world.decision("hire_agent");
      const stamp = control.networkStamp;
      let raising: Promise<number> | undefined;
      let retried = false;
      vi.mocked(ssrfSafeFetch).mockImplementationOnce(async (url, init) => {
        const spy = vi.spyOn(control, "networkStamp");
        spy
          .mockImplementationOnce(async (input, tx) => {
            const [self] = await tx.$queryRaw<
              { pid: number }[]
            >`SELECT pg_backend_pid() AS pid`;
            if (order === "stamp first") {
              const result = await stamp(input, tx);
              raising = raise();
              await waiterOn(db, self.pid);
              return result;
            }
            await tx.$queryRaw`SELECT pg_current_snapshot()::text`;
            const held = await heldRaise(raise, db);
            const [result] = await Promise.all([
              stamp(input, tx),
              waiterOn(db, held.pid).finally(() => held.commit()),
            ]);
            return result;
          })
          .mockImplementationOnce((...args) => {
            retried = true;
            return stamp(...args);
          });
        return decisionSellerResponse(world.ids.agent, url, init.body);
      });
      if (order === "stamp first") {
        expect((await hire.resolve()).status).toBe("ACCEPTED");
        expect(await raising).toBe(generation + 1);
        expect(await hire.reservation()).toMatchObject({
          preprodGeneration: generation,
          outcome: "accepted",
        });
        await assertEffects(hire, true);
      } else {
        await expect(hire.resolve()).rejects.toMatchObject({ status: 409 });
        expect(retried).toBe(true);
        expect(await hire.reservation()).toMatchObject({
          outcome: "ambiguous",
          preprodGeneration: generation,
        });
        await assertEffects(hire, false, "UNKNOWN");
      }
      expect(ssrfSafeFetch).toHaveBeenCalledOnce();
    },
  );
  it.each(["pause", "raise", "revoke"] as const)(
    "retains the attempt when the seller answers after %s",
    async (event) => {
      const hire = await world.decision("hire_agent");
      vi.mocked(ssrfSafeFetch).mockImplementationOnce(async (url, init) => {
        await { pause, raise, revoke }[event]();
        return decisionSellerResponse(world.ids.agent, url, init.body);
      });
      const trace = recordStatements();
      await expect(hire.resolve().finally(trace.restore)).rejects.toThrow();
      const entries = await inspect(trace, "preprod");
      if (entries.some((entry) => entry.writes.includes("preprod.Job"))) {
        expectFencedWrites(entries, "shared.sync_metadata", ["preprod.Job"]);
      }
      expect(await hire.reservation()).toMatchObject({
        outcome: "ambiguous",
        preprodGeneration: generation,
      });
      expect((await hire.read()).status).toBe("PROCESSING");
      await expect(hire.resolve()).rejects.toThrow();
      expect(ssrfSafeFetch).toHaveBeenCalledOnce();
      await assertEffects(hire, false, "UNKNOWN");
    },
  );
  it.each([
    ["seller rejection", 400, true],
    ["seller success", 200, true],
    ["changed generation on attach", 200, false],
  ] as const)(
    "leaves a replacement reservation untouched after %s",
    async (_, status, reset) => {
      const hire = await world.decision("hire_agent");
      let replacement: Awaited<ReturnType<Decision["reservation"]>> | null =
        null;
      vi.mocked(ssrfSafeFetch).mockImplementationOnce(async (url, init) => {
        if (reset) await raise();
        const newAttempt =
          reset && status === 200
            ? serializeSellerReservationMarker(
                createSellerReservationMarker(
                  "hire_agent",
                  (await hire.read()).proposal,
                ),
              )
            : undefined;
        await prisma.sokoBotDelegation.update({
          where: { turnId_toolCallId: hire.key },
          data: {
            preprodGeneration: generation + 1,
            ...(newAttempt ? { error: newAttempt } : {}),
          },
        });
        replacement = await hire.reservation();
        return status === 200
          ? decisionSellerResponse(world.ids.agent, url, init.body)
          : new Response(null, { status });
      });
      const trace = recordStatements();
      await expect(hire.resolve().finally(trace.restore)).rejects.toThrow();
      if (reset)
        expect(
          (await inspect(trace, "preprod")).some((entry) =>
            entry.writes.includes("preprod.Job"),
          ),
        ).toBe(false);
      expect(await hire.reservation()).toEqual(replacement);
      expect((await hire.read()).status).toBe("PROCESSING");
      expect(ssrfSafeFetch).toHaveBeenCalledOnce();
      await assertEffects(hire, false, "UNKNOWN");
    },
  );
  it("recovers a committed hire through a pause without sending another request", async () => {
    const hire = await world.decision("hire_agent");
    const accepted = await hire.resolve();
    await prisma.sokoBotPendingDecision.update({
      where: { id: hire.id },
      data: { status: "PROCESSING", resultingEntityId: null, resolvedAt: null },
    });
    await pause();
    expect(await hire.resolve()).toMatchObject({
      status: "ACCEPTED",
      resultingEntityId: accepted.resultingEntityId,
    });
    expect(ssrfSafeFetch).toHaveBeenCalledOnce();
    await assertEffects(hire, true);
  });
  it("expires a processing hire when its committed receipt identifies a deleted Preprod Job", async () => {
    const hire = await world.decision("hire_agent");
    const result = await hire.resolve();
    const id = result.resultingEntityId!;
    await scope().networkDb.job.delete({ where: { id } });
    await prisma.sokoBotPendingDecision.update({
      where: { id: hire.id },
      data: { status: "PROCESSING", resultingEntityId: null, resolvedAt: null },
    });
    await expect(hire.resolve()).rejects.toMatchObject({
      kind: "soko_bot_network_stale",
    });
    expect((await hire.read()).status).toBe("EXPIRED");
    expect(
      await prisma.sokoBotToolCall.findUnique({
        where: { turnId_toolCallId: hire.key },
      }),
    ).toMatchObject({ disposition: "APPLIED", targetId: id });
    expect(ssrfSafeFetch).toHaveBeenCalledOnce();
    expect(node.requests).toHaveLength(1);
  });
  it.each(["ambiguous", "invalid response", "rejected"] as const)(
    "classifies a seller response as %s before allowing a retry",
    async (kind) => {
      if (kind === "invalid response")
        expectCoreLog(
          "error",
          "A seller started a job that Sokosumi will not track",
          1,
        );
      else expectCoreLog("warn", "A seller's start_job call failed", 1);
      const hire = await world.decision("hire_agent");
      vi.mocked(ssrfSafeFetch).mockResolvedValueOnce(
        kind === "invalid response"
          ? Response.json({})
          : new Response(null, { status: kind === "rejected" ? 400 : 500 }),
      );
      await expect(hire.resolve()).rejects.toThrow();
      const retryable = kind === "rejected";
      expect(await hire.read()).toMatchObject({
        status: retryable ? "PENDING" : "PROCESSING",
      });
      expect(await hire.reservation()).toMatchObject({
        outcome: retryable ? "failed" : "ambiguous",
      });
      await assertEffects(hire, false, retryable ? "REJECTED" : "UNKNOWN");
      if (retryable) {
        expect((await hire.resolve()).status).toBe("ACCEPTED");
        expect(ssrfSafeFetch).toHaveBeenCalledTimes(2);
        await assertEffects(hire, true);
      } else {
        await expect(hire.resolve()).rejects.toThrow();
        expect(ssrfSafeFetch).toHaveBeenCalledOnce();
      }
    },
  );
  it.each(["mainnet", "preprod"] as const)(
    "records a seller rejection after the decision expires on %s",
    async (network) => {
      if (network === "mainnet") {
        await prisma.sokoBotTurn.update({
          where: { id: world.ids.turn },
          data: { network, preprodGeneration: null },
        });
      }
      const hire = await world.decision("hire_agent");
      const app = createNestedOpenAPIHono().onError(errorHandler);
      app.use("*", async (c, next) => {
        c.set("authContext", {
          actor: "user",
          userId: world.ids.user,
          role: "user",
          organizationId: null,
          authenticationMethod: "session",
        });
        await next();
      });
      app.use("*", networkScopeMiddleware);
      mountDecision(app);
      const approve = async () =>
        app.request(`/me/decisions/${hire.id}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [NETWORK_HEADER]: network,
          },
          body: JSON.stringify({ resolution: "ACCEPT" }),
        });
      expectCoreLog("warn", "A seller's start_job call failed", 1);
      const seller = Promise.withResolvers<void>();
      const rejection = Promise.withResolvers<Response>();
      vi.mocked(ssrfSafeFetch).mockImplementationOnce(() => {
        seller.resolve();
        return rejection.promise;
      });
      const approval = approve();
      try {
        await Promise.race([
          seller.promise,
          approval.then(() => {
            throw new Error("Approval returned before seller dispatch");
          }),
        ]);
        if (network === "preprod") {
          await raise();
          expect((await approve()).status).toBe(409);
        } else {
          await expireProcessing(hire.id);
        }
      } finally {
        rejection.resolve(new Response(null, { status: 400 }));
      }
      const response = await approval;
      expect({
        http: response.status,
        decision: (await hire.read()).status,
        reservation: (await hire.reservation())?.outcome,
        receipt: await prisma.sokoBotToolCall.findUnique({
          where: { turnId_toolCallId: hire.key },
          select: { status: true, disposition: true },
        }),
      }).toEqual({
        http: 422,
        decision: "EXPIRED",
        reservation: "failed",
        receipt: { status: "FAILED", disposition: "REJECTED" },
      });
      expect(await response.json()).toMatchObject({
        message: expect.stringContaining("Paid agent job start failed"),
      });
      expect(ssrfSafeFetch).toHaveBeenCalledOnce();
      await assertEffects(hire, false, "REJECTED");
    },
  );
  it.each(["network", "generation", "marker"] as const)(
    "refuses a failed retry with a different %s",
    async (change) => {
      expectCoreLog("warn", "A seller's start_job call failed", 1);
      const hire = await world.decision("hire_agent");
      vi.mocked(ssrfSafeFetch).mockResolvedValueOnce(
        new Response(null, { status: 400 }),
      );
      await expect(hire.resolve()).rejects.toThrow();
      const original = await hire.reservation();
      const marker = JSON.parse(original!.error!);
      await prisma.sokoBotDelegation.update({
        where: { turnId_toolCallId: hire.key },
        data:
          change === "network"
            ? { network: "mainnet" }
            : change === "generation"
              ? { preprodGeneration: generation + 1 }
              : {
                  error: JSON.stringify({
                    ...marker,
                    proposalHash: "different",
                  }),
                },
      });
      const before = await hire.reservation();
      await expect(hire.resolve()).rejects.toThrow();
      expect(await hire.reservation()).toEqual(before);
      expect(ssrfSafeFetch).toHaveBeenCalledOnce();
      await assertEffects(hire, false, "REJECTED");
    },
  );
  it.each(["network", "generation", "marker"] as const)(
    "preserves a failed attempt whose %s changes during readmission",
    async (change) => {
      const hire = await world.decision("hire_agent");
      vi.mocked(ssrfSafeFetch).mockResolvedValueOnce(
        new Response(null, { status: 400 }),
      );
      expectCoreLog("warn", "A seller's start_job call failed", 1);
      await expect(hire.resolve()).rejects.toThrow();
      const before = await hire.reservation();
      const changed =
        change === "network"
          ? { network: "mainnet" }
          : change === "generation"
            ? { preprodGeneration: generation + 1 }
            : {
                error: JSON.stringify({
                  ...JSON.parse(before.error!),
                  attemptId: crypto.randomUUID(),
                }),
              };
      const open = control.requireOpenPreprod;
      vi.spyOn(control, "requireOpenPreprod")
        .mockImplementationOnce(open)
        .mockImplementationOnce(async (network) => {
          const value = await open(network);
          await prisma.sokoBotDelegation.update({
            where: { turnId_toolCallId: hire.key },
            data: changed,
          });
          return value!;
        });
      await expect(hire.resolve()).rejects.toThrow();
      expect(await hire.reservation()).toMatchObject({
        ...changed,
        outcome: "failed",
      });
      expect(ssrfSafeFetch).toHaveBeenCalledOnce();
      await assertEffects(hire, false, "REJECTED");
    },
  );
  it("keeps a dispatched hire processing when a concurrent approval fails its preflight", async () => {
    const hire = await world.decision("hire_agent");
    const original = catalog.requireAgentForHire;
    const entered = Promise.withResolvers<void>();
    const fail = Promise.withResolvers<void>();
    vi.spyOn(catalog, "requireAgentForHire")
      .mockImplementationOnce(async () => {
        entered.resolve();
        await fail.promise;
        throw new Error("Catalog unavailable");
      })
      .mockImplementation(original);
    const first = hire.resolve().catch((error: unknown) => error);
    await entered.promise;
    vi.mocked(ssrfSafeFetch).mockImplementationOnce(async (url, init) => {
      fail.resolve();
      expect(await first).toMatchObject({ message: "Catalog unavailable" });
      expect((await hire.read()).status).toBe("PROCESSING");
      return decisionSellerResponse(world.ids.agent, url, init.body);
    });
    try {
      expect((await hire.resolve()).status).toBe("ACCEPTED");
      expect(ssrfSafeFetch).toHaveBeenCalledOnce();
      await assertEffects(hire, true);
    } finally {
      fail.resolve();
      await first;
    }
  });
  it("charges only the turn's own Mainnet usage with or without a Preprod hire", async () => {
    const { sokoBotControlPlane } = await import(
      "@/services/soko-bot-control-plane.service"
    );
    const { getBalance } = await import("@/lib/credits/balance");
    const billing = await import("@/helpers/billing-notifications");
    const notify = vi
      .spyOn(billing, "notifyLowBalanceAfterCharge")
      .mockResolvedValue(undefined);
    const balance = () => getBalance(world.scope, world.ids.user, null, prisma);
    async function settle(turnId: string) {
      await prisma.sokoBotTurn.update({
        where: { id: turnId },
        data: { costUsdMicros: 1000n },
      });
      expect(
        await sokoBotControlPlane["settleTurn"]({
          turnId,
          status: "COMPLETED",
        }),
      ).toBe(true);
      const usage = await world.scope.networkDb.sokoBotUsage.findFirstOrThrow({
        where: { referenceId: turnId },
      });
      expect(usage.cents).toBeGreaterThan(0n);
      return usage.cents;
    }
    const before = await balance();
    const hire = await world.decision("hire_agent");
    await hire.resolve();
    expect(await balance()).toBe(before);
    expect(notify).not.toHaveBeenCalled();
    const withHire = await settle(world.ids.turn);
    expect(await balance()).toBe(before - withHire);
    const solo = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: world.ids.bot,
        workspaceId: world.ids.workspace,
        requestedByUserId: world.ids.user,
        source: "CHAT",
        clientTurnId: "usage-only",
        userMessage: "Turn usage",
        capabilityNames: [],
        deadlineAt: new Date(),
        status: "RUNNING",
        network: "preprod",
        preprodGeneration: generation,
      },
    });
    expect(await settle(solo.id)).toBe(withHire);
    expect(await balance()).toBe(before - 2n * withHire);
    expect(
      notify.mock.calls.map(([wallet, scope]) => [wallet, scope.network]),
    ).toEqual(
      Array.from({ length: 2 }, () => [
        { userId: world.ids.user, organizationId: null },
        "mainnet",
      ]),
    );
  });
  it("sends a single seller request when approval is repeated during dispatch", async () => {
    const hire = await world.decision("hire_agent");
    vi.mocked(ssrfSafeFetch).mockImplementationOnce(async (url, init) => {
      await expect(hire.resolve()).rejects.toThrow("ambiguous");
      return decisionSellerResponse(world.ids.agent, url, init.body);
    });
    expect((await hire.resolve()).status).toBe("ACCEPTED");
    expect(ssrfSafeFetch).toHaveBeenCalledOnce();
    await assertEffects(hire, true);
  });
});
