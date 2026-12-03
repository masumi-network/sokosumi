import { readFileSync } from "node:fs";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { expect, it } from "vitest";
import prisma from "@/lib/db/prisma";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

it.skipIf(!enabled)(
  "changes only the 60 ms user-key windows and is safe to repeat",
  async () => {
    const migration = readFileSync(
      new URL(
        "../../../../packages/database/prisma/migrations/20261203124724_correct_legacy_api_key_rate_limit_window/migration.sql",
        import.meta.url,
      ),
      "utf8",
    );

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`CREATE TEMP TABLE "apikey" (LIKE ${sharedTable("apikey")} INCLUDING DEFAULTS) ON COMMIT DROP`;
      await tx.$executeRaw`
      INSERT INTO pg_temp."apikey"
        (id, key, "referenceId", "rateLimitTimeWindow", "rateLimitMax", enabled, "rateLimitEnabled", "requestCount", "createdAt", "updatedAt")
      VALUES
        ('legacy', 'fixture', 'fixture-user', 60, 100, true, true, 17, now(), now()),
        ('legacy-disabled', 'fixture', 'fixture-user', 60, 12, false, false, 4, now(), now()),
        ('modern', 'fixture', 'fixture-user', 60000, 100, true, true, 83, now(), now()),
        ('no-window', 'fixture', 'fixture-user', NULL, NULL, true, false, 0, now(), now()),
        ('other-window', 'fixture', 'fixture-user', 5000, 20, true, true, 2, now(), now())`;

      const read = () => tx.$queryRaw<
        { id: string; window: number | null; fields: unknown }[]
      >`
      SELECT id, "rateLimitTimeWindow" AS window,
        to_jsonb(apikey) - 'rateLimitTimeWindow' - 'key' AS fields
      FROM pg_temp."apikey" ORDER BY id`;
      const before = await read();
      expect(await tx.$executeRawUnsafe(migration)).toBe(2);
      expect(await tx.$executeRawUnsafe(migration)).toBe(0);

      const after = await read();
      expect(after.map(({ id, window }) => [id, window])).toEqual([
        ["legacy", 60_000],
        ["legacy-disabled", 60_000],
        ["modern", 60_000],
        ["no-window", null],
        ["other-window", 5_000],
      ]);
      expect(after.map(({ fields }) => fields)).toEqual(
        before.map(({ fields }) => fields),
      );
    });
  },
);
