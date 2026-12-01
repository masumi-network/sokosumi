import { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";
import {
  delegation,
  link,
  type Network,
  net,
  networks,
  seed,
  shared,
} from "../../../fixtures/delegation-job";

const parentKey = "soko_bot_delegation_job_delegationId_network_fkey";
const check = "soko_bot_delegation_job_network_check";
const names = testSchemaNames();

describe.runIf(
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
    Boolean(process.env.DATABASE_URL?.startsWith("postgres")),
)("delegation Job links", () => {
  let db: Client;
  let ids: Awaited<ReturnType<typeof seed>>;
  beforeAll(async () => {
    db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
  });
  afterAll(() => db?.end());
  beforeEach(async () => {
    await db.query("BEGIN");
    ids = await seed(db);
    return async () => {
      await db.query("ROLLBACK");
    };
  });
  function insert(on: Network, id = ids[on], tag: Network = on, job = ids.job) {
    return db.query(
      `INSERT INTO ${link(on)} ("delegationId", network, "jobId") VALUES ($1, $2, $3)`,
      [id, tag, job],
    );
  }
  async function refused(
    write: () => Promise<unknown>,
    reason: Record<string, string>,
  ) {
    await db.query("SAVEPOINT refused");
    try {
      await expect(write()).rejects.toMatchObject(reason);
    } finally {
      await db.query("ROLLBACK TO SAVEPOINT refused");
    }
  }
  async function jobs(on: Network, id = ids[on]) {
    return (
      await db.query(
        `SELECT "jobId" FROM ${link(on)} WHERE "delegationId" = $1`,
        [id],
      )
    ).rows.map((row) => row.jobId);
  }
  it("1. links a Mainnet delegation to its Job", async () => {
    await insert("mainnet");
    expect(await jobs("mainnet")).toEqual([ids.job]);
  });
  it("2. refuses an untagged delegation with a legacy Job", async () => {
    for (const on of networks)
      await refused(() => insert(on, ids.untagged), {
        constraint: parentKey,
      });
  });
  it("3. refuses a Preprod delegation in Mainnet", async () => {
    await refused(() => insert("mainnet", ids.preprod), {
      constraint: parentKey,
    });
  });
  it("4. refuses the other Network's tag in each table", async () => {
    for (const on of networks) {
      const other = on === "mainnet" ? "preprod" : "mainnet";
      await refused(() => insert(on, ids[other], other), {
        constraint: check,
      });
    }
  });
  it("5. refuses a second link in the same Network", async () => {
    await insert("mainnet");
    await refused(() => insert("mainnet"), {
      constraint: "soko_bot_delegation_job_pkey",
    });
  });
  it.runIf(onSplitLayout)(
    "6. refuses a second link for the same delegation across Networks",
    async () => {
      await insert("mainnet");
      await refused(() => insert("preprod", ids.mainnet), {
        constraint: parentKey,
      });
    },
  );
  it("7. requires both parents and an explicit Network", async () => {
    await refused(() => insert("mainnet", ids.mainnet, "mainnet", uuidv7()), {
      constraint: "soko_bot_delegation_job_jobId_fkey",
    });
    await refused(() => insert("mainnet", uuidv7()), {
      constraint: parentKey,
    });
    await refused(
      () =>
        db.query(
          `INSERT INTO ${link("mainnet")} ("delegationId","jobId") VALUES ($1,$2)`,
          [ids.mainnet, ids.job],
        ),
      { column: "network", code: "23502" },
    );
  });
  it("8. preserves a linked delegation's id and tag", async () => {
    await insert("mainnet");
    for (const tag of ["preprod", null]) {
      await refused(
        () =>
          db.query(`UPDATE ${delegation} SET network=$2 WHERE id=$1`, [
            ids.mainnet,
            tag,
          ]),
        { constraint: parentKey },
      );
    }
    await refused(
      () =>
        db.query(`UPDATE ${delegation} SET id=$2 WHERE id=$1`, [
          ids.mainnet,
          uuidv7(),
        ]),
      { constraint: parentKey },
    );
  });
  it("9. permits the hire and recovery writers to retain the current tag", async () => {
    await insert("mainnet");
    expect(
      (
        await db.query(
          `UPDATE ${delegation} SET network=COALESCE(network,$2), "jobId"=$3 WHERE id=$1 RETURNING network`,
          [ids.mainnet, "mainnet", ids.job],
        )
      ).rows,
    ).toEqual([{ network: "mainnet" }]);
    expect(await jobs("mainnet")).toEqual([ids.job]);
  });
  it("10. deleting a Job clears its old column and link and keeps the last observation", async () => {
    for (const on of networks) await insert(on);
    await db.query(`UPDATE ${delegation} SET "jobId"=$2 WHERE id=$1`, [
      ids.mainnet,
      ids.job,
    ]);
    await db.query(`DELETE FROM ${net("mainnet", "Job")} WHERE id=$1`, [
      ids.job,
    ]);
    expect(await jobs("mainnet")).toEqual([]);
    expect(
      (
        await db.query(
          `SELECT network,"jobId","lastSeenStatus" FROM ${delegation} WHERE id=$1`,
          [ids.mainnet],
        )
      ).rows,
    ).toEqual([
      { network: "mainnet", jobId: null, lastSeenStatus: "observed" },
    ]);
    if (onSplitLayout) expect(await jobs("preprod")).toEqual([ids.job]);
  });
  it("11. follows the Job's id on update", async () => {
    await insert("mainnet");
    const id = uuidv7();
    await db.query(`UPDATE ${net("mainnet", "Job")} SET id=$2 WHERE id=$1`, [
      ids.job,
      id,
    ]);
    expect(await jobs("mainnet")).toEqual([id]);
  });
  it.each(["delegation", "turn", "bot"] as const)(
    "12. deleting the %s removes its link and keeps the Job",
    async (parent) => {
      await insert("mainnet");
      const target = {
        delegation: [delegation, ids.mainnet],
        turn: [shared("soko_bot_turn"), ids.turn],
        bot: [shared("soko_bot"), ids.bot],
      }[parent];
      await db.query(`DELETE FROM ${target[0]} WHERE id=$1`, [target[1]]);
      expect(await jobs("mainnet")).toEqual([]);
      expect(
        (
          await db.query(
            `SELECT id FROM ${net("mainnet", "Job")} WHERE id=$1`,
            [ids.job],
          )
        ).rows,
      ).toEqual([{ id: ids.job }]);
    },
  );
  it.runIf(onSplitLayout)(
    "13. truncating Preprod preserves shared rows and Mainnet links without stronger locks outside Preprod",
    async () => {
      for (const on of networks) await insert(on);
      const { rows: preprodTables } = await db.query<{ name: string }>(
        `SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables
         WHERE schemaname = $1 ORDER BY 1`,
        [names.DATABASE_SCHEMA_PREPROD],
      );
      expect(preprodTables.map(({ name }) => name)).toContain(
        `${names.DATABASE_SCHEMA_PREPROD}.soko_bot_delegation_job`,
      );
      // The seed holds row locks on shared tables in this transaction too:
      // compare what the TRUNCATE adds.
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
      expect(await jobs("preprod")).toEqual([]);
      expect(await jobs("mainnet")).toEqual([ids.job]);
      expect(
        (
          await db.query(`SELECT network FROM ${delegation} WHERE id=$1`, [
            ids.preprod,
          ])
        ).rows,
      ).toEqual([{ network: "preprod" }]);
    },
  );
  /**
   * What is wrong with the CHECKs of the networks Networks' tables: each table
   * must hold exactly one, its own Network as a literal, and no tag may pass
   * two tables' CHECKs. Two tables that accept one tag could each hold a link
   * for the same shared delegation.
   */
  async function networkCheckProblems() {
    const problems: string[] = [];
    const accepted = new Map<Network, string[]>();
    for (const on of networks) {
      const { rows } = await db.query<{
        definition: string;
        expression: string;
      }>(
        `SELECT pg_get_constraintdef(oid, true) AS definition,
           pg_get_expr(conbin, conrelid) AS expression
         FROM pg_constraint WHERE conrelid = $1::regclass AND contype = 'c'
         ORDER BY conname`,
        [link(on)],
      );
      const definitions = rows.map(({ definition }) => definition);
      if (
        JSON.stringify(definitions) !==
        JSON.stringify([`CHECK (network = '${on}'::text)`])
      ) {
        problems.push(`${on}: ${definitions.join("; ") || "no CHECK"}`);
      }
      // A CHECK refuses only a false result; no CHECK accepts every tag. Each
      // tag is the table's own row type, so the column's type and collation
      // decide equality as they do for a write.
      const { rows: tags } = await db.query<{ tag: string }>(
        `SELECT tag FROM unnest($1::text[]) AS tags(tag),
           jsonb_populate_record(NULL::${link(on)}, jsonb_build_object('network', tag)) AS row
         WHERE ${rows.map(({ expression }) => `(${expression}) IS NOT FALSE`).join(" AND ") || "true"}
         ORDER BY tag`,
        [["mainnet", "preprod"]],
      );
      const own = tags.map(({ tag }) => tag);
      if (JSON.stringify(own) !== JSON.stringify([on])) {
        problems.push(`${on} accepts ${own.join(", ") || "no tag"}`);
      }
      accepted.set(on, own);
    }
    const [first, second] = networks.map((on) => accepted.get(on) ?? []);
    for (const tag of first.filter((tag) => second?.includes(tag))) {
      problems.push(`both tables accept ${tag}`);
    }
    return problems;
  }

  it("fixes each physical table's Network as a literal in its one CHECK, and no tag passes two tables", async () => {
    expect(await networkCheckProblems()).toEqual([]);
  });

  it("reports a wrong literal or a missing CHECK", async () => {
    const last = networks[networks.length - 1];
    const other = last === "mainnet" ? "preprod" : "mainnet";
    await db.query("SAVEPOINT fault");
    // NOT VALID: the fault must not depend on rows other runs left.
    await db.query(
      `ALTER TABLE ${link(last)} DROP CONSTRAINT soko_bot_delegation_job_network_check,
         ADD CONSTRAINT soko_bot_delegation_job_network_check CHECK (network = '${other}') NOT VALID`,
    );
    expect(await networkCheckProblems()).toEqual([
      `${last}: CHECK (network = '${other}'::text) NOT VALID`,
      `${last} accepts ${other}`,
      ...(onSplitLayout ? [`both tables accept ${other}`] : []),
    ]);
    await db.query("ROLLBACK TO SAVEPOINT fault");
    await db.query(
      `ALTER TABLE ${link(last)} DROP CONSTRAINT soko_bot_delegation_job_network_check`,
    );
    expect(await networkCheckProblems()).toEqual([
      `${last}: no CHECK`,
      `${last} accepts mainnet, preprod`,
      ...(onSplitLayout ? ["both tables accept mainnet"] : []),
    ]);
    await db.query("ROLLBACK TO SAVEPOINT fault");
    expect(await networkCheckProblems()).toEqual([]);
  });

  // A nondeterministic collation on the column widens the CHECK while its
  // text stays the same. PostgreSQL 18 refuses it while the key to the delegation
  // exists (its columns' collations differ); PostgreSQL 17 need not, so the
  // check reads acceptance through the column, not the text.
  it("reports a column collation that widens the CHECK although its text is unchanged", async () => {
    const last = networks[networks.length - 1];
    const other = last === "mainnet" ? "preprod" : "mainnet";
    await db.query("SAVEPOINT fault");
    await db.query(
      `CREATE COLLATION ${shared("delegation_test_same")}
         (provider = icu, locale = 'und', deterministic = false,
          rules = '&m=p=n=r=a &e=i=o &t=d')`,
    );
    await db.query(
      `ALTER TABLE ${link(last)} DROP CONSTRAINT "soko_bot_delegation_job_delegationId_network_fkey",
         ALTER COLUMN network TYPE text COLLATE ${shared("delegation_test_same")}`,
    );
    expect(await networkCheckProblems()).toEqual([
      `${last} accepts mainnet, preprod`,
      ...(onSplitLayout ? [`both tables accept ${other}`] : []),
    ]);
    await db.query("ROLLBACK TO SAVEPOINT fault");
  });
});
