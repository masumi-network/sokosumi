/**
 * `syncLockService.acquireLock` on a real PostgreSQL, on both layouts: a lock
 * row that does not exist yet when two calls start together, and the row each
 * state of an existing lock leads to.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core test src/services/sync-lock.service.postgres.test.ts
 */
import { Hono } from "hono";
import type { Pool, PoolClient } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";

const harness = vi.hoisted(() => {
  const state = {
    pools: [] as Pool[],
    /** While set, the first `size` Lock inserts wait for each other. */
    gate: undefined as
      | { size: number; waiting: (() => void)[]; open: boolean }
      | undefined,
    /**
     * Runs once, with the INSERT's binds, before the next Lock insert is sent.
     */
    beforeInsert: undefined as
      | ((values: unknown[]) => Promise<void>)
      | undefined,
    /** Work a cron route handed to `waitUntil`. */
    pending: [] as Promise<unknown>[],
  };
  function hook(pool: Pool) {
    pool.on("connect", (client: PoolClient) => {
      const query = client.query.bind(client) as (...a: unknown[]) => unknown;
      (client as { query: unknown }).query = (...args: unknown[]) => {
        const first = args[0];
        const text =
          typeof first === "string"
            ? first
            : ((first as { text?: string } | undefined)?.text ?? "");
        const isLockInsert = /INSERT INTO\s+(?:"[^"]+"\.)?"Lock"/.test(text);
        const before = state.beforeInsert;
        if (before && isLockInsert) {
          state.beforeInsert = undefined;
          const values = (first as { values?: unknown[] } | undefined)?.values;
          return before(values ?? (args[1] as unknown[]) ?? []).then(() =>
            query(...args),
          );
        }
        const gate = state.gate;
        if (gate && !gate.open && isLockInsert) {
          return new Promise<void>((resolve) => {
            gate.waiting.push(resolve);
            if (gate.waiting.length === gate.size) {
              gate.open = true;
              for (const release of gate.waiting.splice(0)) release();
            }
          }).then(() => query(...args));
        }
        return query(...args);
      };
    });
  }
  return { state, hook };
});

vi.mock("@/config/env", async (load) => {
  const actual = await load<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      DATABASE_URL: process.env.DATABASE_URL!,
    }),
  };
});
// Partial: `prisma.ts` also imports `attachDatabasePool` from here.
vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  attachDatabasePool(pool: Pool) {
    harness.state.pools.push(pool);
    harness.hook(pool);
  },
  waitUntil: vi.fn((work: Promise<unknown>) => {
    harness.state.pending.push(work);
  }),
}));

const url = process.env.DATABASE_URL;
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  url?.startsWith("postgres");

