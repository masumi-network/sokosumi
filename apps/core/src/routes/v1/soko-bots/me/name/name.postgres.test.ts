import { randomUUID } from "node:crypto";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";

import { mountById } from "./put";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const OWNER = `owner-${randomUUID()}`;
const ADMIN = `admin-${randomUUID()}`;
const ORG = `org-${randomUUID()}`;
const WS = randomUUID();
const BOT = randomUUID();
const ROOM = randomUUID();
const TRIGGER = `fail_room_rename_${randomUUID().replaceAll("-", "")}`;

function rename(userId: string, name: string) {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId,
      organizationId: ORG,
      role: "user",
      authenticationMethod: "session",
    });
    c.set("workspaceContext", {
      workspaceId: WS,
      userId,
      organizationId: ORG,
    });
    await next();
  });
  app.onError(errorHandler);
  mountById(app);
  return app.request(`http://localhost/${BOT}/name`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
}

async function names() {
  const [bot, room] = await Promise.all([
    prisma.sokoBot.findUniqueOrThrow({
      where: { id: BOT },
      select: { name: true },
    }),
    prisma.chatRoom.findUniqueOrThrow({
      where: { id: ROOM },
      select: { name: true },
    }),
  ]);
  return { bot: bot.name, room: room.name };
}

async function setNames(name: string) {
  await prisma.$executeRaw`UPDATE ${sharedTable("soko_bot")} SET name = ${name} WHERE id = ${BOT}::uuid`;
  await prisma.$executeRaw`UPDATE ${sharedTable("chat_room")} SET name = ${name} WHERE id = ${ROOM}::uuid`;
}

describe.skipIf(!enabled)(
  "renaming a shared Soko Bot against PostgreSQL",
  () => {
    beforeAll(async () => {
      for (const id of [OWNER, ADMIN])
        await prisma.$executeRaw`INSERT INTO ${sharedTable("user")} (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (${id}, ${id}, ${`${id}@fixture.invalid`}, true, now(), now())`;
      await prisma.$executeRaw`INSERT INTO ${sharedTable("organization")} (id, name, slug, "createdAt") VALUES (${ORG}, 'Rename fixture', ${ORG}, now())`;
      await prisma.$executeRaw`INSERT INTO ${sharedTable("member")} (id, "userId", "organizationId", role, "createdAt") VALUES (${randomUUID()}, ${OWNER}, ${ORG}, 'owner', now())`;
      await prisma.$executeRaw`INSERT INTO ${sharedTable("member")} (id, "userId", "organizationId", role, "createdAt") VALUES (${randomUUID()}, ${ADMIN}, ${ORG}, 'admin', now())`;
      await prisma.$executeRaw`INSERT INTO ${sharedTable("workspace")} (id, "organizationId", "updatedAt") VALUES (${WS}::uuid, ${ORG}, now())`;
      await prisma.$executeRaw`INSERT INTO ${sharedTable("chat_room")} (id, "organizationId", name, slug, kind, discoverability, "updatedAt", "createdByUserId") VALUES (${ROOM}::uuid, ${ORG}, 'Team Helper', ${`team-helper-${ROOM.slice(0, 8)}`}, 'channel', 'public', now(), ${OWNER})`;
      await prisma.$executeRaw`INSERT INTO ${sharedTable("soko_bot")} (id, "userId", "createdByUserId", "workspaceId", name, "sharedRoomId", "updatedAt") VALUES (${BOT}::uuid, NULL, ${OWNER}, ${WS}::uuid, 'Team Helper', ${ROOM}::uuid, now())`;
      // Fails only this room's write to one name, so the rollback case has a
      // room write that throws inside the rename's transaction.
      await prisma.$executeRawUnsafe(`
      CREATE FUNCTION ${TRIGGER}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.id = '${ROOM}'::uuid AND NEW.name = 'Room write fails' THEN
          RAISE EXCEPTION 'room write failed';
        END IF;
        RETURN NEW;
      END $$`);
      await prisma.$executeRawUnsafe(
        `CREATE TRIGGER ${TRIGGER} BEFORE UPDATE ON ${sharedTable("chat_room").sql} FOR EACH ROW EXECUTE FUNCTION ${TRIGGER}()`,
      );
    });

    afterAll(async () => {
      await prisma.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS ${TRIGGER} ON ${sharedTable("chat_room").sql}`,
      );
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${TRIGGER}()`);
      await prisma.$executeRaw`DELETE FROM ${sharedTable("soko_bot")} WHERE id = ${BOT}::uuid`;
      await prisma.$executeRaw`DELETE FROM ${sharedTable("chat_room")} WHERE id = ${ROOM}::uuid`;
      await prisma.$executeRaw`DELETE FROM ${sharedTable("workspace")} WHERE id = ${WS}::uuid`;
      await prisma.$executeRaw`DELETE FROM ${sharedTable("organization")} WHERE id = ${ORG}`;
      await prisma.$executeRaw`DELETE FROM ${sharedTable("user")} WHERE id IN (${OWNER}, ${ADMIN})`;
    });

    beforeEach(async () => {
      await setNames("Team Helper");
    });

    it("renames the bot and its room together", async () => {
      expect((await rename(OWNER, "Studio Helper")).status).toBe(200);
      expect(await names()).toEqual({
        bot: "Studio Helper",
        room: "Studio Helper",
      });
    });

    it("keeps a room someone renamed by hand", async () => {
      await prisma.$executeRaw`UPDATE ${sharedTable("chat_room")} SET name = 'Our room' WHERE id = ${ROOM}::uuid`;
      expect((await rename(OWNER, "Studio Helper")).status).toBe(200);
      expect(await names()).toEqual({ bot: "Studio Helper", room: "Our room" });
    });

    it("leaves bot and room on the same name when two admins rename at once", async () => {
      for (let round = 0; round < 5; round++) {
        await setNames("Team Helper");
        const responses = await Promise.all([
          rename(OWNER, `Helper B${round}`),
          rename(ADMIN, `Helper C${round}`),
        ]);
        expect(responses.map((response) => response.status)).toEqual([
          200, 200,
        ]);
        const { bot, room } = await names();
        expect([`Helper B${round}`, `Helper C${round}`]).toContain(bot);
        expect(room).toBe(bot);
      }
    });

    it("rolls the bot's rename back when the room write fails", async () => {
      const response = await rename(OWNER, "Room write fails");

      expect(response.status).toBe(500);
      expect(await names()).toEqual({
        bot: "Team Helper",
        room: "Team Helper",
      });
      // A retry still matches the room against the bot's real name.
      expect((await rename(OWNER, "Studio Helper")).status).toBe(200);
      expect(await names()).toEqual({
        bot: "Studio Helper",
        room: "Studio Helper",
      });
    });
  },
);
