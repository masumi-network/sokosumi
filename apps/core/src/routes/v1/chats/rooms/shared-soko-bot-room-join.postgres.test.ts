import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { createPrismaClient } from "@sokosumi/database/client";
import {
  createSqlTables,
  sqlTableLayoutFromEnv,
} from "@sokosumi/database/sql-tables";
import { afterAll, describe, expect, it } from "vitest";
import { testSchemaNames } from "@/test/split-layout";

const { sharedTable } = createSqlTables(sqlTableLayoutFromEnv(process.env));
const sharedSchema = testSchemaNames().DATABASE_SCHEMA_SHARED;

const url = process.env.DATABASE_URL;
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  url?.startsWith("postgres");
const db =
  enabled && url ? createPrismaClient(url, { schema: sharedSchema }) : null;
afterAll(async () => {
  await db?.$disconnect();
});

class RollbackStub extends Error {}

const REAL_ORG = `org-${randomUUID()}`;
const REAL_WS = randomUUID();
const REAL_ROOM = randomUUID();
const ANA = `ana-${randomUUID()}`;
const BEN = `ben-${randomUUID()}`;
const CY = `cy-${randomUUID()}`;

// The real schema with every trigger. `userId` is NOT NULL until the schema
// flip, so the transaction drops it to hold a shared bot, then rolls back.
async function withRealSharedRoom(
  run: (tx: Prisma.TransactionClient) => Promise<void>,
) {
  if (!db) throw new Error("Missing integration database");
  await db
    .$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(
          `ALTER TABLE ${sharedTable("soko_bot").sql} ALTER COLUMN "userId" DROP NOT NULL`,
        );
        for (const id of [ANA, BEN, CY]) {
          await tx.$executeRaw`INSERT INTO ${sharedTable("user")} (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (${id}, ${id}, ${`${id}@fixture.invalid`}, true, now(), now())`;
        }
        await tx.$executeRaw`INSERT INTO ${sharedTable("organization")} (id, name, slug) VALUES (${REAL_ORG}, 'Org', ${REAL_ORG})`;
        await tx.$executeRaw`INSERT INTO ${sharedTable("workspace")} (id, "organizationId", "updatedAt") VALUES (${REAL_WS}::uuid, ${REAL_ORG}, now())`;
        await tx.$executeRaw`INSERT INTO ${sharedTable("chat_room")} (id, "organizationId", name, slug, kind, discoverability, "createdByUserId", "updatedAt") VALUES (${REAL_ROOM}::uuid, ${REAL_ORG}, 'Team Bot', 'team-bot', 'channel', 'public', ${ANA}, now())`;
        await tx.$executeRaw`INSERT INTO ${sharedTable("soko_bot")} (id, "userId", "workspaceId", "sharedRoomId", "updatedAt") VALUES (${randomUUID()}::uuid, NULL, ${REAL_WS}::uuid, ${REAL_ROOM}::uuid, now())`;
        // Ana and Ben join after the room exists, so the trigger adds them.
        for (const userId of [ANA, BEN]) {
          await tx.$executeRaw`INSERT INTO ${sharedTable("member")} (id, "userId", "organizationId", role, "createdAt") VALUES (${randomUUID()}, ${userId}, ${REAL_ORG}, 'member', now())`;
        }
        await run(tx);
        throw new RollbackStub();
      },
      { timeout: 20000 },
    )
    .catch((error: unknown) => {
      if (!(error instanceof RollbackStub)) throw error;
    });
}

