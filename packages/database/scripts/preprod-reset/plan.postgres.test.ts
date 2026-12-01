import { randomBytes } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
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
  countedRelations,
  markdownText,
  type Plan,
  type PlanConfig,
  PlanRefusal,
  planPreprodReset,
  prismaModels,
  publish,
  runPreprodReset,
  taggedNetworkTables,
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
  networkTaggedTables: taggedNetworkTables(prismaModels()),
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
  const code = await runPreprodReset(args, url, () => config, {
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
    [
      "a host spelled with percent-encoding",
      ["plan", "--allow-host", "127.0.0.%31"],
      "postgresql://fixture@127.0.0.%31/fixture",
      /row 1 \(database URL\): Spell the database host without percent-encoding/,
    ],
  ])("refuses %s", async (_label, args, input, message) => {
    const { code, lines, out } = await refusal(args, input);
    expect(code).toBe(1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(message);
    expect(out).toEqual([]);
  });

  it("refuses a driver that cannot be built inside row 1", async () => {
    const { lines } = await refusal(
      ["plan", "--allow-host", HOST],
      url,
      CONFIG,
      () => {
        throw new TypeError("cannot build");
      },
    );
    expect(lines).toEqual([
      "Refused at row 1 (connection): no complete answer",
    ]);
  });

  it("refuses Core's settings that cannot be read, in one line", async () => {
    const lines: string[] = [];
    const code = await runPreprodReset(
      ["plan", "--allow-host", HOST],
      url,
      () => {
        throw new Error("invalid");
      },
      {
        connect: noConnection,
        log: (line) => lines.push(line),
        error: (line) => lines.push(line),
      },
    );
    expect(code).toBe(1);
    expect(lines).toEqual([
      "Refused at row 2 (Core's settings): they could not be read",
    ]);
  });

  it("reads Core's settings only after row 1 passed", async () => {
    let loaded = false;
    const code = await runPreprodReset(
      ["run"],
      url,
      () => {
        loaded = true;
        return CONFIG;
      },
      { connect: noConnection, log: () => undefined, error: () => undefined },
    );
    expect(code).toBe(1);
    expect(loaded).toBe(false);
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

describe("names in a refusal and in the report", () => {
  it("are one line in a refusal", () => {
    const { message } = new PlanRefusal(5, "a\ncheck", "plan_x\nline |`");
    expect(message).toBe(
      "Refused at row 5 (a\\u000acheck): plan_x\\u000aline\\u2028|`",
    );
  });

  it("are literal Markdown text in the report", () => {
    expect(markdownText("preprod:a|b`*_[x]<y>~#&\\\n")).toBe(
      "preprod:a\\|b\\`\\*\\_\\[x\\]\\<y\\>\\~\\#\\&\\\\\\\\u000a",
    );
  });
});

describe("publication", () => {
  let output: string;
  beforeEach(async () => {
    output = join(
      await mkdtemp(join(tmpdir(), "preprod-reset-publish-")),
      "out",
    );
  });
  afterEach(async () => {
    await rm(join(output, ".."), { force: true, recursive: true });
  });

  it("leaves nothing new when the second file fails", async () => {
    let calls = 0;
    const failing = (async (...args: Parameters<typeof writeFile>) => {
      calls += 1;
      if (calls === 2) throw new Error("no space");
      return writeFile(...args);
    }) as typeof writeFile;
    await expect(
      publish(
        output,
        "run-1",
        [
          ["plan.json", "{}"],
          ["plan.md", "#"],
        ],
        failing,
      ),
    ).rejects.toThrow();
    await expect(access(output)).rejects.toThrow();
    await mkdir(output);
    await writeFile(join(output, "keep"), "");
    calls = 0;
    await expect(
      publish(
        output,
        "run-2",
        [
          ["plan.json", "{}"],
          ["plan.md", "#"],
        ],
        failing,
      ),
    ).rejects.toThrow();
    expect(await readdir(output)).toEqual(["keep"]);
  });

  it("makes both files visible together under the run's name", async () => {
    const directory = await publish(output, "run-1", [
      ["plan.json", "{}"],
      ["plan.md", "#"],
    ]);
    expect(directory).toBe(join(output, "run-1"));
    expect(await readdir(output)).toEqual(["run-1"]);
    expect((await readdir(directory)).sort()).toEqual(["plan.json", "plan.md"]);
  });
});

describe("the tagged tables", () => {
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

  it("of the Networks are every Network model with a network field", () => {
    const network: Record<string, string> = placement.network;
    expect(CONFIG.networkTaggedTables).toEqual(
      Object.entries(prismaModels())
        .filter(
          ([model, { fields }]) =>
            model in network && fields.some(({ name }) => name === "network"),
        )
        .map(([model]) => network[model])
        .sort(),
    );
    expect(CONFIG.networkTaggedTables).toContain("task_event_charge");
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

    function url(name: string, user?: string) {
      const result = new URL(base);
      result.pathname = `/${name}`;
      if (user) {
        result.username = user;
        result.password = "";
      }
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

    interface Hooks {
      /** Runs before the statement is sent; `skip` answers it without sending. */
      before?: (text: string, db: Client) => Promise<"skip" | undefined>;
      after?: (text: string, db: Client) => Promise<void>;
    }

    /** A real client that records every statement the plan sends. */
    function recording(hooks: Hooks = {}, target?: string): Connect {
      return (guarded) => {
        const db = new Client({
          connectionString: target ?? guarded,
          application_name: "preprod-reset-plan-test",
          options: "-c timezone=UTC",
        });
        db.on("error", () => undefined);
        return {
          connect: () => db.connect(),
          end: () => db.end(),
          query: (async (text: string, values?: unknown[]) => {
            if ((await hooks.before?.(text, db)) === "skip")
              return { rows: [] };
            statements.push(text);
            const result = await db.query(text, values);
            await hooks.after?.(text, db);
            return result;
          }) as Client["query"],
        };
      };
    }

    async function plan(
      config: PlanConfig = CONFIG,
      connect = recording(),
      write?: typeof writeFile,
    ) {
      return planPreprodReset(
        { ...config, url: url(database), outputDir: output },
        connect,
        write,
      );
    }

    /** Refused, and nothing new in the output directory. */
    async function refused(config: PlanConfig = CONFIG, connect = recording()) {
      const before = await readdir(output).catch(() => undefined);
      const error = await plan(config, connect).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(PlanRefusal);
      expect(await readdir(output).catch(() => undefined)).toEqual(before);
      return (error as Error).message;
    }

    async function written(run: string) {
      return {
        json: JSON.parse(
          await readFile(join(output, run, "plan.json"), "utf8"),
        ) as Plan,
        markdown: await readFile(join(output, run, "plan.md"), "utf8"),
      };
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

    const emptyPreprod = () =>
      sql(`
      DELETE FROM preprod."Job"; DELETE FROM preprod."Transaction";
      DELETE FROM preprod."Agent"; DELETE FROM preprod."AgentPricing";
    `);

    it("refuses a missing schema and sends nothing after the refusal", async () => {
      const message = await refused({
        ...CONFIG,
        schemas: { ...SPLIT, preprod: "preprod_absent" },
      });
      expect(message).toMatch(/^Refused at row 2 .*preprod_absent/);
      expect(statements).toHaveLength(1);
      expect(statements[0]).toMatch(/pg_namespace/);
    });

    it("decides both schemas' identity from the catalog and writes nothing", async () => {
      await plan();
      expect(
        statements.filter((text) =>
          /^\s*(INSERT|UPDATE|DELETE|TRUNCATE|MERGE|COPY|ROLLBACK)/i.test(text),
        ),
      ).toEqual([]);
      expect(
        statements.filter((text) => text.includes("pg_get_constraintdef")),
      ).toHaveLength(2);
    });

    it("refuses Mainnet's and Preprod's schemas swapped by name", async () => {
      expect(
        await refused({
          ...CONFIG,
          schemas: { ...SPLIT, mainnet: "preprod", preprod: "mainnet" },
        }),
      ).toMatch(/^Refused at row 3 .*not the approved definition for preprod/);
    });

    it.each([
      [
        "the two CHECK literals swapped",
        `ALTER TABLE preprod.task_event_charge DROP CONSTRAINT task_event_charge_network_check;
         ALTER TABLE preprod.task_event_charge ADD CONSTRAINT task_event_charge_network_check CHECK (network = 'mainnet');
         ALTER TABLE mainnet.task_event_charge DROP CONSTRAINT task_event_charge_network_check;
         ALTER TABLE mainnet.task_event_charge ADD CONSTRAINT task_event_charge_network_check CHECK (network = 'preprod');`,
        /^Refused at row 3 .*not the approved definition for preprod$/,
      ],
      [
        "Preprod's CHECK missing",
        "ALTER TABLE preprod.task_event_charge DROP CONSTRAINT task_event_charge_network_check",
        /^Refused at row 3 .*: 0 constraints named task_event_charge_network_check in the schema$/,
      ],
      [
        "Mainnet's CHECK missing",
        "ALTER TABLE mainnet.task_event_charge DROP CONSTRAINT task_event_charge_network_check",
        /^Refused at row 4 .*: 0 constraints named task_event_charge_network_check in the schema$/,
      ],
      [
        "Preprod's CHECK not validated",
        `ALTER TABLE preprod.task_event_charge DROP CONSTRAINT task_event_charge_network_check;
         ALTER TABLE preprod.task_event_charge ADD CONSTRAINT task_event_charge_network_check CHECK (network = 'preprod') NOT VALID;`,
        /^Refused at row 3 .*is not validated$/,
      ],
      [
        "Mainnet's CHECK not validated",
        `ALTER TABLE mainnet.task_event_charge DROP CONSTRAINT task_event_charge_network_check;
         ALTER TABLE mainnet.task_event_charge ADD CONSTRAINT task_event_charge_network_check CHECK (network = 'mainnet') NOT VALID;`,
        /^Refused at row 4 .*is not validated$/,
      ],
      [
        "Preprod's CHECK admitting both tags",
        `ALTER TABLE preprod.task_event_charge DROP CONSTRAINT task_event_charge_network_check;
         ALTER TABLE preprod.task_event_charge ADD CONSTRAINT task_event_charge_network_check CHECK (network IN ('preprod', 'mainnet'));`,
        /^Refused at row 3 .*not the approved definition for preprod$/,
      ],
      [
        "the constraint on another table of the schema",
        `ALTER TABLE preprod.task_event_charge DROP CONSTRAINT task_event_charge_network_check;
         ALTER TABLE preprod."Tag" ADD CONSTRAINT task_event_charge_network_check CHECK (id <> '');`,
        /^Refused at row 3 .*task_event_charge_network_check is not on preprod\.task_event_charge$/,
      ],
      [
        "the name on a constraint that is not a CHECK",
        `ALTER TABLE preprod.task_event_charge DROP CONSTRAINT task_event_charge_network_check;
         ALTER TABLE preprod.task_event_charge ADD CONSTRAINT task_event_charge_network_check UNIQUE ("taskEventId", network);`,
        /^Refused at row 3 .*is not a CHECK$/,
      ],
      [
        "a Preprod row tagged mainnet",
        `INSERT INTO preprod.task_payment_claim(id, "updatedAt", network, "blockchainIdentifier", "purchasePayload", "transactionId", status)
           VALUES ('plan-claim-tagged', now(), 'mainnet', 'plan-chain', '{}', 'plan-transaction', 'PENDING')`,
        /^Refused at row 3 \(Preprod schema tags of task_payment_claim\): preprod\.task_payment_claim holds 1 rows tagged mainnet$/,
      ],
      [
        "a Mainnet row tagged preprod",
        `INSERT INTO mainnet."Transaction"(id, amount, "userId", "updatedAt") VALUES ('plan-transaction-3', 1, 'plan-user', now());
         INSERT INTO mainnet.task_payment_claim(id, "updatedAt", network, "blockchainIdentifier", "purchasePayload", "transactionId", status)
           VALUES ('plan-claim-tagged', now(), 'preprod', 'plan-chain-3', '{}', 'plan-transaction-3', 'PENDING')`,
        /^Refused at row 4 \(Mainnet schema tags of task_payment_claim\): mainnet\.task_payment_claim holds 1 rows tagged preprod$/,
      ],
      [
        "a Preprod table with a network column not in the list",
        `ALTER TABLE preprod."Tag" ADD COLUMN network text`,
        /^Refused at row 3 .*only in the catalog: Tag;/,
      ],
      [
        "a Mainnet table with a network column not in the list",
        `ALTER TABLE mainnet."Tag" ADD COLUMN network text`,
        /^Refused at row 4 .*only in the catalog: Tag;/,
      ],
    ])("refuses identity with %s", async (_label, change, message) => {
      await sql(change);
      expect(await refused()).toMatch(message);
    });

    it.each([
      [
        "a descendant in another schema",
        `CREATE TABLE shared.plan_child () INHERITS (preprod."Tag")`,
        /^Refused at row 5 \(inheritance\): .*preprod\."Tag" with shared\.plan_child$/,
      ],
      [
        "an ancestor in another schema",
        `CREATE TABLE shared.plan_parent (); ALTER TABLE preprod."Tag" INHERIT shared.plan_parent`,
        /^Refused at row 5 \(inheritance\): .*preprod\."Tag" with shared\.plan_parent$/,
      ],
    ])("refuses a counted table with %s", async (_label, change, message) => {
      await sql(change);
      expect(await refused()).toMatch(message);
    });

    it("refuses a table only in the catalog, named on one line", async () => {
      await sql(`CREATE TABLE preprod."plan_extra\nline|x" (id int)`);
      const message = await refused();
      expect(message).toBe(
        "Refused at row 5 (Preprod table list): only in the catalog: plan_extra\\u000aline|x; only in network-tables.json: none",
      );
    });

    it("refuses a required table that is missing, naming it", async () => {
      await sql('DROP TABLE preprod."jobPurchase" CASCADE');
      expect(await refused()).toMatch(
        /^Refused at row 13 \(lock of preprod\.jobPurchase\): statement failed \[42P01\]$/,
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

    it("refuses a configured shared schema that the Networks' keys do not reference", async () => {
      const copies = countedRelations(CONFIG)
        .filter(({ schema }) => schema === "shared")
        .map(
          ({ table }) =>
            `CREATE TABLE plan_stale.${quote(table)} (LIKE shared.${quote(table)} INCLUDING ALL);`,
        );
      await sql(`CREATE SCHEMA plan_stale; ${copies.join("\n")}`);
      expect(
        await refused({
          ...CONFIG,
          schemas: { ...SPLIT, shared: "plan_stale" },
        }),
      ).toMatch(
        /^Refused at row 6 \(keys into shared\): a Network's key references a schema other than plan_stale: /,
      );
    });

    it("refuses a Network with no key into shared", async () => {
      await sql(`
        DO $$ DECLARE k record; BEGIN
          FOR k IN SELECT con.conname, cl.relname FROM pg_constraint con
            JOIN pg_class cl ON cl.oid = con.conrelid JOIN pg_class p ON p.oid = con.confrelid
            WHERE con.contype = 'f' AND cl.relnamespace = 'mainnet'::regnamespace
              AND p.relnamespace = 'shared'::regnamespace
          LOOP EXECUTE format('ALTER TABLE mainnet.%I DROP CONSTRAINT %I', k.relname, k.conname); END LOOP;
        END $$`);
      expect(await refused()).toBe(
        "Refused at row 6 (keys into shared): mainnet has no key into shared",
      );
    });

    it.each([
      [
        "a shared table gains a network column",
        `ALTER TABLE shared.workspace ADD COLUMN network text`,
        /only in the catalog: workspace;/,
      ],
      [
        "a tagged shared table gains a generation",
        `ALTER TABLE shared.history ADD COLUMN "preprodGeneration" integer`,
        /only in the catalog: history \(by generation\); only in the shared models with a network field: history$/,
      ],
    ])(
      "refuses the tagged shared tables when %s",
      async (_label, change, message) => {
        await sql(change);
        expect(await refused()).toMatch(
          new RegExp(
            `^Refused at row 9 \\(tagged shared tables\\): .*${message.source}`,
          ),
        );
      },
    );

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

    const ZERO = {
      "preprod.task_payment_claim": 0,
      "preprod.task_payment_claim_action": 0,
      "preprod.Job": 0,
      "preprod.jobPurchase": 0,
      "shared.sync_metadata preprod:purchase-diff-sync:v2": 0,
    };
    const JOB = `INSERT INTO preprod."AgentPricing"(id, "updatedAt", "pricingType") VALUES ('plan-pricing', now(), 'FREE');
      INSERT INTO preprod."Agent"(id, "updatedAt", "blockchainIdentifier", name, "lastUptimeCheck",
        "uptimeCount", "uptimeCheckCount", "pricingId", "isShown")
        VALUES ('plan-agent', now(), 'plan-agent', 'Plan', now(), 1, 1, 'plan-pricing', true);
      INSERT INTO preprod."Job"(id, "updatedAt", "agentId", "agentJobId", "jobType", "workspaceId")
        VALUES ('plan-job', now(), 'plan-agent', 'plan-agent-job', 'FREE', '00000000-0000-4000-8000-000000000051');`;
    it.each([
      [
        "a claim",
        `INSERT INTO preprod."Transaction"(id, amount, "userId", "updatedAt") VALUES ('plan-t', 1, 'plan-user', now());
         INSERT INTO preprod.task_payment_claim(id, "updatedAt", network, "blockchainIdentifier", "purchasePayload", "transactionId", status)
           VALUES ('plan-c', now(), 'preprod', 'plan-chain', '{}', 'plan-t', 'REFUNDED')`,
        { "preprod.task_payment_claim": 1 },
      ],
      [
        "a claim action",
        `INSERT INTO preprod.task_payment_claim_action(id, "claimId", action, "operatorId", reason)
           VALUES ('plan-a', 'plan-gone', 'refund', 'plan-user', 'x')`,
        { "preprod.task_payment_claim_action": 1 },
      ],
      ["a Job", JOB, { "preprod.Job": 1 }],
      [
        "a jobPurchase",
        `${JOB} INSERT INTO preprod."jobPurchase"(id, "updatedAt", "externalId", "jobId") VALUES ('plan-p', now(), 'plan-x', 'plan-job')`,
        { "preprod.Job": 1, "preprod.jobPurchase": 1 },
      ],
      [
        "the purchase cursor",
        `INSERT INTO shared.sync_metadata(id, key, "lastSyncedAt", "updatedAt")
           VALUES ('plan-cursor', 'preprod:purchase-diff-sync:v2', now(), now())`,
        { "shared.sync_metadata preprod:purchase-diff-sync:v2": 1 },
      ],
    ])(
      "counts %s alone in the reopening contract",
      async (_label, change, counts) => {
        await emptyPreprod();
        await sql(change);
        const { reopening } = await plan();
        expect(reopening).toEqual({
          counts: { ...ZERO, ...counts },
          pauseMayBeLifted: false,
        });
      },
    );

    it("says no while a Preprod turn is in any status not settled", async () => {
      const { rows } = await sql(
        `SELECT unnest(enum_range(NULL::shared."SokoBotTurnStatus"))::text AS status`,
      );
      const live = rows
        .map(({ status }) => status as string)
        .filter((status) => !CONFIG.settledTurnStatuses.includes(status));
      expect(live.length).toBeGreaterThan(0);
      await emptyPreprod();
      for (const status of live) {
        await sql(
          `UPDATE shared.soko_bot_turn SET status = '${status}' WHERE "clientTurnId" = 'plan-turn-1'`,
        );
        const { switchOff } = await plan();
        expect(switchOff).toMatchObject({
          claims: 0,
          liveTurns: 1,
          mayGoOff: false,
        });
      }
    });

    it("says yes to both on an empty Preprod and publishes the run's files", async () => {
      await emptyPreprod();
      const result = await plan();
      expect(result.switchOff).toMatchObject({
        claims: 0,
        liveTurns: 0,
        mayGoOff: true,
      });
      expect(result.reopening.pauseMayBeLifted).toBe(true);
      expect(await readdir(output)).toEqual([result.run]);
      const { json, markdown } = await written(result.run);
      expect(json).toEqual(result);
      expect(markdown).toMatch(/The switch may go off: yes/);
      expect(markdown).toContain(`Run: ${result.run}.`);
      expect(markdown).toContain(
        `Transaction started: ${result.transactionStartedAt}.`,
      );
    });

    it("escapes a key's control characters and Markdown in the report", async () => {
      await sql(
        `INSERT INTO shared.sync_metadata(id, key, "lastSyncedAt", "updatedAt")
           VALUES ('plan-odd', E'preprod:a|b\`*\\nc', now(), now())`,
      );
      const { run } = await plan();
      const { markdown } = await written(run);
      expect(markdown).toContain("preprod:a\\|b\\`\\*\\\\u000ac");
      expect(markdown).not.toContain("preprod:a|b");
    });

    it("keeps an earlier run, and publishes nothing for a refused one", async () => {
      const first = await plan();
      const before = await written(first.run);
      await sql(
        `INSERT INTO shared.sync_metadata(id, key, "cursorId", "lastSyncedAt", "updatedAt")
        VALUES ('plan-generation', '${CONFIG.generationKey}', 'x', now(), now())`,
      );
      expect(await refused()).toMatch(/^Refused at row 7 /);
      expect(await readdir(output)).toEqual([first.run]);
      expect(await written(first.run)).toEqual(before);
      await sql(
        `DELETE FROM shared.sync_metadata WHERE id = 'plan-generation'`,
      );
      const second = await plan();
      expect((await readdir(output)).sort()).toEqual(
        [first.run, second.run].sort(),
      );
      expect((await written(second.run)).json.run).toBe(second.run);
    });

    it("publishes nothing when writing the second file fails", async () => {
      let calls = 0;
      const failing = (async (...args: Parameters<typeof writeFile>) => {
        calls += 1;
        if (calls === 2) throw new Error("no space");
        return writeFile(...args);
      }) as typeof writeFile;
      const error = await plan(CONFIG, recording(), failing).catch(
        (caught: Error) => caught,
      );
      expect((error as Error).message).toBe(
        "Refused at row 13 (publication): no complete answer",
      );
      await expect(access(output)).rejects.toThrow();
    });

    it("publishes two runs at once as two complete directories", async () => {
      const runs = await Promise.all([plan(), plan()]);
      expect(runs[0].run).not.toBe(runs[1].run);
      expect((await readdir(output)).sort()).toEqual(
        runs.map(({ run }) => run).sort(),
      );
      for (const result of runs) {
        const { json, markdown } = await written(result.run);
        expect(json).toEqual(result);
        expect(markdown).toContain(`Run: ${result.run}.`);
      }
    });

    it("publishes nothing when the COMMIT is rejected", async () => {
      const message = await refused(
        CONFIG,
        recording({
          before: async (text, db) => {
            if (text !== "COMMIT") return undefined;
            await admin.query("SELECT pg_terminate_backend($1)", [
              (db as Client & { processID: number }).processID,
            ]);
            return undefined;
          },
        }),
      );
      expect(message).toMatch(/^Refused at row 13 \(end of the snapshot\)/);
      await expect(access(output)).rejects.toThrow();
    });

    it("locks every counted relation, in one order, before the snapshot's first read", async () => {
      await plan();
      expect(statements.filter((text) => text.startsWith("BEGIN"))).toEqual([
        "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
      ]);
      const begin = statements.indexOf(
        "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
      );
      const firstRead = statements.findIndex(
        (text, index) => index > begin && text.startsWith("SELECT"),
      );
      const before = statements.slice(begin + 1, firstRead);
      expect(before).toContain("SET LOCAL row_security = off");
      // Every counted relation once, ordered by schema-qualified name.
      const expected = [
        ...Object.values(placement.network).map((table) => `preprod.${table}`),
        ...placement.networkJoinTables.map((table) => `preprod.${table}`),
        ...CONFIG.networkTaggedTables.map((table) => `mainnet.${table}`),
        ...CONFIG.taggedTables.map(({ table }) => `shared.${table}`),
        "shared.sync_metadata",
        "shared.Lock",
      ];
      const ordered = [...new Set(expected)].sort((left, right) =>
        left < right ? -1 : left > right ? 1 : 0,
      );
      expect(before.filter((text) => text.startsWith("LOCK"))).toEqual(
        ordered.map((name) => {
          const [schema, table] = name.split(".");
          return `LOCK TABLE ${qualified(schema, table)} IN ACCESS SHARE MODE`;
        }),
      );
      expect(
        statements.slice(firstRead).some((text) => text.startsWith("LOCK")),
      ).toBe(false);
      const end = statements.lastIndexOf("COMMIT");
      expect(end).toBe(statements.length - 1);
      const counts = statements
        .map((text, index) => [text, index] as const)
        .filter(([text]) => text.includes("count(*)"));
      expect(counts.length).toBeGreaterThan(30);
      for (const [, index] of counts) {
        expect(index).toBeGreaterThan(firstRead);
        expect(index).toBeLessThan(end);
      }
    });

    /** A second session's TRUNCATE, started once the snapshot holds its OIDs. */
    function truncateDuringSnapshot(
      onStarted: (done: Promise<unknown>, waited: Promise<boolean>) => void,
    ) {
      let started = false;
      return async (text: string) => {
        if (started || !text.includes("pg_relation_filenode")) return;
        started = true;
        const maintenance = new Client(url(database));
        await maintenance.connect();
        const done = maintenance
          .query(`TRUNCATE preprod."Job" CASCADE`)
          .finally(() => maintenance.end());
        const waited = Promise.race([
          done.then(() => false),
          (async () => {
            for (;;) {
              const { rows } = await admin.query(
                `SELECT count(*)::int AS waiting FROM pg_stat_activity
                  WHERE datname = $1 AND wait_event_type = 'Lock' AND query LIKE 'TRUNCATE%'`,
                [database],
              );
              if (rows[0].waiting) return true;
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
          })(),
        ]);
        onStarted(done, waited);
        await waited;
      };
    }

    it("makes a TRUNCATE during the snapshot wait for its COMMIT", async () => {
      let done: Promise<unknown> | undefined;
      let waited: Promise<boolean> | undefined;
      const result = await plan(
        CONFIG,
        recording({
          after: truncateDuringSnapshot((started, blocked) => {
            done = started;
            waited = blocked;
          }),
        }),
      );
      expect(await waited).toBe(true);
      expect(
        result.preprodTables.find(({ table }) => table === "Job")?.rows,
      ).toBe(1);
      await done;
      const { rows } = await sql(
        `SELECT count(*)::int AS rows FROM preprod."Job"`,
      );
      expect(rows[0].rows).toBe(0);
    }, 30_000);

    it("refuses a counted relation rewritten during the snapshot (locks withheld by the test)", async () => {
      let done: Promise<unknown> | undefined;
      const message = await refused(
        CONFIG,
        recording({
          before: async (text) =>
            text.startsWith("LOCK") ? "skip" : undefined,
          after: truncateDuringSnapshot((started) => {
            done = started;
          }),
        }),
      );
      await done;
      expect(message).toMatch(
        /^Refused at row 13 \(counted relations\): replaced or rewritten during the snapshot: .*preprod\.Job/,
      );
    }, 30_000);

    it("refuses a count that row security would limit", async () => {
      const role = `${prefix}_reader`;
      await admin.query(`CREATE ROLE ${quote(role)} LOGIN`);
      try {
        await sql(`
          GRANT USAGE ON SCHEMA shared, mainnet, preprod TO ${quote(role)};
          GRANT SELECT ON ALL TABLES IN SCHEMA shared, mainnet, preprod TO ${quote(role)};
          ALTER TABLE preprod."Job" ENABLE ROW LEVEL SECURITY;
        `);
        const message = await refused(
          CONFIG,
          recording({}, url(database, role)),
        );
        expect(message).toBe(
          "Refused at row 8 (count of preprod.Job): statement failed [42501]",
        );
      } finally {
        await sql(`DROP OWNED BY ${quote(role)}`);
        await admin.query(`DROP ROLE ${quote(role)}`);
      }
    });

    it("holds the snapshot read-only: an UPDATE inside it fails with 25006", async () => {
      let state: unknown;
      const message = await refused(
        CONFIG,
        recording({
          after: async (text, db) => {
            if (text !== "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
              return;
            state = await db
              .query(
                `UPDATE shared.task SET name = name WHERE id = 'plan-task'`,
              )
              .then(
                () => "updated",
                (error: { code?: string }) => error.code,
              );
          },
        }),
      );
      expect(state).toBe("25006");
      // The failed UPDATE aborts the snapshot, so no plan follows.
      expect(message).toMatch(/^Refused at row /);
    });

    it("refuses when a counted table cannot be locked within lock_timeout", async () => {
      const holder = new Client(url(database));
      await holder.connect();
      try {
        await holder.query("BEGIN");
        await holder.query(`LOCK TABLE preprod."Tag" IN ACCESS EXCLUSIVE MODE`);
        const message = await refused();
        // Any SQLSTATE of class 55 (lock not available); no server text.
        expect(message).toMatch(
          /^Refused at row 13 \(lock of preprod\.Tag\): statement failed \[55...\]$/,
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

    it("prints the verdicts and the run's directory only after it was published", async () => {
      const out: string[] = [];
      const code = await runPreprodReset(
        ["plan", "--allow-host", HOST, "--output-dir", output],
        url(database),
        () => CONFIG,
        { log: (line) => out.push(line), error: (line) => out.push(line) },
      );
      expect(code).toBe(0);
      expect(out[0]).toMatch(/^The switch may go off: /);
      const [run] = await readdir(output);
      expect(out.at(-1)).toBe(`Plan written to ${join(output, run)}`);
      await access(join(output, run, "plan.json"));
    });
  },
);
