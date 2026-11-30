import { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

// Ticket 54, slice 1: the charge link table and its two native keys. No
// production code writes it yet, so every row here is raw SQL on this test's
// own connection, inside a transaction that rolls back.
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
const link = (on: Network) => network[on]("task_event_charge");

/**
 * The rows every case starts from, the hostile ones included: an untagged
 * event, a Preprod-tagged event (also on today's layout, where it must not
 * exist), and on the split layout one debit id on both Networks.
 */
interface World {
  task: string;
  debit: string;
  /** Tagged "mainnet". */
  mainnetEvent: string;
  /** No tag. */
  untaggedEvent: string;
  /** Tagged "preprod". */
  preprodEvent: string;
}

describe.runIf(ON_POSTGRES)("task_event_charge", () => {
  let db: Client;
  let world: World;

  beforeAll(async () => {
    db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
  });

  afterAll(async () => {
    await db?.end();
  });

  async function seed(): Promise<World> {
    const user = uuidv7();
    const workspace = uuidv7();
    const ids: World = {
      task: uuidv7(),
      debit: uuidv7(),
      mainnetEvent: uuidv7(),
      untaggedEvent: uuidv7(),
      preprodEvent: uuidv7(),
    };
    await db.query(
      `INSERT INTO ${shared("user")} (id, name, email, "emailVerified", "createdAt", "updatedAt")
       VALUES ($1, 'Charge link', $1 || '@example.invalid', false, now(), now())`,
      [user],
    );
    await db.query(
      `INSERT INTO ${shared("workspace")} (id, "updatedAt", "userId") VALUES ($1, now(), $2)`,
      [workspace, user],
    );
    await db.query(
      `INSERT INTO ${shared("task")} (id, "updatedAt", name, "workspaceId") VALUES ($1, now(), 'Charge link', $2)`,
      [ids.task, workspace],
    );
    await db.query(
      `INSERT INTO ${shared("taskEvent")} (id, "updatedAt", "taskId", network)
       VALUES ($1, now(), $4, 'mainnet'), ($2, now(), $4, NULL), ($3, now(), $4, 'preprod')`,
      [ids.mainnetEvent, ids.untaggedEvent, ids.preprodEvent, ids.task],
    );
    for (const on of onSplitLayout
      ? (["mainnet", "preprod"] as const)
      : (["mainnet"] as const)) {
      await db.query(
        `INSERT INTO ${network[on]("Transaction")} (id, amount, "userId", "updatedAt") VALUES ($1, -1, $2, now())`,
        [ids.debit, user],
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

  /** "ok", or the SQLSTATE that refused it; the transaction stays usable. */
  async function attempt(sql: string, values: unknown[] = []) {
    await db.query("SAVEPOINT attempt");
    try {
      await db.query(sql, values);
      await db.query("RELEASE SAVEPOINT attempt");
      return "ok";
    } catch (error) {
      await db.query("ROLLBACK TO SAVEPOINT attempt");
      return (error as { code?: string }).code;
    }
  }

  function insertLink(on: Network, event: string, tag: string, debit: string) {
    return attempt(
      `INSERT INTO ${link(on)} ("taskEventId", network, "transactionId") VALUES ($1, $2, $3)`,
      [event, tag, debit],
    );
  }

  /** This case's links on `on`. */
  async function links(on: Network) {
    const { rows } = await db.query<{
      taskEventId: string;
      transactionId: string;
    }>(
      `SELECT "taskEventId", "transactionId" FROM ${link(on)}
       WHERE "taskEventId" = ANY($1) ORDER BY 1`,
      [[world.mainnetEvent, world.untaggedEvent, world.preprodEvent]],
    );
    return rows;
  }

  async function event(id: string) {
    const { rows } = await db.query<{ network: string | null }>(
      `SELECT network FROM ${shared("taskEvent")} WHERE id = $1`,
      [id],
    );
    return rows;
  }

  async function debits(on: Network, id: string) {
    const { rows } = await db.query(
      `SELECT id FROM ${network[on]("Transaction")} WHERE id = $1`,
      [id],
    );
    return rows.length;
  }

  it("accepts a link for an event tagged mainnet", async () => {
    expect(
      await insertLink("mainnet", world.mainnetEvent, "mainnet", world.debit),
    ).toBe("ok");
    expect(await links("mainnet")).toEqual([
      { taskEventId: world.mainnetEvent, transactionId: world.debit },
    ]);
  });

  it("refuses a link for an untagged event (23503) and accepts it once the tag is written", async () => {
    expect(
      await insertLink("mainnet", world.untaggedEvent, "mainnet", world.debit),
    ).toBe("23503");
    await db.query(
      `UPDATE ${shared("taskEvent")} SET network = 'mainnet' WHERE id = $1`,
      [world.untaggedEvent],
    );
    expect(
      await insertLink("mainnet", world.untaggedEvent, "mainnet", world.debit),
    ).toBe("ok");
  });

  it("refuses a second link for the same event (23505)", async () => {
    expect(
      await insertLink("mainnet", world.mainnetEvent, "mainnet", world.debit),
    ).toBe("ok");
    expect(
      await insertLink("mainnet", world.mainnetEvent, "mainnet", world.debit),
    ).toBe("23505");
  });

  it("refuses a link to a missing debit (23503)", async () => {
    expect(
      await insertLink("mainnet", world.mainnetEvent, "mainnet", uuidv7()),
    ).toBe("23503");
  });

  it("refuses a link for a missing event (23503)", async () => {
    expect(await insertLink("mainnet", uuidv7(), "mainnet", world.debit)).toBe(
      "23503",
    );
  });

  it("refuses a link without a Network (23502): there is no default", async () => {
    expect(
      await attempt(
        `INSERT INTO ${link("mainnet")} ("taskEventId", "transactionId") VALUES ($1, $2)`,
        [world.mainnetEvent, world.debit],
      ),
    ).toBe("23502");
  });

  describe.runIf(!onSplitLayout)("on today's layout", () => {
    it("refuses a link for a preprod-tagged event naming mainnet (23503) and naming preprod (23514)", async () => {
      expect(
        await insertLink("mainnet", world.preprodEvent, "mainnet", world.debit),
      ).toBe("23503");
      expect(
        await insertLink("mainnet", world.preprodEvent, "preprod", world.debit),
      ).toBe("23514");
    });
  });

  describe.runIf(onSplitLayout)("on the split layout", () => {
    it("accepts each Network's own event, with one debit id on both Networks", async () => {
      expect(
        await insertLink("mainnet", world.mainnetEvent, "mainnet", world.debit),
      ).toBe("ok");
      expect(
        await insertLink("preprod", world.preprodEvent, "preprod", world.debit),
      ).toBe("ok");
      expect(await links("mainnet")).toEqual([
        { taskEventId: world.mainnetEvent, transactionId: world.debit },
      ]);
      expect(await links("preprod")).toEqual([
        { taskEventId: world.preprodEvent, transactionId: world.debit },
      ]);
    });

    it("refuses a link in the other Network's table, or for an untagged event (23503)", async () => {
      expect(
        await insertLink("preprod", world.mainnetEvent, "preprod", world.debit),
      ).toBe("23503");
      expect(
        await insertLink("mainnet", world.preprodEvent, "mainnet", world.debit),
      ).toBe("23503");
      expect(
        await insertLink(
          "mainnet",
          world.untaggedEvent,
          "mainnet",
          world.debit,
        ),
      ).toBe("23503");
      expect(
        await insertLink(
          "preprod",
          world.untaggedEvent,
          "preprod",
          world.debit,
        ),
      ).toBe("23503");
    });

    it("refuses a link that names the other Network in a table (23514)", async () => {
      expect(
        await insertLink("mainnet", world.preprodEvent, "preprod", world.debit),
      ).toBe("23514");
      expect(
        await insertLink("preprod", world.mainnetEvent, "mainnet", world.debit),
      ).toBe("23514");
    });

    it("keeps one charge per event across the Networks", async () => {
      expect(
        await insertLink("mainnet", world.mainnetEvent, "mainnet", world.debit),
      ).toBe("ok");
      expect(
        await insertLink("preprod", world.mainnetEvent, "preprod", world.debit),
      ).toBe("23503");
    });

    it("deletes only that Network's link with its debit", async () => {
      expect(
        await insertLink("mainnet", world.mainnetEvent, "mainnet", world.debit),
      ).toBe("ok");
      expect(
        await insertLink("preprod", world.preprodEvent, "preprod", world.debit),
      ).toBe("ok");
      await db.query(
        `DELETE FROM ${network.mainnet("Transaction")} WHERE id = $1`,
        [world.debit],
      );
      expect(await links("mainnet")).toEqual([]);
      expect(await links("preprod")).toEqual([
        { taskEventId: world.preprodEvent, transactionId: world.debit },
      ]);
      expect(await event(world.mainnetEvent)).toEqual([{ network: "mainnet" }]);
    });

    it("empties Preprod with TRUNCATE ... RESTRICT, keeps the shared events and Mainnet's links, and locks nothing outside Preprod above ACCESS SHARE", async () => {
      expect(
        await insertLink("mainnet", world.mainnetEvent, "mainnet", world.debit),
      ).toBe("ok");
      expect(
        await insertLink("preprod", world.preprodEvent, "preprod", world.debit),
      ).toBe("ok");
      const { rows: preprodTables } = await db.query<{ name: string }>(
        `SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables
         WHERE schemaname = $1 ORDER BY 1`,
        [names.DATABASE_SCHEMA_PREPROD],
      );
      expect(preprodTables.map(({ name }) => name)).toContain(
        `${names.DATABASE_SCHEMA_PREPROD}.task_event_charge`,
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
      expect(await links("preprod")).toEqual([]);
      expect(await links("mainnet")).toEqual([
        { taskEventId: world.mainnetEvent, transactionId: world.debit },
      ]);
      expect(await event(world.preprodEvent)).toEqual([{ network: "preprod" }]);
      expect(await debits("mainnet", world.debit)).toBe(1);
    });
  });

  // The primary key is ("taskEventId", network), the pair Prisma needs for a
  // one-to-one relation. One charge per event still holds: every way to a
  // second row for the event is refused, each guard on its own.
  it("keeps one charge per event although the key is the pair", async () => {
    expect(
      await insertLink("mainnet", world.mainnetEvent, "mainnet", world.debit),
    ).toBe("ok");
    // The same tag: the primary key.
    expect(
      await insertLink("mainnet", world.mainnetEvent, "mainnet", world.debit),
    ).toBe("23505");
    // The other tag in the same table: the CHECK, and without it the key to
    // the event, whose tag is mainnet.
    expect(
      await insertLink("mainnet", world.mainnetEvent, "preprod", world.debit),
    ).toBe("23514");
    await db.query("SAVEPOINT without_check");
    await db.query(
      `ALTER TABLE ${link("mainnet")} DROP CONSTRAINT task_event_charge_network_check`,
    );
    expect(
      await insertLink("mainnet", world.mainnetEvent, "preprod", world.debit),
    ).toBe("23503");
    await db.query("ROLLBACK TO SAVEPOINT without_check");
    // The other Network's table: the key to the event.
    if (onSplitLayout) {
      expect(
        await insertLink("preprod", world.mainnetEvent, "preprod", world.debit),
      ).toBe("23503");
    }
    // Changing the tag to make room for a second link: the key's NO ACTION.
    expect(
      await attempt(
        `UPDATE ${shared("taskEvent")} SET network = 'preprod' WHERE id = $1`,
        [world.mainnetEvent],
      ),
    ).toBe("23503");
    const { rows } = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM (
         SELECT "taskEventId" FROM ${link("mainnet")}
         ${onSplitLayout ? `UNION ALL SELECT "taskEventId" FROM ${link("preprod")}` : ""}
       ) AS charges WHERE "taskEventId" = $1`,
      [world.mainnetEvent],
    );
    expect(rows).toEqual([{ n: 1 }]);
  });

  it("refuses changing or removing the tag of a linked event (23503), and allows an unrelated update", async () => {
    expect(
      await insertLink("mainnet", world.mainnetEvent, "mainnet", world.debit),
    ).toBe("ok");
    for (const tag of ["preprod", null]) {
      expect(
        await attempt(
          `UPDATE ${shared("taskEvent")} SET network = $2 WHERE id = $1`,
          [world.mainnetEvent, tag],
        ),
      ).toBe("23503");
    }
    expect(
      await attempt(
        `UPDATE ${shared("taskEvent")} SET comment = 'edited' WHERE id = $1`,
        [world.mainnetEvent],
      ),
    ).toBe("ok");
    expect(await links("mainnet")).toHaveLength(1);
  });

  it("refuses changing a linked event's id (23503), and follows a debit's new id", async () => {
    expect(
      await insertLink("mainnet", world.mainnetEvent, "mainnet", world.debit),
    ).toBe("ok");
    expect(
      await attempt(`UPDATE ${shared("taskEvent")} SET id = $2 WHERE id = $1`, [
        world.mainnetEvent,
        uuidv7(),
      ]),
    ).toBe("23503");
    const renamed = uuidv7();
    expect(
      await attempt(
        `UPDATE ${network.mainnet("Transaction")} SET id = $2 WHERE id = $1`,
        [world.debit, renamed],
      ),
    ).toBe("ok");
    expect(await links("mainnet")).toEqual([
      { taskEventId: world.mainnetEvent, transactionId: renamed },
    ]);
  });

  it("removes the link with its debit and keeps the event and its tag", async () => {
    expect(
      await insertLink("mainnet", world.mainnetEvent, "mainnet", world.debit),
    ).toBe("ok");
    await db.query(
      `DELETE FROM ${network.mainnet("Transaction")} WHERE id = $1`,
      [world.debit],
    );
    expect(await links("mainnet")).toEqual([]);
    expect(await event(world.mainnetEvent)).toEqual([{ network: "mainnet" }]);
  });

  it("removes the link with its event and keeps the debit", async () => {
    expect(
      await insertLink("mainnet", world.mainnetEvent, "mainnet", world.debit),
    ).toBe("ok");
    await db.query(`DELETE FROM ${shared("taskEvent")} WHERE id = $1`, [
      world.mainnetEvent,
    ]);
    expect(await links("mainnet")).toEqual([]);
    expect(await debits("mainnet", world.debit)).toBe(1);
  });

  it("removes the events and their links with the Task", async () => {
    expect(
      await insertLink("mainnet", world.mainnetEvent, "mainnet", world.debit),
    ).toBe("ok");
    if (onSplitLayout) {
      expect(
        await insertLink("preprod", world.preprodEvent, "preprod", world.debit),
      ).toBe("ok");
    }
    await db.query(`DELETE FROM ${shared("task")} WHERE id = $1`, [world.task]);
    const { rows } = await db.query(
      `SELECT id FROM ${shared("taskEvent")} WHERE "taskId" = $1`,
      [world.task],
    );
    expect(rows).toEqual([]);
    expect(await links("mainnet")).toEqual([]);
    if (onSplitLayout) expect(await links("preprod")).toEqual([]);
    expect(await debits("mainnet", world.debit)).toBe(1);
  });
});
