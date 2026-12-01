import { randomBytes } from "node:crypto";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import placement from "../../prisma/network-tables.json" with { type: "json" };
import {
  type CatalogObject,
  qualified,
  quote,
  readSplitCatalog,
} from "../network-rehearsal/catalog.js";
import { summarizeTable } from "../network-rehearsal/checks.js";
import {
  type Connect,
  type PlanConfig,
  planPreprodReset,
  prismaModels,
  runPreprodReset,
  taggedSharedTables,
} from "./plan.js";

// A migrated database already split by `split-network-layout.sh`.
const databaseUrl = process.env.PREPROD_RESET_TEST_DATABASE_URL;
const HOST = "127.0.0.1";

const SPLIT = { shared: "shared", mainnet: "mainnet", preprod: "preprod" };
const PREFIX = "preprod:";
const CONFIG: PlanConfig = {
  schemas: SPLIT,
  keyPrefix: PREFIX,
  pauseKey: "network-pause:preprod",
  generationKey: "network-generation:preprod",
  purchaseDiffKey: "preprod:purchase-diff-sync:v2",
  taggedTables: taggedSharedTables(prismaModels()),
  settledTurnStatuses: ["COMPLETED", "FAILED", "CANCELLED"],
  lockTimeoutMs: 60_000,
};

/** A `pg` double that fails the test when a connection is opened. */
const noConnection: Connect = () => {
  throw new Error("a connection was opened");
};

async function refusal(
  args: string[],
  url: string | undefined,
  config: PlanConfig = CONFIG,
  connect: Connect = noConnection,
) {
  const lines: string[] = [];
  const out: string[] = [];
  const code = await runPreprodReset(args, url, config, {
    connect,
    log: (line) => out.push(line),
    error: (line) => lines.push(line),
  });
  return { code, lines, out };
}

