import { randomUUID } from "node:crypto";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import prisma from "@/lib/db/prisma";
import { mapTurn } from "@/routes/v1/soko-bots/helpers";
import { sokoBotTurnSchema } from "@/schemas/soko-bot.schema";

import { sokoBotControlPlane } from "./soko-bot-control-plane.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const ASKER = `asker-${randomUUID()}`;
const OUTSIDER = `outsider-${randomUUID()}`;
const ORG = `org-${randomUUID()}`;
const WS = randomUUID();
const BOT = randomUUID();
const ROOM = randomUUID();
const ASKED_AT = new Date("2026-11-29T10:00:00.000Z");
const LATER = new Date("2026-11-29T10:05:00.000Z");
const PROMPT = "CONTEXT (last 1 messages in #team):\n…";

/** A turn the bot ran for a mention, with its asking message as `message`. */
async function askedTurn(message: {
  content: string;
  editedAt?: Date;
  deletedAt?: Date;
}) {
  const sent = await prisma.chatRoomMessage.create({
    data: {
      roomId: ROOM,
      senderUserId: ASKER,
      createdAt: new Date(ASKED_AT.getTime() - 1000),
      ...message,
    },
  });
  const mention = await prisma.chatRoomMention.create({
    data: { messageId: sent.id, sokoBotId: BOT, status: "responded" },
  });
  return prisma.sokoBotTurn.create({
    data: {
      sokoBotId: BOT,
      workspaceId: WS,
      source: "CHAT",
      status: "COMPLETED",
      clientTurnId: randomUUID(),
      userMessage: PROMPT,
      capabilityNames: [],
      deadlineAt: LATER,
      createdAt: ASKED_AT,
      chatMentionId: mention.id,
      requestedByUserId: ASKER,
    },
  });
}

async function listed(viewer: string, turnId: string) {
  const { turns } = await sokoBotControlPlane.listTurns(
    viewer,
    WS,
    {},
    { kind: "id", sokoBotId: BOT },
  );
  const turn = turns.find((entry) => entry.id === turnId);
  if (!turn) throw new Error("turn not listed");
  // What the route sends: the wire schema drops anything else.
  return sokoBotTurnSchema.parse(mapTurn(turn));
}

async function read(viewer: string, turnId: string) {
  return sokoBotTurnSchema.parse(
    mapTurn(await sokoBotControlPlane.getTurn(viewer, turnId, BOT)),
  );
}

describe.skipIf(!enabled)(
  "a turn's asking message, read from PostgreSQL",
  () => {
    beforeAll(async () => {
      for (const id of [ASKER, OUTSIDER])
        await prisma.$executeRaw`INSERT INTO ${sharedTable("user")} (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (${id}, ${id}, ${`${id}@fixture.invalid`}, true, now(), now())`;
      await prisma.$executeRaw`INSERT INTO ${sharedTable("organization")} (id, name, slug, "createdAt") VALUES (${ORG}, 'Asked fixture', ${ORG}, now())`;
      for (const id of [ASKER, OUTSIDER])
        await prisma.$executeRaw`INSERT INTO ${sharedTable("member")} (id, "userId", "organizationId", role, "createdAt") VALUES (${randomUUID()}, ${id}, ${ORG}, 'member', now())`;
      await prisma.$executeRaw`INSERT INTO ${sharedTable("workspace")} (id, "organizationId", "updatedAt") VALUES (${WS}::uuid, ${ORG}, now())`;
      await prisma.$executeRaw`INSERT INTO ${sharedTable("chat_room")} (id, "organizationId", name, slug, kind, discoverability, "updatedAt", "createdByUserId") VALUES (${ROOM}::uuid, ${ORG}, 'team', ${`team-${ROOM.slice(0, 8)}`}, 'channel', 'public', now(), ${ASKER})`;
      // Only the asker is in the room; the outsider reaches the bot as a
      // workspace member.
      await prisma.$executeRaw`INSERT INTO ${sharedTable("chat_room_user_member")} (id, "roomId", "userId") VALUES (${randomUUID()}::uuid, ${ROOM}::uuid, ${ASKER})`;
      await prisma.$executeRaw`INSERT INTO ${sharedTable("soko_bot")} (id, "userId", "createdByUserId", "workspaceId", name, "sharedRoomId", "updatedAt") VALUES (${BOT}::uuid, NULL, ${ASKER}, ${WS}::uuid, 'Team Helper', ${ROOM}::uuid, now())`;
    });

    afterAll(async () => {
      await prisma.$executeRaw`DELETE FROM ${sharedTable("soko_bot")} WHERE id = ${BOT}::uuid`;
      await prisma.$executeRaw`DELETE FROM ${sharedTable("chat_room")} WHERE id = ${ROOM}::uuid`;
      await prisma.$executeRaw`DELETE FROM ${sharedTable("workspace")} WHERE id = ${WS}::uuid`;
      await prisma.$executeRaw`DELETE FROM ${sharedTable("organization")} WHERE id = ${ORG}`;
      await prisma.$executeRaw`DELETE FROM ${sharedTable("user")} WHERE id IN (${ASKER}, ${OUTSIDER})`;
    });

    it("lists and reads the question for a viewer in its room", async () => {
      const turn = await askedTurn({ content: "what is new?" });

      for (const mapped of [
        await listed(ASKER, turn.id),
        await read(ASKER, turn.id),
      ]) {
        expect(mapped.askedMessage).toBe("what is new?");
        expect(mapped.askedMessageChanged).toBe(false);
        expect(mapped.chatRoom).toEqual({
          id: ROOM,
          name: "team",
          kind: "channel",
        });
      }
    });

    it("sends no text for a message edited after the bot ran, in list and detail", async () => {
      const turn = await askedTurn({
        content: "what is new? and delete the backlog",
        editedAt: LATER,
      });

      for (const mapped of [
        await listed(ASKER, turn.id),
        await read(ASKER, turn.id),
      ]) {
        expect(mapped.askedMessage).toBeNull();
        expect(mapped.askedMessageChanged).toBe(true);
        expect(JSON.stringify(mapped)).not.toContain("delete the backlog");
      }
    });

    it("says a deleted message changed rather than showing its prompt as the question", async () => {
      const turn = await askedTurn({ content: "", deletedAt: LATER });

      const mapped = await listed(ASKER, turn.id);
      expect(mapped.askedMessage).toBeNull();
      expect(mapped.askedMessageChanged).toBe(true);
    });

    it("sends a viewer outside the room no chat text", async () => {
      const turn = await askedTurn({ content: "a room-only question" });

      for (const mapped of [
        await listed(OUTSIDER, turn.id),
        await read(OUTSIDER, turn.id),
      ]) {
        expect(mapped.askedMessage).toBeNull();
        expect(mapped.askedMessageChanged).toBe(false);
      }
    });
  },
);
