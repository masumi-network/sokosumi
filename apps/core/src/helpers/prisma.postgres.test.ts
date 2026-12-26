/**
 * The error helpers against what Prisma really throws for model and raw
 * queries. A new Prisma major changes these shapes.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter @sokosumi/core test src/helpers/prisma.postgres.test.ts
 */
import { createPrismaClient } from "@sokosumi/database/client";
import { isPrismaUniqueViolation } from "@sokosumi/database/prisma-unique-violation";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as coreErrors from "@/helpers/prisma";
import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";

const errors = { ...coreErrors, isPrismaUniqueViolation };
const url = process.env.DATABASE_URL;
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  url?.startsWith("postgres");

describe.skipIf(!enabled)("database error helpers on PostgreSQL", () => {
  let database: Awaited<ReturnType<typeof copyPostgresTestDatabase>>;
  let prisma: ReturnType<typeof createPrismaClient>;
  /** A second pool, so its statements wait for the first one's locks. */
  let other: ReturnType<typeof createPrismaClient>;

  beforeAll(async () => {
    database = await copyPostgresTestDatabase(
      process.env.POSTGRES_TEST_TEMPLATE_URL ?? url!,
      "cron_test",
    );
    prisma = createPrismaClient(database.url, { schema: "shared" });
    other = createPrismaClient(database.url, { schema: "shared" });
    await prisma.lock.create({ data: { key: "held" } });
  }, 60_000);

  afterAll(async () => {
    await prisma.$disconnect();
    await other.$disconnect();
    await database.drop();
  }, 60_000);

  async function failureOf(work: PromiseLike<unknown>): Promise<unknown> {
    try {
      await work;
    } catch (error) {
      return error;
    }
    throw new Error("The query did not fail");
  }

  function accepted(error: unknown): string[] {
    return Object.entries(errors)
      .filter(([name]) => name.startsWith("is"))
      .filter(([, helper]) => helper(error) === true)
      .map(([name]) => name)
      .sort();
  }

  it("classifies a unique violation", async () => {
    const model = await failureOf(
      prisma.lock.create({ data: { key: "held" } }),
    );
    const raw = await failureOf(prisma.$executeRaw`
      INSERT INTO shared."Lock" ("id", "key", "updatedAt")
      VALUES ('second', 'held', now())
    `);

    expect(accepted(model)).toEqual([
      "isLockKeyUniqueConstraintError",
      "isPrismaUniqueViolation",
    ]);
    expect(accepted(raw)).toEqual([]);
    expect(errors.getDriverSqlState(raw)).toBe("23505");
  });

  it("classifies a foreign-key violation", async () => {
    const model = await failureOf(
      prisma.account.create({
        data: { accountId: "a", providerId: "p", userId: "nobody" },
      }),
    );
    const raw = await failureOf(prisma.$executeRaw`
      INSERT INTO shared."account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt")
      VALUES ('a', 'a', 'p', 'nobody', now(), now())
    `);

    expect(accepted(model)).toEqual(["isPrismaForeignKeyViolation"]);
    expect(accepted(raw)).toEqual([]);
    expect(errors.getDriverSqlState(raw)).toBe("23503");
  });

  it("classifies a missing record", async () => {
    const model = await failureOf(
      prisma.lock.update({ where: { key: "absent" }, data: {} }),
    );

    expect(accepted(model)).toEqual(["isPrismaRecordNotFoundError"]);
  });

  it.each([
    ["lock_timeout", ["isPostgresLockNotAvailable", "isPostgresLockTimeout"]],
    ["statement_timeout", []],
  ])("classifies a wait ended by %s", async (setting, lockHelpers) => {
    await prisma.$transaction(async (holder) => {
      await holder.$queryRaw`
        SELECT 1 FROM shared."Lock" WHERE "key" = 'held' FOR UPDATE
      `;
      const blocked = (work: "model" | "raw") =>
        failureOf(
          other.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT set_config(${setting}, '100', true)`;
            if (work === "model") {
              await tx.lock.update({
                where: { key: "held" },
                data: { isLocked: true },
              });
            } else {
              await tx.$queryRaw`
                SELECT 1 FROM shared."Lock" WHERE "key" = 'held' FOR UPDATE
              `;
            }
          }),
        );

      for (const error of [await blocked("model"), await blocked("raw")]) {
        expect(accepted(error)).toEqual(
          expect.arrayContaining([...lockHelpers, "isPrismaBoundExceeded"]),
        );
        expect(errors.isPrismaUniqueViolation(error)).toBe(false);
      }
    });
  });
});
