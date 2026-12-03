import { readdir, readFile } from "node:fs/promises";
import { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  delegationJobLink,
  lockDelegationJob,
} from "@/helpers/soko-bot-delegation-job";
import { createNetworkScope } from "@/lib/db/network-scope";
import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";
import { onSplitLayout } from "@/test/split-layout";
import { delegationJobGateSql, seed } from "@/test-fixtures/delegation-job";
import { historicalDelegationJob } from "@/test-fixtures/delegation-job-history";

const fixture = new URL(
  "../../test-fixtures/delegation-job-backfill/",
  import.meta.url,
);
const migration = new URL(
  "../../../../../packages/database/prisma/migrations/20261201102447_soko_bot_delegation_job_backfill/migration.sql",
  import.meta.url,
);
const cutoff = "2001-01-01";
const states = [
  "eligible",
  "linked",
  "no_job",
  "missing_job",
  "untagged_job",
  "preprod_job",
  "link_differs_or_orphan",
  "unclassified",
];

function expectedState(
  tag: string | null,
  job: string | null,
  linkTag: string | null,
  linkedJob: string | null,
  missing: string,
) {
  if (linkTag !== null)
    return linkedJob === job && linkTag === tag && job !== missing
      ? "linked"
      : "link_differs_or_orphan";
  if (job === null) return "no_job";
  if (job === missing) return "missing_job";
  if (tag === null) return "untagged_job";
  return tag === "mainnet" ? "eligible" : "preprod_job";
}

