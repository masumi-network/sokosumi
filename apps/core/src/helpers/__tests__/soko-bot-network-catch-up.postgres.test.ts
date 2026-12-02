import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  createSqlTables,
  sqlTableLayoutFromEnv,
} from "@sokosumi/database/sql-tables";
import { Client } from "pg";
import { describe, expect, it } from "vitest";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const databasePackage = new URL(
  "../../../../../packages/database/",
  import.meta.url,
);
const TABLES = [
  "soko_bot_turn",
  "soko_bot_delegation",
  "soko_bot_schedule",
] as const;
const execFileAsync = promisify(execFile);

describe.skipIf(!enabled)("Soko Bot Network count", () => {
  it.each(TABLES)(
    "reports only active Network catch-up measures with %s rows present",
    async (target) => {
      const schema = `catch_up_${randomUUID().replaceAll("-", "")}`;
      const mainnetSchema = `${schema}_mainnet`;
      const env = {
        ...process.env,
        DATABASE_URL_UNPOOLED: "",
        DATABASE_SCHEMA_SHARED: schema,
        DATABASE_SCHEMA_MAINNET: mainnetSchema,
        DATABASE_SCHEMA_PREPROD: "catch_up_preprod",
        NETWORK_PREPROD_ENABLED: "false",
      };
      const { netTable, sharedTable } = createSqlTables(
        sqlTableLayoutFromEnv(env),
      );
      const original = createSqlTables(sqlTableLayoutFromEnv(process.env));
      // Ticket 54: the schedule is a Network table, counted in Mainnet's schema.
      const tableOf = (
        name: (typeof TABLES)[number],
        tables: Pick<typeof original, "netTable" | "sharedTable">,
      ) =>
        name === "soko_bot_schedule"
          ? tables.netTable("mainnet", name)
          : tables.sharedTable(name);
      const table = tableOf(target, { netTable, sharedTable }).sql;
      const hasJob = target === "soko_bot_schedule";
      const client = new Client({ connectionString: process.env.DATABASE_URL });
      const count = (connectionEnv: NodeJS.ProcessEnv = {}) =>
        execFileAsync(
          process.execPath,
          ["--import", "tsx", "scripts/count-soko-bot-network-catch-up.ts"],
          {
            cwd: fileURLToPath(databasePackage),
            env: { ...env, ...connectionEnv },
          },
        );
      const countOutput = (remaining: number) =>
        TABLES.filter((name) => name !== "soko_bot_delegation")
          .map((name) => `${name}: ${name === target ? remaining : 0}\n`)
          .join("");

      await client.connect();
      try {
        // The CLI connects separately. Give it committed fixtures in a private
        // schema so the gate counts only this test's rows.
        await client.query(`CREATE SCHEMA "${schema}"`);
        await client.query(`CREATE SCHEMA "${mainnetSchema}"`);
        for (const name of TABLES) {
          const links =
            name === "soko_bot_schedule" ? ', "jobId", "taskId"' : "";
          await client.query(`
            CREATE TABLE ${tableOf(name, { netTable, sharedTable }).sql} AS
            SELECT 0::int AS fixture, "network", "updatedAt"${links}
            FROM ${tableOf(name, original).sql} WITH NO DATA
          `);
        }
        await client.query(`
          INSERT INTO ${table} (fixture, "network", "updatedAt")
          VALUES
            (1, NULL, '2026-11-26 08:00:00'),
            (2, 'preprod', '2026-11-26 09:00:00')
        `);
        if (hasJob) {
          await client.query(`UPDATE ${table} SET "jobId" = $1`, [
            randomUUID(),
          ]);
          await client.query(
            `INSERT INTO ${table} (fixture, "updatedAt", "taskId")
             VALUES (3, '2026-11-26 10:00:00', NULL),
                    (4, '2026-11-26 11:00:00', $1)`,
            [randomUUID()],
          );
        }
        if (target === "soko_bot_delegation") {
          await expect(count()).resolves.toMatchObject({
            stdout: countOutput(0),
          });
        } else {
          await expect(count()).rejects.toMatchObject({
            code: 1,
            stdout: countOutput(1),
          });
        }

        await client.query(`DELETE FROM ${table} WHERE fixture = 1`);
        await expect(
          count({
            DATABASE_URL_UNPOOLED: process.env.DATABASE_URL,
            DATABASE_URL: "invalid",
          }),
        ).resolves.toMatchObject({ stdout: countOutput(0) });
      } finally {
        try {
          await client.query(
            `DROP SCHEMA IF EXISTS "${schema}", "${mainnetSchema}" CASCADE`,
          );
        } finally {
          await client.end();
        }
      }
    },
    20_000,
  );
});
