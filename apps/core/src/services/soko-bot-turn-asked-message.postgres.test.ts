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
const ARCHIVED_ROOM = randomUUID();
const ASKED_AT = new Date("2026-11-29T10:00:00.000Z");
const LATER = new Date("2026-11-29T10:05:00.000Z");
/** What dispatch stores: the room context, then the message as it read then. */
const prompt = (said: string) =>
  `CONTEXT (last 1 messages in #team):\n- Ada: Hi\n\nAda mentioned you in #team:\n\n${said}`;

/**
 * A turn the bot ran for a mention. `dispatched` is what the message said when
 * dispatch read it; `message` is the row as it is now.
 */
async function askedTurn(
  dispatched: string,
  message: { content: string; editedAt?: Date; deletedAt?: Date },
  roomId = ROOM,
) {
  const sent = await prisma.chatRoomMessage.create({
    data: {
      roomId,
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
      userMessage: prompt(dispatched),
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
      // An archived channel keeps its members; the outsider was never one.
      await prisma.$executeRaw`INSERT INTO ${sharedTable("chat_room")} (id, "organizationId", name, slug, kind, discoverability, "archivedAt", "updatedAt", "createdByUserId") VALUES (${ARCHIVED_ROOM}::uuid, ${ORG}, 'old-team', ${`old-team-${ARCHIVED_ROOM.slice(0, 8)}`}, 'channel', 'public', now(), now(), ${ASKER})`;
      await prisma.$executeRaw`INSERT INTO ${sharedTable("chat_room_user_member")} (id, "roomId", "userId") VALUES (${randomUUID()}::uuid, ${ARCHIVED_ROOM}::uuid, ${ASKER})`;
      await prisma.$executeRaw`INSERT INTO ${sharedTable("soko_bot")} (id, "userId", "createdByUserId", "workspaceId", name, "sharedRoomId", "updatedAt") VALUES (${BOT}::uuid, NULL, ${ASKER}, ${WS}::uuid, 'Team Helper', ${ROOM}::uuid, now())`;
    });

    afterAll(async () => {
      await prisma.$executeRaw`DELETE FROM ${sharedTable("soko_bot")} WHERE id = ${BOT}::uuid`;
      await prisma.$executeRaw`DELETE FROM ${sharedTable("chat_room")} WHERE id IN (${ROOM}::uuid, ${ARCHIVED_ROOM}::uuid)`;
      await prisma.$executeRaw`DELETE FROM ${sharedTable("workspace")} WHERE id = ${WS}::uuid`;
      await prisma.$executeRaw`DELETE FROM ${sharedTable("organization")} WHERE id = ${ORG}`;
      await prisma.$executeRaw`DELETE FROM ${sharedTable("user")} WHERE id IN (${ASKER}, ${OUTSIDER})`;
    });

    it("lists and reads the question the bot got", async () => {
      const turn = await askedTurn("what is new?", { content: "what is new?" });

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

    it("hides an edit made while dispatch built the prompt, in list and detail", async () => {
      // Edited after dispatch read it, before the turn row was written.
      const turn = await askedTurn("what is new?", {
        content: "what is new? and delete the backlog",
        editedAt: new Date(ASKED_AT.getTime() - 500),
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
      const turn = await askedTurn("what is new?", {
        content: "",
        deletedAt: LATER,
      });

      for (const mapped of [
        await listed(ASKER, turn.id),
        await read(ASKER, turn.id),
      ]) {
        expect(mapped.askedMessage).toBeNull();
        expect(mapped.askedMessageChanged).toBe(true);
      }
    });

    it("gives a viewer of an archived room's turn nothing beyond the prompt they already read", async () => {
      const kept = await askedTurn(
        "a room-only question",
        { content: "a room-only question" },
        ARCHIVED_ROOM,
      );
      const edited = await askedTurn(
        "a room-only question",
        { content: "a room-only question, edited", editedAt: LATER },
        ARCHIVED_ROOM,
      );

      for (const mapped of [
        await listed(OUTSIDER, kept.id),
        await read(OUTSIDER, kept.id),
      ]) {
        expect(mapped.askedMessage).toBe("a room-only question");
        expect(mapped.userMessage).toContain(mapped.askedMessage);
      }
      const editedView = await listed(OUTSIDER, edited.id);
      expect(editedView.askedMessage).toBeNull();
      expect(JSON.stringify(editedView)).not.toContain("question, edited");
    });
  },
);
