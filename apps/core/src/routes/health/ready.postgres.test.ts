import pTimeout from "p-timeout";
import { Client, type Pool } from "pg";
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

import { expectCoreLog } from "@/test/core-log";
import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";
import { onSplitLayout } from "@/test/split-layout";

const outside = vi.hoisted(() => ({ pools: [] as Pool[] }));
// The route's deadline passes only when a test expires it, so how fast the runner
// answers a healthy read decides no result.
const deadlines = vi.hoisted(() => [] as (() => void)[]);
vi.mock("p-timeout", async (load) => {
  const actual = await load<typeof import("p-timeout")>();
  const customTimers = {
    setTimeout: (expire: () => void) => deadlines.push(expire),
    clearTimeout: () => {},
  } as unknown as NonNullable<
    Parameters<typeof actual.default>[1]["customTimers"]
  >;
  return {
    ...actual,
    default: vi.fn((...[promise, options]: Parameters<typeof actual.default>) =>
      actual.default(promise, { ...options, customTimers }),
    ),
  };
});
vi.unmock("@/lib/db/prisma");
vi.mock("@vercel/functions", async (load) => ({
  ...(await load<typeof import("@vercel/functions")>()),
  attachDatabasePool: (pool: Pool) => {
    // Let startup seeding finish, then give probes fresh database connections.
    pool.options.maxUses = 1;
    outside.pools.push(pool);
  },
}));

const source =
  process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
const enabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "true";