describe.runIf(
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" && !onSplitLayout,
)("Mainnet delegation Job backfill", () => {
  let copy: Awaited<ReturnType<typeof copyPostgresTestDatabase>>;
  let db: Client, holder: Client, copier: Client;
  let ids: Awaited<ReturnType<typeof seed>>;
  let sql: string;
  beforeEach(async () => {
    const source =
      process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
    if (!source) throw new Error("Missing test database");
    copy = await copyPostgresTestDatabase(source, "delegation_job_test");
    [db, holder, copier] = await Promise.all(
      Array.from({ length: 3 }, async () => {
        const session = new Client({ connectionString: copy.url });
        await session.connect();
        return session;
      }),
    );
    sql = await readFile(migration, "utf8");
    await db.query(historicalDelegationJob.join(";"));
    ids = await seed(db);
    await db.query('DELETE FROM public.soko_bot_delegation WHERE "turnId"=$1', [
      ids.turn,
    ]);
    await db.query(await readFile(new URL("classifier.sql", fixture), "utf8"));
  }, 60000);
  afterEach(async () => {
    await Promise.all([holder?.end(), copier?.end(), db?.end()]);
    await copy?.drop();
  }, 60000);

  async function add(
    tag: string | null,
    job: string | null,
    time = "2000-01-01",
  ) {
    const id = uuidv7();
    await db.query(
      `INSERT INTO public.soko_bot_delegation
      (id,"turnId","toolCallId",kind,action,network,"jobId","createdAt","updatedAt")
      VALUES ($1::uuid,$2,$1::uuid::text,'JOB','hire',$3,$4,$5,now())`,
      [id, ids.turn, tag, job, time],
    );
    return id;
  }
  async function addJob() {
    const job = uuidv7();
    await db.query(
      `INSERT INTO public."Job"(id,"updatedAt","agentId","agentJobId","jobType","workspaceId")
      VALUES ($1,now(),$2,$1,'FREE',$3)`,
      [job, ids.agent, ids.workspace],
    );
    return job;
  }
  async function gate(id: string, since: string) {
    return (await db.query(delegationJobGateSql("mainnet", "id"), [since, id]))
      .rows[0];
  }
  async function links() {
    return (
      await db.query(
        'SELECT * FROM public.soko_bot_delegation_job ORDER BY "delegationId", network',
      )
    ).rows;
  }
  it("retires the physical value only after every historical Job has its matching link", async () => {
    const migrations = new URL("../", migration);
    const names = (await readdir(migrations)).filter((name) =>
      name.endsWith("_drop_soko_bot_delegation_job_id"),
    );
    expect(names).toHaveLength(1);
    const drop = await readFile(
      new URL(`${names[0]}/migration.sql`, migrations),
      "utf8",
    );
    const old = await add("mainnet", ids.job);
    const recent = await add("mainnet", null);
    await add(null, null);
    await db.query(
      "INSERT INTO public.soko_bot_delegation_job VALUES ($1,'mainnet',$2)",
      [recent, ids.job],
    );
    // The historical classifier is itself a column dependency.
    await expect(db.query(drop)).rejects.toMatchObject({ code: "55000" });
    await db.query("DROP VIEW pg_temp.delegation_job_states");
    await expect(db.query(drop)).rejects.toMatchObject({ code: "55000" });
    expect(
      (
        await db.query(
          'SELECT "jobId" FROM public.soko_bot_delegation WHERE id=$1',
          [old],
        )
      ).rows,
    ).toEqual([{ jobId: ids.job }]);
    await db.query(
      "INSERT INTO public.soko_bot_delegation_job VALUES ($1,'mainnet',$2)",
      [old, ids.job],
    );
    const before = await links();
    await db.query(drop);
    await db.query(drop);
    expect(await links()).toEqual(before);
    expect(
      (
        await db.query("SELECT * FROM public.soko_bot_delegation WHERE id=$1", [
          old,
        ])
      ).rows[0],
    ).not.toHaveProperty("jobId");
  });
  async function contentsExceptLinks() {
    const { rows } = await db.query<{
      name: string;
    }>(`SELECT format('%I.%I','public',relname) AS name
      FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p')
      AND relname <> 'soko_bot_delegation_job' ORDER BY relname`);
    const contents: string[] = [];
    for (const { name } of rows) {
      const result = await db.query<{ contents: string }>(
        `SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)), '[]')::text AS contents FROM ${name} t`,
      );
      contents.push(result.rows[0].contents);
    }
    return contents;
  }
  it.each([false, true])(
    "copies exactly the eligible triples on the matrix (diagnostic rows %s)",
    async (diagnostic) => {
      if (diagnostic)
        await db.query(`ALTER TABLE public.soko_bot_delegation DROP CONSTRAINT "soko_bot_delegation_jobId_fkey";
      ALTER TABLE public.soko_bot_delegation_job DROP CONSTRAINT "soko_bot_delegation_job_delegationId_network_fkey",
      DROP CONSTRAINT "soko_bot_delegation_job_jobId_fkey", DROP CONSTRAINT soko_bot_delegation_job_network_check`);
      const other = await addJob(),
        missing = uuidv7(),
        task = uuidv7();
      await db.query(
        'INSERT INTO public.task (id,"workspaceId",name,"updatedAt") VALUES ($1,$2,$1,now())',
        [task, ids.workspace],
      );
      await db.query(
        'INSERT INTO public."Transaction" (id,amount,"updatedAt") VALUES ($1,-1,now())',
        [uuidv7()],
      );
      const expected = new Map<string, string>();
      const additions: {
        delegationId: string;
        network: string;
        jobId: string;
      }[] = [];
      await db.query("BEGIN");
      for (const tag of [null, "mainnet", "preprod"]) {
        for (const job of [null, ids.job, missing]) {
          for (const linkTag of [null, "mainnet", "preprod"]) {
            for (const target of linkTag ? [job ?? ids.job, other] : [null]) {
              await db.query("SAVEPOINT candidate");
              const accepted =
                diagnostic ||
                (job !== missing &&
                  (!linkTag || (linkTag === "mainnet" && linkTag === tag)));
              let id: string;
              try {
                id = await add(tag, job);
                if (linkTag)
                  await db.query(
                    "INSERT INTO public.soko_bot_delegation_job VALUES ($1,$2,$3)",
                    [id, linkTag, target],
                  );
              } catch (error) {
                await db.query("ROLLBACK TO candidate");
                expect(accepted).toBe(false);
                expect((error as { code: string }).code.startsWith("23")).toBe(
                  true,
                );
                continue;
              }
              expect(accepted).toBe(true);
              const state = expectedState(tag, job, linkTag, target, missing);
              expected.set(id, state);
              if (state === "eligible")
                additions.push({
                  delegationId: id,
                  network: "mainnet",
                  jobId: ids.job,
                });
              const counts = await gate(id, cutoff);
              expect(counts).toEqual({
                job_without_link: 0,
                link_differs_from_column: Number(!!linkTag && target !== job),
                link_differs_from_tag: Number(!!linkTag && tag !== linkTag),
                column_names_missing_job: Number(job === missing),
              });
            }
          }
        }
      }
      if (diagnostic) {
        const orphan = uuidv7();
        await db.query(
          "INSERT INTO public.soko_bot_delegation_job VALUES ($1,'mainnet',$2)",
          [orphan, ids.job],
        );
        expected.set(orphan, "link_differs_or_orphan");
      }
      for (const time of [
        "1999-01-01",
        "1999-01-02",
        "1999-01-03",
        "2000-12-31",
        cutoff,
        "2001-01-02",
        "2001-01-03",
      ]) {
        const id = await add("mainnet", ids.job, time);
        expected.set(id, "eligible");
        additions.push({
          delegationId: id,
          network: "mainnet",
          jobId: ids.job,
        });
        expect((await gate(id, cutoff)).job_without_link).toBe(
          Number(time >= cutoff),
        );
        expect((await gate(id, "-infinity")).job_without_link).toBe(1);
      }
      expect(expected.size).toBe(diagnostic ? 53 : 17);
      const taskOnly = [...expected].find(([, state]) => state === "no_job");
      await db.query(
        'UPDATE public.soko_bot_delegation SET "taskId"=$1 WHERE id=$2',
        [task, taskOnly?.[0]],
      );
      expect(additions).toHaveLength(8);
      await db.query(
        "UPDATE public.soko_bot_delegation SET \"taskId\"=$1, kind='TASK', outcome='failed' WHERE id=$2",
        [task, additions[0].delegationId],
      );
      await db.query("COMMIT");
      const countsSql = await readFile(new URL("counts.sql", fixture), "utf8");
      async function checkStates() {
        const { rows } = await db.query(
          "SELECT id,state FROM pg_temp.delegation_job_states",
        );
        expect(new Map(rows.map((r) => [r.id, r.state]))).toEqual(expected);
        const totals = Object.fromEntries(
          states.map((s) => [
            s,
            String([...expected.values()].filter((v) => v === s).length),
          ]),
        );
        expect((await db.query(countsSql)).rows[0]).toEqual({
          ...totals,
          total: String(expected.size),
        });
        expect(totals.unclassified).toBe("0");
      }
      await checkStates();
      const before = await contentsExceptLinks();
      const after = [...(await links()), ...additions].sort((a, b) =>
        a.delegationId.localeCompare(b.delegationId),
      );
      for (const inserted of [8, 0]) {
        const results = await db.query(sql);
        if (!Array.isArray(results))
          throw new Error("Expected the migration statement results");
        expect(results.find((r) => r.command === "INSERT")?.rowCount).toBe(
          inserted,
        );
        expect(await links()).toEqual(after);
        expect(await contentsExceptLinks()).toEqual(before);
        for (const { delegationId } of additions)
          expected.set(delegationId, "linked");
        await checkStates();
        expect((await db.query("SHOW lock_timeout")).rows[0].lock_timeout).toBe(
          "0",
        );
      }
    },
    60000,
  );

  it("allows a separate hire to commit while the copy holds its links", async () => {
    const historical = await add("mainnet", ids.job);
    await copier.query("BEGIN");
    await copier.query(sql);
    await db.query("BEGIN");
    await db.query("SET LOCAL lock_timeout='900ms'");
    const job = await addJob();
    const id = await add("mainnet", job);
    const insert = delegationJobLink({
      scope: createNetworkScope("mainnet"),
      turnId: ids.turn,
      toolCallId: id,
      jobId: job,
      existing: "refuse",
    });
    await db.query(insert.text, insert.values);
    await db.query("COMMIT");
    expect(await links()).toEqual([
      { delegationId: id, network: "mainnet", jobId: job },
    ]);
    await copier.query("COMMIT");
    expect(await links()).toEqual(
      expect.arrayContaining([
        { delegationId: historical, network: "mainnet", jobId: ids.job },
        { delegationId: id, network: "mainnet", jobId: job },
      ]),
    );
    expect(await links()).toHaveLength(2);
  }, 60000);

  async function waitForLock(blockerPid: number, waitingPid: number) {
    await vi.waitFor(
      async () =>
        expect(
          (
            await db.query("SELECT $2=ANY(pg_blocking_pids($1)) AS waiting", [
              waitingPid,
              blockerPid,
            ])
          ).rows[0].waiting,
        ).toBe(true),
      { interval: 5, timeout: 850 },
    );
  }
  it.each(["held Job", "recovery", "delete first", "copy first"])(
    "preserves committed links with %s",
    async (order) => {
      await add("mainnet", await addJob());
      const id = await add("mainnet", ids.job);
      const getPid = async (client: Client) =>
        (await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid"))
          .rows[0].pid;
      const [holderPid, copierPid] = await Promise.all([
        getPid(holder),
        getPid(copier),
      ]);
      await copier.query("SET statement_timeout='900ms'");
      await holder.query("BEGIN");
      const deletion = 'DELETE FROM public."Job" WHERE id=$1';
      if (order === "copy first") {
        await holder.query(sql);
        const deleting = copier.query(deletion, [ids.job]);
        await waitForLock(holderPid, copierPid);
        await holder.query("COMMIT");
        await deleting;
      } else {
        if (order === "held Job")
          await holder.query(
            'SELECT id FROM public."Job" WHERE id=$1 FOR UPDATE',
            [ids.job],
          );
        if (order === "delete first") await holder.query(deletion, [ids.job]);
        if (order === "recovery") {
          const scope = createNetworkScope("mainnet");
          const lock = lockDelegationJob(scope, ids.job);
          await holder.query(lock.text, lock.values);
          await holder.query(
            "UPDATE public.soko_bot_delegation SET outcome='accepted' WHERE id=$1",
            [id],
          );
          const insert = delegationJobLink({
            scope,
            turnId: ids.turn,
            toolCallId: id,
            jobId: ids.job,
            existing: "keep",
          });
          expect(
            (await holder.query(insert.text, insert.values)).rowCount,
          ).toBe(1);
        }
        const running = copier.query(sql).then(
          () => null,
          (error: { code: string }) => error.code,
        );
        await waitForLock(holderPid, copierPid);
        if (order === "held Job") {
          expect(await running).toBe("55P03");
          expect(await links()).toEqual([]);
        }
        await holder.query("COMMIT");
        const result = await running;
        if (order === "recovery") expect(result).toBeNull();
        if (order === "delete first") {
          expect(["23503", null]).toContain(result);
          if (result) expect(await links()).toEqual([]);
        }
        await copier.query(sql);
      }
      const rows = await links();
      const deleted = order.includes("first");
      expect(rows).toHaveLength(deleted ? 1 : 2);
      expect(rows.filter((l) => l.delegationId === id)).toEqual(
        deleted
          ? []
          : [{ delegationId: id, network: "mainnet", jobId: ids.job }],
      );
      expect(
        (
          await db.query(
            'SELECT "jobId" FROM public.soko_bot_delegation WHERE id=$1',
            [id],
          )
        ).rows[0].jobId,
      ).toBe(deleted ? null : ids.job);
    },
    60000,
  );
});
