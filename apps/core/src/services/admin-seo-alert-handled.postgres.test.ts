import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { configureSqlTables, sharedTable } from "@sokosumi/database/sql-tables";
import { Pool } from "pg";
import { expect, it, onTestFinished } from "vitest";
import prisma from "@/lib/db/prisma";
import {
  markAdminSeoAlertHandled,
  reopenAdminSeoAlert,
} from "./admin-seo-alert-handled";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const MIGRATION = new URL(
  "../../../../packages/database/prisma/migrations/20261202170000_seo_alert_handled/migration.sql",
  import.meta.url,
);
const LOCK_WAIT_MS = 5000;

// Two real connections, so the second statement waits on the first one's row lock as two admin pages would.
it.skipIf(!enabled)(
  "a save from a page that saw a handling does not bring it back after a concurrent reopen",
  async () => {
    const schema = `seo_handled_${randomUUID().replaceAll("-", "")}`;
    onTestFinished(
      configureSqlTables({
        shared: schema,
        mainnet: `${schema}_mainnet`,
        preprod: `${schema}_preprod`,
        preprodOn: false,
      }),
    );
    const observer = new Pool({ connectionString: process.env.DATABASE_URL });
    // Resolves once a statement on this schema waits for a lock, so the holder commits only after that.
    const waitForLock = async (statement: string) => {
      const deadline = Date.now() + LOCK_WAIT_MS;
      while (Date.now() < deadline) {
        const { rows } = await observer.query(
          "SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE $1 AND query LIKE $2",
          [`%${statement}%`, `%${schema}%`],
        );
        if (rows.length) return;
        await setImmediate();
      }
      throw new Error(`${statement} never waited for the row lock`);
    };
    try {
      await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
        await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
        await tx.$executeRawUnsafe(
          `CREATE TABLE project_seo_analysis(id uuid PRIMARY KEY, "auditId" uuid)`,
        );
        await tx.$executeRawUnsafe(readFileSync(MIGRATION, "utf8"));
      });
      const id = randomUUID();
      await prisma.$executeRaw`INSERT INTO ${sharedTable("project_seo_analysis")} VALUES (${id}::uuid, NULL)`;
      const save = (note: string, seenAt: string | null) =>
        markAdminSeoAlertHandled({
          alertId: id,
          runId: id,
          reasons: ["auditFailed"],
          note,
          handledBy: "staff",
          seenAt,
        });
      const version = async () => {
        const [row] = await prisma.$queryRaw<
          { at: string; note: string }[]
        >`SELECT to_char("updatedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at, note FROM ${sharedTable("seo_alert_handled")}`;
        return row ?? null;
      };
      expect(await save("first", null)).toBe("handled");
      const seen = (await version())?.at ?? null;

      // Page A reopens while page B, which saw the same handling, saves. B waits for A's delete.
      let late: Promise<string> | undefined;
      const reopened = await prisma.$transaction(
        async (tx) => {
          const result = await reopenAdminSeoAlert(
            { alertId: id, seenAt: seen as string },
            tx,
          );
          late = save("stale", seen);
          await waitForLock("seo_alert_handled");
          return result;
        },
        { timeout: LOCK_WAIT_MS * 2 },
      );
      expect(reopened).toBe("reopened");
      expect(await late).toBe("changed");
      expect(await version()).toBeNull();

      // Two pages saw no handling and both save: the first one wins.
      expect(await save("fresh", null)).toBe("handled");
      expect(await save("second", null)).toBe("changed");
      expect((await version())?.note).toBe("fresh");

      // Two pages reopen the same handling at once (a double click): both see the alert open, no 409.
      const fresh = (await version())?.at as string;
      let second: Promise<string> | undefined;
      const first = await prisma.$transaction(
        async (tx) => {
          const result = await reopenAdminSeoAlert(
            { alertId: id, seenAt: fresh },
            tx,
          );
          second = reopenAdminSeoAlert({ alertId: id, seenAt: fresh });
          await waitForLock("seo_alert_handled");
          return result;
        },
        { timeout: LOCK_WAIT_MS * 2 },
      );
      expect(first).toBe("reopened");
      expect(await second).toBe("reopened");
      expect(await version()).toBeNull();
    } finally {
      await prisma.$executeRawUnsafe(
        `DROP SCHEMA IF EXISTS "${schema}" CASCADE`,
      );
      await observer.end();
    }
  },
  LOCK_WAIT_MS * 3,
);
