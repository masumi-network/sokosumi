import { randomUUID } from "node:crypto";
import {
  createSqlTables,
  sqlTableLayoutFromEnv,
} from "@sokosumi/database/sql-tables";
import { describe, expect, it } from "vitest";
import { rolledBack } from "@/test/split-layout";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const { sharedTable } = createSqlTables(sqlTableLayoutFromEnv(process.env));

describe.skipIf(!enabled)(
  "Soko Bot administrator audit against PostgreSQL",
  () => {
    it("refuses updates and deletes on soko_bot_admin_action", async () => {
      await rolledBack(async (tx) => {
        const { id } = await tx.sokoBotAdminAction.create({
          data: {
            operationId: `op-${randomUUID()}`,
            status: "SUCCEEDED",
            sokoBotId: randomUUID(),
            userId: `user-${randomUUID()}`,
            operatorId: `operator-${randomUUID()}`,
            action: "suspend",
            reason: "fixture",
          },
        });

        await tx.$executeRawUnsafe("SAVEPOINT refused_update");
        await expect(
          tx.$executeRaw`
            UPDATE ${sharedTable("soko_bot_admin_action")}
            SET reason = 'altered'
            WHERE id = ${id}::uuid`,
        ).rejects.toThrow(/soko_bot_admin_action is append-only/);
        await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT refused_update");

        await tx.$executeRawUnsafe("SAVEPOINT refused_delete");
        await expect(
          tx.$executeRaw`
            DELETE FROM ${sharedTable("soko_bot_admin_action")}
            WHERE id = ${id}::uuid`,
        ).rejects.toThrow(/soko_bot_admin_action is append-only/);
        await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT refused_delete");
      });
    });
  },
);
