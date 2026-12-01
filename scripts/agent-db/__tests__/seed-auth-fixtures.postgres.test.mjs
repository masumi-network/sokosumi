import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  it,
  vi,
} from "vitest";

import { NETWORK_TO_SHARED_KEYS } from "../../../apps/core/src/lib/db/crossing-keys.ts";
import { assertAgentFixtureSafety } from "../assert-agent-database.mjs";
import {
  networkSchemasFor,
  resetUnwantedPersonalWorkspace,
  seedAuthFixtures,
  setFixturePreprodAccess,
  sharedTableFor,
} from "../seed-auth-fixtures.mjs";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const coreRequire = createRequire(path.join(ROOT, "apps/core/package.json"));
const { Client } = coreRequire("pg");
const { v7: uuidv7 } = coreRequire("uuid");
const OLD_SEED_BASE = "c80a082c5340b48118b3a231a0c1fc3e26503a3a";
const SPLIT = {
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
};
const KEYS = NETWORK_TO_SHARED_KEYS.filter((key) =>
  key[6].includes("personal workspace"),
);

describe.skipIf(!process.env.AGENT_DB_FIXTURES_TEST_DATABASE_URL)(
  "development auth fixtures on PostgreSQL",
  () => {
    let admin;
    let scratch;
    let oldTree;
    let baseName;
    let sourceUrl;
    let splitName;
    let client;
    let databaseName;
    let databaseUrl;
    let shared;
    let schemas;
    let zeroId;
    let workspaceId;
    let projectId;
    let directBotId;
    let projectBotId;
    const copies = new Set();

    function urlFor(name) {
      const url = new URL(sourceUrl);
      url.pathname = `/${name}`;
      url.search = "";
      return url.href;
    }

    async function copyDatabase(template) {
      const name = `auth_fixture_${uuidv7().replaceAll("-", "")}`;
      await admin.query(`CREATE DATABASE "${name}" TEMPLATE "${template}"`);
      copies.add(name);
      return name;
    }

    function useLayout(layout, url) {
      for (const key of Object.keys(SPLIT)) vi.stubEnv(key, layout[key] ?? "");
      vi.stubEnv("NETWORK_PREPROD_ENABLED", "false");
      vi.stubEnv("DATABASE_URL", url);
      vi.stubEnv("DATABASE_URL_UNPOOLED", url);
      vi.stubEnv("CLOUD_AGENT_DB_SKIP_FIXTURES", "0");
    }

    async function seed() {
      return seedAuthFixtures({ localOnly: true, force: true });
    }

    function oldSeed() {
      // Capture output: the CLI prints the fixture password on success.
      return execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          "const { seedAuthFixtures } = await import(process.argv[1]); await seedAuthFixtures({localOnly: true, force: true});",
          path.join(oldTree, "scripts/agent-db/seed-auth-fixtures.mjs"),
        ],
        { env: process.env, encoding: "utf8", stdio: "pipe" },
      );
    }

    beforeAll(async () => {
      sourceUrl = process.env.AGENT_DB_FIXTURES_TEST_DATABASE_URL;
      assertAgentFixtureSafety({ databaseUrl: sourceUrl, force: true });
      const parsed = new URL(sourceUrl);
      baseName = decodeURIComponent(parsed.pathname.slice(1));
      assert.match(baseName, /^[a-zA-Z0-9_]+$/);
      admin = new Client({ connectionString: urlFor("postgres") });
      await admin.connect();
      scratch = await mkdtemp(path.join(tmpdir(), "auth-fixtures-postgres-"));
      oldTree = path.join(scratch, "old");
      execFileSync(
        "git",
        ["worktree", "add", "--detach", oldTree, OLD_SEED_BASE],
        {
          cwd: ROOT,
          stdio: "pipe",
        },
      );
      await symlink(
        path.join(ROOT, "node_modules"),
        path.join(oldTree, "node_modules"),
      );
      await symlink(
        path.join(ROOT, "apps/core/node_modules"),
        path.join(oldTree, "apps/core/node_modules"),
      );
      splitName = await copyDatabase(baseName);
      try {
        execFileSync(
          "bash",
          [
            path.join(
              ROOT,
              "packages/database/scripts/split-network-layout.sh",
            ),
            urlFor(splitName),
          ],
          { cwd: ROOT, env: process.env, stdio: "pipe" },
        );
      } catch (error) {
        throw new Error(
          `Split fixture layout failed: ${error.stderr.toString().replaceAll(urlFor(splitName), "<local database>")}`,
        );
      }
      const splitClient = new Client({ connectionString: urlFor(splitName) });
      await splitClient.connect();
      try {
        for (const schema of ["mainnet", "preprod"]) {
          for (const [table, columns, parent] of KEYS) {
            const constraints = await splitClient.query(
              `SELECT con.conname FROM pg_catalog.pg_constraint con
               JOIN pg_catalog.pg_class child ON child.oid = con.conrelid
               JOIN pg_catalog.pg_namespace ns ON ns.oid = child.relnamespace
               JOIN pg_catalog.pg_class parent ON parent.oid = con.confrelid
               WHERE con.contype = 'f' AND ns.nspname = $1
                 AND child.relname = $2 AND parent.relname = $3
                 AND ARRAY(SELECT att.attname::text FROM unnest(con.conkey) WITH ORDINALITY AS col(num, ord)
                           JOIN pg_catalog.pg_attribute att ON att.attrelid = child.oid AND att.attnum = col.num
                           ORDER BY col.ord) = $4::text[]`,
              [schema, table, parent, columns],
            );
            for (const { conname } of constraints.rows) {
              await splitClient.query(
                `ALTER TABLE "${schema}"."${table}" DROP CONSTRAINT "${conname.replaceAll('"', '""')}"`,
              );
            }
          }
        }
      } finally {
        await splitClient.end();
      }
    }, 60_000);

    afterAll(async () => {
      if (admin) {
        for (const name of copies) await admin.query(`DROP DATABASE "${name}"`);
        await admin.end();
      }
      if (oldTree) {
        execFileSync("git", ["worktree", "remove", "--force", oldTree], {
          cwd: ROOT,
          stdio: "pipe",
        });
      }
      if (scratch) await rm(scratch, { recursive: true, force: true });
    }, 60_000);

    for (const layout of [{}, SPLIT]) {
      const split = layout === SPLIT;
      describe(split ? "split layout, Preprod off" : "today's layout", () => {
        beforeEach(async () => {
          databaseName = await copyDatabase(split ? splitName : baseName);
          databaseUrl = urlFor(databaseName);
          useLayout(layout, databaseUrl);
          await seed();
          shared = await sharedTableFor(layout);
          schemas = await networkSchemasFor(layout);
          client = new Client({ connectionString: databaseUrl });
          await client.connect();
          const zero = await client.query(
            `SELECT id FROM ${shared("user")} WHERE email = $1`,
            ["zero@sokosumi.test"],
          );
          zeroId = zero.rows[0].id;
          workspaceId = uuidv7();
          projectId = uuidv7();
          directBotId = uuidv7();
          projectBotId = uuidv7();
          await client.query(
            `INSERT INTO ${shared("workspace")} (id, "userId", "updatedAt") VALUES ($1, $2, now())`,
            [workspaceId, zeroId],
          );
          await client.query(
            `INSERT INTO ${shared("project")} (id, "workspaceId", name, "updatedAt") VALUES ($1, $2, 'Fixture project', now())`,
            [projectId, workspaceId],
          );
          await client.query(
            `INSERT INTO ${shared("soko_bot")} (id, "workspaceId", "projectId", "updatedAt") VALUES ($1, $2, NULL, now()), ($3, $2, $4, now())`,
            [directBotId, workspaceId, projectBotId, projectId],
          );
        }, 30_000);

        afterEach(async () => {
          if (client) await client.end();
          client = undefined;
          if (databaseName) {
            await admin.query(`DROP DATABASE "${databaseName}"`);
            copies.delete(databaseName);
          }
          databaseName = undefined;
          vi.unstubAllEnvs();
        }, 30_000);

        async function reset() {
          await client.query("BEGIN");
          const result = await resetUnwantedPersonalWorkspace(
            client,
            { userId: zeroId, email: "zero@sokosumi.test" },
            shared,
            schemas,
          );
          assert.equal(
            (await client.query("SELECT 1 AS usable")).rows[0].usable,
            1,
          );
          await client.query("COMMIT");
          return result;
        }

        async function hasWorkspace() {
          return (
            (
              await client.query(
                `SELECT id FROM ${shared("workspace")} WHERE id = $1`,
                [workspaceId],
              )
            ).rowCount === 1
          );
        }

        async function addNetworkRow(schema, table, column, parent) {
          const id = uuidv7();
          const net = (name) => `"${schema}"."${name}"`;
          if (table === "Job") {
            const pricingId = uuidv7();
            const agentId = uuidv7();
            await client.query(
              `INSERT INTO ${net("AgentPricing")} (id, "updatedAt", "pricingType") VALUES ($1, now(), 'FREE')`,
              [pricingId],
            );
            await client.query(
              `INSERT INTO ${net("Agent")} (id, "updatedAt", "blockchainIdentifier", name, "lastUptimeCheck", "uptimeCount", "uptimeCheckCount", "pricingId", "isShown") VALUES ($1, now(), $1, 'Fixture agent', now(), 0, 0, $2, false)`,
              [agentId, pricingId],
            );
            // Job Projects must belong to the Job's Workspace; a creator Bot can be elsewhere.
            const otherWorkspace = (
              await client.query(
                `SELECT id FROM ${shared("workspace")} WHERE "userId" IS NOT NULL AND "userId" <> $1 LIMIT 1`,
                [zeroId],
              )
            ).rows[0].id;
            const values = {
              workspaceId: otherWorkspace,
              projectId: null,
              creatorSokoBotId: null,
            };
            values[column] = parent;
            if (column === "projectId") values.workspaceId = workspaceId;
            await client.query(
              `INSERT INTO ${net("Job")} (id, "updatedAt", "agentId", "agentJobId", "jobType", "workspaceId", "projectId", "creatorSokoBotId") VALUES ($1, now(), $2, $1, 'FREE', $3, $4, $5)`,
              [
                id,
                agentId,
                values.workspaceId,
                values.projectId,
                values.creatorSokoBotId,
              ],
            );
          } else {
            const transactionId = uuidv7();
            await client.query(
              `INSERT INTO ${net("Transaction")} (id, "updatedAt", amount, "userId") VALUES ($1, now(), 100, $2)`,
              [transactionId, zeroId],
            );
            if (table === "credit_bucket") {
              await client.query(
                `INSERT INTO ${net("credit_bucket")} (id, "updatedAt", amount, "userId", "sourceTransactionId", "projectId") VALUES ($1, now(), 100, $2, $3, $4)`,
                [id, zeroId, transactionId, parent],
              );
            } else {
              await client.query(
                `INSERT INTO ${net("soko_bot_usage")} (id, "updatedAt", "idempotencyKey", "sokoBotId", "userId", cents, "transactionId") VALUES ($1::uuid, now(), $1::text, $2, $3, 1, $4)`,
                [id, parent, zeroId, transactionId],
              );
            }
          }
          return id;
        }

        it("the zero fixture's Workspace is deleted only when no Network row points at it", async () => {
          assert.deepEqual(await reset(), { reset: true });
          assert.equal(await hasWorkspace(), false);
          assert.equal(
            (
              await client.query(
                `SELECT id FROM ${shared("project")} WHERE id = $1`,
                [projectId],
              )
            ).rowCount,
            0,
          );
          assert.equal(
            (
              await client.query(
                `SELECT id FROM ${shared("soko_bot")} WHERE id = ANY($1::uuid[])`,
                [[directBotId, projectBotId]],
              )
            ).rowCount,
            0,
          );
        });

        for (const schema of split ? ["mainnet", "preprod"] : ["public"]) {
          for (const [table, [column], parentTable] of KEYS) {
            it(`keeps the zero Workspace and ${schema}.${table}.${column} together`, async () => {
              const parent = {
                workspace: workspaceId,
                project: projectId,
                soko_bot: directBotId,
              }[parentTable];
              const id = await addNetworkRow(schema, table, column, parent);
              assert.deepEqual(await reset(), { reset: false });
              assert.equal(await hasWorkspace(), true);
              assert.equal(
                (
                  await client.query(
                    `SELECT id FROM "${schema}"."${table}" WHERE id = $1`,
                    [id],
                  )
                ).rowCount,
                1,
              );
              await assert.rejects(
                seed(),
                /Auth fixtures committed, but personal workspace reset failed/,
              );
              assert.equal(
                (
                  await client.query(
                    `SELECT "emailVerified" FROM ${shared("user")} WHERE email = $1`,
                    ["bob@sokosumi.test"],
                  )
                ).rows[0].emailVerified,
                true,
              );
            });
          }
        }

        it("keeps a Project's Soko Bot when a Network points at it", async () => {
          await addNetworkRow(
            schemas.at(-1),
            "soko_bot_usage",
            "sokoBotId",
            projectBotId,
          );
          assert.deepEqual(await reset(), { reset: false });
          assert.equal(await hasWorkspace(), true);
        });

        it("a fixture's Preprod flag changes with its change record", async () => {
          const changes = async () =>
            (
              await client.query(
                `SELECT "targetType", "targetId", enabled, "operatorId", reason, id, "createdAt" FROM ${shared("preprod_access_change")} ORDER BY "targetType", "targetId"`,
              )
            ).rows;
          const users = (
            await client.query(
              `SELECT id, email, "preprodEnabled" FROM ${shared("user")} ORDER BY email`,
            )
          ).rows;
          const adminId = users.find(
            (user) => user.email === "admin@sokosumi.test",
          ).id;
          for (const user of users)
            assert.equal(
              user.preprodEnabled,
              user.email === "bob@sokosumi.test",
            );
          const orgs = (
            await client.query(
              `SELECT id, slug, "preprodEnabled" FROM ${shared("organization")} ORDER BY slug`,
            )
          ).rows;
          for (const org of orgs)
            assert.equal(org.preprodEnabled, org.slug === "bob-fixture");
          const first = await changes();
          assert.equal(first.length, 2);
          assert.deepEqual(
            first.map((change) => [
              change.targetType,
              change.targetId,
              change.enabled,
              change.operatorId,
              change.reason,
            ]),
            [
              [
                "organization",
                orgs.find((org) => org.slug === "bob-fixture").id,
                true,
                adminId,
                "Agent auth fixture",
              ],
              [
                "user",
                users.find((user) => user.email === "bob@sokosumi.test").id,
                true,
                adminId,
                "Agent auth fixture",
              ],
            ],
          );
          for (const change of first) assert.equal(change.id[14], "7");
          await seed();
          assert.deepEqual(await changes(), first);
          await client.query(
            `UPDATE ${shared("user")} SET "preprodEnabled" = true WHERE email = $1`,
            ["alice@sokosumi.test"],
          );
          await client.query(
            `UPDATE ${shared("organization")} SET "preprodEnabled" = true WHERE slug = $1`,
            ["alice-fixture"],
          );
          await seed();
          const last = await changes();
          assert.equal(last.length, 4);
          const reversals = last.filter((change) => !change.enabled);
          assert.equal(reversals.length, 2);
          for (const reversal of reversals)
            assert.equal(reversal.operatorId, adminId);
          assert.equal(
            (
              await client.query(
                `SELECT "preprodEnabled" FROM ${shared("user")} WHERE email = $1`,
                ["alice@sokosumi.test"],
              )
            ).rows[0].preprodEnabled,
            false,
          );
        });

        it("a failed change record rolls back its flag in the seed transaction", async () => {
          await client.query(
            `UPDATE ${shared("user")} SET "preprodEnabled" = true WHERE email = $1`,
            ["alice@sokosumi.test"],
          );
          await client.query(
            `ALTER TABLE ${shared("preprod_access_change")} RENAME TO fixture_change_unavailable`,
          );
          await assert.rejects(seed());
          assert.equal(
            (
              await client.query(
                `SELECT "preprodEnabled" FROM ${shared("user")} WHERE email = $1`,
                ["alice@sokosumi.test"],
              )
            ).rows[0].preprodEnabled,
            true,
          );
        });

        it("requires the Preprod flag migration before seeding", async () => {
          await client.query(
            `UPDATE ${shared("user")} SET name = 'Fixture name before seed' WHERE email = $1`,
            ["alice@sokosumi.test"],
          );
          await client.query(
            `ALTER TABLE ${shared("user")} RENAME COLUMN "preprodEnabled" TO fixture_flag_unavailable`,
          );
          await assert.rejects(seed());
          assert.equal(
            (
              await client.query(
                `SELECT name FROM ${shared("user")} WHERE email = $1`,
                ["alice@sokosumi.test"],
              )
            ).rows[0].name,
            "Fixture name before seed",
          );
        });

        it("a failed Network read rolls back only the reset savepoint", async () => {
          const schema = schemas.at(-1);
          await client.query(
            `ALTER TABLE "${schema}"."credit_bucket" RENAME TO fixture_bucket_unavailable`,
          );
          assert.deepEqual(await reset(), { reset: false });
          assert.equal(await hasWorkspace(), true);
          await assert.rejects(
            seed(),
            /Auth fixtures committed, but personal workspace reset failed/,
          );
          assert.equal(
            (
              await client.query(
                `SELECT "preprodEnabled" FROM ${shared("user")} WHERE email = $1`,
                ["bob@sokosumi.test"],
              )
            ).rows[0].preprodEnabled,
            true,
          );
        });

        it("the change record uses the transaction's database time", async () => {
          await client.query("BEGIN");
          const now = (
            await client.query(
              "SELECT (now() AT TIME ZONE 'UTC')::timestamp(3) AS stamp",
            )
          ).rows[0].stamp;
          const adminId = (
            await client.query(
              `SELECT id FROM ${shared("user")} WHERE email = $1`,
              ["admin@sokosumi.test"],
            )
          ).rows[0].id;
          await setFixturePreprodAccess(
            client,
            { type: "user", id: zeroId },
            true,
            adminId,
            shared,
          );
          const change = (
            await client.query(
              `SELECT "createdAt" FROM ${shared("preprod_access_change")} WHERE "targetId" = $1`,
              [zeroId],
            )
          ).rows[0];
          assert.deepEqual(change.createdAt, now);
          await client.query("ROLLBACK");
        });

        if (!split) {
          for (const order of ["old then new", "new then old"]) {
            it(`keeps the fixture state with ${order} on today's key-protected layout`, async () => {
              await addNetworkRow("public", "Job", "workspaceId", workspaceId);
              await client.query(
                `UPDATE ${shared("user")} SET "preprodEnabled" = false WHERE email = $1`,
                ["bob@sokosumi.test"],
              );
              const runOld = async () => {
                assert.throws(oldSeed, (error) =>
                  error.stderr
                    .toString()
                    .includes(
                      "Auth fixtures committed, but personal workspace reset failed",
                    ),
                );
              };
              const runNew = async () =>
                assert.rejects(
                  seed(),
                  /Auth fixtures committed, but personal workspace reset failed/,
                );
              for (const run of order === "old then new"
                ? [runOld, runNew]
                : [runNew, runOld])
                await run();
              assert.equal(await hasWorkspace(), true);
              assert.equal(
                (
                  await client.query(
                    `SELECT "preprodEnabled" FROM ${shared("user")} WHERE email = $1`,
                    ["bob@sokosumi.test"],
                  )
                ).rows[0].preprodEnabled,
                true,
              );
            });
          }
        } else {
          it("pins the old seed's reset on a split development database without crossing keys", async () => {
            const id = await addNetworkRow(
              "preprod",
              "Job",
              "workspaceId",
              workspaceId,
            );
            oldSeed();
            assert.equal(await hasWorkspace(), false);
            assert.equal(
              (
                await client.query(
                  'SELECT id FROM "preprod"."Job" WHERE id = $1',
                  [id],
                )
              ).rowCount,
              1,
            );
          });
        }
      });
    }
  },
);
