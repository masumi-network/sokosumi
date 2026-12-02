import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";
import { historicalDelegationJob } from "@/test-fixtures/delegation-job-history";

import {
  delegation,
  link,
  net,
  networks,
  seed,
  shared,
} from "../../../fixtures/delegation-job";

const orders = ["snapshot first", "writer in flight", "deleter first"] as const;
const levels = ["READ COMMITTED", "REPEATABLE READ", "SERIALIZABLE"] as const;
const cases = orders.flatMap((order) =>
  levels.map((level) => [order, level] as const),
);

// Both the new keys and the old jobId key see real concurrent commits. The
// third connection observes visibility and the exact waiter/blocker pair.
describe.runIf(
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
    Boolean(process.env.DATABASE_URL?.startsWith("postgres")),
)("late delegation Job writers", () => {
  describe.each(["Job", "delegation", "legacy jobId"] as const)(
    "%s",
    (parent) => {
      let copy:
        | Awaited<ReturnType<typeof copyPostgresTestDatabase>>
        | undefined;
      let observer: Client, writer: Client, deleter: Client;
      let ids: Awaited<ReturnType<typeof seed>>;
      let writerPid: number, deleterPid: number;
      beforeAll(async () => {
        const source =
          process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL!;
        if (parent === "legacy jobId")
          copy = await copyPostgresTestDatabase(source, "delegation_job_test");
        [observer, writer, deleter] = await Promise.all(
          Array.from({ length: 3 }, async () => {
            const client = new Client({
              connectionString: copy?.url ?? process.env.DATABASE_URL,
            });
            await client.connect();
            return client;
          }),
        );
        if (copy) await observer.query(historicalDelegationJob.join(";"));
        [writerPid, deleterPid] = await Promise.all(
          [writer, deleter].map(
            async (c) =>
              (await c.query("SELECT pg_backend_pid() AS pid")).rows[0].pid,
          ),
        );
      });
      beforeEach(async () => {
        ids = await seed(observer);
      });
      afterEach(async () => {
        await deleter.query("ROLLBACK");
        await writer.query("ROLLBACK");
        await observer.query(`DELETE FROM ${shared("soko_bot")} WHERE id=$1`, [
          ids.bot,
        ]);
        for (const on of networks) {
          for (const [table, id] of [
            ["Job", ids.job],
            ["Agent", ids.agent],
            ["AgentPricing", ids.agent],
          ]) {
            await observer.query(`DELETE FROM ${net(on, table)} WHERE id=$1`, [
              id,
            ]);
          }
        }
        await observer.query(`DELETE FROM ${shared("workspace")} WHERE id=$1`, [
          ids.workspace,
        ]);
        await observer.query(`DELETE FROM ${shared("user")} WHERE id=$1`, [
          ids.user,
        ]);
      });
      afterAll(async () => {
        for (const client of [observer, writer, deleter]) await client?.end();
        await copy?.drop();
      });

      async function blocked(waiter: number, blocker: number) {
        for (let attempt = 0; attempt < 200; attempt++) {
          if (
            (
              await observer.query(
                "SELECT $2 = ANY(pg_blocking_pids($1)) AS waiting",
                [waiter, blocker],
              )
            ).rows[0].waiting
          )
            return true;
          await sleep(10);
        }
        return false;
      }
      async function outcome(query: Promise<unknown>) {
        try {
          await query;
          return "committed";
        } catch (error) {
          return error && typeof error === "object" && "code" in error
            ? String(error.code)
            : String(error);
        }
      }

      it.for(cases)(
        "%s, deleter at %s",
        { timeout: 15_000 },
        async ([order, level], ctx) => {
          const legacy = parent === "legacy jobId";
          const job = net("mainnet", "Job");
          const child = legacy ? delegation : link("mainnet");
          const column = legacy ? "id" : '"delegationId"';
          const write = () =>
            writer.query(
              legacy
                ? `UPDATE ${child} SET "jobId"=$2 WHERE id=$1`
                : `INSERT INTO ${child} ("delegationId",network,"jobId") VALUES ($1,'mainnet',$2)`,
              [ids.mainnet, ids.job],
            );
          const parentTable = parent === "delegation" ? delegation : job;
          const parentId = parent === "delegation" ? ids.mainnet : ids.job;
          const remove = () =>
            deleter.query(`DELETE FROM ${parentTable} WHERE id=$1`, [parentId]);
          const visible = async () =>
            (
              await observer.query(
                `SELECT 1 FROM ${child} WHERE ${column}=$1 AND "jobId"=$2`,
                [ids.mainnet, ids.job],
              )
            ).rowCount;
          await deleter.query(`BEGIN ISOLATION LEVEL ${level}`);
          let gate: boolean, wrote: string, deleted: string;
          if (order === "snapshot first") {
            expect(
              (
                await deleter.query(
                  `SELECT id FROM ${parentTable} WHERE id=$1`,
                  [parentId],
                )
              ).rowCount,
            ).toBe(1);
            wrote = await outcome(write());
            gate = (await visible()) === 1;
            deleted = await outcome(
              remove().then(() => deleter.query("COMMIT")),
            );
          } else if (order === "writer in flight") {
            await writer.query("BEGIN");
            await write();
            const deleting = outcome(
              remove().then(() => deleter.query("COMMIT")),
            );
            gate = await blocked(deleterPid, writerPid);
            wrote = await outcome(writer.query("COMMIT"));
            deleted = await deleting;
          } else {
            await remove();
            const writing = outcome(write());
            gate = await blocked(writerPid, deleterPid);
            deleted = await outcome(deleter.query("COMMIT"));
            wrote = await writing;
          }
          await ctx.annotate(`writer=${wrote}, deleter=${deleted}`);
          expect(gate).toBe(true);
          // PostgreSQL may choose either victim. A missing table or another
          // setup error must never count as a valid losing transaction.
          for (const result of [wrote, deleted]) {
            expect(result).toMatch(/^(committed$|23|40)/);
          }
          expect([wrote, deleted]).toContain("committed");
          expect(
            (
              await observer.query(
                `SELECT id FROM ${parentTable} WHERE id=$1`,
                [parentId],
              )
            ).rowCount,
          ).toBe(deleted === "committed" ? 0 : 1);
          expect(await visible()).toBe(
            wrote === "committed" && deleted !== "committed" ? 1 : 0,
          );
        },
      );
    },
  );
});
