import type { Prisma } from "@sokosumi/database";
import { ssrfSafeFetch } from "@sokosumi/net";
import { Client } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  PREPROD_GENERATION_KEY,
  PREPROD_PAUSE_KEY,
} from "@/helpers/preprod-control";
import {
  delegationJobLink,
  lockDelegationJob,
} from "@/helpers/soko-bot-delegation-job";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import * as transactions from "@/lib/db/transaction";
import { sokoBotEventsSyncService } from "@/services/soko-bot-events-sync.service";
import { expectCoreLog } from "@/test/core-log";
import { networkStatementInspector } from "@/test/network-statement-invariants";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";
import {
  decisionSellerResponse,
  seedDecisionJob,
} from "@/test-fixtures/decision-job";
import {
  delegation,
  delegationJobGateSql,
  link,
  net,
  shared,
} from "@/test-fixtures/delegation-job";
import {
  checkDelegationReader,
  delegationRole,
  grantDelegationRole,
} from "@/test-fixtures/delegation-job-reader";
import {
  createFixtureDelegation,
  setHistoricalDelegationJob,
} from "@/test-fixtures/delegation-job-writes";

const useHistoricalColumn = await vi.hoisted(async () =>
  (
    await import("@/test-fixtures/delegation-job-history")
  ).useDelegationTestCopy(),
);

vi.hoisted(() => {
  if (process.env.DATABASE_SCHEMA_PREPROD === "preprod")
    vi.stubEnv("NETWORK_PREPROD_ENABLED", "true");
});

const stampGate = vi.hoisted(() => ({
  before: undefined as (() => Promise<void>) | undefined,
  after: undefined as (() => Promise<void>) | undefined,
}));
vi.mock("@/helpers/preprod-control", async (original) => {
  const actual = await original<typeof import("@/helpers/preprod-control")>();
  return {
    ...actual,
    networkStamp: async (...args: Parameters<typeof actual.networkStamp>) => {
      const { before, after } = stampGate;
      stampGate.before = stampGate.after = undefined;
      await before?.();
      const result = await actual.networkStamp(...args);
      await after?.();
      return result;
    },
  };
});

vi.mock("@sokosumi/net", async (original) => ({
  ...(await original<typeof import("@sokosumi/net")>()),
  ssrfSafeFetch: vi.fn(),
}));
vi.mock("@/helpers/job-purchase-registration", () => ({
  registerJobPurchase: async () => {},
}));
vi.mock("@/helpers/billing-notifications", async (original) => ({
  ...(await original<typeof import("@/helpers/billing-notifications")>()),
  notifyLowBalanceAfterCharge: async () => {},
}));

const inspect = networkStatementInspector();

