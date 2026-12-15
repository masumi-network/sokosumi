import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import {
  createSqlTables,
  sqlTableLayoutFromEnv,
} from "@sokosumi/database/sql-tables";
import { describe, expect, it } from "vitest";
import { rolledBack } from "@/test/split-layout";

const { sharedTable } = createSqlTables(sqlTableLayoutFromEnv(process.env));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const ORG1 = `org-${randomUUID()}`;
const ORG2 = `org-${randomUUID()}`;
const WS1 = randomUUID();
const ANA = `ana-${randomUUID()}`;
const BEN = `ben-${randomUUID()}`;
const CY = `cy-${randomUUID()}`;
const BOT = randomUUID();
const VENDOR = randomUUID();
const COWORKER = `coworker-${randomUUID()}`;
const PAIR_KEY = [ANA, BEN].sort().join(":");
const GROUP_KEY = `direct:v2:${[ANA, BEN, CY]
  .map((id) => `user:${id}`)
  .sort()
  .join(":")}`;
const BOT_KEY = `sokoBot:${ANA}:${BOT}`;
const FORMER_KEY = [ANA, CY].sort().join(":");
const COWORKER_KEY = `coworker:${ANA}:${COWORKER}`;

const PERSONAL_PAIR = randomUUID();
const PERSONAL_GROUP = randomUUID();
const PERSONAL_FORMER_PAIR = randomUUID();
const BOT_DIRECT = randomUUID();
const CHANNEL = randomUUID();
const ORG1_COWORKER = randomUUID();
const ORG2_COWORKER = randomUUID();

const at = (minute: number) => new Date(Date.UTC(2026, 9, 1, 12, minute));

async function roomsWithKey(tx: Prisma.TransactionClient, directKey: string) {
  return tx.$queryRaw<{ id: string; organizationId: string | null }[]>`
    SELECT id::text, "organizationId" FROM ${sharedTable("chat_room")} WHERE "directKey" = ${directKey}`;
}

async function roomIdsOf(tx: Prisma.TransactionClient, userId: string) {
  const rows = await tx.$queryRaw<{ roomId: string }[]>`
    SELECT "roomId"::text FROM ${sharedTable("chat_room_user_member")} WHERE "userId" = ${userId} ORDER BY "roomId"`;
  return rows.map((row) => row.roomId).sort();
}

