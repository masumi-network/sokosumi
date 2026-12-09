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
  "Soko Bot owner scope check against PostgreSQL",
  () => {
    it("refuses a bot that is both personal and project scoped", async () => {
      await rolledBack(async (tx) => {
        const ownerId = `owner-${randomUUID()}`;
        await tx.user.create({
          data: {
            id: ownerId,
            name: "Owner",
            email: `${ownerId}@example.test`,
            emailVerified: true,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        });
        const { id: workspaceId } = await tx.workspace.create({
          data: { userId: ownerId },
        });
        const { id: projectId } = await tx.project.create({
          data: { workspaceId, name: "Scoped project" },
        });
        const { id: botId } = await tx.sokoBot.create({
          data: { userId: ownerId, workspaceId },
        });

        await tx.$executeRawUnsafe("SAVEPOINT refused_update");
        await expect(
          tx.$executeRaw`
            UPDATE ${sharedTable("soko_bot")}
            SET "projectId" = ${projectId}::uuid
            WHERE id = ${botId}::uuid`,
        ).rejects.toThrow(/soko_bot_owner_scope_check/);
        await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT refused_update");
      });
    });
  },
);
