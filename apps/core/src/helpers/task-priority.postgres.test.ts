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

const { sharedTable, sharedType } = createSqlTables(
  sqlTableLayoutFromEnv(process.env),
);

describe.skipIf(!enabled)("task priority against PostgreSQL", () => {
  it("defaults to NONE and orders urgent first, none last", async () => {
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

      const defaultId = `default-${randomUUID()}`;
      const lowId = `low-${randomUUID()}`;
      const urgentId = `urgent-${randomUUID()}`;
      const mediumId = `medium-${randomUUID()}`;
      const highId = `high-${randomUUID()}`;

      await tx.$executeRaw`
        INSERT INTO ${sharedTable("task")} (
          "id", "updatedAt", "workspaceId", "ownerId", "name"
        ) VALUES (
          ${defaultId}, NOW(), ${workspaceId}::uuid, ${ownerId}, 'Default priority'
        )`;
      for (const [id, priority] of [
        [lowId, "LOW"],
        [urgentId, "URGENT"],
        [mediumId, "MEDIUM"],
        [highId, "HIGH"],
      ] as const) {
        await tx.$executeRaw`
          INSERT INTO ${sharedTable("task")} (
            "id", "updatedAt", "workspaceId", "ownerId", "name", "priority"
          ) VALUES (
            ${id}, NOW(), ${workspaceId}::uuid, ${ownerId}, ${priority}, ${priority}::${sharedType("TaskPriority")}
          )`;
      }

      const rows = await tx.$queryRaw<{ id: string; priorityText: string }[]>`
        SELECT id, priority::text AS "priorityText"
        FROM ${sharedTable("task")}
        WHERE "workspaceId" = ${workspaceId}::uuid
        ORDER BY priority ASC, id ASC`;

      expect(rows.map((row) => row.id)).toEqual([
        urgentId,
        highId,
        mediumId,
        lowId,
        defaultId,
      ]);
      expect(rows.at(-1)?.priorityText).toBe("NONE");
    });
  });
});