describe.skipIf(!enabled)(
  "Personal Directs on Organization exit against PostgreSQL",
  () => {
    it("keeps Personal Directs on Organization exit, drops its Channels and AI Directs, and restores nothing on rejoin", async () => {
      await rolledBack(async (tx) => {
        for (const id of [ANA, BEN, CY]) {
          await tx.$executeRaw`INSERT INTO ${sharedTable("user")} (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (${id}, ${id}, ${`${id}@fixture.invalid`}, true, now(), now())`;
        }
        for (const org of [ORG1, ORG2]) {
          await tx.$executeRaw`INSERT INTO ${sharedTable("organization")} (id, name, slug) VALUES (${org}, ${org}, ${org})`;
          for (const userId of [ANA, BEN]) {
            await tx.$executeRaw`INSERT INTO ${sharedTable("member")} (id, "userId", "organizationId", role, "createdAt") VALUES (${randomUUID()}, ${userId}, ${org}, 'member', now())`;
          }
        }
        await tx.$executeRaw`INSERT INTO ${sharedTable("workspace")} (id, "organizationId", "updatedAt") VALUES (${WS1}::uuid, ${ORG1}, now())`;
        await tx.$executeRaw`INSERT INTO ${sharedTable("soko_bot")} (id, "userId", "workspaceId", "updatedAt") VALUES (${BOT}::uuid, ${ANA}, ${WS1}::uuid, now())`;
        await tx.$executeRaw`INSERT INTO ${sharedTable("vendor")} (id, name, slug, "updatedAt") VALUES (${VENDOR}::uuid, 'Vendor', ${`vendor-${VENDOR}`}, now())`;
        await tx.$executeRaw`INSERT INTO ${sharedTable("coworker")} (id, slug, name, "vendorId", "updatedAt") VALUES (${COWORKER}, ${COWORKER}, 'Coworker', ${VENDOR}::uuid, now())`;

        const rooms: [string, string | null, string, string, number][] = [
          [PERSONAL_PAIR, null, "direct", PAIR_KEY, 0],
          [PERSONAL_GROUP, null, "direct", GROUP_KEY, 0],
          [PERSONAL_FORMER_PAIR, null, "direct", FORMER_KEY, 0],
          [BOT_DIRECT, ORG1, "direct", BOT_KEY, 0],
          [ORG1_COWORKER, ORG1, "direct", COWORKER_KEY, 0],
          [ORG2_COWORKER, ORG2, "direct", COWORKER_KEY, 10],
        ];
        for (const [id, org, kind, key, minute] of rooms) {
          await tx.$executeRaw`INSERT INTO ${sharedTable("chat_room")} (id, "organizationId", name, kind, "directKey", "createdByUserId", "createdAt", "updatedAt") VALUES (${id}::uuid, ${org}, 'Direct', ${kind}, ${key}, ${ANA}, ${at(minute)}, ${at(minute)})`;
        }
        await tx.$executeRaw`INSERT INTO ${sharedTable("chat_room")} (id, "organizationId", name, slug, kind, discoverability, "createdByUserId", "updatedAt") VALUES (${CHANNEL}::uuid, ${ORG1}, 'general', ${`general-${CHANNEL}`}, 'channel', 'public', ${ANA}, now())`;
        await tx.$executeRaw`INSERT INTO ${sharedTable("chat_room_soko_bot_member")} (id, "roomId", "sokoBotId") VALUES (${randomUUID()}::uuid, ${BOT_DIRECT}::uuid, ${BOT}::uuid)`;
        for (const roomId of [ORG1_COWORKER, ORG2_COWORKER]) {
          await tx.$executeRaw`INSERT INTO ${sharedTable("chat_room_coworker_member")} (id, "roomId", "coworkerId") VALUES (${randomUUID()}::uuid, ${roomId}::uuid, ${COWORKER})`;
        }

        const memberships: [string, string][] = [
          [PERSONAL_PAIR, ANA],
          [PERSONAL_PAIR, BEN],
          [PERSONAL_GROUP, ANA],
          [PERSONAL_GROUP, BEN],
          [PERSONAL_FORMER_PAIR, ANA],
          [PERSONAL_FORMER_PAIR, CY],
          [BOT_DIRECT, ANA],
          [CHANNEL, ANA],
          [ORG1_COWORKER, ANA],
          [ORG2_COWORKER, ANA],
        ];
        for (const [roomId, userId] of memberships) {
          await tx.$executeRaw`INSERT INTO ${sharedTable("chat_room_user_member")} (id, "roomId", "userId", access, "createdAt") VALUES (${randomUUID()}::uuid, ${roomId}::uuid, ${userId}, 'member', now())`;
        }

        await tx.$executeRaw`DELETE FROM ${sharedTable("member")} WHERE "userId" = ${ANA} AND "organizationId" = ${ORG1}`;

        // Org1's Coworker 1:1 goes with the Channel; Org2's stays.
        const anaAfterExit = [
          PERSONAL_PAIR,
          PERSONAL_GROUP,
          PERSONAL_FORMER_PAIR,
          ORG2_COWORKER,
        ].sort();
        expect(await roomIdsOf(tx, ANA)).toEqual(anaAfterExit);
        expect(await roomsWithKey(tx, BOT_KEY)).toEqual([]);

        await tx.$executeRaw`INSERT INTO ${sharedTable("member")} (id, "userId", "organizationId", role, "createdAt") VALUES (${randomUUID()}, ${ANA}, ${ORG1}, 'member', now())`;

        expect(await roomIdsOf(tx, ANA)).toEqual(anaAfterExit);
      });
    });
  },
);
