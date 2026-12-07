import { randomBytes } from "node:crypto";
import pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { qualified, quote } from "../network-rehearsal/catalog.js";
import { placementRecord } from "../network-rehearsal/record.js";
import { refuseLegacyDeployOnPlacedDatabase } from "./legacy.js";

const base = process.env.NETWORK_DEPLOY_TEST_DATABASE_URL;
const deadline = 75_000;
const recordTable = qualified(placementRecord.schema, placementRecord.name);

describe.skipIf(!base)("legacy deploy refusal on PostgreSQL", () => {
  let admin: pg.Client;
  const clients = new Set<pg.Client>();
  const databases = new Set<string>();
  const roles = new Set<string>();

  async function createTestDatabase(): Promise<{
    name: string;
    db: pg.Client;
  }> {
    const name = `legacy_refusal_${randomBytes(8).toString("hex")}`;
    await admin.query(`CREATE DATABASE ${quote(name)}`);
    databases.add(name);
    const db = await connectAs(name);
    return { name, db };
  }

  async function connectAs(
    databaseName: string,
    credentials?: { user: string; password: string },
  ): Promise<pg.Client> {
    const url = new URL(base!);
    url.pathname = `/${databaseName}`;
    if (credentials) {
      url.username = credentials.user;
      url.password = credentials.password;
    }
    const client = new pg.Client({ connectionString: url.href });
    await client.connect();
    clients.add(client);
    return client;
  }

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: base });
    await admin.connect();
  }, deadline);

  afterEach(async () => {
    for (const client of clients) await client.end().catch(() => {});
    clients.clear();
    for (const name of databases) {
      await admin.query(`DROP DATABASE IF EXISTS ${quote(name)} WITH (FORCE)`);
      databases.delete(name);
    }
    for (const role of roles) {
      await admin.query(`DROP ROLE IF EXISTS ${quote(role)}`);
      roles.delete(role);
    }
  }, deadline);

  afterAll(async () => {
    if (admin) await admin.end();
  }, deadline);

  it(
    "returns on the legacy layout when no placement record exists in public",
    async () => {
      const { db } = await createTestDatabase();
      await db.query(`
        CREATE TABLE public.app_table (id int PRIMARY KEY);
        CREATE TABLE public._prisma_migrations (id text PRIMARY KEY);
      `);
      await expect(
        refuseLegacyDeployOnPlacedDatabase(db),
      ).resolves.toBeUndefined();
    },
    deadline,
  );

  it(
    "refuses when the placement record table exists in public, empty or populated",
    async () => {
      const { db } = await createTestDatabase();
      await db.query(`CREATE TABLE ${recordTable} (id int PRIMARY KEY)`);
      await expect(refuseLegacyDeployOnPlacedDatabase(db)).rejects.toThrow(
        /^legacy deploy refused: placed database$/,
      );
      await db.query(`INSERT INTO ${recordTable} VALUES (1)`);
      await expect(refuseLegacyDeployOnPlacedDatabase(db)).rejects.toThrow(
        /^legacy deploy refused: placed database$/,
      );
    },
    deadline,
  );

  it.each([
    ["view", `CREATE VIEW ${recordTable} AS SELECT 1 AS id`],
    ["sequence", `CREATE SEQUENCE ${recordTable}`],
    [
      "partitioned table",
      `CREATE TABLE ${recordTable} (id int) PARTITION BY LIST (id)`,
    ],
  ])(
    "refuses when the placement record name in public is a %s",
    async (_kind, ddl) => {
      const { db } = await createTestDatabase();
      await db.query(ddl);
      await expect(refuseLegacyDeployOnPlacedDatabase(db)).rejects.toThrow(
        /^legacy deploy refused: placed database$/,
      );
    },
    deadline,
  );

  it(
    "returns when the placement record name exists only in another schema",
    async () => {
      const { db } = await createTestDatabase();
      const other = qualified("shared", placementRecord.name);
      await db.query(`
        CREATE SCHEMA shared;
        CREATE TABLE ${other} (id int PRIMARY KEY);
      `);
      await expect(
        refuseLegacyDeployOnPlacedDatabase(db),
      ).resolves.toBeUndefined();
    },
    deadline,
  );

  it(
    "refuses when the session search_path excludes public",
    async () => {
      const { db } = await createTestDatabase();
      await db.query(`
        CREATE SCHEMA shared;
        CREATE TABLE ${recordTable} (id int PRIMARY KEY);
      `);
      await db.query("SET search_path TO shared");
      await expect(refuseLegacyDeployOnPlacedDatabase(db)).rejects.toThrow(
        /^legacy deploy refused: placed database$/,
      );
    },
    deadline,
  );

  it(
    "refuses when the role search_path excludes public",
    async () => {
      const { name, db } = await createTestDatabase();
      await db.query(`
        CREATE SCHEMA shared;
        CREATE TABLE ${recordTable} (id int PRIMARY KEY);
      `);

      const role = `legacy_role_${randomBytes(6).toString("hex")}`;
      const password = randomBytes(16).toString("hex");
      await admin.query(
        `CREATE ROLE ${quote(role)} LOGIN PASSWORD '${password}'`,
      );
      roles.add(role);
      await admin.query(`ALTER ROLE ${quote(role)} SET search_path TO shared`);

      const roleDb = await connectAs(name, { user: role, password });
      const { rows } = await roleDb.query<{ search_path: string }>(
        "SHOW search_path",
      );
      expect(rows[0]?.search_path).toBe("shared");
      await expect(refuseLegacyDeployOnPlacedDatabase(roleDb)).rejects.toThrow(
        /^legacy deploy refused: placed database$/,
      );
    },
    deadline,
  );

  it.each(["name", "oid"] as const)(
    "does not depend on the session search_path (%s)",
    async (typeName) => {
      const { name, db } = await createTestDatabase();
      await db.query(`CREATE TABLE ${recordTable} (id int PRIMARY KEY)`);

      const role = `legacy_role_${randomBytes(6).toString("hex")}`;
      const schema = `role_path_${randomBytes(6).toString("hex")}`;
      const password = randomBytes(16).toString("hex");
      await admin.query(
        `CREATE ROLE ${quote(role)} LOGIN PASSWORD '${password}'`,
      );
      roles.add(role);
      await db.query(
        `CREATE SCHEMA ${quote(schema)} AUTHORIZATION ${quote(role)}`,
      );

      const roleDb = await connectAs(name, { user: role, password });
      await roleDb.query(`
        CREATE FUNCTION ${quote(schema)}.cmp(${typeName}, ${typeName})
        RETURNS boolean LANGUAGE sql IMMUTABLE AS 'SELECT false';
        CREATE OPERATOR ${quote(schema)}.= (
          LEFTARG = ${typeName},
          RIGHTARG = ${typeName},
          FUNCTION = ${quote(schema)}.cmp
        );
      `);
      await roleDb.query(`SET search_path TO ${quote(schema)}, pg_catalog`);
      await expect(refuseLegacyDeployOnPlacedDatabase(roleDb)).rejects.toThrow(
        /^legacy deploy refused: placed database$/,
      );
    },
    deadline,
  );

  it(
    "refuses when DATABASE_SCHEMA_* environment variables name public",
    async () => {
      vi.stubEnv("DATABASE_SCHEMA_SHARED", "public");
      vi.stubEnv("DATABASE_SCHEMA_MAINNET", "public");
      vi.stubEnv("DATABASE_SCHEMA_PREPROD", "public");
      onTestFinished(() => {
        vi.unstubAllEnvs();
      });

      const { db } = await createTestDatabase();
      await db.query(`CREATE TABLE ${recordTable} (id int PRIMARY KEY)`);
      await expect(refuseLegacyDeployOnPlacedDatabase(db)).rejects.toThrow(
        /^legacy deploy refused: placed database$/,
      );
    },
    deadline,
  );

  it(
    "returns on split schemas when no placement record exists in public",
    async () => {
      const { db } = await createTestDatabase();
      await db.query(`
        CREATE SCHEMA shared;
        CREATE SCHEMA mainnet;
        CREATE SCHEMA preprod;
        CREATE TABLE shared.app_shared (id int PRIMARY KEY);
        CREATE TABLE mainnet.app_network (id int PRIMARY KEY);
        CREATE TABLE preprod.app_network (id int PRIMARY KEY);
      `);
      await expect(
        refuseLegacyDeployOnPlacedDatabase(db),
      ).resolves.toBeUndefined();
    },
    deadline,
  );
});
