import { Client } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createNetworkScope } from "@/lib/db/network-scope";
import { onSplitLayout } from "@/test/split-layout";
import {
  checkDelegationJobGate,
  delegation,
  link,
  markHistoricalDelegations,
  type Network,
  seed,
} from "@/test-fixtures/delegation-job";
import { historicalDelegationJob } from "@/test-fixtures/delegation-job-history";
import { checkDelegationReader } from "@/test-fixtures/delegation-job-reader";
import { delegationJobLink } from "./soko-bot-delegation-job";

vi.hoisted(() => {
  if (process.env.DATABASE_SCHEMA_PREPROD === "preprod")
    vi.stubEnv("NETWORK_PREPROD_ENABLED", "true");
});

describe.runIf(process.env.RUN_DATABASE_INTEGRATION_TESTS === "true")(
  "writing a delegation's Job link",
  () => {
    let db: Client;
    let ids: Awaited<ReturnType<typeof seed>>;
    beforeAll(async () => {
      db = new Client({ connectionString: process.env.DATABASE_URL });
      await db.connect();
    });
    afterAll(async () => {
      vi.unstubAllEnvs();
      await db?.end();
    });
    beforeEach(async () => {
      await db.query("BEGIN");
      // All share a turn. An untagged and a tagged old hire name the Job without a link.
      // On split, both physical Job tables contain its ID.
      await db.query(historicalDelegationJob.join(";"));
      ids = await seed(db);
      await markHistoricalDelegations(db, ids.turn);
      await db.query(
        `UPDATE ${delegation} SET "jobId"=$1 WHERE id IN ($2,$3)`,
        [ids.job, ids.mainnet, ids.preprod],
      );
      return async () => {
        try {
          await checkDelegationJobGate(db, ids.turn, "helper");
        } finally {
          await db.query("ROLLBACK");
        }
      };
    });
    it("preserves the historical column permission boundary", async () => {
      await checkDelegationReader(
        db,
        [{ text: `SELECT outcome FROM ${delegation} LIMIT 0`, values: [] }],
        true,
      );
    });
    function write(
      call: string,
      existing: "refuse" | "keep",
      network: Network = "mainnet",
      jobId = ids.job,
    ) {
      const statement = delegationJobLink({
        scope: createNetworkScope(network),
        turnId: ids.turn,
        toolCallId: call,
        jobId,
        existing,
      });
      return db.query(statement.text, statement.values);
    }
    async function rows(network: Network) {
      return (
        await db.query(
          `SELECT "delegationId", network, "jobId" FROM ${link(network)} WHERE "delegationId"=ANY($1::uuid[])`,
          [[ids.mainnet, ids.preprod, ids.untagged]],
        )
      ).rows;
    }
    it.each(["keep", "refuse"] as const)(
      "PostgreSQL prepares the %s insert on every enabled Network",
      async (existing) => {
        for (const network of (onSplitLayout
          ? ["mainnet", "preprod"]
          : ["mainnet"]) as Network[]) {
          const stmt = delegationJobLink({
            scope: createNetworkScope(network),
            turnId: ids.turn,
            toolCallId: "main",
            jobId: ids.job,
            existing,
          });
          await db.query(`PREPARE test_delegation_link AS ${stmt.text}`);
          await db.query("DEALLOCATE test_delegation_link");
        }
      },
    );
    it("writes exactly the selected delegation, Network and Job in one statement", async () => {
      const sent = vi.spyOn(db, "query");
      try {
        expect((await write("main", "refuse")).rowCount).toBe(1);
        expect(sent).toHaveBeenCalledTimes(1);
      } finally {
        sent.mockRestore();
      }
      expect(await rows("mainnet")).toEqual([
        { delegationId: ids.mainnet, network: "mainnet", jobId: ids.job },
      ]);
    });
    it("leaves a mismatching Job and an absent tool call alone", async () => {
      // The former writer matched the physical column before attempting a link.
      expect(
        (
          await db.query(
            `INSERT INTO ${link("mainnet")} ("delegationId", network, "jobId")
        SELECT id, 'mainnet', "jobId" FROM ${delegation} WHERE "turnId"=$1 AND "toolCallId"=$2 AND "jobId"=$3`,
            [ids.turn, "main", "different-job"],
          )
        ).rowCount,
      ).toBe(0);
      await db.query("SAVEPOINT missing_job");
      await expect(
        write("main", "refuse", "mainnet", "different-job"),
      ).rejects.toMatchObject({
        constraint: "soko_bot_delegation_job_jobId_fkey",
      });
      await db.query("ROLLBACK TO missing_job");
      expect((await write("missing", "refuse")).rowCount).toBe(0);
      expect(await rows("mainnet")).toEqual([]);
    });
    it.each([
      ["old", "soko_bot_delegation_job_delegationId_network_fkey"],
      ["pre", "soko_bot_delegation_job_delegationId_network_fkey"],
      ["main", "soko_bot_delegation_job_pkey"],
    ])(
      "aborts the transaction when %s violates its constraint",
      async (call, constraint) => {
        await db.query("SAVEPOINT before_links");
        await write("main", "refuse");
        await expect(write(call, "refuse")).rejects.toMatchObject({
          constraint,
        });
        await expect(db.query("SELECT 1")).rejects.toMatchObject({
          code: "25P02",
        });
        await db.query("ROLLBACK TO before_links");
        expect(await rows("mainnet")).toEqual([]);
      },
    );
    it("recovers both an old delegation and a delegation already linked", async () => {
      expect((await write("main", "keep")).rowCount).toBe(1);
      expect((await write("main", "keep")).rowCount).toBe(0);
      expect(await rows("mainnet")).toEqual([
        { delegationId: ids.mainnet, network: "mainnet", jobId: ids.job },
      ]);
    });
    it.runIf(onSplitLayout)(
      "writes only Preprod's copy when both Networks have the Job",
      async () => {
        expect((await write("pre", "refuse", "preprod")).rowCount).toBe(1);
        expect(await rows("preprod")).toEqual([
          { delegationId: ids.preprod, network: "preprod", jobId: ids.job },
        ]);
        expect(await rows("mainnet")).toEqual([]);
      },
    );
  },
);