describe.skipIf(!enabled)("syncLockService.acquireLock on PostgreSQL", () => {
  let database: Awaited<ReturnType<typeof copyPostgresTestDatabase>>;
  let prisma: typeof import("@/lib/db/prisma").default;
  let syncLockService: typeof import("./sync-lock.service").syncLockService;
  let lockTimeout: number;

  beforeAll(async () => {
    database = await copyPostgresTestDatabase(
      process.env.POSTGRES_TEST_TEMPLATE_URL ?? url!,
      "cron_test",
    );
    vi.stubEnv("DATABASE_URL", database.url);
    vi.stubEnv("DATABASE_URL_UNPOOLED", database.url);
    prisma = (await import("@/lib/db/prisma")).default;
    syncLockService = (await import("./sync-lock.service")).syncLockService;
    lockTimeout = (await import("@/config/env")).getEnv().LOCK_TIMEOUT;
    const [connected] = await prisma.$queryRaw<
      { db: string }[]
    >`SELECT current_database() AS db`;
    expect(connected.db).toBe(database.name);
  }, 60_000);

  beforeEach(async () => {
    await prisma.lock.deleteMany();
  });

  afterEach(() => {
    harness.state.gate = undefined;
    harness.state.beforeInsert = undefined;
  });

  afterAll(async () => {
    await Promise.all(harness.state.pools.map((pool) => pool.end()));
    vi.unstubAllEnvs();
    await database.drop();
  }, 60_000);

  it("answers a lost race on a key that does not exist yet as locked, and the winner owns the row", async () => {
    // Both calls are inside their transaction and have read that the row is
    // missing before either insert reaches PostgreSQL.
    const gate = { size: 2, waiting: [], open: false };
    harness.state.gate = gate;

    const calls = await Promise.allSettled([
      syncLockService.acquireLock("first-create"),
      syncLockService.acquireLock("first-create"),
    ]);

    // `open` turns true only once both inserts have arrived at the gate.
    expect(gate.open).toBe(true);
    const acquired = calls.filter((call) => call.status === "fulfilled");
    const refused = calls.filter((call) => call.status === "rejected");
    expect(acquired).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect((refused[0] as PromiseRejectedResult).reason).toEqual(
      new Error("LOCK_IS_LOCKED"),
    );
    const row = await prisma.lock.findMany({ where: { key: "first-create" } });
    expect(row).toHaveLength(1);
    expect(row[0]).toMatchObject({
      isLocked: true,
      lockedBy: (acquired[0] as PromiseFulfilledResult<{ ownerToken: string }>)
        .value.ownerToken,
    });
  });

  describe("a unique violation that is not on the lock key", () => {
    /**
     * While the insert for `key` is held back, another connection takes its
     * generated id for a free row with a different key: PostgreSQL then
     * reports `Lock_pkey`, and the row for `key` never exists.
     */
    function collideOnPrimaryKey() {
      const seeded = { id: undefined as string | undefined };
      harness.state.beforeInsert = async (values) => {
        seeded.id = values.find(
          (value): value is string =>
            typeof value === "string" &&
            /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
              value,
            ),
        );
        expect(seeded.id).toBeDefined();
        await prisma.lock.create({
          data: { id: seeded.id!, key: "other-key" },
        });
      };
      return seeded;
    }

    it("rethrows a primary-key collision as the original error", async () => {
      const seeded = collideOnPrimaryKey();

      const error = await syncLockService
        .acquireLock("pk-collision")
        .catch((caught: unknown) => caught);

      expect(seeded.id).toBeDefined();
      expect(error).not.toEqual(new Error("LOCK_IS_LOCKED"));
      expect(error).toMatchObject({ code: "P2002" });
      expect(JSON.stringify((error as { meta?: unknown }).meta)).toContain(
        "Lock_pkey",
      );
      expect(
        await prisma.lock.findMany({ where: { key: "pk-collision" } }),
      ).toEqual([]);
      expect(
        await prisma.lock.findMany({ where: { key: "other-key" } }),
      ).toHaveLength(1);
    });

    it("answers a cron route 500, as it does without the mapping", async () => {
      collideOnPrimaryKey();
      const router = new Hono();
      (await import("@/routes/sync/task-payment-claims/get")).default(router);
      const app = new Hono().route("/sync", router);

      const response = await app.request("/sync/task-payment-claims", {
        headers: { Authorization: "Bearer test-cron-secret" },
      });
      await Promise.all(harness.state.pending.splice(0));

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({
        message: "Failed to acquire lock",
      });
      expect(
        await prisma.lock.findMany({
          where: { key: "task-payment-claims-sync" },
        }),
      ).toEqual([]);
    });
  });

  describe("a lock row that exists", () => {
    const owner = "someone-else:token";

    async function seed(data: {
      isLocked: boolean;
      lockedAt: Date | null;
      lockedBy: string | null;
    }) {
      return await prisma.lock.create({ data: { key: "existing", ...data } });
    }

    it("acquires a free lock and keeps the row", async () => {
      const before = await seed({
        isLocked: false,
        lockedAt: null,
        lockedBy: null,
      });

      const lock = await syncLockService.acquireLock("existing");

      expect(lock).toEqual({
        key: "existing",
        ownerToken: expect.stringMatching(/^test-instance-id:[0-9a-f-]{36}$/),
      });
      const after = await prisma.lock.findUniqueOrThrow({
        where: { key: "existing" },
      });
      expect(after).toMatchObject({
        id: before.id,
        createdAt: before.createdAt,
        key: "existing",
        isLocked: true,
        lockedBy: lock.ownerToken,
      });
      expect(after.lockedAt?.getTime()).toBeGreaterThan(Date.now() - 60_000);
    });

    it("answers a fresh lock as locked and leaves the row as it was", async () => {
      const before = await seed({
        isLocked: true,
        lockedAt: new Date(Date.now() - 1000),
        lockedBy: owner,
      });

      await expect(syncLockService.acquireLock("existing")).rejects.toEqual(
        new Error("LOCK_IS_LOCKED"),
      );

      expect(
        await prisma.lock.findUniqueOrThrow({ where: { key: "existing" } }),
      ).toEqual(before);
    });

    it("takes over an expired lock", async () => {
      await seed({
        isLocked: true,
        lockedAt: new Date(Date.now() - lockTimeout - 60_000),
        lockedBy: owner,
      });

      const lock = await syncLockService.acquireLock("existing");

      const after = await prisma.lock.findUniqueOrThrow({
        where: { key: "existing" },
      });
      expect(after).toMatchObject({
        isLocked: true,
        lockedBy: lock.ownerToken,
      });
      expect(lock.ownerToken).not.toBe(owner);
      expect(after.lockedAt?.getTime()).toBeGreaterThan(Date.now() - 60_000);
    });

    it("takes over a lock that is locked and has no lockedAt", async () => {
      await seed({ isLocked: true, lockedAt: null, lockedBy: owner });

      const lock = await syncLockService.acquireLock("existing");

      const after = await prisma.lock.findUniqueOrThrow({
        where: { key: "existing" },
      });
      expect(after).toMatchObject({
        isLocked: true,
        lockedBy: lock.ownerToken,
      });
      expect(after.lockedAt).toBeInstanceOf(Date);
    });
  });

  it("answers paired first calls of a cron route 200 and 409, never 500", async () => {
    const router = new Hono();
    (await import("@/routes/sync/task-payment-claims/get")).default(router);
    const app = new Hono().route("/sync", router);
    const gate = { size: 2, waiting: [], open: false };
    harness.state.gate = gate;

    const responses = await Promise.all(
      [1, 2].map(() =>
        app.request("/sync/task-payment-claims", {
          headers: { Authorization: "Bearer test-cron-secret" },
        }),
      ),
    );
    await Promise.all(harness.state.pending.splice(0));

    expect(gate.open).toBe(true);
    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 409,
    ]);
    const refused = responses.find((response) => response.status === 409);
    expect(await refused?.json()).toEqual({
      message: "Syncing already in progress",
    });
    expect(
      await prisma.lock.findMany({
        where: { key: "task-payment-claims-sync" },
      }),
    ).toMatchObject([{ isLocked: false, lockedBy: null, lockedAt: null }]);
  });
});