async function inRealRoom(tx: Prisma.TransactionClient, userId: string) {
  const [row] = await tx.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM ${sharedTable("chat_room_user_member")}
    WHERE "roomId" = ${REAL_ROOM}::uuid AND "userId" = ${userId}`;
  return row?.n === 1;
}

describe.skipIf(!enabled)(
  "shared Soko Bot room join on the real schema",
  () => {
    it("joins a new member and refuses a bot row with an owner", async () => {
      await withRealSharedRoom(async (tx) => {
        await tx.$executeRaw`INSERT INTO ${sharedTable("member")} (id, "userId", "organizationId", role, "createdAt") VALUES (${randomUUID()}, ${CY}, ${REAL_ORG}, 'member', now())`;
        expect(await inRealRoom(tx, CY)).toBe(true);

        await expect(
          tx.$executeRaw`INSERT INTO ${sharedTable("soko_bot")} (id, "userId", "workspaceId", "sharedRoomId", "updatedAt") VALUES (${randomUUID()}::uuid, ${ANA}, ${REAL_WS}::uuid, ${randomUUID()}::uuid, now())`,
        ).rejects.toThrow(/soko_bot_shared_room_owner_check/);
      });
    });

    it("takes a leaver out and puts them back when they rejoin", async () => {
      await withRealSharedRoom(async (tx) => {
        expect(await inRealRoom(tx, ANA)).toBe(true);
        expect(await inRealRoom(tx, BEN)).toBe(true);

        await tx.$executeRaw`DELETE FROM ${sharedTable("member")} WHERE "userId" = ${BEN} AND "organizationId" = ${REAL_ORG}`;
        expect(await inRealRoom(tx, BEN)).toBe(false);

        await tx.$executeRaw`INSERT INTO ${sharedTable("member")} (id, "userId", "organizationId", role, "createdAt") VALUES (${randomUUID()}, ${BEN}, ${REAL_ORG}, 'member', now())`;
        expect(await inRealRoom(tx, BEN)).toBe(true);
      });
    });
  },
);

const BLOCKED_PROOF_MS = 300;

interface RaceIds {
  org: string;
  workspace: string;
  room: string;
  bot: string;
  owner: string;
  joiner: string;
}

function raceIds(): RaceIds {
  return {
    org: `org-${randomUUID()}`,
    workspace: randomUUID(),
    room: randomUUID(),
    bot: randomUUID(),
    owner: `owner-${randomUUID()}`,
    joiner: `joiner-${randomUUID()}`,
  };
}

function deferred() {
  let release!: () => void;
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { done, release };
}

function stillPending(promise: Promise<unknown>) {
  return Promise.race([
    promise.then(() => "finished"),
    new Promise((resolve) =>
      setTimeout(() => resolve("blocked"), BLOCKED_PROOF_MS),
    ),
  ]);
}

// Two real connections need committed fixtures, so this commits them and
// removes them after. Each cleanup step runs on its own, so a failing DELETE
// cannot skip the NOT NULL restore. NOT NULL comes back only if it was there.
async function withRaceFixtures(
  run: (
    ids: RaceIds,
    clientA: ReturnType<typeof createPrismaClient>,
    clientB: ReturnType<typeof createPrismaClient>,
  ) => Promise<void>,
) {
  if (!url || !db) throw new Error("Missing integration database");
  const scratch = db;
  const ids = raceIds();
  const clientA = createPrismaClient(url, { schema: sharedSchema });
  const clientB = createPrismaClient(url, { schema: sharedSchema });
  const [column] = await scratch.$queryRaw<{ is_nullable: string }[]>`
    SELECT is_nullable FROM information_schema.columns
    WHERE table_schema = ${sharedSchema}
      AND table_name = 'soko_bot' AND column_name = 'userId'`;
  const restoreNotNull = column?.is_nullable === "NO";
  const failures: unknown[] = [];
  const step = async (work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (error) {
      failures.push(error);
    }
  };
  try {
    await scratch.$executeRawUnsafe(
      `ALTER TABLE ${sharedTable("soko_bot").sql} ALTER COLUMN "userId" DROP NOT NULL`,
    );
    for (const id of [ids.owner, ids.joiner]) {
      await scratch.$executeRaw`INSERT INTO ${sharedTable("user")} (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (${id}, ${id}, ${`${id}@fixture.invalid`}, true, now(), now())`;
    }
    await scratch.$executeRaw`INSERT INTO ${sharedTable("organization")} (id, name, slug) VALUES (${ids.org}, 'Race', ${ids.org})`;
    await scratch.$executeRaw`INSERT INTO ${sharedTable("workspace")} (id, "organizationId", "updatedAt") VALUES (${ids.workspace}::uuid, ${ids.org}, now())`;
    await run(ids, clientA, clientB);
  } finally {
    await step(
      () =>
        scratch.$executeRaw`DELETE FROM ${sharedTable("soko_bot")} WHERE id = ${ids.bot}::uuid`,
    );
    if (restoreNotNull) {
      await step(() =>
        scratch.$executeRawUnsafe(
          `ALTER TABLE ${sharedTable("soko_bot").sql} ALTER COLUMN "userId" SET NOT NULL`,
        ),
      );
    }
    await step(
      () =>
        scratch.$executeRaw`DELETE FROM ${sharedTable("chat_room")} WHERE id = ${ids.room}::uuid`,
    );
    await step(
      () =>
        scratch.$executeRaw`DELETE FROM ${sharedTable("member")} WHERE "organizationId" = ${ids.org}`,
    );
    await step(
      () =>
        scratch.$executeRaw`DELETE FROM ${sharedTable("workspace")} WHERE id = ${ids.workspace}::uuid`,
    );
    await step(
      () =>
        scratch.$executeRaw`DELETE FROM ${sharedTable("organization")} WHERE id = ${ids.org}`,
    );
    await step(
      () =>
        scratch.$executeRaw`DELETE FROM ${sharedTable("user")} WHERE id IN (${ids.owner}, ${ids.joiner})`,
    );
    await step(() => clientA.$disconnect());
    await step(() => clientB.$disconnect());
  }
  if (failures.length > 0) throw failures[0];
}

function insertMember(
  client: Prisma.TransactionClient | ReturnType<typeof createPrismaClient>,
  ids: RaceIds,
) {
  return client.$executeRaw`INSERT INTO ${sharedTable("member")} (id, "userId", "organizationId", role, "createdAt") VALUES (${randomUUID()}, ${ids.joiner}, ${ids.org}, 'member', now())`;
}

// Room creation (layer 15) must run READ COMMITTED: lock the organization
// FOR NO KEY UPDATE first, then read the members in a later statement.
describe.skipIf(!enabled)("shared Soko Bot room join under a race", () => {
  // Room creation locks first, a member joins during it: the trigger's
  // FOR SHARE holds the join until the room is committed, then joins it.
  it("holds a member insert until the room creation commits", async () => {
    await withRaceFixtures(async (ids, clientA, clientB) => {
      const locked = deferred();
      const gate = deferred();
      try {
        const creation = clientA.$transaction(
          async (tx) => {
            await tx.$queryRaw`SELECT 1 FROM ${sharedTable("organization")} WHERE id = ${ids.org} FOR NO KEY UPDATE`;
            locked.release();
            await gate.done;
            await tx.$executeRaw`INSERT INTO ${sharedTable("chat_room")} (id, "organizationId", name, slug, kind, discoverability, "createdByUserId", "updatedAt") VALUES (${ids.room}::uuid, ${ids.org}, 'Race Bot', 'race-bot', 'channel', 'public', ${ids.owner}, now())`;
            await tx.$executeRaw`INSERT INTO ${sharedTable("soko_bot")} (id, "userId", "workspaceId", "sharedRoomId", "updatedAt") VALUES (${ids.bot}::uuid, NULL, ${ids.workspace}::uuid, ${ids.room}::uuid, now())`;
          },
          { timeout: 20000 },
        );
        await Promise.race([locked.done, creation]);

        const join = (async () => insertMember(clientB, ids))();
        const early = await stillPending(join);
        gate.release();
        await creation;
        await join;

        expect(early).toBe("blocked");
        const [row] = await clientA.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM ${sharedTable("chat_room_user_member")}
          WHERE "roomId" = ${ids.room}::uuid AND "userId" = ${ids.joiner}`;
        expect(row?.n).toBe(1);
      } finally {
        gate.release();
      }
    });
  }, 30000);

  // A member joins first and finds no room yet: the creation's lock waits
  // for that join to commit, and its later member read must see it. Under
  // REPEATABLE READ the snapshot is fixed by the lock statement, before the
  // join commits, so the read misses the member. Hence READ COMMITTED.
  it.each([
    { isolationLevel: "ReadCommitted" as const, seen: 1 },
    { isolationLevel: "RepeatableRead" as const, seen: 0 },
  ])(
    "a creation in $isolationLevel that waited for a join reads $seen new member",
    async ({ isolationLevel, seen }) => {
      await withRaceFixtures(async (ids, clientA, clientB) => {
        const inserted = deferred();
        const gate = deferred();
        try {
          const join = clientB.$transaction(
            async (tx) => {
              await insertMember(tx, ids);
              inserted.release();
              await gate.done;
            },
            { timeout: 20000 },
          );
          await Promise.race([inserted.done, join]);

          const creation = clientA.$transaction(
            async (tx) => {
              await tx.$queryRaw`SELECT 1 FROM ${sharedTable("organization")} WHERE id = ${ids.org} FOR NO KEY UPDATE`;
              const [row] = await tx.$queryRaw<{ n: number }[]>`
                SELECT count(*)::int AS n FROM ${sharedTable("member")}
                WHERE "organizationId" = ${ids.org} AND "userId" = ${ids.joiner}`;
              return row?.n;
            },
            { timeout: 20000, isolationLevel },
          );
          const early = await stillPending(creation);
          gate.release();
          await join;

          expect(early).toBe("blocked");
          expect(await creation).toBe(seen);
        } finally {
          gate.release();
        }
      });
    },
    30000,
  );
});
