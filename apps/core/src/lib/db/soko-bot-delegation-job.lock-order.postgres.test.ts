import { appendFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  delegationJobLink,
  lockDelegationJob,
} from "@/helpers/soko-bot-delegation-job";
import { createNetworkScope } from "@/lib/db/network-scope";
import {
  delegation,
  link,
  markHistoricalDelegations,
  net,
  networks,
  seed,
  shared,
} from "@/test-fixtures/delegation-job";

const repetitions = Number(process.env.DECISION_LOCK_REPEATS ?? 1);
const cases = (["W1", "W2", "W3"] as const).flatMap((writer) =>
  (["Job delete", "delegation delete", "tag change"] as const).flatMap(
    (rival) =>
      (["writer first", "rival first"] as const).flatMap((order) =>
        Array.from({ length: repetitions }, (_, trial) => ({
          writer,
          rival,
          order,
          trial: trial + 1,
        })),
      ),
  ),
);
describe.runIf(process.env.RUN_DATABASE_INTEGRATION_TESTS === "true")(
  "delegation Job writer lock order",
  () => {
    let observer: Client, writer: Client, rival: Client;
    let writerPid: number, rivalPid: number;
    let ids: Awaited<ReturnType<typeof seed>>;
    const table = net("mainnet", "Job");
    beforeAll(async () => {
      [observer, writer, rival] = await Promise.all(
        Array.from({ length: 3 }, async () => {
          const db = new Client({ connectionString: process.env.DATABASE_URL });
          await db.connect();
          await db.query("SET deadlock_timeout='1s'");
          await db.query("SET statement_timeout='8s'");
          return db;
        }),
      );
      writerPid = (await writer.query("SELECT pg_backend_pid() AS pid")).rows[0]
        .pid;
      rivalPid = (await rival.query("SELECT pg_backend_pid() AS pid")).rows[0]
        .pid;
    });
    beforeEach(async () => {
      // A Mainnet old-shape hire, a NULL-tagged sibling and equal Job IDs on split.
      ids = await seed(observer);
      await markHistoricalDelegations(observer, ids.turn);
      await observer.query(`UPDATE ${delegation} SET "jobId"=$1 WHERE id=$2`, [
        ids.job,
        ids.mainnet,
      ]);
      return async () => {
        for (const client of [writer, rival]) await client.query("ROLLBACK");
        for (const n of networks) {
          await observer.query(
            `DELETE FROM ${net(n, "Job")} WHERE "workspaceId"=$1`,
            [ids.workspace],
          );
          await observer.query(`DELETE FROM ${net(n, "Agent")} WHERE id=$1`, [
            ids.agent,
          ]);
          await observer.query(
            `DELETE FROM ${net(n, "AgentPricing")} WHERE id=$1`,
            [ids.agent],
          );
        }
        for (const [name, id] of [
          ["soko_bot", ids.bot],
          ["workspace", ids.workspace],
          ["user", ids.user],
        ])
          await observer.query(`DELETE FROM ${shared(name)} WHERE id=$1`, [id]);
      };
    });
    afterAll(async () => {
      for (const db of [observer, writer, rival]) await db.end();
    });
    async function blocked(waiter: number, blocker: number) {
      for (let i = 0; i < 200; i++) {
        if (
          (
            await observer.query(
              "SELECT $2=ANY(pg_blocking_pids($1)) AS waiting",
              [waiter, blocker],
            )
          ).rows[0].waiting
        )
          return;
        await sleep(10);
      }
      throw new Error(
        "Expected PostgreSQL to report the waiter blocked by its rival",
      );
    }
    async function finish(client: Client, run: () => Promise<number | null>) {
      try {
        const changed = await run();
        await client.query("COMMIT");
        return { outcome: "commit", changed };
      } catch (error) {
        await client.query("ROLLBACK");
        const pg = error as { code?: string; constraint?: string };
        if (
          !pg.code &&
          !(error instanceof Error && error.message === "Reservation changed")
        )
          throw error;
        return {
          outcome: pg.code ?? "reservation changed",
          constraint: pg.constraint,
        };
      }
    }
    it("waits to tag an untagged delegation while another session holds the link's key-share lock", async () => {
      await writer.query("BEGIN");
      await writer.query(
        `SELECT id FROM ${delegation} WHERE id=$1 FOR KEY SHARE`,
        [ids.untagged],
      );
      await rival.query("BEGIN");
      const updating = finish(
        rival,
        async () =>
          (
            await rival.query(
              `UPDATE ${delegation} SET network='mainnet' WHERE id=$1 AND network IS NULL`,
              [ids.untagged],
            )
          ).rowCount,
      );
      try {
        await blocked(rivalPid, writerPid);
      } finally {
        await writer.query("COMMIT");
      }
      expect(await updating).toEqual({ outcome: "commit", changed: 1 });
    });
    it.each(cases)(
      "$writer / $rival / $order / $trial",
      async (test) => {
        const scope = createNetworkScope("mainnet");
        const freshJob = test.writer === "W1",
          freshDelegation = test.writer === "W2";
        const jobId = freshJob ? uuidv7() : ids.job,
          delegationId = freshDelegation ? uuidv7() : ids.mainnet;
        const call = freshDelegation ? "input" : "main";
        if (freshJob)
          await observer.query(
            `UPDATE ${delegation} SET "jobId"=NULL,outcome='processing',error='fixture' WHERE id=$1`,
            [delegationId],
          );
        const conflictVisible =
          test.rival === "Job delete" ? !freshJob : !freshDelegation;
        const write = async () => {
          if (freshJob) {
            await writer.query(
              `INSERT INTO ${table}(id,"updatedAt","agentId","agentJobId","jobType","workspaceId") VALUES ($1,now(),$2,$1,'FREE',$3)`,
              [jobId, ids.agent, ids.workspace],
            );
          } else {
            // Both the fresh input and recovery lock their existing Job first.
            const lock = lockDelegationJob(scope, jobId);
            await writer.query(lock.text, lock.values);
          }
          if (freshDelegation) {
            await writer.query(
              `INSERT INTO ${delegation}(id,"updatedAt","turnId","toolCallId",kind,action,network) VALUES ($1,now(),$2,$3,'JOB','provide_job_input','mainnet')`,
              [delegationId, ids.turn, call],
            );
          } else {
            const updated = await writer.query(
              `UPDATE ${delegation} SET outcome='accepted',network=COALESCE(network,'mainnet'),error=NULL,"updatedAt"=now() WHERE "turnId"=$1 AND "toolCallId"=$2`,
              [ids.turn, call],
            );
            if (freshJob && updated.rowCount !== 1)
              throw new Error("Reservation changed");
          }
          const insert = delegationJobLink({
            scope,
            turnId: ids.turn,
            toolCallId: call,
            jobId,
            existing: test.writer === "W3" ? "keep" : "refuse",
          });
          const result = await writer.query(insert.text, insert.values);
          if (test.writer !== "W3" && result.rowCount !== 1)
            throw new Error("Reservation changed");
          return result.rowCount;
        };
        const other = async () => {
          if (test.rival === "Job delete")
            return (
              await rival.query(`DELETE FROM ${table} WHERE id=$1`, [jobId])
            ).rowCount;
          if (test.rival === "delegation delete")
            return (
              await rival.query(`DELETE FROM ${delegation} WHERE id=$1`, [
                delegationId,
              ])
            ).rowCount;
          return (
            await rival.query(
              `UPDATE ${delegation} SET network='preprod' WHERE id=$1`,
              [delegationId],
            )
          ).rowCount;
        };
        // W1 and W2 run in serializableTransaction; W3's batch at the default.
        const serializable = test.writer !== "W3";
        await writer.query(
          `BEGIN ISOLATION LEVEL ${serializable ? "SERIALIZABLE" : "READ COMMITTED"}`,
        );
        await rival.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        let writerResult, rivalResult;
        if (test.order === "writer first") {
          const changed = await write();
          const otherResult = finish(rival, other);
          if (conflictVisible) await blocked(rivalPid, writerPid);
          else await otherResult;
          writerResult = await finish(writer, async () => changed);
          rivalResult = await otherResult;
        } else {
          const changed = await other();
          const writing = finish(writer, write);
          if (conflictVisible) await blocked(writerPid, rivalPid);
          else await writing;
          rivalResult = await finish(rival, async () => changed);
          writerResult = await writing;
        }
        const orphans = (
          await observer.query(
            `SELECT count(*)::int AS n FROM ${link("mainnet")} l LEFT JOIN ${table} j ON j.id=l."jobId" LEFT JOIN ${delegation} d ON d.id=l."delegationId" AND d.network=l.network WHERE j.id IS NULL OR d.id IS NULL`,
          )
        ).rows[0].n;
        const linked = (
          await observer.query(
            `SELECT "jobId",network FROM ${link("mainnet")} WHERE "delegationId"=$1`,
            [delegationId],
          )
        ).rows;
        const survives =
          writerResult.changed === 1 &&
          !(rivalResult.changed === 1 && test.rival !== "tag change");
        expect(linked).toEqual(survives ? [{ jobId, network: "mainnet" }] : []);
        if (process.env.LOCK_ORDER_OUT)
          appendFileSync(
            process.env.LOCK_ORDER_OUT,
            JSON.stringify({ ...test, writerResult, rivalResult, orphans }) +
              "\n",
          );
        expect(orphans).toBe(0);
        // serializableTransaction retries a 40001 of W1 and W2.
        expect([
          "commit",
          "reservation changed",
          "23503",
          "23001",
          ...(serializable ? ["40001"] : []),
        ]).toContain(writerResult.outcome);
        expect(["commit", "23503", "23001"]).toContain(rivalResult.outcome);
        if (!conflictVisible)
          expect(rivalResult).toEqual({ outcome: "commit", changed: 0 });
        if (
          test.order === "rival first" &&
          test.rival === "Job delete" &&
          !freshJob
        )
          expect(
            writerResult.outcome === "40001" ||
              writerResult.constraint === "soko_bot_delegation_job_jobId_fkey",
          ).toBe(true);
      },
      15000,
    );
  },
);
