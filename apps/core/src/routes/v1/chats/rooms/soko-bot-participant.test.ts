import { describe, expect, it } from "vitest";

import { CUSO_FACE_URL } from "@/lib/cuso-face";
import { chatRoomSokoBotParticipantSchema } from "@/schemas/chat-room-participant.schema";

import {
  type ChatRoomSokoBotRow,
  mapChatRoomSokoBotParticipant,
} from "./soko-bot-participant";

const BOT_ID = "01960001-0001-7001-8001-000000000099";
const ROOM_ID = "01960001-0001-7001-8001-0000000000ab";

function row(overrides: Partial<ChatRoomSokoBotRow> = {}): ChatRoomSokoBotRow {
  return {
    id: BOT_ID,
    name: "Zero",
    avatarImageUrl: null,
    avatarSeed: null,
    avatarCode: null,
    versionId: null,
    userId: "user_ana",
    projectId: null,
    sharedRoomId: null,
    user: { name: "Ana Lopez" },
    ...overrides,
  };
}

describe("mapChatRoomSokoBotParticipant", () => {
  it("shows a personal bot exactly as before, with its owner", () => {
    const participant = mapChatRoomSokoBotParticipant(row());

    expect(participant).toEqual({
      id: BOT_ID,
      name: "Zero",
      caption: "Ana's personal assistant",
      image: null,
      avatarCode: null,
      avatarSeed: "orb:user_ana",
      ownerUserId: "user_ana",
      scope: "personal",
      sharedRoomId: null,
      cmoProjectId: null,
      presence: "online",
    });
    expect(chatRoomSokoBotParticipantSchema.parse(participant)).toEqual(
      participant,
    );
  });

  it.each([
    ["project", "project_1", "Project assistant"],
    ["workspace", null, "Workspace assistant"],
  ] as const)(
    "shows a shared %s bot with no owner, seeded from its own id",
    (scope, projectId, caption) => {
      const participant = mapChatRoomSokoBotParticipant(
        row({ userId: null, projectId, sharedRoomId: ROOM_ID, user: null }),
      );

      expect(participant).toMatchObject({
        caption,
        avatarSeed: `orb:${BOT_ID}`,
        ownerUserId: null,
        scope,
        sharedRoomId: ROOM_ID,
        cmoProjectId: null,
      });
      expect(chatRoomSokoBotParticipantSchema.parse(participant)).toEqual(
        participant,
      );
    },
  );

  it("keeps a chosen avatar seed and image", () => {
    expect(
      mapChatRoomSokoBotParticipant(
        row({
          userId: null,
          user: null,
          avatarSeed: "orb:jewel-sky:x",
          avatarImageUrl: "https://example.com/bot.png",
        }),
      ),
    ).toMatchObject({
      avatarSeed: "orb:jewel-sky:x",
      image: "https://example.com/bot.png",
    });
  });

  it("shows every Cuso with his fixed face, not the look he got at hire", () => {
    expect(
      mapChatRoomSokoBotParticipant(
        row({
          userId: null,
          user: null,
          projectId: "project_1",
          versionId: "cmo-v23",
          avatarCode: "v1.owl.sky",
          avatarImageUrl: "https://blob.example/owl.webp",
        }),
      ),
    ).toMatchObject({
      image: CUSO_FACE_URL,
      avatarCode: null,
      cmoProjectId: "project_1",
    });
  });
});
