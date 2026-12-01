import "@hono/zod-openapi";
import type { Client, Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  backfillDatabase,
  chargeLinkGateSql,
  readChargeBackfill,
  seedBackfillEvents,
  seedBackfillTask,
} from "@/test/charge-link";
import { onSplitLayout } from "@/test/split-layout";

const { pools } = vi.hoisted(() => ({ pools: [] as Pool[] }));
vi.mock("@vercel/functions", async (load) => ({
  ...(await load<typeof import("@vercel/functions")>()),
  waitUntil: vi.fn(),
  attachDatabasePool(pool: Pool) {
    pools.push(pool);
  },
}));
vi.mock("@/lib/ably/client", async () =>
  (await import("@/test/ably-client")).fakeAblyClientModule(),
);

async function pid(db: Client): Promise<number> {
  return (await db.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
}

/** Signal only when PostgreSQL identifies this precise pair of backends. */
async function blocked(
  db: Client,
  holder: number,
  waiting?: number,
): Promise<number> {
  return vi.waitFor(
    async () => {
      const { rows } = await db.query(
        "SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid)) AND ($2::int IS NULL OR pid=$2)",
        [holder, waiting],
      );
      expect(rows).toHaveLength(1);
      return rows[0].pid as number;
    },
    { interval: 10, timeout: 10000 },
  );
}

describe.runIf(
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" && !onSplitLayout,
)("charge backfill under concurrent writes", () => {
  let copy: Awaited<ReturnType<typeof backfillDatabase>>;
  let runner: Client,
    holder: Client,
    watch: Client,
    sql: string,
    runnerPid: number;
  beforeEach(async () => {
    copy = await backfillDatabase();
    [runner, holder, watch] = await Promise.all([
      copy.connect(),
      copy.connect(),
      copy.connect(),
    ]);
    runnerPid = await pid(runner);
    await runner.query("SET application_name = 'backfill-test'");
    await runner.query("SET statement_timeout = '45s'");
    sql = await readChargeBackfill();
  }, 60000);
  afterEach(async () => {
    await holder?.end();
    await Promise.all([
      runner?.end(),
      watch?.end(),
      ...pools.splice(0).map((pool) => pool.end()),
    ]);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await copy?.drop();
  }, 60000);

  async function counts() {
    return (
      await watch.query(
        `SELECT (SELECT count(*)::int FROM "taskEvent" WHERE network='mainnet') tags, (SELECT count(*)::int FROM task_event_charge) links`,
      )
    ).rows[0];
  }

  it.each([false, true])(
    "keeps earlier commits when a History row is held (exhaust retries = %s)",
    async (exhaust) => {
      await seedBackfillEvents(watch, await seedBackfillTask(watch), 50);
      const task = await seedBackfillTask(watch);
      await seedBackfillEvents(watch, task, 1);
      await holder.query("BEGIN");
      await holder.query(
        'SELECT 1 FROM history WHERE "entityId"=$1 FOR NO KEY UPDATE',
        [task],
      );
      const running = runner.query(sql).then(
        () => null,
        (e: { code: string }) => e.code,
      );
      await blocked(watch, await pid(holder), runnerPid);
      expect(await counts()).toEqual({ tags: 50, links: 0 });
      if (exhaust) {
        expect(await running).toBe("55P03");
        expect(await counts()).toEqual({ tags: 50, links: 0 });
      }
      await holder.query("COMMIT");
      if (exhaust) await runner.query(sql);
      else expect(await running).toBeNull();
      expect(await counts()).toEqual({ tags: 51, links: 51 });
    },
    60000,
  );

  it.each([39, 40])(
    "allows 39 consecutive link refusals and stops on the 40th (%i)",
    async (limit) => {
      await seedBackfillEvents(watch, await seedBackfillTask(watch), 2);
      // The second row fails. The sequence survives rollback, unlike both inserts.
      await watch.query(`CREATE SEQUENCE attempts;
      CREATE FUNCTION refuse_link() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF nextval('attempts') <= ${2 * limit} AND currval('attempts') % 2 = 0 THEN
        RAISE foreign_key_violation USING CONSTRAINT='task_event_charge_transactionId_fkey';
      END IF; RETURN NEW; END $$;
      CREATE TRIGGER refuse BEFORE INSERT ON task_event_charge FOR EACH ROW EXECUTE FUNCTION refuse_link()`);
      if (limit === 40) {
        await expect(runner.query(sql)).rejects.toMatchObject({
          code: "23503",
        });
        expect(await counts()).toEqual({ tags: 2, links: 0 });
        expect(
          (await watch.query("SELECT last_value FROM attempts")).rows[0]
            .last_value,
        ).toBe("80");
        await runner.query(sql);
      } else await runner.query(sql);
      expect(await counts()).toEqual({ tags: 2, links: 2 });
    },
    60000,
  );

  it("propagates an unrelated key refusal on the first attempt", async () => {
    await seedBackfillEvents(watch, await seedBackfillTask(watch), 1);
    await watch.query(`CREATE SEQUENCE attempts;
      CREATE FUNCTION refuse_link() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF nextval('attempts')=1 THEN RAISE foreign_key_violation USING CONSTRAINT='another_key'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER refuse BEFORE INSERT ON task_event_charge FOR EACH ROW EXECUTE FUNCTION refuse_link()`);
    await expect(runner.query(sql)).rejects.toMatchObject({
      constraint: "another_key",
    });
    expect(await counts()).toEqual({ tags: 1, links: 0 });
  });

  async function pauseInsert(condition: string, task?: string) {
    await watch.query(`CREATE FUNCTION hold_link() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_NARGS=0 OR EXISTS (SELECT FROM "taskEvent" WHERE id=NEW."taskEventId" AND "taskId"=TG_ARGV[0]) THEN
          PERFORM pg_advisory_xact_lock(54,3);
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER hold_link BEFORE INSERT ON task_event_charge FOR EACH ROW WHEN (${condition}) EXECUTE FUNCTION hold_link(${task ? "'" + task + "'" : ""})`);
    await holder.query("BEGIN");
    await holder.query("SELECT pg_advisory_xact_lock(54,3)");
  }

  it.each(["deletion", "competing link"])(
    "rechecks a picked debit after %s",
    async (change) => {
      const { ids, debits } = await seedBackfillEvents(
        watch,
        await seedBackfillTask(watch),
        1,
        "mainnet",
      );
      await pauseInsert(
        "current_setting('application_name') = 'backfill-test'",
      );
      const running = runner.query(sql);
      await blocked(watch, await pid(holder), runnerPid);
      if (change === "deletion")
        await holder.query('DELETE FROM "Transaction" WHERE id=$1', [
          debits[0],
        ]);
      else
        await holder.query(
          "INSERT INTO task_event_charge VALUES ($1,'mainnet',$2)",
          [ids[0], debits[0]],
        );
      const version = (
        await holder.query("SELECT xmin::text FROM task_event_charge")
      ).rows;
      await holder.query("COMMIT");
      await running;
      expect(
        (await watch.query("SELECT xmin::text FROM task_event_charge")).rows,
      ).toEqual(version);
      expect(await counts()).toEqual({
        tags: 1,
        links: change === "deletion" ? 0 : 1,
      });
    },
  );

  it("lets a real charge commit while backfilling its Task and takes History before the old event", async () => {
    vi.stubEnv("DATABASE_URL", copy.url);
    vi.stubEnv("DATABASE_URL_UNPOOLED", copy.url);
    const pay = await import("@/test-fixtures/preprod-task-payment");
    const { createCoreApp } = await import("@/test-fixtures/core-session");
    const { drainWaitUntil } = await import("@/test/wait-until");
    // This migration ran with column-based History and a dual-writing Core.
    // Recreate that release's column on the same connection before linking.
    const chargeHelper = await import("@/helpers/task-event-charge");
    const link = chargeHelper.linkTaskEventCharge;
    vi.spyOn(chargeHelper, "linkTaskEventCharge").mockImplementation(
      async (params) => {
        await params.tx
          .$executeRaw`UPDATE "taskEvent" SET "transactionId" = ${params.transactionId} WHERE id = ${params.taskEventId}`;
        await link(params);
      },
    );
    const record = pay.made();
    const coworker = await pay.coworkerOf(record);
    const payer = await pay.owner(record);
    const task = await pay.task(record, payer, coworker.id);
    const anotherTask = await pay.task(
      record,
      await pay.owner(record),
      coworker.id,
    );
    const early = await seedBackfillTask(watch);
    await seedBackfillEvents(watch, early, 50);
    const old = await seedBackfillEvents(watch, task, 1);
    const app = createCoreApp();
    await pauseInsert(
      "current_setting('application_name') <> 'backfill-test'",
      task,
    );
    const charge = pay.send(app, coworker.token, task, { credits: 1 });
    const writer = await blocked(watch, await pid(holder));
    const running = runner.query(sql);
    try {
      await blocked(watch, writer, runnerPid);
      expect(await counts()).toEqual({ tags: 50, links: 0 });
      // With the pre-lock removed the UPDATE owns this event when its trigger waits on History.
      await watch.query(
        'SELECT 1 FROM "taskEvent" WHERE id=$1 FOR NO KEY UPDATE NOWAIT',
        [old.ids[0]],
      );
      expect(
        (await pay.send(app, coworker.token, anotherTask, { credits: 1 }))
          .status,
      ).toBe(201);
    } finally {
      await holder.query("COMMIT");
      const [answer] = await Promise.all([charge, running]);
      await drainWaitUntil();
      expect(answer.status).toBe(201);
    }
    const row = (
      await watch.query(
        `SELECT amount::text, history_task_amount($1)::text AS actual,
      (SELECT count(*)::int FROM "taskEvent" WHERE "taskId"=$1 AND "transactionId" IS NOT NULL) AS charges
      FROM history WHERE "entityId"=$1`,
        [task],
      )
    ).rows[0];
    const expected = (1n + pay.credits(1)).toString();
    expect(row).toEqual({ amount: expected, actual: expected, charges: 2 });
    expect(
      (await watch.query(chargeLinkGateSql("mainnet"), ["-infinity"])).rows[0],
    ).toEqual({
      charged_without_link: 0,
      link_differs_from_tag: 0,
      link_differs_from_column: 0,
      column_names_missing_debit: 0,
    });
  }, 60000);
});
