import { randomUUID } from "node:crypto";
import { repointReconnectedSocialPosts } from "@sokosumi/database/helpers";
import { createSqlTables } from "@sokosumi/database/sql-tables";
import { expect, it, vi } from "vitest";

import prisma from "@/lib/db/prisma";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

it.skipIf(!enabled)(
  "rechecks the retirement audit after the project lock and preserves posts until the replace expires",
  async () => {
    const schema = `repoint_${randomUUID().replaceAll("-", "")}`;
    const { sharedTable: table } = createSqlTables({
      shared: schema,
      mainnet: "unused_mainnet",
      preprod: "unused_preprod",
      preprodOn: false,
    });
    const projectId = randomUUID();
    const project = table("project");
    const connections = table("project_social_connection");
    const posts = table("social_post");
    const audits = table("project_social_connection_audit");
    const intents = table("project_social_connection_intent");
    await prisma.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    try {
      await prisma.$executeRaw`CREATE TABLE ${project} (id uuid PRIMARY KEY)`;
      await prisma.$executeRaw`CREATE TABLE ${connections} (id text PRIMARY KEY, "projectId" uuid, provider text, "externalAccountId" text, status text)`;
      await prisma.$executeRaw`CREATE TABLE ${posts} (id text PRIMARY KEY, "projectId" uuid, "socialConnectionId" text, status text, revision integer, "updatedAt" timestamp)`;
      await prisma.$executeRaw`CREATE TABLE ${audits} ("projectSocialConnectionId" text, action text, "createdAt" timestamp)`;
      await prisma.$executeRaw`CREATE TABLE ${intents} ("socialConnectionId" text, action text, "authConfigId" text, "expiresAt" timestamp)`;
      await prisma.$executeRaw`INSERT INTO ${project} VALUES (${projectId}::uuid)`;
      await prisma.$executeRaw`INSERT INTO ${connections} VALUES
      ('old', ${projectId}::uuid, 'linkedin', 'urn:li:person:alice', 'disconnected'),
      ('new', ${projectId}::uuid, 'linkedin', 'alice', 'active')`;
      await prisma.$executeRaw`INSERT INTO ${posts} VALUES (
      'draft', ${projectId}::uuid, 'old', 'DRAFT', 1, now())`;
      expect(await repointReconnectedSocialPosts(prisma, true, table)).toBe(1);

      // Discovery sees the committed state while the replacement owns the row.
      // Commit its audit only once the repair is actually waiting for the lock.
      let repair: Promise<number> | undefined;
      try {
        await prisma.$transaction(
          async (tx) => {
            const [holder] = await tx.$queryRaw<
              { pid: number }[]
            >`SELECT pg_backend_pid() AS pid
          FROM ${project} WHERE id = ${projectId}::uuid FOR UPDATE`;
            await tx.$executeRaw`INSERT INTO ${audits} VALUES ('old', 'replace_retire', now() AT TIME ZONE 'UTC')`;
            repair = repointReconnectedSocialPosts(prisma, false, table);
            // Keep failures observable even if the transaction is still polling.
            void repair.catch(() => {});
            await vi.waitFor(
              async () => {
                const [row] = await prisma.$queryRaw<
                  { waiting: boolean }[]
                >`SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity WHERE ${holder.pid}::int = ANY(pg_blocking_pids(pid))
          ) AS waiting`;
                expect(row.waiting).toBe(true);
              },
              { timeout: 5000 },
            );
          },
          { timeout: 10000 },
        );
      } finally {
        if (repair) expect(await repair).toBe(0);
      }

      await prisma.$executeRaw`UPDATE ${audits} SET "createdAt" = "createdAt" - interval '16 minutes'`;
      await prisma.$executeRaw`INSERT INTO ${intents} VALUES ('old', 'replace', 'config', (now() AT TIME ZONE 'UTC') + interval '10 minutes')`;
      expect(await repointReconnectedSocialPosts(prisma, false, table)).toBe(0);
      await prisma.$executeRaw`UPDATE ${intents} SET "expiresAt" = "expiresAt" - interval '11 minutes'`;
      expect(await repointReconnectedSocialPosts(prisma, false, table)).toBe(1);
      expect(await repointReconnectedSocialPosts(prisma, false, table)).toBe(0);
      expect(
        await prisma.$queryRaw`SELECT "socialConnectionId", revision FROM ${posts}`,
      ).toEqual([{ socialConnectionId: "new", revision: 2 }]);
    } finally {
      await prisma.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
    }
  },
  20000,
);
