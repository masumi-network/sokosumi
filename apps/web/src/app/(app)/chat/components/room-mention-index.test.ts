import type { ChatRoom } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";

import { ROOM_MENTION_ALL_ID } from "./room-helpers";
import {
  buildRoomMentionIndex,
  partitionRoomMentionIds,
} from "./room-mention-index";

const ME = "user-me";

function room(overrides: Partial<ChatRoom>): ChatRoom {
  return {
    kind: "channel",
    userMembers: [
      { id: ME, name: "Me", email: "me@example.test", image: null },
      { id: "user-ana", name: "", email: "ana@example.test", image: null },
    ],
    coworkerMembers: [
      { id: "cw-1", name: "Writer", slug: "writer", image: null },
    ],
    sokoBotMembers: [{ id: "bot-1", name: "Ops Bot", image: null }],
    ...overrides,
  } as unknown as ChatRoom;
}

describe("buildRoomMentionIndex", () => {
  it("pins @all first, leaves the sender out, and names a nameless member by email", () => {
    const index = buildRoomMentionIndex(room({}), ME, "Everyone");

    expect(Object.keys(index.mentionRecords)).toEqual([
      ROOM_MENTION_ALL_ID,
      "user-ana",
      "cw-1",
      "bot-1",
    ]);
    expect(index.mentionRecords["user-ana"]?.value).toBe("ana@example.test");
    expect(index.usersById.get("user-ana")?.name).toBe("ana@example.test");
    expect(index.sokoBotsBySlug.get("ops-bot")?.id).toBe("bot-1");
  });

  // A 1:1 has nobody else for @all to reach, and an empty room has no catalog.
  it("offers no @all in a 1:1 and no mentions without a room", () => {
    const direct = room({
      kind: "direct",
      coworkerMembers: [],
      sokoBotMembers: [],
    });
    expect(
      buildRoomMentionIndex(direct, ME, "Everyone").mentionRecords,
    ).not.toHaveProperty(ROOM_MENTION_ALL_ID);
    expect(buildRoomMentionIndex(null, ME, "Everyone").mentionRecords).toEqual(
      {},
    );
  });
});

describe("partitionRoomMentionIds", () => {
  it("sends each member to its list and drops @all, the sender and strangers", () => {
    const index = buildRoomMentionIndex(room({}), ME, "Everyone");

    expect(
      partitionRoomMentionIds(
        index,
        [ROOM_MENTION_ALL_ID, "user-ana", ME, "cw-1", "bot-1", "user-gone"],
        ME,
      ),
    ).toEqual({
      mentionedCoworkerIds: ["cw-1"],
      mentionedSokoBotIds: ["bot-1"],
      mentionedUserIds: ["user-ana"],
    });
  });
});
