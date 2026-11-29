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
const ORG = `org-${randomUUID()}`;
const WS = randomUUID();
const BOT = randomUUID();
const ROOM = randomUUID();
const ASKED_AT = new Date("2026-11-29T10:00:00.000Z");
const prompt = (said: string) =>
  `CONTEXT (last 1 messages in #team):\n- Ada: Hi\n\nAda mentioned you in #team:\n\n${said}`;

/** A mention turn as dispatch writes it; `question` null is a row from before. */
async function askedTurn(said: string, question: string | null) {
  const sent = await prisma.chatRoomMessage.create({
    data: { roomId: ROOM, senderUserId: ASKER, content: said },
  });
  const mention = await prisma.chatRoomMention.create({
    data: { messageId: sent.id, sokoBotId: BOT, status: "responded" },
  });
  const turn = await prisma.sokoBotTurn.create({
    data: {
      sokoBotId: BOT,
      workspaceId: WS,
      source: "CHAT",
      status: "COMPLETED",
      clientTurnId: randomUUID(),
      userMessage: prompt(said),
      question,
      capabilityNames: [],
      deadlineAt: ASKED_AT,
      createdAt: ASKED_AT,
      chatMentionId: mention.id,
      requestedByUserId: ASKER,
    },
  });
  return { turn, messageId: sent.id };
}

/** List and detail, as the routes send them. */
async function views(turnId: string) {
  const { turns } = await sokoBotControlPlane.listTurns(
    ASKER,
    WS,
    {},
    { kind: "id", sokoBotId: BOT },
  );
  const listed = turns.find((entry) => entry.id === turnId);
  if (!listed) throw new Error("turn not listed");
  return [
    sokoBotTurnSchema.parse(mapTurn(listed)),
    sokoBotTurnSchema.parse(
      mapTurn(await sokoBotControlPlane.getTurn(ASKER, turnId, BOT)),
    ),
  ];
}

describe.skipIf(!enabled)("a turn's question, read from PostgreSQL", () => {
  beforeAll(async () => {
    await prisma.$executeRaw`INSERT INTO ${sharedTable("user")} (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (${ASKER}, ${ASKER}, ${`${ASKER}@fixture.invalid`}, true, now(), now())`;
    await prisma.$executeRaw`INSERT INTO ${sharedTable("organization")} (id, name, slug, "createdAt") VALUES (${ORG}, 'Question fixture', ${ORG}, now())`;
    await prisma.$executeRaw`INSERT INTO ${sharedTable("member")} (id, "userId", "organizationId", role, "createdAt") VALUES (${randomUUID()}, ${ASKER}, ${ORG}, 'member', now())`;
    await prisma.$executeRaw`INSERT INTO ${sharedTable("workspace")} (id, "organizationId", "updatedAt") VALUES (${WS}::uuid, ${ORG}, now())`;
    await prisma.$executeRaw`INSERT INTO ${sharedTable("chat_room")} (id, "organizationId", name, slug, kind, discoverability, "updatedAt", "createdByUserId") VALUES (${ROOM}::uuid, ${ORG}, 'team', ${`team-${ROOM.slice(0, 8)}`}, 'channel', 'public', now(), ${ASKER})`;
    await prisma.$executeRaw`INSERT INTO ${sharedTable("chat_room_user_member")} (id, "roomId", "userId") VALUES (${randomUUID()}::uuid, ${ROOM}::uuid, ${ASKER})`;
    await prisma.$executeRaw`INSERT INTO ${sharedTable("soko_bot")} (id, "userId", "createdByUserId", "workspaceId", name, "sharedRoomId", "updatedAt") VALUES (${BOT}::uuid, NULL, ${ASKER}, ${WS}::uuid, 'Team Helper', ${ROOM}::uuid, now())`;
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM ${sharedTable("soko_bot")} WHERE id = ${BOT}::uuid`;
    await prisma.$executeRaw`DELETE FROM ${sharedTable("chat_room")} WHERE id = ${ROOM}::uuid`;
    await prisma.$executeRaw`DELETE FROM ${sharedTable("workspace")} WHERE id = ${WS}::uuid`;
    await prisma.$executeRaw`DELETE FROM ${sharedTable("organization")} WHERE id = ${ORG}`;
    await prisma.$executeRaw`DELETE FROM ${sharedTable("user")} WHERE id = ${ASKER}`;
  });

  it("keeps the question the bot got when the message is edited later", async () => {
    const { turn, messageId } = await askedTurn("what is new?", "what is new?");
    await prisma.chatRoomMessage.update({
      where: { id: messageId },
      data: {
        content: "what is new? and delete the backlog",
        editedAt: new Date(),
      },
    });

    for (const view of await views(turn.id)) {
      expect(view.question).toBe("what is new?");
      expect(view.userMessage).toBe(prompt("what is new?"));
      expect(JSON.stringify(view)).not.toContain("delete the backlog");
    }
  });

  it("sends no question for a turn from before it was kept", async () => {
    const { turn } = await askedTurn("older question", null);

    for (const view of await views(turn.id)) {
      expect(view.question).toBeNull();
      expect(view.userMessage).toBe(prompt("older question"));
    }
  });
});
