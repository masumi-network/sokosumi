import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Client } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  checkLegacyLedger,
  connect,
  contents,
  instant,
  ReplayFixture,
  rows,
} from "./replay-fixture.js";
import { seedBaselineReferences, seedSharedVendors } from "./seed.js";
import type { CoreFixture, RegisterBaselineTests } from "./test-contract.d.ts";

export const registerBaselineTests: RegisterBaselineTests = (
  loadCore,
  recorded,
) => {
  const admin = process.env.BASELINE_REFERENCE_TEST_URL;
  const fixed = "01960001-0001-7001-8001-000000000001";
  const units = [
    "16a55b2a349361ff88c03788f93e1e966e5d689605d044fef722ddde0014df10745553444d",
    "lovelace",
  ];
  const mode =
    process.env.BASELINE_REPLAY === "real" ||
    process.env.BASELINE_SHARED_CONFIG !== undefined ||
    process.env.BASELINE_NETWORK_CONFIG !== undefined
      ? "real histories"
      : "schema-only rehearsal";

  if (mode === "real histories" && !admin)
    throw Error("Real replay requires BASELINE_REFERENCE_TEST_URL");

  describe.skipIf(!admin)(`baseline references / ${mode}`, () => {
    let fixture: ReplayFixture;
    let orig: Client, target: Client, targetUrl: URL;
    let historyRows: Record<string, unknown>[];
    let core: CoreFixture;
    let ownedBindings: Awaited<ReturnType<typeof bindings>>;

    // Test oracle only: the identities are captured on the database created by this invocation.
    async function bindings(db: Client) {
      return (
        await db.query(`SELECT current_database() AS database,
      to_regclass('shared.vendor')::oid AS vendor,
      to_regclass('mainnet."CreditCost"')::oid AS mainnet,
      to_regclass('preprod."CreditCost"')::oid AS preprod`)
      ).rows[0];
    }

    // This suite created and exclusively owns both databases. Production admission belongs to the release supervisor.
    async function sharedTransaction(write: typeof seedSharedVendors) {
      const tx = await connect(targetUrl);
      try {
        await tx.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        await write(tx);
        await tx.query("COMMIT");
      } catch (error) {
        await tx.query("ROLLBACK");
        throw error;
      } finally {
        await tx.end();
      }
    }

    async function runAdmitted(db: Client, kind: "fresh" | "rebuild" | null) {
      if (!kind) return seedBaselineReferences(null);
      const actual = await bindings(db);
      if (
        actual.database !== ownedBindings.database ||
        actual.vendor !== ownedBindings.vendor ||
        actual.mainnet !== ownedBindings.mainnet ||
        actual.preprod !== ownedBindings.preprod
      ) {
        return seedBaselineReferences(null);
      }
      const prices = core.isPreprodOn() ? core.seedPrices : undefined;
      return seedBaselineReferences(
        kind === "fresh"
          ? { kind, sharedTransaction, seedPrices: prices }
          : { kind, seedPrices: prices },
      );
    }
    const fresh = () => runAdmitted(target, "fresh");
    const rebuild = () => runAdmitted(target, "rebuild");
    const sharedRows = () => rows(target, "shared", "vendor");
    const prices = (schema: string) => rows(target, schema, "CreditCost");

    function stable(records: Record<string, unknown>[], from: Date, to: Date) {
      expect(records).toHaveLength(3);
      return records
        .map(({ createdAt, updatedAt, ...other }) => {
          expect(createdAt).toEqual(updatedAt);
          if (!(createdAt instanceof Date))
            throw Error("missing vendor timestamp");
          expect(createdAt.getTime()).toBeGreaterThanOrEqual(from.getTime());
          expect(createdAt.getTime()).toBeLessThanOrEqual(to.getTime());
          return other;
        })
        .sort((a, b) => String(a.id).localeCompare(String(b.id)));
    }

    beforeAll(async () => {
      fixture = await ReplayFixture.open(admin!);
      const { legacy, target: destination, start, end } = await fixture.setup();
      orig = await connect(legacy);
      target = await connect(destination);
      targetUrl = destination;
      await checkLegacyLedger(orig);
      const history = await contents(orig, false);
      expect(Object.keys(history)).toEqual(["public.vendor"]);
      historyRows = stable(history["public.vendor"], start, end);
      expect(historyRows.map((row) => row.id)).toEqual([
        fixed,
        fixed.slice(0, -1) + "2",
        fixed.slice(0, -1) + "3",
      ]);
      expect(await contents(target, true)).toEqual({});
      ownedBindings = await bindings(target);
      expect(Object.values(ownedBindings)).not.toContain(null);
      expect(
        new Set([
          ownedBindings.vendor,
          ownedBindings.mainnet,
          ownedBindings.preprod,
        ]).size,
      ).toBe(3);
      core = await loadCore(destination);
    }, 300_000);

    afterAll(async () => {
      vi.unstubAllEnvs();
      try {
        await orig?.end();
        await target?.end();
      } finally {
        await fixture?.close();
      }
    }, 30_000);

    beforeEach(async () => {
      await target.query(
        'DELETE FROM shared.coworker; DELETE FROM shared.vendor; DELETE FROM mainnet."CreditCost"; DELETE FROM preprod."CreditCost"',
      );
    });

    it("reproduces only the historical rows and the separately approved Preprod units", async () => {
      const start = await instant(target);
      expect(await fresh()).toEqual({
        shared: "complete",
        preprod: "complete",
      });
      const end = await instant(target);
      const after = await contents(target, true);
      expect(Object.keys(after).sort()).toEqual([
        "preprod.CreditCost",
        "shared.vendor",
      ]);
      expect(stable(after["shared.vendor"], start, end)).toEqual(historyRows);
      expect(
        after["preprod.CreditCost"].map((r) => [r.unit, r.centsPerUnit]).sort(),
      ).toEqual(units.map((u) => [u, "1000000"]));
      expect(await fresh()).toEqual({
        shared: "complete",
        preprod: "complete",
      });
      expect(await contents(target, true)).toEqual(after);
    }, 30_000);

    async function vendor(id: string, slug: string, db = target) {
      await db.query(
        "INSERT INTO shared.vendor (id,slug,name,\"logoLight\",\"logoDark\",listed,\"updatedAt\") VALUES ($1,$2,'Edited','light','dark',false,now())",
        [id, slug],
      );
    }

    it("preserves edited rows, children and a mounted Mainnet read through bootstrap and rebuild", async () => {
      await vendor(fixed, "renamed");
      await vendor(randomUUID(), "independent");
      await target.query(
        "INSERT INTO shared.coworker (id,name,slug,\"vendorId\",\"updatedAt\") VALUES ($1,'Child','child',$2,now())",
        [randomUUID(), fixed],
      );
      for (const [schema, unit, price] of [
        ["mainnet", "lovelace", 3],
        ["preprod", "lovelace", 7],
        ["preprod", "third", "9007199254740993"],
      ]) {
        await target.query(
          `INSERT INTO ${schema}."CreditCost" (id,unit,"centsPerUnit","updatedAt") VALUES ($1,$2,$3,now())`,
          [randomUUID(), unit, price],
        );
      }
      const before = await sharedRows(),
        child = await rows(target, "shared", "coworker"),
        main = await prices("mainnet"),
        pre = await prices("preprod");
      const get = core.mainnetGet;
      const mounted = await get();
      expect(mounted.body).toMatchObject([
        { id: main[0].id, unit: "lovelace" },
      ]);
      expect(await rebuild()).toEqual({
        shared: "skipped",
        preprod: "complete",
      });
      expect(await sharedRows()).toEqual(before);
      expect(await prices("mainnet")).toEqual(main);
      expect(await get()).toEqual(mounted);
      await fresh();
      const after = await sharedRows();
      expect(after).toHaveLength(4);
      for (const row of before) expect(after).toContainEqual(row);
      expect(after.some((row) => row.slug === "serviceplan")).toBe(false);
      expect(await rows(target, "shared", "coworker")).toEqual(child);
      const rates = await prices("preprod");
      expect(rates).toHaveLength(3);
      for (const row of pre) expect(rates).toContainEqual(row);
      expect(await prices("mainnet")).toEqual(main);
      expect(await get()).toEqual(mounted);
    }, 30_000);

    it("commits the shared phase independently and defers prices without admission", async () => {
      await target.query(
        'ALTER TABLE preprod."CreditCost" ADD CONSTRAINT fixture_rate CHECK (false)',
      );
      try {
        await expect(fresh()).rejects.toMatchObject({
          message: "Preprod prices incomplete",
          shared: "complete",
          preprod: "incomplete",
        });
      } finally {
        await target.query(
          'ALTER TABLE preprod."CreditCost" DROP CONSTRAINT fixture_rate',
        );
      }
      const committed = await sharedRows();
      expect(committed).toHaveLength(3);
      expect(await prices("preprod")).toEqual([]);
      expect(
        await seedBaselineReferences({ kind: "fresh", sharedTransaction }),
      ).toEqual({ shared: "complete", preprod: "deferred" });
      await fresh();
      expect(await sharedRows()).toEqual(committed);
      expect(await prices("preprod")).toHaveLength(2);
    });

    it("writes only missing references and issues zero writes on an all-present retry", async () => {
      await target.query(`CREATE TABLE public.seed_writes (destination text, operation text);
      CREATE FUNCTION public.audit_seed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN INSERT INTO public.seed_writes VALUES (TG_TABLE_SCHEMA,TG_OP); RETURN NULL; END $$`);
      for (const table of [
        "shared.vendor",
        'mainnet."CreditCost"',
        'preprod."CreditCost"',
      ]) {
        await target.query(`CREATE TRIGGER seed_write AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON ${table}
        FOR EACH STATEMENT EXECUTE FUNCTION public.audit_seed()`);
      }
      const audit = async () =>
        (
          await target.query(
            "SELECT * FROM public.seed_writes ORDER BY destination,operation",
          )
        ).rows;
      try {
        await fresh();
        const writes = await audit();
        expect(writes).toEqual(
          ["preprod", "shared"].map((destination) => ({
            destination,
            operation: "INSERT",
          })),
        );
        await fresh();
        expect(await audit()).toEqual(writes);
        const restore = core.switchOff();
        try {
          expect(
            await recorded(async () => {
              expect(
                await seedBaselineReferences({
                  kind: "rebuild",
                  seedPrices: core.isPreprodOn() ? core.seedPrices : undefined,
                }),
              ).toEqual({ shared: "skipped", preprod: "deferred" });
            }),
          ).toEqual({ error: undefined, statements: [] });
        } finally {
          restore();
        }
        expect(await audit()).toEqual(writes);
      } finally {
        await target.query(
          "DROP FUNCTION public.audit_seed() CASCADE; DROP TABLE public.seed_writes",
        );
      }
    });

    it("leaves legacy, moved, swapped and unadmitted physical destinations intact", async () => {
      const history = await rows(orig, "public", "vendor");
      const deferred = { shared: "skipped", preprod: "deferred" };
      async function refused(db: Client, kind: "fresh" | "rebuild" | null) {
        const expected = await recorded(async () => {
          if (kind) await bindings(db);
        });
        const attempt = await recorded(async () => {
          expect(await runAdmitted(db, kind)).toEqual(deferred);
        });
        expect(attempt).toEqual(expected);
      }
      await refused(orig, "fresh");
      expect(await rows(orig, "public", "vendor")).toEqual(history);
      expect(await rows(orig, "public", "CreditCost")).toEqual([]);
      await vendor(fixed, "renamed");
      const before = await sharedRows();
      await refused(target, null);
      await target.query(
        "ALTER SCHEMA mainnet RENAME TO holding; ALTER SCHEMA preprod RENAME TO mainnet; ALTER SCHEMA holding RENAME TO preprod",
      );
      try {
        await refused(target, "fresh");
        await refused(target, "rebuild");
      } finally {
        await target.query(
          "ALTER SCHEMA mainnet RENAME TO holding; ALTER SCHEMA preprod RENAME TO mainnet; ALTER SCHEMA holding RENAME TO preprod",
        );
      }
      expect(await sharedRows()).toEqual(before);
      expect(await prices("preprod")).toEqual([]);
      expect(await prices("mainnet")).toEqual([]);
    });

    it.each([false, true])(
      "refuses a foreign canonical slug atomically (fixed identity present = %s)",
      async (present) => {
        if (present) await vendor(fixed, "renamed");
        await vendor(randomUUID(), "serviceplan");
        const before = await sharedRows();
        await expect(fresh()).rejects.toEqual(Error("serviceplan"));
        expect(await sharedRows()).toEqual(before);
        expect(await prices("preprod")).toEqual([]);
      },
    );

    it.each(["seed", "foreign slug", "edited identity"])(
      "arbitrates a concurrent %s on PostgreSQL's vendor keys",
      async (race) => {
        const holder = await connect(targetUrl);
        let pending: Promise<PromiseSettledResult<unknown>[]> | undefined;
        try {
          await holder.query("BEGIN");
          await holder.query("LOCK TABLE shared.vendor IN SHARE MODE");
          const count = race === "seed" ? 2 : 1;
          pending = Promise.allSettled(Array.from({ length: count }, fresh));
          const deadline = Date.now() + 10000;
          for (;;) {
            const result = await holder.query(
              "SELECT count(*)::int AS n FROM pg_locks WHERE relation='shared.vendor'::regclass AND database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND mode='RowExclusiveLock' AND NOT granted",
            );
            if (result.rows[0].n === count) break;
            if (Date.now() > deadline)
              throw Error("vendor inserts did not reach the barrier");
            await delay(20);
          }
          if (race !== "seed")
            await vendor(
              race === "edited identity" ? fixed : randomUUID(),
              race === "edited identity" ? "renamed" : "masumi",
              holder,
            );
          const operatorRows = await rows(holder, "shared", "vendor");
          await holder.query("COMMIT");
          const results = await pending;
          if (race === "foreign slug") {
            expect(results).toEqual([
              { status: "rejected", reason: Error("masumi") },
            ]);
            expect(await sharedRows()).toEqual(operatorRows);
            expect(await prices("preprod")).toEqual([]);
          } else {
            expect(results.every((r) => r.status === "fulfilled")).toBe(true);
            const after = await sharedRows();
            expect(after).toHaveLength(3);
            expect(after.map((r) => r.id).sort()).toEqual(
              historyRows.map((r) => r.id),
            );
            for (const original of operatorRows)
              expect(after).toContainEqual(original);
          }
        } finally {
          await holder.end();
          await pending;
        }
      },
      30_000,
    );
  });
};
