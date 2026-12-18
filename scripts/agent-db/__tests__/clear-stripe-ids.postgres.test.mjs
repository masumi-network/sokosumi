import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, it } from "vitest";

import { CLEAR_STRIPE_IDS_SQL } from "../clear-stripe-ids.mjs";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const coreRequire = createRequire(path.join(ROOT, "apps/core/package.json"));
const { Client } = coreRequire("pg");
const { v7: uuidv7 } = coreRequire("uuid");
const SPLIT = {
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
};
const STRIPE_COLUMNS = new Set([
  "stripeCustomerId",
  "stripeSubscriptionId",
  "stripeScheduleId",
]);

// Every row of the three tables, without the Stripe columns.
async function rowsWithoutStripe(client) {
  const rows = {};
  for (const table of ["user", "organization", "subscription"]) {
    const result = await client.query(
      `SELECT * FROM "shared"."${table}" ORDER BY id`,
    );
    rows[table] = result.rows.map((row) =>
      Object.fromEntries(
        Object.entries(row).filter(([key]) => !STRIPE_COLUMNS.has(key)),
      ),
    );
  }
  return rows;
}

describe.skipIf(!process.env.AGENT_DB_FIXTURES_TEST_DATABASE_URL)(
  "clearing Stripe ids on PostgreSQL",
  () => {
    let admin;
    let client;
    let databaseName;

    function urlFor(name) {
      const url = new URL(process.env.AGENT_DB_FIXTURES_TEST_DATABASE_URL);
      url.pathname = `/${name}`;
      url.search = "";
      return url.href;
    }

    beforeAll(async () => {
      admin = new Client({ connectionString: urlFor("postgres") });
      await admin.connect();
      databaseName = `clear_stripe_${uuidv7().replaceAll("-", "")}`;
      await admin.query(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
      // The schema comes from the Network baselines, as on a production copy.
      execFileSync(
        "pnpm",
        [
          "--filter",
          "@sokosumi/database",
          "prisma:apply-baselines",
          urlFor(databaseName),
        ],
        { cwd: ROOT, env: { ...process.env, ...SPLIT }, stdio: "pipe" },
      );
      client = new Client({ connectionString: urlFor(databaseName) });
      await client.connect();
    }, 120_000);

    afterAll(async () => {
      await client?.end();
      if (databaseName) {
        await admin?.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      }
      await admin?.end();
    });

    it("clears every customer, subscription and schedule id and changes nothing else", async () => {
      const now = "2026-01-01T00:00:00Z";
      await client.query(
        `INSERT INTO "shared"."user" (id, name, email, "emailVerified", "createdAt", "updatedAt", "stripeCustomerId")
         VALUES ('u1', 'Paid', 'paid@example.test', true, $1, $1, 'cus_live_user'),
                ('u2', 'Free', 'free@example.test', false, $1, $1, NULL)`,
        [now],
      );
      await client.query(
        `INSERT INTO "shared"."organization" (id, name, slug, "createdAt", "stripeCustomerId")
         VALUES ('o1', 'Acme', 'acme', $1, 'cus_live_org'),
                ('o2', 'Free', 'free', $1, NULL)`,
        [now],
      );
      await client.query(
        `INSERT INTO "shared"."subscription" (id, "updatedAt", plan, "referenceId", status, seats, "stripeCustomerId", "stripeSubscriptionId", "stripeScheduleId")
         VALUES ('s1', $1, 'team', 'o1', 'active', 3, 'cus_live_org', 'sub_live_1', 'sub_sched_1'),
                ('s2', $1, 'pro', 'u1', 'canceled', NULL, 'cus_live_user', 'sub_live_2', NULL),
                ('s3', $1, 'free', 'u2', 'active', NULL, NULL, NULL, NULL)`,
        [now],
      );
      const before = await rowsWithoutStripe(client);

      const { rows } = await client.query(CLEAR_STRIPE_IDS_SQL);
      assert.deepEqual(rows, [
        { users: 1, organizations: 1, subscriptions: 2 },
      ]);

      const remaining = await client.query(
        `SELECT
           (SELECT count(*) FROM "shared"."user" WHERE "stripeCustomerId" IS NOT NULL)
         + (SELECT count(*) FROM "shared"."organization" WHERE "stripeCustomerId" IS NOT NULL)
         + (SELECT count(*) FROM "shared"."subscription"
            WHERE "stripeCustomerId" IS NOT NULL OR "stripeSubscriptionId" IS NOT NULL OR "stripeScheduleId" IS NOT NULL)
           AS left`,
      );
      assert.equal(Number(remaining.rows[0].left), 0);
      // The unique indexes accept many NULLs; every other column is unchanged.
      assert.deepEqual(await rowsWithoutStripe(client), before);
      // A second run finds nothing to clear.
      assert.deepEqual((await client.query(CLEAR_STRIPE_IDS_SQL)).rows, [
        { users: 0, organizations: 0, subscriptions: 0 },
      ]);
    });
  },
);