describe("row 1, before any connection", () => {
  const url = `postgresql://fixture@${HOST}/fixture`;
  it.each([
    ["an unknown word", ["run", "--allow-host", HOST], url, /Usage/],
    ["no --allow-host", ["plan"], url, /Usage/],
    ["no URL", ["plan", "--allow-host", HOST], undefined, /PREPROD_RESET_URL/],
    [
      "a URL that is not PostgreSQL",
      ["plan", "--allow-host", HOST],
      `mysql://fixture@${HOST}/fixture`,
      /row 1 \(database URL\)/,
    ],
    [
      "a host not allowed",
      ["plan", "--allow-host", "elsewhere"],
      url,
      /row 1 \(database URL\)/,
    ],
    [
      "a pooled host",
      ["plan", "--allow-host", "branch-pooler.example"],
      "postgresql://fixture@branch-pooler.example/fixture",
      /row 1 \(database URL\)/,
    ],
  ])("refuses %s", async (_label, args, input, message) => {
    const { code, lines, out } = await refusal(args, input);
    expect(code).toBe(1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(message);
    expect(out).toEqual([]);
  });

  it("refuses today's layout, three equal names, before connecting", async () => {
    const { code, lines } = await refusal(["plan", "--allow-host", HOST], url, {
      ...CONFIG,
      schemas: { shared: "public", mainnet: "public", preprod: "public" },
    });
    expect(code).toBe(1);
    expect(lines).toEqual([expect.stringMatching(/^Refused at row 2 /)]);
  });

  it("refuses two equal names", async () => {
    const { lines } = await refusal(["plan", "--allow-host", HOST], url, {
      ...CONFIG,
      schemas: { ...SPLIT, preprod: "mainnet" },
    });
    expect(lines).toEqual([expect.stringMatching(/^Refused at row 2 /)]);
  });
});

describe("the tagged shared tables", () => {
  it("are every non-Network Prisma model with a network field, once", () => {
    const network: Record<string, string> = placement.network;
    const shared: Record<string, string> = placement.shared;
    const expected = Object.entries(prismaModels())
      .filter(
        ([model, { fields }]) =>
          !(model in network) && fields.some(({ name }) => name === "network"),
      )
      .map(([model, { fields }]) => ({
        table: shared[model],
        generations: fields.some(({ name }) => name === "preprodGeneration"),
      }));
    expect(expected.length).toBeGreaterThan(0);
    expect(CONFIG.taggedTables).toHaveLength(expected.length);
    expect(new Set(CONFIG.taggedTables.map(({ table }) => table)).size).toBe(
      expected.length,
    );
    expect(CONFIG.taggedTables).toEqual(expect.arrayContaining(expected));
  });
});

describe.skipIf(!databaseUrl)(
  "the Preprod reset plan on a split database",
  () => {
    const prefix = `preprod_reset_${randomBytes(5).toString("hex")}`;
    const template = `${prefix}_seed`;
    const databases = new Set<string>();
    let base: URL;
    let admin: Client;
    let output: string;
    let database: string;
    let statements: string[];

    function url(name: string) {
      const result = new URL(base);
      result.pathname = `/${name}`;
      return result.href;
    }

    async function withDatabase<T>(
      name: string,
      run: (db: Client) => Promise<T>,
    ) {
      const db = new Client(url(name));
      await db.connect();
      try {
        return await run(db);
      } finally {
        await db.end();
      }
    }

    const sql = (run: string) => withDatabase(database, (db) => db.query(run));

    /** A real client that records every statement the plan sends. */
    function recording(
      onQuery?: (text: string, db: Client) => Promise<void>,
    ): Connect {
      return (target) => {
        const db = new Client({
          connectionString: target,
          options: "-c timezone=UTC",
        });
        return {
          connect: () => db.connect(),
          end: () => db.end(),
          query: (async (text: string, values?: unknown[]) => {
            statements.push(text);
            const result = await db.query(text, values);
            await onQuery?.(text, db);
            return result;
          }) as Client["query"],
        };
      };
    }

    async function plan(config: PlanConfig = CONFIG, connect = recording()) {
      return planPreprodReset(
        { ...config, url: url(database), outputDir: output },
        connect,
      );
    }

    async function refused(config: PlanConfig = CONFIG, connect = recording()) {
      const error = await plan(config, connect).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(Error);
      await expect(access(join(output, "plan.json"))).rejects.toThrow();
      return (error as Error).message;
    }

    /** Hostile rows: Mainnet rows with the ids of Preprod rows, look-alike keys. */
    async function seed(db: Client) {
      await db.query(`
      INSERT INTO shared."user"(id, name, email, "emailVerified", "createdAt", "updatedAt")
        VALUES ('plan-user', 'Plan', 'plan@example.invalid', false, now(), now());
      INSERT INTO shared.workspace(id, "updatedAt", "userId")
        VALUES ('00000000-0000-4000-8000-000000000051', now(), 'plan-user');
      INSERT INTO shared.task(id, "updatedAt", name, "workspaceId")
        VALUES ('plan-task', now(), 'Plan', '00000000-0000-4000-8000-000000000051');
      INSERT INTO shared.soko_bot(id, "updatedAt", "workspaceId")
        VALUES ('00000000-0000-4000-8000-000000000052', now(), '00000000-0000-4000-8000-000000000051');
    `);
      for (const schema of ["mainnet", "preprod"]) {
        const s = quote(schema);
        await db.query(`
        INSERT INTO ${s}."AgentPricing"(id, "updatedAt", "pricingType") VALUES ('plan-pricing', now(), 'FREE');
        INSERT INTO ${s}."Agent"(id, "updatedAt", "blockchainIdentifier", name, "lastUptimeCheck",
          "uptimeCount", "uptimeCheckCount", "pricingId", "isShown")
          VALUES ('plan-agent', now(), 'plan-agent', 'Plan', now(), 1, 1, 'plan-pricing', true);
        INSERT INTO ${s}."Transaction"(id, amount, "userId", "updatedAt")
          VALUES ('plan-transaction', 1, 'plan-user', now());
        INSERT INTO ${s}."Job"(id, "updatedAt", "agentId", "agentJobId", "jobType", "workspaceId")
          VALUES ('plan-job', now(), 'plan-agent', 'plan-agent-job', 'FREE', '00000000-0000-4000-8000-000000000051');
      `);
      }
      // Mainnet holds more of each, so a count read from Mainnet differs.
      await db.query(`
      INSERT INTO mainnet."Transaction"(id, amount, "userId", "updatedAt")
        VALUES ('plan-transaction-2', 1, 'plan-user', now());
      INSERT INTO mainnet."Job"(id, "updatedAt", "agentId", "agentJobId", "jobType", "workspaceId")
        VALUES ('plan-job-2', now(), 'plan-agent', 'plan-agent-job-2', 'FREE', '00000000-0000-4000-8000-000000000051');
      INSERT INTO mainnet.task_payment_claim(id, "updatedAt", network, "blockchainIdentifier", "purchasePayload", "transactionId", status)
        VALUES ('plan-claim', now(), 'mainnet', 'plan-chain', '{}', 'plan-transaction', 'PENDING'),
          ('plan-claim-2', now(), 'mainnet', 'plan-chain-2', '{}', 'plan-transaction-2', 'PENDING');
      INSERT INTO shared."taskEvent"(id, "updatedAt", "createdAt", "taskId", network)
        VALUES ('plan-event-mainnet', now(), '2026-01-01', 'plan-task', 'mainnet'),
          ('plan-event-preprod', now(), '2026-01-01', 'plan-task', 'preprod');
      DELETE FROM shared.history;
      INSERT INTO shared.history(id, kind, "entityId", title, status, "sortAt", network)
        SELECT 'plan-history-' || n, (enum_range(NULL::shared."HistoryKind"))[1], 'plan-entity-' || n, 'Plan', 'x', now(),
          CASE WHEN n = 1 THEN 'preprod' ELSE 'mainnet' END
        FROM generate_series(1, 3) n;
      INSERT INTO shared.soko_bot_turn(id, "updatedAt", "sokoBotId", "workspaceId", source, "clientTurnId",
          "userMessage", "capabilityNames", "deadlineAt", network, "preprodGeneration", status)
        SELECT ('00000000-0000-4000-8000-0000000001' || lpad(n::text, 2, '0'))::uuid, now(),
          '00000000-0000-4000-8000-000000000052', '00000000-0000-4000-8000-000000000051', 'CHAT',
          'plan-turn-' || n, 'x', '{}', now(), network, generation, status::shared."SokoBotTurnStatus"
        FROM (VALUES (1, 'preprod', 2, 'COMPLETED'), (2, 'preprod', 3, 'FAILED'),
          (3, 'preprod', 3, 'CANCELLED'), (4, 'mainnet', NULL, 'RUNNING')) v(n, network, generation, status);
      INSERT INTO shared.sync_metadata(id, key, "lastSyncedAt", "updatedAt") VALUES
        ('plan-sync-1', 'preprod:agents-sync-metadata:dynamic-pricing-v1', now(), now()),
        ('plan-sync-2', 'preprod:cardano-v2-rail-readiness', now(), now()),
        ('plan-sync-3', 'preprodx:other', now(), now()),
        ('plan-sync-4', 'mainnet-preprod:other', now(), now());
      INSERT INTO shared."Lock"(id, "updatedAt", key, "isLocked", "lockedAt") VALUES
        ('plan-lock-1', now(), 'preprod:jobs-sync', true, now()),
        ('plan-lock-2', now(), 'preprod:jobs-sync-expired', true, now() - interval '2 hours'),
        ('plan-lock-3', now(), 'preprodx:jobs-sync', true, now());
    `);
    }

    beforeAll(async () => {
      base = new URL(databaseUrl ?? "");
      output = await mkdtemp(join(tmpdir(), "preprod-reset-plan-"));
      admin = new Client(url("postgres"));
      await admin.connect();
      await admin.query(
        `CREATE DATABASE ${quote(template)} TEMPLATE ${quote(decodeURIComponent(base.pathname.slice(1)))}`,
      );
      databases.add(template);
      await withDatabase(template, seed);
    }, 60_000);

    beforeEach(async () => {
      database = `${prefix}_${randomBytes(3).toString("hex")}`;
      await admin.query(
        `CREATE DATABASE ${quote(database)} TEMPLATE ${quote(template)}`,
      );
      databases.add(database);
      statements = [];
      await rm(output, { force: true, recursive: true });
    }, 30_000);

    afterEach(async () => {
      for (const name of [...databases].filter((name) => name !== template)) {
        await admin.query(
          `DROP DATABASE IF EXISTS ${quote(name)} WITH (FORCE)`,
        );
        databases.delete(name);
      }
    }, 30_000);

    afterAll(async () => {
      try {
        for (const name of databases)
          await admin.query(
            `DROP DATABASE IF EXISTS ${quote(name)} WITH (FORCE)`,
          );
      } finally {
        await admin?.end();
        if (output) await rm(output, { force: true, recursive: true });
      }
    }, 30_000);

    async function chargeRows() {
      const { rows } = await sql(
        `SELECT (SELECT count(*) FROM mainnet.task_event_charge)::int + (SELECT count(*) FROM preprod.task_event_charge)::int AS rows`,
      );
      return rows[0].rows;
    }

    it("refuses a missing schema and sends nothing after the refusal", async () => {
      const message = await refused({
        ...CONFIG,
        schemas: { ...SPLIT, preprod: "preprod_absent" },
      });
      expect(message).toMatch(/^Refused at row 2 .*preprod_absent/);
      expect(statements).toHaveLength(1);
      expect(statements[0]).toMatch(/pg_namespace/);
    });

    it("confirms both schemas by the CHECK and leaves no row", async () => {
      await plan();
      expect(
        statements.filter((text) => text.startsWith("INSERT")),
      ).toHaveLength(2);
      expect(statements.filter((text) => text === "ROLLBACK")).toHaveLength(2);
      expect(await chargeRows()).toBe(0);
    });

    it("refuses Mainnet's and Preprod's schemas swapped by name", async () => {
      // The CHECK literals are what identify a schema: swapping the names
      // is the same as swapping the literals.
      const message = await refused({
        ...CONFIG,
        schemas: { ...SPLIT, mainnet: "preprod", preprod: "mainnet" },
      });
      expect(message).toMatch(/^Refused at row 3 /);
      expect(await chargeRows()).toBe(0);
    });

    it("refuses when the two CHECK literals are swapped", async () => {
      await sql(`
      ALTER TABLE preprod.task_event_charge DROP CONSTRAINT task_event_charge_network_check;
      ALTER TABLE preprod.task_event_charge ADD CONSTRAINT task_event_charge_network_check CHECK (network = 'mainnet');
      ALTER TABLE mainnet.task_event_charge DROP CONSTRAINT task_event_charge_network_check;
      ALTER TABLE mainnet.task_event_charge ADD CONSTRAINT task_event_charge_network_check CHECK (network = 'preprod');
    `);
      expect(await refused()).toMatch(/^Refused at row 3 /);
      expect(await chargeRows()).toBe(0);
    });

    it("refuses Preprod's schema without the CHECK", async () => {
      await sql(
        "ALTER TABLE preprod.task_event_charge DROP CONSTRAINT task_event_charge_network_check",
      );
      expect(await refused()).toMatch(/^Refused at row 3 /);
      expect(await chargeRows()).toBe(0);
    });

    it("refuses Mainnet's schema without the CHECK", async () => {
      await sql(
        "ALTER TABLE mainnet.task_event_charge DROP CONSTRAINT task_event_charge_network_check",
      );
      expect(await refused()).toMatch(/^Refused at row 4 /);
      expect(await chargeRows()).toBe(0);
    });

    it("refuses a table only in the catalog, and one only in the list", async () => {
      await sql("CREATE TABLE preprod.plan_extra (id int)");
      expect(await refused()).toMatch(
        /^Refused at row 5 .*only in the catalog: plan_extra;/,
      );
      await rm(output, { force: true, recursive: true });
      await sql(
        'DROP TABLE preprod.plan_extra; DROP TABLE preprod."_AgentTag"',
      );
      expect(await refused()).toMatch(
        /^Refused at row 5 .*only in the catalog: none; only in network-tables.json: _AgentTag/,
      );
    });

    it("refuses a key from shared into Preprod, and accepts one inside Preprod", async () => {
      await sql(`
      ALTER TABLE preprod."Tag" ADD CONSTRAINT plan_inner FOREIGN KEY (id) REFERENCES preprod."Tag"(id);
      ALTER TABLE preprod."Category" ADD CONSTRAINT plan_inner_2 FOREIGN KEY (id) REFERENCES preprod."Category"(id);
    `);
      await plan();
      await rm(output, { force: true, recursive: true });
      await sql(
        `ALTER TABLE shared.task ADD CONSTRAINT plan_outer FOREIGN KEY ("id") REFERENCES preprod."Job"(id) NOT VALID`,
      );
      expect(await refused()).toMatch(
        /^Refused at row 6 .*shared\.task \(id\) -> preprod\."Job"/,
      );
    });

    it.each([
      ["open at 3", [["open"], ["3"]], { state: "open", generation: 3 }],
      ["paused at 3", [["paused"], ["3"]], { state: "paused", generation: 3 }],
      ["no pause row", [null, ["3"]], { state: "paused", generation: 3 }],
      ["no generation row", [["open"], null], { state: "open", generation: 0 }],
    ] as const)(
      "reads the control: %s",
      async (_label, [pause, generation], expected) => {
        const rows = [
          pause &&
            `('plan-pause', '${CONFIG.pauseKey}', '${pause[0]}', now(), now())`,
          generation &&
            `('plan-generation', '${CONFIG.generationKey}', '${generation[0]}', now(), now())`,
        ].filter(Boolean);
        await sql(
          `INSERT INTO shared.sync_metadata(id, key, "cursorId", "lastSyncedAt", "updatedAt") VALUES ${rows.join(", ")}`,
        );
        expect((await plan()).control).toEqual(expected);
      },
    );

    it("refuses a generation that is not a count", async () => {
      await sql(
        `INSERT INTO shared.sync_metadata(id, key, "cursorId", "lastSyncedAt", "updatedAt")
        VALUES ('plan-generation', '${CONFIG.generationKey}', 'x', now(), now())`,
      );
      expect(await refused()).toMatch(/^Refused at row 7 /);
    });

    it("counts only Preprod's rows, per table, generation and key", async () => {
      const result = await plan();
      const rows = Object.fromEntries(
        result.preprodTables.map(({ table, rows }) => [table, rows]),
      );
      expect(result.preprodTables.map(({ table }) => table).sort()).toEqual(
        [
          ...Object.values(placement.network),
          ...placement.networkJoinTables,
        ].sort(),
      );
      expect(rows).toMatchObject({
        Agent: 1,
        AgentPricing: 1,
        Transaction: 1,
        Job: 1,
        task_payment_claim: 0,
      });
      const tagged = Object.fromEntries(
        result.taggedSharedRows.map((entry) => [entry.table, entry]),
      );
      expect(tagged.taskEvent).toEqual({ table: "taskEvent", rows: 1 });
      expect(tagged.history).toEqual({ table: "history", rows: 1 });
      expect(tagged.soko_bot_turn).toEqual({
        table: "soko_bot_turn",
        rows: 3,
        byGeneration: [
          { generation: 2, rows: 1 },
          { generation: 3, rows: 2 },
        ],
      });
      // `preprodx:other` and `mainnet-preprod:other` do not start with `preprod:`.
      expect(result.syncMetadataKeys).toEqual([
        "preprod:agents-sync-metadata:dynamic-pricing-v1",
        "preprod:cardano-v2-rail-readiness",
      ]);
      expect(result.locks).toEqual([
        { key: "preprod:jobs-sync", state: "held" },
        { key: "preprod:jobs-sync-expired", state: "expired" },
      ]);
    });

    async function claim(id: string, status: string) {
      await sql(`
      INSERT INTO preprod."Transaction"(id, amount, "userId", "updatedAt")
        VALUES ('${id}-transaction', 1, 'plan-user', now());
      INSERT INTO preprod.task_payment_claim(id, "updatedAt", network, "blockchainIdentifier", "purchasePayload", "transactionId", status)
        VALUES ('${id}', now(), 'preprod', '${id}-chain', '{}', '${id}-transaction', '${status}');
    `);
    }

    it("says no to both while one claim is PENDING", async () => {
      await claim("plan-claim", "PENDING");
      const { switchOff, reopening } = await plan();
      expect(switchOff).toMatchObject({ claims: 1, mayGoOff: false });
      expect(switchOff.claimsByStatus).toEqual([
        { status: "PENDING", rows: 1 },
      ]);
      expect(reopening.pauseMayBeLifted).toBe(false);
    });

    it("says no while only PURCHASED and REFUNDED claims remain", async () => {
      await claim("plan-claim", "PURCHASED");
      await claim("plan-claim-2", "REFUNDED");
      const { switchOff, reopening } = await plan();
      expect(switchOff).toMatchObject({
        claims: 2,
        liveTurns: 0,
        mayGoOff: false,
      });
      expect(reopening.pauseMayBeLifted).toBe(false);
    });

    it("says no while a Preprod turn is in any status not settled", async () => {
      const { rows } = await sql(
        `SELECT unnest(enum_range(NULL::shared."SokoBotTurnStatus"))::text AS status`,
      );
      const live = rows
        .map(({ status }) => status as string)
        .filter((status) => !CONFIG.settledTurnStatuses.includes(status));
      expect(live.length).toBeGreaterThan(0);
      await sql(`
      DELETE FROM preprod."Job"; DELETE FROM preprod."Transaction";
      DELETE FROM preprod."Agent"; DELETE FROM preprod."AgentPricing";
    `);
      for (const status of live) {
        await sql(
          `UPDATE shared.soko_bot_turn SET status = '${status}' WHERE "clientTurnId" = 'plan-turn-1'`,
        );
        await rm(output, { force: true, recursive: true });
        const { switchOff } = await plan();
        expect(switchOff).toMatchObject({
          claims: 0,
          liveTurns: 1,
          mayGoOff: false,
        });
      }
    });

    it("says yes to both on an empty Preprod", async () => {
      await sql(`
      DELETE FROM preprod."Job"; DELETE FROM preprod."Transaction";
      DELETE FROM preprod."Agent"; DELETE FROM preprod."AgentPricing";
    `);
      const result = await plan();
      expect(result.switchOff).toMatchObject({
        claims: 0,
        liveTurns: 0,
        mayGoOff: true,
      });
      expect(result.reopening.pauseMayBeLifted).toBe(true);
      const written = JSON.parse(
        await readFile(join(output, "plan.json"), "utf8"),
      );
      expect(written).toEqual(result);
      expect(await readFile(join(output, "plan.md"), "utf8")).toMatch(
        /The switch may go off: yes/,
      );
    });

    it("reads every count in the one read-only snapshot", async () => {
      await plan();
      const snapshotStart = statements.indexOf(
        "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
      );
      const end = statements.lastIndexOf("COMMIT");
      expect(snapshotStart).toBeGreaterThan(0);
      expect(end).toBe(statements.length - 1);
      const counts = statements
        .map((text, index) => [text, index] as const)
        .filter(([text]) => text.includes("count(*)"));
      expect(counts.length).toBeGreaterThan(30);
      for (const [, index] of counts) {
        expect(index).toBeGreaterThan(snapshotStart);
        expect(index).toBeLessThan(end);
      }
      const between = statements.slice(snapshotStart + 1, end);
      expect(
        between.some((text) => /^(BEGIN|COMMIT|ROLLBACK)/.test(text)),
      ).toBe(false);
      expect(
        statements.filter((text) => text.startsWith("BEGIN")),
      ).toHaveLength(3);
    });

    it("holds the snapshot read-only: an UPDATE inside it fails with 25006", async () => {
      let state: unknown;
      const message = await refused(
        CONFIG,
        recording(async (text, db) => {
          if (text !== "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
            return;
          state = await db
            .query(`UPDATE shared.task SET name = name WHERE id = 'plan-task'`)
            .then(
              () => "updated",
              (error: { code?: string }) => error.code,
            );
        }),
      );
      expect(state).toBe("25006");
      // The failed UPDATE aborts the snapshot, so no plan follows.
      expect(message).toMatch(/^Refused at row /);
    });

    it("writes no plan when a count fails in the middle of the snapshot", async () => {
      const holder = new Client(url(database));
      await holder.connect();
      try {
        await holder.query("BEGIN");
        await holder.query(`LOCK TABLE preprod."Tag" IN ACCESS EXCLUSIVE MODE`);
        const message = await refused();
        // Any SQLSTATE of class 55 (lock not available); no server text.
        expect(message).toMatch(
          /^Refused at row 8 \(count of preprod\.Tag\): statement failed \[55...\]$/,
        );
        expect(statements).not.toContain("COMMIT");
      } finally {
        await holder.query("ROLLBACK");
        await holder.end();
      }
    }, 30_000);

    it("changes no row and no catalog entry of the three schemas", async () => {
      async function state() {
        return withDatabase(database, async (db) => {
          await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
          try {
            const catalog = await readSplitCatalog(db);
            const tables: Record<string, unknown> = {};
            for (const row of catalog.filter(
              ({ kind, schema }) =>
                ["table", "partitioned table"].includes(kind) &&
                ["shared", "mainnet", "preprod"].includes(schema),
            ) as CatalogObject[]) {
              tables[qualified(row.schema, row.name)] = await summarizeTable(
                db,
                row,
              );
            }
            return { catalog, tables };
          } finally {
            await db.query("ROLLBACK");
          }
        });
      }
      const before = await state();
      await plan();
      const after = await state();
      expect(Object.keys(before.tables).length).toBeGreaterThan(100);
      expect(after).toEqual(before);
    }, 60_000);

    it("prints the verdicts only after a plan was written", async () => {
      const out: string[] = [];
      const code = await runPreprodReset(
        ["plan", "--allow-host", HOST, "--output-dir", output],
        url(database),
        CONFIG,
        { log: (line) => out.push(line), error: (line) => out.push(line) },
      );
      expect(code).toBe(0);
      expect(out[0]).toMatch(/^The switch may go off: /);
      await access(join(output, "plan.json"));
    });
  },
);
