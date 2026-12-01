import { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

// Ticket 54, slice 14: the three Soko Bot schedule tables are Network tables.
// On today's layout nothing moved; on the split layout each Network holds its
// own copy, and its keys act inside that Network or into `shared`. Every row
// here is raw SQL on this test's own connection, in a transaction that rolls
// back.
const ON_POSTGRES =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const names = testSchemaNames();
const table = (schema: string, name: string) => `"${schema}"."${name}"`;
const shared = (name: string) => table(names.DATABASE_SCHEMA_SHARED, name);
const network = {
  mainnet: (name: string) => table(names.DATABASE_SCHEMA_MAINNET, name),
  preprod: (name: string) => table(names.DATABASE_SCHEMA_PREPROD, name),
};
type Network = keyof typeof network;
const NETWORKS = ["mainnet", "preprod"] as const;
const SCHEDULE_TABLES = [
  "soko_bot_schedule",
  "soko_bot_schedule_run",
  "soko_bot_schedule_run_change",
] as const;

/**
 * One bot, Workspace, Task, requester and turn used by a schedule of each
 * Network, and one Job id on both Networks that both schedules follow. The
 * hostile rows come first: Mainnet's schedule is untagged, each schedule
 * follows a Job, each has a run bound to the same turn and a run change.
 */
interface World {
  owner: string;
  jobOwner: string;
  requester: string;
  workspace: string;
  jobWorkspace: string;
  bot: string;
  task: string;
  turn: string;
  job: string;
  schedule: Record<Network, string>;
}

describe.runIf(ON_POSTGRES)("Soko Bot schedule tables", () => {
  let db: Client;

  beforeAll(async () => {
    db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
  });

  afterAll(async () => {
    await db?.end();
  });

  async function keys(schema: string) {
    const { rows } = await db.query<{ key: string }>(
      `SELECT format('%s %s -> %s', con.conrelid::regclass, con.conname, con.confrelid::regclass) AS key
       FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = $1 AND c.relname = ANY($2) AND con.contype = 'f'`,
      [schema, SCHEDULE_TABLES],
    );
    // Sorted here: the database's collation need not be C.
    return rows.map(({ key }) => key).sort();
  }

  describe.runIf(!onSplitLayout)("on today's layout", () => {
    it("keeps the three tables and the schedule's key to its Job in public, as on main", async () => {
      const { rows } = await db.query<{ schema: string; name: string }>(
        `SELECT n.nspname AS schema, c.relname AS name FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relname = ANY($1) AND c.relkind = 'r' ORDER BY 2`,
        [SCHEDULE_TABLES],
      );
      expect(rows).toEqual(
        SCHEDULE_TABLES.map((name) => ({ schema: "public", name })),
      );
      expect(await keys("public")).toContain(
        'soko_bot_schedule soko_bot_schedule_jobId_fkey -> "Job"',
      );
    });
  });

  describe.runIf(onSplitLayout)("on the split layout", () => {
    let world: World;

    async function seed(): Promise<World> {
      const ids: World = {
        owner: uuidv7(),
        jobOwner: uuidv7(),
        requester: uuidv7(),
        workspace: uuidv7(),
        jobWorkspace: uuidv7(),
        bot: uuidv7(),
        task: uuidv7(),
        turn: uuidv7(),
        job: uuidv7(),
        schedule: { mainnet: uuidv7(), preprod: uuidv7() },
      };
      await db.query(
        `INSERT INTO ${shared("user")} (id, name, email, "emailVerified", "createdAt", "updatedAt")
         VALUES ($1, 'Owner', $1 || '@example.invalid', false, now(), now()),
                ($2, 'Requester', $2 || '@example.invalid', false, now(), now()),
                ($3, 'Job owner', $3 || '@example.invalid', false, now(), now())`,
        [ids.owner, ids.requester, ids.jobOwner],
      );
      // The Jobs and the Task sit in a Workspace of their own: their keys to
      // a Workspace restrict, and row 7 deletes the schedules' Workspace.
      await db.query(
        `INSERT INTO ${shared("workspace")} (id, "updatedAt", "userId")
         VALUES ($1, now(), $3), ($2, now(), $4)`,
        [ids.workspace, ids.jobWorkspace, ids.owner, ids.jobOwner],
      );
      await db.query(
        `INSERT INTO ${shared("soko_bot")} (id, "updatedAt", "workspaceId", "userId")
         VALUES ($1, now(), $2, $3)`,
        [ids.bot, ids.workspace, ids.owner],
      );
      await db.query(
        `INSERT INTO ${shared("task")} (id, "updatedAt", name, "workspaceId")
         VALUES ($1, now(), 'Watched', $2)`,
        [ids.task, ids.jobWorkspace],
      );
      await db.query(
        `INSERT INTO ${shared("soko_bot_turn")}
           (id, "updatedAt", "sokoBotId", "workspaceId", source, "clientTurnId",
            "userMessage", "capabilityNames", "deadlineAt")
         VALUES ($1::uuid, now(), $2, $3, 'CHAT', $1::text, 'test', '{}', now())`,
        [ids.turn, ids.bot, ids.workspace],
      );
      for (const on of NETWORKS) {
        const agent = uuidv7();
        await db.query(
          `INSERT INTO ${network[on]("AgentPricing")} (id, "updatedAt", "pricingType")
           VALUES ($1, now(), 'FREE')`,
          [agent],
        );
        await db.query(
          `INSERT INTO ${network[on]("Agent")}
             (id, "updatedAt", "blockchainIdentifier", name, "lastUptimeCheck",
              "uptimeCount", "uptimeCheckCount", "pricingId", "isShown")
           VALUES ($1, now(), $1, 'Agent', now(), 1, 1, $1, true)`,
          [agent],
        );
        await db.query(
          `INSERT INTO ${network[on]("Job")}
             (id, "updatedAt", "agentId", "agentJobId", "jobType", "workspaceId")
           VALUES ($1, now(), $2, $1, 'FREE', $3)`,
          [ids.job, agent, ids.jobWorkspace],
        );
        await db.query(
          `INSERT INTO ${network[on]("soko_bot_schedule")}
             (id, "updatedAt", network, "sokoBotId", "workspaceId", "requestedByUserId",
              name, timezone, "cronExpression", prompt, "nextRunAt", "taskId", "jobId")
           VALUES ($1, now(), $2, $3, $4, $5, 'Follow-up', 'UTC', '* * * * *', 'test',
              now(), $6, $7)`,
          [
            ids.schedule[on],
            on === "mainnet" ? null : on,
            ids.bot,
            ids.workspace,
            ids.requester,
            ids.task,
            ids.job,
          ],
        );
        await db.query(
          `INSERT INTO ${network[on]("soko_bot_schedule_run")}
             (id, "updatedAt", "scheduleId", "turnId", "scheduledFor")
           VALUES ($1, now(), $2, $3, now())`,
          [uuidv7(), ids.schedule[on], ids.turn],
        );
        await db.query(
          `INSERT INTO ${network[on]("soko_bot_schedule_run_change")}
             (id, "updatedAt", "scheduleId", "originalAt")
           VALUES ($1, now(), $2, now())`,
          [uuidv7(), ids.schedule[on]],
        );
      }
      return ids;
    }

    beforeEach(async () => {
      await db.query("BEGIN");
      world = await seed();
      return async () => {
        await db.query("ROLLBACK");
      };
    });

    /** Rows of this case per table on `on`, with the columns the keys set. */
    async function rows(on: Network) {
      const schedules = await db.query<{
        requestedByUserId: string | null;
      }>(
        `SELECT "requestedByUserId" FROM ${network[on]("soko_bot_schedule")} WHERE id = $1`,
        [world.schedule[on]],
      );
      const runs = await db.query<{ turnId: string | null }>(
        `SELECT "turnId" FROM ${network[on]("soko_bot_schedule_run")} WHERE "scheduleId" = $1`,
        [world.schedule[on]],
      );
      const changes = await db.query(
        `SELECT 1 FROM ${network[on]("soko_bot_schedule_run_change")} WHERE "scheduleId" = $1`,
        [world.schedule[on]],
      );
      return {
        schedules: schedules.rows,
        runs: runs.rows,
        changes: changes.rowCount,
      };
    }

    const kept = (world: World) => ({
      schedules: [{ requestedByUserId: world.requester }],
      runs: [{ turnId: world.turn }],
      changes: 1,
    });
    const gone = { schedules: [], runs: [], changes: 0 };

    it("row 3: places the three tables and the enum in each Network, none in shared, every key validated", async () => {
      const { rows: placed } = await db.query<{ object: string }>(
        `SELECT n.nspname || '.' || c.relname AS object FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relname = ANY($1) AND c.relkind = 'r'
         UNION ALL
         SELECT n.nspname || '.' || t.typname FROM pg_type t
         JOIN pg_namespace n ON n.oid = t.typnamespace
         WHERE t.typname = 'SokoBotScheduleRunStatus'`,
        [SCHEDULE_TABLES],
      );
      expect(placed.map(({ object }) => object).sort()).toEqual(
        [names.DATABASE_SCHEMA_MAINNET, names.DATABASE_SCHEMA_PREPROD].flatMap(
          (schema) =>
            [
              "SokoBotScheduleRunStatus",
              "soko_bot_schedule",
              "soko_bot_schedule_run",
              "soko_bot_schedule_run_change",
            ].map((name) => `${schema}.${name}`),
        ),
      );
      for (const on of NETWORKS) {
        const schema =
          on === "mainnet"
            ? names.DATABASE_SCHEMA_MAINNET
            : names.DATABASE_SCHEMA_PREPROD;
        const own = (name: string) => `${schema}.${name}`;
        const sharedName = (name: string) =>
          `${names.DATABASE_SCHEMA_SHARED}.${name}`;
        expect(await keys(schema)).toEqual(
          [
            `${own("soko_bot_schedule")} soko_bot_schedule_jobId_fkey -> ${own('"Job"')}`,
            `${own("soko_bot_schedule")} soko_bot_schedule_requestedByUserId_fkey -> ${sharedName('"user"')}`,
            `${own("soko_bot_schedule")} soko_bot_schedule_sokoBotId_fkey -> ${sharedName("soko_bot")}`,
            `${own("soko_bot_schedule")} soko_bot_schedule_taskId_fkey -> ${sharedName("task")}`,
            `${own("soko_bot_schedule")} soko_bot_schedule_workspaceId_fkey -> ${sharedName("workspace")}`,
            `${own("soko_bot_schedule_run")} soko_bot_schedule_run_scheduleId_fkey -> ${own("soko_bot_schedule")}`,
            `${own("soko_bot_schedule_run")} soko_bot_schedule_run_turnId_fkey -> ${sharedName("soko_bot_turn")}`,
            `${own("soko_bot_schedule_run_change")} soko_bot_schedule_run_change_scheduleId_fkey -> ${own("soko_bot_schedule")}`,
          ].sort(),
        );
      }
      const { rows: unvalidated } = await db.query(
        `SELECT con.conname FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid
         WHERE c.relname = ANY($1) AND NOT con.convalidated`,
        [SCHEDULE_TABLES],
      );
      expect(unvalidated).toEqual([]);
    });

    it("row 4: a Mainnet Job's deletion deletes Mainnet's schedule, run and run change, and leaves Preprod's with the same Job id", async () => {
      await db.query(`DELETE FROM ${network.mainnet("Job")} WHERE id = $1`, [
        world.job,
      ]);
      expect(await rows("mainnet")).toEqual(gone);
      expect(await rows("preprod")).toEqual(kept(world));
    });

    it("row 5: a Preprod Job's deletion deletes Preprod's schedule, run and run change, and leaves Mainnet's", async () => {
      await db.query(`DELETE FROM ${network.preprod("Job")} WHERE id = $1`, [
        world.job,
      ]);
      expect(await rows("preprod")).toEqual(gone);
      expect(await rows("mainnet")).toEqual(kept(world));
    });

    it("row 6: refuses a schedule whose Job is missing in its own Network, by that table's key", async () => {
      await db.query(`DELETE FROM ${network.preprod("Job")} WHERE id = $1`, [
        world.job,
      ]);
      const error = await db
        .query(
          `INSERT INTO ${network.preprod("soko_bot_schedule")}
             (id, "updatedAt", network, "sokoBotId", "workspaceId", name, timezone,
              "cronExpression", prompt, "nextRunAt", "jobId")
           VALUES ($1, now(), 'preprod', $2, $3, 'Follow-up', 'UTC', '* * * * *', 'test',
              now(), $4)`,
          [uuidv7(), world.bot, world.workspace, world.job],
        )
        .then(
          () => undefined,
          (caught: { code?: string; schema?: string; constraint?: string }) =>
            caught,
        );
      expect(error).toMatchObject({
        code: "23503",
        schema: names.DATABASE_SCHEMA_PREPROD,
        constraint: "soko_bot_schedule_jobId_fkey",
      });
    });

    it.each([
      ["bot", "soko_bot", (world: World) => world.bot],
      ["Workspace", "workspace", (world: World) => world.workspace],
      ["Task", "task", (world: World) => world.task],
    ] as const)(
      "row 7: a %s's deletion cascades into both Networks' tables",
      async (_, parent, id) => {
        await db.query(`DELETE FROM ${shared(parent)} WHERE id = $1`, [
          id(world),
        ]);
        expect(await rows("mainnet")).toEqual(gone);
        expect(await rows("preprod")).toEqual(gone);
      },
    );

    it("row 8: a requester's or a run's turn's deletion sets the column NULL in both Networks", async () => {
      await db.query(`DELETE FROM ${shared("user")} WHERE id = $1`, [
        world.requester,
      ]);
      await db.query(`DELETE FROM ${shared("soko_bot_turn")} WHERE id = $1`, [
        world.turn,
      ]);
      for (const on of NETWORKS) {
        expect(await rows(on)).toEqual({
          schedules: [{ requestedByUserId: null }],
          runs: [{ turnId: null }],
          changes: 1,
        });
      }
    });

    it("row 9: emptying Preprod with TRUNCATE ... RESTRICT takes its schedules, keeps Mainnet's, and locks nothing outside Preprod above ACCESS SHARE", async () => {
      const { rows: preprodTables } = await db.query<{ name: string }>(
        `SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables
         WHERE schemaname = $1 ORDER BY 1`,
        [names.DATABASE_SCHEMA_PREPROD],
      );
      expect(preprodTables.map(({ name }) => name)).toEqual(
        expect.arrayContaining(
          SCHEDULE_TABLES.map(
            (name) => `${names.DATABASE_SCHEMA_PREPROD}.${name}`,
          ),
        ),
      );
      // The seed holds locks on shared and Mainnet tables in this transaction
      // too: compare what the TRUNCATE adds.
      const heldOutsidePreprod = async () =>
        (
          await db.query<{ lock: string }>(
            `SELECT c.oid::regclass::text || ' ' || l.mode AS lock
             FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
             JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE l.pid = pg_backend_pid() AND l.locktype = 'relation' AND l.granted
               AND n.nspname NOT IN ($1, 'pg_catalog', 'pg_toast')
               AND l.mode <> 'AccessShareLock'
             ORDER BY 1`,
            [names.DATABASE_SCHEMA_PREPROD],
          )
        ).rows.map(({ lock }) => lock);
      const before = await heldOutsidePreprod();
      await db.query(
        `TRUNCATE ${preprodTables.map(({ name }) => name).join(", ")} RESTRICT`,
      );
      expect(before).not.toEqual([]);
      expect(await heldOutsidePreprod()).toEqual(before);
      expect(await rows("preprod")).toEqual(gone);
      expect(await rows("mainnet")).toEqual(kept(world));
    });
  });
});