describe.runIf(process.env.RUN_DATABASE_INTEGRATION_TESTS === "true")(
  "decision Job links",
  () => {
    let db: Client;
    let world: Awaited<ReturnType<typeof seedDecisionJob>>;
    beforeAll(async () => {
      db = new Client({ connectionString: process.env.DATABASE_URL });
      await db.connect();
    });
    afterAll(async () => {
      vi.unstubAllEnvs();
      await db?.end();
      await prisma.$disconnect();
    });
    beforeEach(async () => {
      // Includes tagged and untagged old-shape hires, a sibling tool call and equal split Job IDs.
      world = await seedDecisionJob(db);
      vi.mocked(ssrfSafeFetch)
        .mockReset()
        .mockImplementation(async (url, init) =>
          decisionSellerResponse(world.ids.agent, url, init.body),
        );
      return world.cleanup;
    }, 60000);
    it("adds the paid hire's Job to only its own reservation, after the seller replies", async () => {
      const hire = await world.decision("hire_agent");
      const trace = recordStatements();
      onTestFinished(trace.restore);
      const statement = delegationJobLink({
        scope: world.scope,
        ...hire.key,
        jobId: "unused",
        existing: "refuse",
      }).text;
      vi.mocked(ssrfSafeFetch).mockImplementationOnce(async (url, init) => {
        expect(trace.texts).not.toContain(statement);
        expect(await hire.reservation()).toMatchObject({
          outcome: "processing",
        });
        expect(await hire.links()).toEqual([]);
        return decisionSellerResponse(world.ids.agent, url, init.body);
      });
      const result = await hire.resolve();
      const reservation = await hire.reservation();
      expect(reservation).toMatchObject({ network: "mainnet" });
      expect(reservation).not.toHaveProperty("jobId");
      expect(await hire.links()).toEqual([
        {
          delegationId: reservation?.id,
          network: "mainnet",
          jobId: result.resultingEntityId,
        },
      ]);
      expect(
        (
          await db.query(
            `SELECT count(*)::int AS n FROM ${link("mainnet")} WHERE "delegationId"=ANY($1::uuid[])`,
            [[world.ids.mainnet, world.ids.untagged, world.ids.preprod]],
          )
        ).rows[0].n,
      ).toBe(0);
    });
    it.runIf(onSplitLayout)(
      "leaves a foreign reservation processing until Preprod hires are supported in 30-4",
      async () => {
        const hire = await world.decision("hire_agent", "PROCESSING");
        await db.query(
          `UPDATE ${delegation} SET "toolCallId"=$1,outcome='ambiguous' WHERE id=$2`,
          [hire.key.toolCallId, world.ids.preprod],
        );
        const before = await hire.read();
        for (const linked of [false, true]) {
          if (linked)
            await db.query(
              `INSERT INTO ${link("preprod")} ("delegationId",network,"jobId") VALUES ($1,'preprod',$2)`,
              [world.ids.preprod, world.ids.job],
            );
          const trace = recordStatements();
          try {
            await expect(hire.resolve()).rejects.toThrow(
              "Pending decision processing outcome is ambiguous",
            );
            // The base makes four autocommit reads. There is no expiry, refund or seller request.
            // The enduring contract is read-only autocommit, irrespective of the read count.
            trace.restore();
            const entries = await inspect(trace, "mainnet");
            expect(
              entries.every(
                (entry) =>
                  entry.writes.length === 0 && entry.transaction === undefined,
              ),
            ).toBe(true);
          } finally {
            trace.restore();
          }
          expect(await hire.read()).toEqual(before);
          expect(ssrfSafeFetch).not.toHaveBeenCalled();
        }
        // Restore the intentionally discrepant diagnostic row before the fixture's all-age gate.
        await db.query(
          `DELETE FROM ${link("preprod")} WHERE "delegationId"=$1`,
          [world.ids.preprod],
        );
      },
    );
    async function selectPreprodTurn() {
      const keys = [PREPROD_PAUSE_KEY, PREPROD_GENERATION_KEY];
      const saved = await prisma.syncMetadata.findMany({
        where: { key: { in: keys } },
      });
      onTestFinished(async () => {
        await prisma.syncMetadata.deleteMany({
          where: { key: { in: keys } },
        });
        await prisma.syncMetadata.createMany({ data: saved });
      });
      for (const [key, cursorId] of [
        [PREPROD_PAUSE_KEY, "open"],
        [PREPROD_GENERATION_KEY, "3"],
      ]) {
        await prisma.syncMetadata.upsert({
          where: { key },
          create: { key, cursorId, lastSyncedAt: new Date() },
          update: { cursorId },
        });
      }
      await prisma.sokoBotTurn.update({
        where: { id: world.ids.turn },
        data: { network: "preprod", preprodGeneration: 3 },
      });
    }
    it.runIf(onSplitLayout)(
      "recovers a Preprod hire without issuing a link statement",
      async () => {
        await selectPreprodTurn();
        const scope = createNetworkScope("preprod");
        await scope.networkDb.job.update({
          where: { id: world.ids.job },
          data: { ownerId: world.ids.user },
        });
        const hire = await world.decision("hire_agent", "PROCESSING");
        await createFixtureDelegation(
          {
            ...hire.key,
            kind: "JOB",
            action: "hire_agent",
            outcome: "processing",
            network: "preprod",
            preprodGeneration: 3,
          },
          world.ids.job,
        );
        const trace = recordStatements();
        try {
          await expect(hire.resolve()).resolves.toMatchObject({
            status: "ACCEPTED",
            resultingEntityId: world.ids.job,
          });
          for (const target of [world.scope, scope])
            for (const existing of ["refuse", "keep"] as const) {
              const stmt = delegationJobLink({
                scope: target,
                ...hire.key,
                existing,
                jobId: world.ids.job,
              });
              expect(trace.texts).not.toContain(stmt.text);
            }
        } finally {
          trace.restore();
        }
        // BEGIN, isolation, pause and generation precede the single guarded write.
        const entries = await inspect(trace, "preprod");
        const guards = entries.filter((entry) =>
          entry.writes.includes(
            `${testSchemaNames().DATABASE_SCHEMA_SHARED}.soko_bot_delegation`,
          ),
        );
        expect(guards.length).toBeGreaterThan(0);
        await checkDelegationReader(
          db,
          guards.map((entry) => ({
            text: trace.texts[entry.index],
            values: trace.statements[entry.index],
          })),
        );
        expect(ssrfSafeFetch).not.toHaveBeenCalled();
      },
    );
    it.runIf(onSplitLayout)(
      "acknowledges the Preprod input receipt when its reservation has no Job link",
      async () => {
        await selectPreprodTurn();
        const scope = createNetworkScope("preprod");
        const { ids } = world;
        const decision = await world.decision(
          "provide_job_input",
          "PROCESSING",
        );
        const { eventId } = (await decision.read()).proposal as {
          eventId: string;
        };
        await scope.networkDb.job.update({
          where: { id: ids.job },
          data: { ownerId: ids.user },
        });
        await scope.networkDb.jobEvent.create({
          data: { id: eventId, jobId: ids.job, status: "AWAITING_INPUT" },
        });
        const input = await scope.networkDb.jobInput.create({
          data: { eventId, input: "{}" },
        });
        await prisma.sokoBotDelegation.create({
          data: {
            ...decision.key,
            kind: "JOB",
            action: "provide_job_input",
            network: "preprod",
            preprodGeneration: 3,
          },
        });
        const trace = recordStatements();
        try {
          await expect(decision.resolve()).resolves.toMatchObject({
            status: "ACCEPTED",
            resultingEntityId: input.id,
          });
        } finally {
          trace.restore();
        }
        const entries = await inspect(trace, "preprod");
        const guards = entries.filter((entry) =>
          entry.writes.includes(
            `${testSchemaNames().DATABASE_SCHEMA_SHARED}.soko_bot_delegation`,
          ),
        );
        expect(guards.length).toBeGreaterThan(0);
        await checkDelegationReader(
          db,
          guards.map((entry) => ({
            text: trace.texts[entry.index],
            values: trace.statements[entry.index],
          })),
        );
        expect(ssrfSafeFetch).not.toHaveBeenCalled();
      },
    );

    it.runIf(onSplitLayout).each(["before", "after"] as const)(
      "validates a Preprod hire with Job deletion %s the first transactional read",
      async (order) => {
        await selectPreprodTurn();
        const netDb = createNetworkScope("preprod").networkDb;
        const job = await netDb.job.update({
          where: { id: world.ids.job },
          data: { ownerId: world.ids.user },
        });
        async function run(columnReader: boolean) {
          const hire = await world.decision("hire_agent", "PROCESSING");
          const row = await createFixtureDelegation(
            {
              ...hire.key,
              kind: "JOB",
              action: "hire_agent",
              outcome: "processing",
              network: "preprod",
              preprodGeneration: 3,
            },
            job.id,
          );
          if (columnReader) {
            await useHistoricalColumn!();
            await setHistoricalDelegationJob(row.id, job.id);
          }
          let deleted = false;
          stampGate[order] = async () => {
            await netDb.job.delete({ where: { id: job.id } });
            deleted = true;
          };
          const transact = transactions.serializableTransaction;
          // Run main's original compare-and-update on the same server as the link reader.
          const reference = columnReader
            ? vi
                .spyOn(transactions, "serializableTransaction")
                .mockImplementation((work, message, timing) =>
                  transact(
                    (tx) =>
                      work(
                        new Proxy(tx, {
                          get(target, property, receiver) {
                            if (property !== "$executeRaw")
                              return Reflect.get(target, property, receiver);
                            return async () =>
                              tx.$executeRawUnsafe(
                                `UPDATE ${delegation} SET outcome='accepted',error=NULL,"updatedAt"=now()
                                WHERE "turnId"=$1 AND "toolCallId"=$2 AND network='preprod' AND "preprodGeneration"=3 AND "jobId"=$3 AND outcome='processing'`,
                                hire.key.turnId,
                                hire.key.toolCallId,
                                job.id,
                              );
                          },
                        }) as Prisma.TransactionClient,
                      ),
                    message,
                    timing,
                  ),
                )
            : undefined;
          const trace = recordStatements();
          async function resolve() {
            try {
              const result = await hire.resolve();
              return { status: result.status, job: result.resultingEntityId };
            } catch (error) {
              return {
                message: error instanceof Error ? error.message : String(error),
              };
            }
          }
          try {
            const first = await resolve(),
              retry = await resolve();
            expect(deleted).toBe(true);
            expect(ssrfSafeFetch).not.toHaveBeenCalled();
            return {
              first,
              retry,
              state: (await hire.read()).status,
              boundaries: trace.texts.filter(
                (sql) => sql === "COMMIT" || sql === "ROLLBACK",
              ),
            };
          } finally {
            trace.restore();
            reference?.mockRestore();
            stampGate.before = stampGate.after = undefined;
            await prisma.sokoBotDelegation.delete({ where: { id: row.id } });
            if (deleted)
              await netDb.job.create({
                data: {
                  id: job.id,
                  agentId: job.agentId,
                  agentJobId: job.agentJobId,
                  jobType: job.jobType,
                  workspaceId: job.workspaceId,
                  ownerId: job.ownerId,
                },
              });
          }
        }
        if (order === "before") {
          expect(await run(false)).toMatchObject({
            first: { message: "Soko Bot reservation changed during recovery" },
            state: "PROCESSING",
          });
        } else {
          const base = await run(true);
          expect(await run(false)).toEqual(base);
        }
      },
    );
    it.runIf(onSplitLayout)(
      "expires a Preprod hire that has a Mainnet reservation",
      async () => {
        const hire = await world.decision("hire_agent");
        await selectPreprodTurn();
        const row = await prisma.sokoBotDelegation.create({
          data: {
            ...hire.key,
            kind: "JOB",
            action: "hire_agent",
            outcome: "failed",
            network: "mainnet",
          },
        });
        await prisma.user.update({
          where: { id: world.ids.user },
          data: { preprodEnabled: true },
        });
        await expect(hire.resolve()).rejects.toMatchObject({
          kind: "soko_bot_network_stale",
        });
        expect(await hire.read()).toMatchObject({ status: "EXPIRED" });
        expect(await hire.reservation()).toEqual(row);
        expect(await hire.links()).toEqual([]);
        expect(ssrfSafeFetch).not.toHaveBeenCalled();
      },
    );

    it("commits an input reservation and its link before contacting the seller", async () => {
      const input = await world.decision("provide_job_input");
      vi.mocked(ssrfSafeFetch).mockImplementationOnce(async (url, init) => {
        const row = await input.reservation();
        expect(row).not.toHaveProperty("jobId");
        expect(await input.links()).toEqual([
          { delegationId: row?.id, network: "mainnet", jobId: world.ids.job },
        ]);
        return decisionSellerResponse(world.ids.agent, url, init.body);
      });
      await expect(input.resolve()).resolves.toMatchObject({
        status: "ACCEPTED",
      });
      expect(ssrfSafeFetch).toHaveBeenCalledOnce();
    });
    it.each([false, true])(
      "retries an old input reservation with link present %s without writing a link",
      async (present) => {
        const input = await world.decision("provide_job_input");
        const row = await prisma.sokoBotDelegation.create({
          data: {
            ...input.key,
            kind: "JOB",
            action: "provide_job_input",
            network: "mainnet",
            outcome: "failed",
            createdAt: new Date("2000-01-01"),
            updatedAt: new Date("2000-01-01"),
          },
        });
        await useHistoricalColumn!();
        await setHistoricalDelegationJob(row.id, world.ids.job);
        if (present)
          await db.query(
            `INSERT INTO ${link("mainnet")} ("delegationId",network,"jobId") VALUES ($1,'mainnet',$2)`,
            [row.id, world.ids.job],
          );
        const links = await input.links();
        const before = await input.reservation();
        const promotion = new Date();
        await expect(input.resolve()).resolves.toMatchObject({
          status: "ACCEPTED",
        });
        expect(await input.links()).toEqual(links);
        expect(ssrfSafeFetch).toHaveBeenCalledOnce();
        const after = await input.reservation();
        expect(after?.jobId).toBe(before?.jobId);
        expect(after?.updatedAt.valueOf()).toBeGreaterThanOrEqual(
          promotion.valueOf(),
        );
        const event = await world.scope.networkDb.jobEvent.create({
          data: { jobId: world.ids.job, status: "RUNNING" },
        });
        await sokoBotEventsSyncService.syncDelegatedWork({
          sokoBotId: world.ids.bot,
          turnIds: [world.ids.turn],
          abortSignal: new AbortController().signal,
          shouldContinue: () => true,
        });
        expect((await input.reservation())?.lastSeenEventId).toBe(
          present ? event.id : before?.lastSeenEventId,
        );
        const query = delegationJobGateSql("mainnet", "id");
        const gate = (await db.query(query, [promotion.toISOString(), row.id]))
          .rows[0];
        const allAges = (await db.query(query, ["-infinity", row.id])).rows[0];
        expect(allAges.job_without_link).toBe(present ? 0 : 1);
        if (process.env.DECISION_GATE_OUT) {
          const { appendFileSync } = await import("node:fs");
          appendFileSync(
            process.env.DECISION_GATE_OUT,
            JSON.stringify({
              network: "mainnet",
              after: "old W2 retry",
              present,
              gate,
            }) + "\n",
          );
        }
        // Outcome-only retries refresh updatedAt even when the previous release wrote the Job.
        expect(gate).toEqual({
          job_without_link: 0,
          column_names_missing_job: 0,
          link_differs_from_column: 0,
          link_differs_from_tag: 0,
        });
      },
    );
    it.each([
      ["delete first", "commit"],
      ["retry first", "commit"],
      ["delete first", "rollback"],
    ] as const)(
      "retries a rejected input with the Job %s and deletion %s",
      async (order, disposition) => {
        const input = await world.decision("provide_job_input");
        const seller = vi.mocked(ssrfSafeFetch);
        seller.mockResolvedValueOnce(new Response(null, { status: 400 }));
        await expect(input.resolve()).rejects.toThrow();
        expect((await input.reservation())?.outcome).toBe("failed");
        seller.mockClear();

        const deleting = new Client({
          connectionString: process.env.DATABASE_URL,
        });
        await deleting.connect();
        const reached = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        const deleted = Promise.withResolvers<void>();
        const original = Client.prototype.query;
        let gated = false;
        const spy = vi
          .spyOn(Client.prototype, "query")
          .mockImplementation(function (this: Client, ...args: unknown[]) {
            const first = args[0] as string | { text: string };
            const sql = typeof first === "string" ? first : first.text;
            const send = () =>
              Reflect.apply(original, this, args) as Promise<unknown>;
            if (gated || !sql?.startsWith(`UPDATE ${delegation} SET "outcome"`))
              return send();
            gated = true;
            if (order === "delete first") {
              reached.resolve();
              return resume.promise.then(send);
            }
            return send().then(async (value) => {
              reached.resolve();
              await resume.promise;
              return value;
            });
          } as never);
        seller.mockImplementationOnce(async (url, init) => {
          await deleted.promise;
          return decisionSellerResponse(world.ids.agent, url, init.body);
        });
        const resolving = input.resolve().then(
          (value) => value.status,
          (error: { code?: string }) => error.code,
        );
        try {
          await Promise.race([
            reached.promise,
            resolving.then(() => {
              throw new Error("Retry ended before reserving input");
            }),
          ]);
          await deleting.query("BEGIN");
          const removal = deleting.query(
            `DELETE FROM ${net("mainnet", "Job")} WHERE id=$1`,
            [world.ids.job],
          );
          if (order === "delete first") await removal;
          resume.resolve();
          await removal;
          // Without the old SET NULL action, a rolled-back Job delete cannot exhaust the retry's reservation deadline.
          if (disposition === "rollback")
            await deleting.query("SELECT pg_sleep(6.25)");
          await deleting.query(
            disposition === "rollback" ? "ROLLBACK" : "COMMIT",
          );
          deleted.resolve();
          const restored = disposition === "rollback";
          expect(await resolving).toBe(restored ? "ACCEPTED" : "P2003");
          expect(seller).toHaveBeenCalledTimes(1);
          expect(await input.read()).toMatchObject({
            status: restored ? "ACCEPTED" : "PROCESSING",
          });
          expect(await input.reservation()).toMatchObject({
            outcome: restored ? "accepted" : "ambiguous",
          });
          expect(
            await prisma.sokoBotToolCall.findUniqueOrThrow({
              where: { turnId_toolCallId: input.key },
            }),
          ).toMatchObject({
            disposition: restored ? "APPLIED" : "UNKNOWN",
            verification: restored ? "PROVIDER_ACK" : "NONE",
          });
          const proposal = (await input.read()).proposal as { eventId: string };
          expect(
            await world.scope.networkDb.jobInput.count({
              where: { eventId: proposal.eventId },
            }),
          ).toBe(restored ? 1 : 0);
          const balance = await world.scope.networkDb.transaction.aggregate({
            where: { userId: world.ids.user },
            _sum: { amount: true },
          });
          expect(balance._sum.amount).toBe(100000000000n);
        } finally {
          resume.resolve();
          await deleting.query("ROLLBACK");
          deleted.resolve();
          await resolving;
          spy.mockRestore();
          await deleting.end();
        }
      },
      20000,
    );

    it("refuses a failed reservation retagged before the seller claim commits", async () => {
      const hire = await world.decision("hire_agent");
      const row = await prisma.sokoBotDelegation.create({
        data: {
          ...hire.key,
          kind: "JOB",
          action: "hire_agent",
          outcome: "failed",
          network: "mainnet",
        },
      });
      const rival = new Client({ connectionString: process.env.DATABASE_URL });
      await rival.connect();
      let running: Promise<unknown> | undefined;
      try {
        await rival.query("BEGIN");
        const pid = (await rival.query("SELECT pg_backend_pid() AS pid"))
          .rows[0].pid;
        await rival.query(
          `UPDATE ${delegation} SET network='preprod' WHERE id=$1`,
          [row.id],
        );
        running = hire.resolve().catch((error) => error);
        let waiting = false;
        for (let i = 0; i < 300 && !waiting; i++) {
          waiting = (
            await db.query(
              "SELECT EXISTS(SELECT FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS waiting",
              [pid],
            )
          ).rows[0].waiting;
          if (!waiting) await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(waiting).toBe(true);
        await rival.query("COMMIT");
        const answer = await running;
        expect(ssrfSafeFetch).not.toHaveBeenCalled();
        expect(answer).toMatchObject({
          status: 409,
          kind: "soko_bot_network_stale",
        });
      } finally {
        await rival.query("ROLLBACK");
        await rival.end();
        await running;
      }
    }, 15000);
    it("records a retag after the paid claim commits and before the seller replies", async () => {
      const hire = await world.decision("hire_agent");
      const row = await prisma.sokoBotDelegation.create({
        data: {
          ...hire.key,
          kind: "JOB",
          action: "hire_agent",
          outcome: "failed",
          network: "mainnet",
        },
      });
      vi.mocked(ssrfSafeFetch).mockImplementationOnce(async (url, init) => {
        expect(await hire.reservation()).toMatchObject({
          outcome: "processing",
          network: "mainnet",
        });
        const retag = await db.query(
          `UPDATE ${delegation} SET network='preprod' WHERE id=$1 RETURNING network`,
          [row.id],
        );
        expect(retag.rows).toEqual([{ network: "preprod" }]);
        return decisionSellerResponse(world.ids.agent, url, init.body);
      });
      await expect(hire.resolve()).rejects.toMatchObject({ code: "P2010" });
      expect(await hire.reservation()).toMatchObject({
        network: "preprod",
        outcome: "ambiguous",
      });
      expect(await hire.read()).toMatchObject({ status: "PROCESSING" });
      expect(await hire.links()).toEqual([]);
      // Without a durable Job id the existing recovery cannot redispatch the seller.
      await expect(hire.resolve()).rejects.toThrow(
        "Pending decision processing outcome is ambiguous",
      );
      expect(ssrfSafeFetch).toHaveBeenCalledOnce();
    });
    async function prepareRecovery(toolCallId: string) {
      await db.query(
        `UPDATE ${delegation} SET "toolCallId"=$1,outcome='processing' WHERE id=$2`,
        [toolCallId, world.ids.mainnet],
      );
      await db.query(
        `INSERT INTO ${link("mainnet")} ("delegationId",network,"jobId") VALUES ($1,'mainnet',$2) ON CONFLICT DO NOTHING`,
        [world.ids.mainnet, world.ids.job],
      );
    }
    it.each(["W1", "W2", "W3"] as const)(
      "rolls back after every statement of %s",
      async (writer) => {
        const net = world.scope.networkDb;
        const decision = async () =>
          world.decision(
            writer === "W2" ? "provide_job_input" : "hire_agent",
            writer === "W3" ? "PROCESSING" : "PENDING",
          );
        // Advance the fault one statement on each call; the first unbroken commit is the control.
        for (let fault = 1; fault <= 100; fault++) {
          const call = await decision();
          if (writer === "W3") await prepareRecovery(call.key.toolCallId);
          const before = await call.reservation();
          vi.mocked(ssrfSafeFetch).mockClear();
          const original = Client.prototype.query;
          let target: Client | undefined,
            seen = 0,
            fired = false,
            atFailure: unknown,
            sampled: Promise<void> | undefined;
          const captureAtFailure = () =>
            (sampled ??= db
              .query(
                `SELECT outcome FROM ${delegation} WHERE "turnId"=$1 AND "toolCallId"=$2`,
                [call.key.turnId, call.key.toolCallId],
              )
              .then((rows) => {
                atFailure = rows.rows[0];
              }));
          const spy = vi
            .spyOn(Client.prototype, "query")
            .mockImplementation(function (this: Client, ...args: unknown[]) {
              const execute = original as (
                ...args: unknown[]
              ) => Promise<unknown>;
              const sql =
                typeof args[0] === "string"
                  ? args[0]
                  : (args[0] as { text: string }).text;
              if (this === db) return execute.apply(this, args);
              if (
                !fired &&
                sql === "BEGIN" &&
                (writer !== "W1" ||
                  vi.mocked(ssrfSafeFetch).mock.calls.length > 0)
              )
                target = this;
              const result = execute.apply(this, args);
              if (this !== target || sql === "BEGIN") return result;
              if (sql === "ROLLBACK" || sql === "COMMIT") {
                target = undefined;
                if (sql === "ROLLBACK" && fired && writer === "W1") {
                  // Hold ROLLBACK until the failure-time read finishes so
                  // overlapping include queries cannot unwind into
                  // applyDecision's catch and mark the row ambiguous first.
                  return result.then(async (value) => {
                    await captureAtFailure();
                    return value;
                  });
                }
                return result;
              }
              if (++seen === fault) {
                fired = true;
                return result
                  .then(() => execute.call(this, "SELECT 1 / 0"))
                  .catch(async (error: unknown) => {
                    if (writer === "W1") await captureAtFailure();
                    throw error;
                  });
              }
              return result;
            } as never);
          let committed = false;
          try {
            const answer = await call.resolve();
            expect(answer.status).toBe("ACCEPTED");
            committed = true;
          } catch (error) {
            if (!fired) throw error;
          } finally {
            spy.mockRestore();
          }
          if (!fired) {
            expect(committed).toBe(true);
            expect(await call.links()).toHaveLength(1);
            expect(seen).toBeGreaterThan(1);
            return;
          }
          expect(committed).toBe(false);
          expect(await call.links()).toHaveLength(writer === "W3" ? 1 : 0);
          if (writer === "W1") {
            expect(atFailure).toEqual({ outcome: "processing" });
            expect(await call.reservation()).toMatchObject({
              outcome: "ambiguous",
            });
            expect(await call.read()).toMatchObject({ status: "PROCESSING" });
            expect(
              await net.job.count({
                where: { creatorSokoBotId: world.ids.bot },
              }),
            ).toBe(0);
            expect(
              await net.transaction.count({
                where: { userId: world.ids.user, amount: { lt: 0n } },
              }),
            ).toBe(0);
            expect(
              await net.creditConsumption.count({
                where: { bucket: { userId: world.ids.user } },
              }),
            ).toBe(0);
            expect(ssrfSafeFetch).toHaveBeenCalledOnce();
          } else if (writer === "W2") {
            expect(await call.reservation()).toBeNull();
            expect(ssrfSafeFetch).not.toHaveBeenCalled();
          } else {
            expect(await call.reservation()).toEqual(before);
            expect(await call.read()).toMatchObject({ status: "PROCESSING" });
          }
        }
        throw new Error("Writer transaction did not reach its control commit");
      },
      60000,
    );
    it.each(["40001", "40P01"] as const)(
      "retries a link conflict %s only in the existing Serializable writers",
      async (sqlstate) => {
        for (const [writer, tool] of [
          ["W1", "hire_agent"],
          ["W2", "provide_job_input"],
          ["W3", "hire_agent"],
        ] as const) {
          for (const count of writer === "W3" ? [2] : [8, 2]) {
            const decision = await world.decision(
              tool,
              writer === "W3" ? "PROCESSING" : "PENDING",
            );
            if (writer === "W3") await prepareRecovery(decision.key.toolCallId);
            const before = await decision.reservation();
            const seq = "public.decision_link_attempts";
            const fn = "public.refuse_decision_link";
            const table = link("mainnet");
            try {
              await db.query(`CREATE SEQUENCE ${seq}`);
              await db.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
              BEGIN
                IF EXISTS(SELECT FROM ${delegation} WHERE id=NEW."delegationId" AND "toolCallId"=TG_ARGV[2])
                    AND nextval('public.decision_link_attempts')<=TG_ARGV[0]::int THEN
                  RAISE EXCEPTION 'fixture link conflict' USING ERRCODE=TG_ARGV[1];
                END IF;
                RETURN NEW;
              END $$`);
              await db.query(
                `CREATE TRIGGER refuse_decision_link BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION ${fn}('${count}','${sqlstate}','${decision.key.toolCallId}')`,
              );
              if (writer === "W3") {
                await expect(decision.resolve()).rejects.toMatchObject({
                  code: "P2010",
                });
                expect(await decision.read()).toMatchObject({
                  status: "PROCESSING",
                });
                expect(await decision.reservation()).toEqual(before);
                expect(await decision.links()).toHaveLength(1);
              } else if (count === 8) {
                await expect(decision.resolve()).rejects.toMatchObject({
                  status: 409,
                  cause: { kind: "concurrency_conflict" },
                });
                expect(await decision.links()).toEqual([]);
                if (writer === "W1")
                  expect(await decision.reservation()).toMatchObject({
                    outcome: "ambiguous",
                  });
                else expect(await decision.reservation()).toBeNull();
              } else {
                await expect(decision.resolve()).resolves.toMatchObject({
                  status: "ACCEPTED",
                });
                expect(await decision.links()).toHaveLength(1);
              }
              const { rows } = await db.query(
                `SELECT last_value::int AS attempts FROM ${seq}`,
              );
              expect(rows[0].attempts).toBe(
                writer === "W3" ? 1 : count === 8 ? 8 : 3,
              );
            } finally {
              await db.query(
                `DROP TRIGGER IF EXISTS refuse_decision_link ON ${table}`,
              );
              await db.query(`DROP FUNCTION IF EXISTS ${fn}()`);
              await db.query(`DROP SEQUENCE IF EXISTS ${seq}`);
            }
          }
        }
      },
      60000,
    );
    it.each(["skip", "duplicate"] as const)(
      "rolls back a paid hire when its first link is %s",
      async (mode) => {
        const hire = await world.decision("hire_agent");
        const table = mode === "skip" ? link("mainnet") : delegation;
        const body =
          mode === "skip"
            ? `IF EXISTS (SELECT FROM ${delegation} WHERE id=NEW."delegationId" AND "toolCallId"=TG_ARGV[0]) THEN RETURN NULL; END IF;`
            : `IF NEW."toolCallId"=TG_ARGV[0] AND NEW.outcome='accepted' AND OLD.outcome='processing' THEN
             INSERT INTO ${link("mainnet")} ("delegationId",network,"jobId") SELECT NEW.id,NEW.network,j.id FROM ${net("mainnet", "Job")} j WHERE j."creatorSokoBotId"=(SELECT "sokoBotId" FROM ${shared("soko_bot_turn")} WHERE id=NEW."turnId");
           END IF;`;
        try {
          await db.query(
            `CREATE FUNCTION public.test_first_decision_link() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${body} RETURN NEW; END $$`,
          );
          await db.query(
            `CREATE TRIGGER test_first_decision_link ${mode === "skip" ? "BEFORE INSERT" : "AFTER UPDATE"} ON ${table} FOR EACH ROW EXECUTE FUNCTION public.test_first_decision_link('${hire.key.toolCallId}')`,
          );
          if (mode === "skip")
            await expect(hire.resolve()).rejects.toThrow(
              "Agent hire reservation changed before local commit",
            );
          else
            await expect(hire.resolve()).rejects.toMatchObject({
              code: "P2010",
            });
          expect(ssrfSafeFetch).toHaveBeenCalledOnce();
          expect(await hire.reservation()).toMatchObject({
            outcome: "ambiguous",
          });
          expect(await hire.links()).toEqual([]);
        } finally {
          await db.query(
            `DROP TRIGGER IF EXISTS test_first_decision_link ON ${table}`,
          );
          await db.query(
            "DROP FUNCTION IF EXISTS public.test_first_decision_link()",
          );
        }
      },
    );
    it("leaves a refused seller hire unlinked", async () => {
      const hire = await world.decision("hire_agent");
      expectCoreLog("warn", "A seller's start_job call failed", 1);
      vi.mocked(ssrfSafeFetch).mockResolvedValueOnce(
        new Response(null, { status: 422 }),
      );
      await expect(hire.resolve()).rejects.toThrow();
      expect(await hire.reservation()).toMatchObject({
        outcome: "failed",
      });
      expect(await hire.links()).toEqual([]);
    });
    it.each([false, true])(
      "recovers a processing hire with existing link %s",
      async (present) => {
        const hire = await world.decision("hire_agent", "PROCESSING");
        await db.query(
          `UPDATE ${delegation} SET "toolCallId"=$1,outcome='processing' WHERE id=$2`,
          [hire.key.toolCallId, world.ids.mainnet],
        );
        if (present)
          await db.query(
            `INSERT INTO ${link("mainnet")} ("delegationId",network,"jobId") VALUES ($1,'mainnet',$2)`,
            [world.ids.mainnet, world.ids.job],
          );
        const trace = recordStatements();
        try {
          if (!present) {
            await expect(hire.resolve()).rejects.toThrow(
              "Pending decision processing outcome is ambiguous",
            );
            expect(await hire.links()).toEqual([]);
            expect(ssrfSafeFetch).not.toHaveBeenCalled();
            return;
          }
          await expect(hire.resolve()).resolves.toMatchObject({
            status: "ACCEPTED",
            resultingEntityId: world.ids.job,
          });
        } finally {
          trace.restore();
        }
        expect(await hire.links()).toEqual([
          {
            delegationId: world.ids.mainnet,
            network: "mainnet",
            jobId: world.ids.job,
          },
        ]);
        const start = trace.texts.indexOf("BEGIN");
        const end = trace.texts.indexOf("COMMIT", start);
        expect(
          trace.clients
            .slice(start, end + 1)
            .every((client) => client === trace.clients[start]),
        ).toBe(true);
        const entries = await inspect(trace, "mainnet");
        const writes = entries.filter((entry) =>
          entry.writes.includes(
            `${testSchemaNames().DATABASE_SCHEMA_SHARED}.soko_bot_delegation`,
          ),
        );
        expect(writes.length).toBeGreaterThan(0);
        expect(writes.every((entry) => entry.transaction !== undefined)).toBe(
          true,
        );
        expect(ssrfSafeFetch).not.toHaveBeenCalled();
      },
    );

    it.each(["column only", "different link", "link only"] as const)(
      "replays a pending hire through its reservation with %s",
      async (shape) => {
        await useHistoricalColumn!();
        const hire = await world.decision("hire_agent");
        const { ids, scope } = world;
        const linked = await scope.networkDb.job.create({
          data: {
            ownerId: ids.user,
            agentId: ids.agent,
            agentJobId: "replayed",
            workspaceId: ids.workspace,
            jobType: "FREE",
          },
        });
        await db.query(
          `UPDATE ${delegation} SET "toolCallId"=$1,"jobId"=$3,outcome='processing' WHERE id=$2`,
          [
            hire.key.toolCallId,
            ids.mainnet,
            shape === "link only" ? null : ids.job,
          ],
        );
        if (shape !== "column only")
          await db.query(
            `INSERT INTO ${link("mainnet")} ("delegationId", network, "jobId") VALUES ($1,'mainnet',$2)`,
            [ids.mainnet, linked.id],
          );
        try {
          if (shape === "column only")
            await expect(hire.resolve()).rejects.toThrow(
              "Agent hire is already processing",
            );
          else
            await expect(hire.resolve()).resolves.toMatchObject({
              status: "ACCEPTED",
              resultingEntityId: linked.id,
            });
          expect((await hire.reservation())?.jobId).toBe(
            shape === "link only" ? null : ids.job,
          );
          expect(ssrfSafeFetch).not.toHaveBeenCalled();
        } finally {
          await db.query(
            `DELETE FROM ${link("mainnet")} WHERE "delegationId"=$1`,
            [ids.mainnet],
          );
        }
      },
    );

    it("locks and acknowledges the linked Job of a processing hire", async () => {
      const hire = await world.decision("hire_agent", "PROCESSING");
      const { ids, scope } = world;
      const linked = await scope.networkDb.job.create({
        data: {
          ownerId: ids.user,
          agentId: ids.agent,
          agentJobId: "linked",
          workspaceId: ids.workspace,
          jobType: "FREE",
        },
      });
      await db.query(
        `UPDATE ${delegation} SET "toolCallId"=$1,outcome='processing' WHERE id=$2`,
        [hire.key.toolCallId, ids.mainnet],
      );
      await db.query(
        `INSERT INTO ${link("mainnet")} ("delegationId", network, "jobId") VALUES ($1,'mainnet',$2)`,
        [ids.mainnet, linked.id],
      );
      const trace = recordStatements();
      try {
        await expect(hire.resolve()).resolves.toMatchObject({
          status: "ACCEPTED",
          resultingEntityId: linked.id,
        });
        trace.restore();
        const entries = await inspect(trace, "mainnet");
        const locks = entries.filter((entry) =>
          entry.locks.includes(
            `${testSchemaNames().DATABASE_SCHEMA_MAINNET}.Job`,
          ),
        );
        expect(locks.map((entry) => entry.values)).toEqual([[linked.id]]);
      } finally {
        trace.restore();
      }
      expect(await hire.reservation()).not.toHaveProperty("jobId");
      expect(await hire.links()).toEqual([
        { delegationId: ids.mainnet, network: "mainnet", jobId: linked.id },
      ]);
      expect(ssrfSafeFetch).not.toHaveBeenCalled();
    });

    it("records the prior Job ID during an in-flight rename that no application writer produces", async () => {
      // A future writer that changes Job.id must revisit W3 recovery.
      const hire = await world.decision("hire_agent", "PROCESSING");
      await prepareRecovery(hire.key.toolCallId);
      const renamed = world.ids.job + "-renamed";
      const other = new Client({ connectionString: process.env.DATABASE_URL });
      await other.connect();
      const original = Client.prototype.query;
      const lock = lockDelegationJob(world.scope, world.ids.job).text;
      let changed = false;
      const hook = vi
        .spyOn(Client.prototype, "query")
        .mockImplementation(function (this: Client, ...args: unknown[]) {
          const first = args[0] as string | { text: string };
          const execute = () => Reflect.apply(original, this, args);
          if (
            changed ||
            (typeof first === "string" ? first : first.text) !== lock
          )
            return execute();
          changed = true;
          return other
            .query(`UPDATE ${net("mainnet", "Job")} SET id=$2 WHERE id=$1`, [
              world.ids.job,
              renamed,
            ])
            .then(execute);
        } as never);
      try {
        expect(await hire.resolve()).toMatchObject({
          status: "ACCEPTED",
          resultingEntityId: world.ids.job,
        });
        expect(await hire.links()).toEqual([
          {
            delegationId: world.ids.mainnet,
            network: "mainnet",
            jobId: renamed,
          },
        ]);
        expect(ssrfSafeFetch).not.toHaveBeenCalled();
      } finally {
        hook.mockRestore();
        await other.end();
      }
    });

    // A Job delete locks the Job, then clears its delegations; every writer locks in that order.
    const delegationWrite =
      /^\s*(?:INSERT INTO|UPDATE)\s+"\w+"\."soko_bot_delegation"\s/;
    const jobInsert = /^\s*INSERT INTO\s+"\w+"\."Job"\s/;
    const jobKeyShare =
      /^\s*SELECT "id" FROM "\w+"\."Job" WHERE .* FOR KEY SHARE/;
    async function writerCall(writer: "W1" | "W2" | "W3") {
      const call = await world.decision(
        writer === "W2" ? "provide_job_input" : "hire_agent",
        writer === "W3" ? "PROCESSING" : "PENDING",
      );
      if (writer === "W3") await prepareRecovery(call.key.toolCallId);
      return call;
    }
    it.each(["W1", "W2", "W3"] as const)(
      "%s holds its Job's key-share lock before it writes the delegation's row",
      async (writer) => {
        const call = await writerCall(writer);
        const trace = recordStatements();
        let afterStamp: number | undefined;
        if (writer === "W2")
          stampGate.after = async () => {
            afterStamp = trace.texts.length;
          };
        try {
          await expect(call.resolve()).resolves.toMatchObject({
            status: "ACCEPTED",
          });
        } finally {
          trace.restore();
        }
        const entries = await inspect(trace, "mainnet");
        const names = testSchemaNames();
        const jobTable = `${names.DATABASE_SCHEMA_MAINNET}.Job`;
        const delegationTable = `${names.DATABASE_SCHEMA_SHARED}.soko_bot_delegation`;
        const links = entries.filter((entry) =>
          entry.writes.includes(
            `${names.DATABASE_SCHEMA_MAINNET}.soko_bot_delegation_job`,
          ),
        );
        expect(links.length).toBeGreaterThan(0);
        for (const linked of links) {
          const written = entries.find(
            (entry) =>
              entry.index < linked.index &&
              entry.transaction === linked.transaction &&
              entry.writes.includes(delegationTable),
          );
          expect(written).toBeDefined();
          const locked = entries.find(
            (entry) =>
              entry.transaction !== undefined &&
              entry.transaction === written!.transaction &&
              entry.index < written!.index &&
              (writer === "W1"
                ? entry.modifies.some(
                    ({ operation, table }) =>
                      operation === "Insert" && table === jobTable,
                  )
                : entry.locks.includes(jobTable)),
          );
          expect(
            locked,
            "Job fence precedes its delegation write in the same transaction",
          ).toBeDefined();
          if (writer === "W2") {
            expect(locked!.index).toBeGreaterThanOrEqual(afterStamp!);
            expect(locked!.values).toEqual([world.ids.job]);
            expect(written!.values).not.toContain(world.ids.job);
          }
        }
      },
    );

    it.each(["W1", "W2", "W3"] as const)(
      "%s executes its writer transaction with the physical column unavailable",
      async (writer) => {
        const call = await writerCall(writer);
        const role = delegationRole();
        await db.query("BEGIN");
        try {
          await grantDelegationRole(db, role);
          await db.query("COMMIT");
        } catch (error) {
          await db.query("ROLLBACK");
          throw error;
        }
        const original = Client.prototype.query;
        const linkStatement = delegationJobLink({
          scope: world.scope,
          ...call.key,
          jobId: world.ids.job,
          existing: writer === "W3" ? "keep" : "refuse",
        }).text;
        let target: Client | undefined,
          rolledBack = false;
        const hook = vi
          .spyOn(Client.prototype, "query")
          .mockImplementation(function (this: Client, ...args: unknown[]) {
            const first = args[0] as string | { text: string };
            const sql = typeof first === "string" ? first : first.text;
            const execute = (...a: unknown[]) =>
              Reflect.apply(original, this, a) as Promise<unknown>;
            if (this !== db && sql === "BEGIN")
              return execute(...args).then(async (result) => {
                await execute(`SET LOCAL ROLE ${role}`);
                return result;
              });
            if (sql === linkStatement) target = this;
            if (this === target && sql === "COMMIT")
              return execute("ROLLBACK").then(() => {
                rolledBack = true;
                target = undefined;
                throw new Error("Writer permission fixture rolled back");
              });
            return execute(...args);
          } as never);
        try {
          await expect(call.resolve()).rejects.toThrow();
          expect(rolledBack).toBe(true);
          expect(await call.links()).toHaveLength(writer === "W3" ? 1 : 0);
        } finally {
          hook.mockRestore();
          await db.query(`DROP OWNED BY ${role}`);
          await db.query(`DROP ROLE ${role}`);
        }
      },
    );

    it.each(["before insert", "after insert"] as const)(
      "W1 owns its new Job when deletion runs %s",
      async (order) => {
        const hire = await writerCall("W1");
        const original = Client.prototype.query;
        let observed: string | undefined;
        const hook = vi
          .spyOn(Client.prototype, "query")
          .mockImplementation(function (this: Client, ...args: unknown[]) {
            const first = args[0] as
              | string
              | { text: string; values: unknown[] };
            const execute = () =>
              Reflect.apply(original, this, args) as Promise<unknown>;
            const sql = typeof first === "string" ? first : first.text;
            if (!jobInsert.test(sql) || this === db) return execute();
            const values =
              typeof first === "string" ? (args[1] as unknown[]) : first.values;
            observed = String(values[0]);
            const remove = async () =>
              expect(
                (
                  await db.query(
                    `DELETE FROM ${net("mainnet", "Job")} WHERE id=$1`,
                    [observed],
                  )
                ).rowCount,
              ).toBe(0);
            return (async () => {
              if (order === "before insert") await remove();
              const r = await execute();
              if (order === "after insert") await remove();
              return r;
            })();
          } as never);
        try {
          const result = await hire.resolve();
          expect(result).toMatchObject({
            status: "ACCEPTED",
            resultingEntityId: observed,
          });
          expect(await hire.links()).toEqual([
            {
              delegationId: (await hire.reservation())!.id,
              network: "mainnet",
              jobId: result.resultingEntityId,
            },
          ]);
          expect(
            (
              await db.query(
                `DELETE FROM ${net("mainnet", "Job")} WHERE id=$1`,
                [result.resultingEntityId],
              )
            ).rowCount,
          ).toBe(1);
          expect(await hire.links()).toEqual([]);
          expect(ssrfSafeFetch).toHaveBeenCalledOnce();
        } finally {
          hook.mockRestore();
        }
      },
    );

    const lockRaceRepeats = Number(process.env.DECISION_LOCK_REPEATS ?? 1);
    it.each(
      (["W2", "W3"] as const).flatMap((writer) =>
        (["writer first", "delete first"] as const).flatMap((order) =>
          Array.from({ length: lockRaceRepeats }, (_, i) => ({
            writer,
            order,
            trial: i + 1,
          })),
        ),
      ),
    )(
      "$writer and a Job delete, $order ($trial), do not deadlock",
      async ({ writer, order }) => {
        const call = await writerCall(writer);
        const rival = new Client({
          connectionString: process.env.DATABASE_URL,
        });
        await rival.connect();
        await rival.query("SET statement_timeout='10s'");
        const deletion = Promise.withResolvers<void>();
        if (writer === "W2" && order === "writer first") {
          vi.mocked(ssrfSafeFetch).mockImplementationOnce(async (url, init) => {
            await deletion.promise;
            return decisionSellerResponse(world.ids.agent, url, init.body);
          });
        }
        const rivalPid = (await rival.query("SELECT pg_backend_pid() AS pid"))
          .rows[0].pid;
        const codes: string[] = [];
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        let reached!: () => void;
        const atGate = new Promise<void>((resolve) => (reached = resolve));
        let gated = false;
        const original = Client.prototype.query;
        const spy = vi
          .spyOn(Client.prototype, "query")
          .mockImplementation(function (this: Client, ...args: unknown[]) {
            const execute = original as (...a: unknown[]) => Promise<unknown>;
            if (this === db) return execute.apply(this, args);
            const note = (error: { code?: string } | null | undefined) => {
              if (error?.code) codes.push(error.code);
            };
            const send = () => {
              const last = args.at(-1);
              if (typeof last === "function")
                args[args.length - 1] = (error: never, ...rest: unknown[]) => {
                  note(error);
                  return last(error, ...rest);
                };
              const result = execute.apply(this, args);
              result?.catch?.(note);
              return result;
            };
            const sql =
              typeof args[0] === "string"
                ? args[0]
                : ((args[0] as { text?: string })?.text ?? "");
            if (gated || this === rival) return send();
            // Delete first: the writer stops before it touches the Job or the delegation.
            if (
              order === "delete first" &&
              (jobKeyShare.test(sql) || delegationWrite.test(sql))
            ) {
              gated = true;
              reached();
              return gate.then(send);
            }
            // Writer first: the writer stops right after it wrote the delegation's row.
            if (order === "writer first" && delegationWrite.test(sql)) {
              gated = true;
              return send().then(async (value) => {
                reached();
                await gate;
                return value;
              });
            }
            return send();
          } as never);
        const blockedBy = async (sql: string, pid: number) => {
          for (let i = 0; i < 500; i++) {
            if ((await db.query(sql, [pid])).rows[0].blocked) return true;
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          return false;
        };
        try {
          const resolving = call.resolve().then(
            () => "commit",
            (error) => error,
          );
          await atGate;
          await rival.query("BEGIN");
          const remove = () =>
            rival.query(`DELETE FROM ${net("mainnet", "Job")} WHERE id=$1`, [
              world.ids.job,
            ]);
          let blocked: boolean, deleted: unknown;
          if (order === "writer first") {
            const deleting = remove().then(
              async () => {
                await rival.query("COMMIT");
                return "commit";
              },
              async (error: { code?: string }) => {
                await rival.query("ROLLBACK");
                return error.code;
              },
            );
            blocked = await blockedBy(
              "SELECT cardinality(pg_blocking_pids($1))>0 AS blocked",
              rivalPid,
            );
            release();
            deleted = await deleting;
          } else {
            // The delete holds the Job; it commits only once the writer waits on it.
            await remove();
            release();
            blocked = await blockedBy(
              "SELECT EXISTS(SELECT FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS blocked",
              rivalPid,
            );
            await rival.query("COMMIT");
            deleted = "commit";
          }
          deletion.resolve();
          await resolving;
          if (writer === "W2") {
            expect(await call.links()).toEqual([]);
            if (order === "writer first") {
              expect(ssrfSafeFetch).toHaveBeenCalledOnce();
              expect((await call.read()).status).toBe("PROCESSING");
              expect(await call.reservation()).toMatchObject({
                outcome: "ambiguous",
              });
              await expect(call.resolve()).rejects.toThrow(
                "Pending decision processing outcome is ambiguous",
              );
              expect(ssrfSafeFetch).toHaveBeenCalledOnce();
            } else {
              expect(ssrfSafeFetch).not.toHaveBeenCalled();
              expect((await call.read()).status).toBe("PENDING");
              expect(await call.reservation()).toBeNull();
              expect(
                await prisma.sokoBotToolCall.count({ where: call.key }),
              ).toBe(0);
            }
          }
          expect(blocked).toBe(true);
          expect(codes).not.toContain("40P01");
          expect(deleted).toBe("commit");
          const { rows } = await db.query(
            `SELECT count(*)::int AS n FROM ${link("mainnet")} l LEFT JOIN ${net("mainnet", "Job")} j ON j.id=l."jobId" WHERE j.id IS NULL`,
          );
          expect(rows[0].n).toBe(0);
        } finally {
          deletion.resolve();
          release();
          spy.mockRestore();
          await rival.end();
        }
      },
      30000,
    );
  },
);