describe.runIf(enabled)("schema readiness on PostgreSQL", () => {
  let copy: Awaited<ReturnType<typeof copyPostgresTestDatabase>>;
  let db: Client;
  let api: typeof import("@/api").default;
  const shared = onSplitLayout ? "shared" : "public";
  const mainnet = onSplitLayout ? "mainnet" : "public";

  async function closeCore() {
    for (const pool of outside.pools.splice(0)) await pool.end();
    delete (globalThis as { coreDatabase?: unknown }).coreDatabase;
  }

  async function loadCore(preprodOn = false, missingPreprod = false) {
    await closeCore();
    vi.resetModules();
    vi.stubEnv("DATABASE_URL", copy.url);
    vi.stubEnv("DATABASE_URL_UNPOOLED", copy.url);
    vi.stubEnv("DATABASE_SCHEMA_SHARED", shared);
    vi.stubEnv("DATABASE_SCHEMA_MAINNET", mainnet);
    vi.stubEnv(
      "DATABASE_SCHEMA_PREPROD",
      missingPreprod ? "missing_preprod" : onSplitLayout ? "preprod" : "public",
    );
    vi.stubEnv("NETWORK_PREPROD_ENABLED", preprodOn ? "true" : "false");
    vi.stubEnv("MAINTENANCE_MODE", "false");
    api = (await import("@/api")).default;
  }

  const request = (path = "/health/ready") =>
    api.fetch(new Request(`http://localhost${path}`));

  async function ready(preprodOn = false) {
    const response = await request();
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      status: "ready",
      checks: {
        shared: "ok",
        mainnet: "ok",
        preprod: preprodOn ? "ok" : "off",
      },
    });
  }

  async function readOnlyReady(preprodOn = false) {
    await loadCore(preprodOn);
    const { auth } = await import("@/lib/auth");
    await auth.$context;
    await db.query(
      `ALTER DATABASE "${copy.name}" SET default_transaction_read_only = on`,
    );
    const { createNetworkScope } = await import("@/lib/db/network-scope");
    const scope = createNetworkScope("mainnet");
    await expect(
      scope.sharedDb.$queryRaw`SHOW transaction_read_only`,
    ).resolves.toEqual([{ transaction_read_only: "on" }]);
    await expect(
      scope.sharedDb.syncMetadata.updateMany({
        data: { lastSyncedAt: new Date() },
      }),
    ).rejects.toThrow();
    await ready(preprodOn);
  }

  async function unavailable(probe: string) {
    const logs = expectCoreLog("warn", "Service is not ready");
    const response = await request();
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toEqual({
      error: "ServiceUnavailable",
      kind: "service_not_ready",
      message: "Service is not ready",
      meta: {
        timestamp: expect.any(String),
        requestId: expect.any(String),
        path: "/health/ready",
        method: "GET",
      },
    });
    const serialized = JSON.stringify({ body, headers: [...response.headers] });
    for (const text of [
      "sync_metadata",
      "CreditCost",
      "SELECT",
      "127.0.0.1",
      copy.name,
      "Could not read the Preprod pause and generation",
      "Preprod work waits until the read works",
      "network-generation:preprod",
      "not-a-number",
    ])
      expect(serialized).not.toContain(text);
    expect(logs[0]?.event).toMatchObject({ probe });
    const live = await request("/health");
    expect(live.status).toBe(200);
    expect((await live.json()).data).toEqual({ status: "ok" });
  }

  async function rowCounts() {
    const { rows } = await db.query<{ schema: string; name: string }>(
      `SELECT schemaname AS schema, tablename AS name FROM pg_tables
       WHERE schemaname IN ('public', 'shared', 'mainnet', 'preprod')
       ORDER BY schemaname, tablename`,
    );
    const counts: Record<string, string> = {};
    for (const { schema, name } of rows) {
      const { rows: counted } = await db.query<{ count: string }>(
        `SELECT count(*) FROM "${schema}"."${name.replaceAll('"', '""')}"`,
      );
      counts[`${schema}.${name}`] = counted[0].count;
    }
    return counts;
  }

  beforeAll(async () => {
    if (!source) throw new Error("A migrated PostgreSQL template is required");
    copy = await copyPostgresTestDatabase(source, "ready_test");
  }, 30_000);

  beforeEach(async () => {
    await copy.reset();
    db = new Client({ connectionString: copy.url });
    await db.connect();
    await loadCore();
  }, 30_000);

  afterEach(async () => {
    await closeCore();
    await db?.end();
    vi.unstubAllEnvs();
  }, 30_000);

  afterAll(async () => {
    await closeCore();
    await copy?.drop();
  }, 30_000);

  it("R2/R3: reads healthy schemas without writing any table", async () => {
    const before = await rowCounts();
    await readOnlyReady();
    expect(await rowCounts()).toEqual(before);
  }, 15_000);

  it.runIf(onSplitLayout)(
    "R4/R5: stays ready on a read-only database with Preprod on",
    async () => {
      const before = await rowCounts();
      await readOnlyReady(true);
      expect(await rowCounts()).toEqual(before);
    },
    15_000,
  );

  it.runIf(onSplitLayout)(
    "R3/R9: stays ready with Preprod off and its configured schema missing",
    async () => {
      await loadCore(false, true);
      await ready();
    },
    15_000,
  );

  it("R6: rejects a missing shared table while liveness still works", async () => {
    await db.query(`DROP TABLE "${shared}".sync_metadata CASCADE`);
    await unavailable("shared");
  }, 15_000);

  it("R7: rejects a missing Mainnet table while liveness still works", async () => {
    await db.query(`DROP TABLE "${mainnet}"."CreditCost" CASCADE`);
    await unavailable("mainnet");
  }, 15_000);

  it.runIf(onSplitLayout)(
    "R9: ignores a dropped Preprod table while off",
    async () => {
      await db.query('DROP TABLE preprod."CreditCost" CASCADE');
      await ready();
    },
    15_000,
  );

  it.runIf(onSplitLayout)(
    "R4/R5: stays ready with absent, paused and open control rows",
    async () => {
      await db.query(`DELETE FROM shared.sync_metadata
      WHERE key IN ('network-pause:preprod', 'network-generation:preprod')`);
      await loadCore(true);
      await ready(true);
      const { default: prisma } = await import("@/lib/db/prisma");
      await prisma.syncMetadata.create({
        data: {
          key: "network-pause:preprod",
          cursorId: "paused",
          lastSyncedAt: new Date(),
        },
      });
      await ready(true);
      await prisma.syncMetadata.update({
        where: { key: "network-pause:preprod" },
        data: { cursorId: "open" },
      });
      await ready(true);
    },
    15_000,
  );

  it.runIf(onSplitLayout)(
    "R8: rejects a missing Preprod table when on",
    async () => {
      await loadCore(true);
      await db.query('DROP TABLE preprod."CreditCost" CASCADE');
      await unavailable("preprod");
    },
    15_000,
  );

  it.runIf(onSplitLayout)(
    "R8: rejects corrupt control without exposing helper guidance",
    async () => {
      await loadCore(true);
      const { default: prisma } = await import("@/lib/db/prisma");
      await prisma.syncMetadata.upsert({
        where: { key: "network-generation:preprod" },
        create: {
          key: "network-generation:preprod",
          cursorId: "not-a-number",
          lastSyncedAt: new Date(),
        },
        update: { cursorId: "not-a-number" },
      });
      expectCoreLog("warn", "Could not read the Preprod pause and generation");
      await unavailable("preprod_control");
    },
    15_000,
  );

  async function withReadLock(
    schema: string,
    table: string,
    work: () => Promise<void>,
  ) {
    const { auth } = await import("@/lib/auth");
    await auth.$context;
    const holder = new Client({ connectionString: copy.url });
    await holder.connect();
    try {
      await holder.query("BEGIN");
      await holder.query(
        `LOCK TABLE "${schema}"."${table}" IN ACCESS EXCLUSIVE MODE`,
      );
      await work();
    } finally {
      await holder.query("ROLLBACK").catch(() => {});
      await holder.end();
      await Promise.all(vi.mocked(pTimeout).mock.calls.map(([probe]) => probe));
    }
  }

  // Waits until PostgreSQL shows the reads stuck on the lock, then lets the
  // route's deadline pass.
  async function expireOnceBlocked(
    schema: string,
    table: string,
    reads: number,
  ) {
    await vi.waitFor(
      async () => {
        const { rows } = await db.query<{ waiting: number }>(
          `
          SELECT count(*)::int AS waiting FROM pg_locks
          WHERE database = (SELECT oid FROM pg_database WHERE datname = current_database())
            AND relation = $1::regclass AND NOT granted AND pid <> pg_backend_pid()
        `,
          [`"${schema}"."${table}"`],
        );
        expect(rows[0].waiting).toBe(reads);
      },
      { timeout: 10_000, interval: 20 },
    );
    expect(vi.mocked(pTimeout).mock.lastCall?.[1]).toMatchObject({
      milliseconds: 2_000,
    });
    for (const expire of deadlines.splice(0)) expire();
  }

  async function notReady(response: Response) {
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toEqual({
      error: "ServiceUnavailable",
      kind: "service_not_ready",
      message: "Service is not ready",
      meta: {
        timestamp: expect.any(String),
        requestId: expect.any(String),
        path: "/health/ready",
        method: "GET",
      },
    });
    const serialized = JSON.stringify({ body, headers: [...response.headers] });
    expect(serialized).not.toContain("ETIMEDOUT");
    expect(serialized).not.toContain(copy.name);
    const live = await request("/health");
    expect(live.status).toBe(200);
    expect((await live.json()).data).toEqual({ status: "ok" });
  }

  async function lockedRead(
    schema: string,
    table: string,
    probe: string,
    preprodOn = false,
  ) {
    if (preprodOn) await loadCore(true);
    const logs = expectCoreLog("warn", "Service is not ready");
    await withReadLock(schema, table, async () => {
      const response = request();
      await expireOnceBlocked(schema, table, 1);
      await notReady(await response);
      expect(logs[0]?.event).toMatchObject({ probe, code: "ETIMEDOUT" });
    });
    await ready(preprodOn);
  }

  it("counts a Mainnet readiness read that does not answer within 2000 ms as not ready", async () => {
    await lockedRead(mainnet, "CreditCost", "mainnet");
  }, 15_000);

  it("counts a shared readiness read that does not answer within 2000 ms as not ready", async () => {
    await lockedRead(shared, "sync_metadata", "shared");
  }, 15_000);

  it.runIf(onSplitLayout)(
    "counts a Preprod readiness read that does not answer within 2000 ms as not ready",
    async () => {
      await lockedRead("preprod", "CreditCost", "preprod", true);
    },
    15_000,
  );

  it("runs at most 2 readiness checks at once per instance", async () => {
    await ready();
    const logs = expectCoreLog("warn", "Service is not ready", 3);
    await withReadLock(mainnet, "CreditCost", async () => {
      const pending = Promise.all([request(), request()]);
      await expireOnceBlocked(mainnet, "CreditCost", 2);
      const responses = await pending;
      for (const response of responses) await notReady(response);
      for (const entry of logs) {
        expect(entry.event).toMatchObject({
          probe: "mainnet",
          code: "ETIMEDOUT",
        });
      }
      await notReady(await request());
      expect(logs.at(-1)?.event).toMatchObject({ probe: "in_flight" });
      const settled = vi
        .mocked(pTimeout)
        .mock.calls.slice(1)
        .map(([probe]) => probe.then(() => "settled"));
      const observed = db.query<{ waiting: number }>(
        `
        SELECT count(*)::int AS waiting FROM pg_locks
        WHERE database = (SELECT oid FROM pg_database WHERE datname = current_database())
          AND relation = $1::regclass AND NOT granted AND pid <> pg_backend_pid()
      `,
        [`"${mainnet}"."CreditCost"`],
      );
      expect(
        await Promise.all(
          settled.map((probe) =>
            Promise.race([probe, observed.then(() => "pending")]),
          ),
        ),
      ).toEqual(["pending", "pending"]);
      const { rows } = await observed;
      expect(rows[0].waiting).toBeLessThanOrEqual(2);
      const { createNetworkScope } = await import("@/lib/db/network-scope");
      await createNetworkScope("mainnet").sharedDb.syncMetadata.findFirst({
        select: { key: true },
      });
    });
    await ready();
  }, 15_000);
});
