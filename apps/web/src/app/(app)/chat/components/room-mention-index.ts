import type {
  ChatRoom,
  ChatRoomCoworkerParticipant,
  ChatRoomSokoBotParticipant,
  ChatRoomUserParticipant,
} from "@sokosumi/core-client";
import type { MentionRecordEntry } from "@/components/ui/mention-textarea-utils";
import { slugifyMentionValue } from "@/lib/utils/mention-parser";
import {
  buildRoomAllMentionRecord,
  ROOM_MENTION_ALL_ID,
  type RoomMentionParticipant,
  shouldIncludeRoomAllMention,
  sokoBotMentionSlug,
} from "./room-helpers";

/** What a composer needs to offer and resolve mentions in one room. */
export interface RoomMentionIndex {
  coworkersById: Map<string, ChatRoomCoworkerParticipant>;
  coworkersBySlug: Map<string, ChatRoomCoworkerParticipant>;
  sokoBotsById: Map<string, ChatRoomSokoBotParticipant>;
  sokoBotsBySlug: Map<string, ChatRoomSokoBotParticipant>;
  usersById: Map<string, ChatRoomUserParticipant>;
  usersBySlug: Map<string, ChatRoomUserParticipant>;
  mentionRecords: Record<string, MentionRecordEntry<RoomMentionParticipant>>;
}

export interface PartitionedMentionIds {
  mentionedCoworkerIds: string[];
  mentionedSokoBotIds: string[];
  mentionedUserIds: string[];
}

/**
 * The mention catalog of one room. The room view and the Feed's reply
 * composer both use it, so a mention picks the same members in both.
 * `allLabel` is what the room-wide mention reads as.
 */
export function buildRoomMentionIndex(
  room: ChatRoom | null | undefined,
  currentUserId: string,
  allLabel: string,
): RoomMentionIndex {
  const userMembers = room?.userMembers ?? [];
  const coworkerMembers = room?.coworkerMembers ?? [];
  const sokoBotMembers = room?.sokoBotMembers ?? [];

  const humanEntries = userMembers
    .filter((user) => user.id !== currentUserId)
    .map((user) => {
      const participant: RoomMentionParticipant = {
        kind: "human",
        id: user.id,
        name: user.name || user.email,
        email: user.email,
        slug: "",
        image: user.image,
      };
      return [
        user.id,
        {
          value: user.name || user.email,
          searchText: user.email,
          slug: participant.slug,
          data: participant,
        },
      ] as const;
    });
  const coworkerEntries = coworkerMembers.map((coworker) => {
    const participant: RoomMentionParticipant = {
      kind: "coworker",
      id: coworker.id,
      name: coworker.name,
      slug: coworker.slug,
      image: coworker.image,
    };
    return [
      coworker.id,
      { value: coworker.name, slug: coworker.slug, data: participant },
    ] as const;
  });
  const sokoBotEntries = sokoBotMembers.map((sokoBot) => {
    const slug = sokoBotMentionSlug(sokoBot);
    const participant: RoomMentionParticipant = {
      kind: "sokoBot",
      id: sokoBot.id,
      name: sokoBot.name,
      slug,
      image: sokoBot.image,
    };
    return [
      sokoBot.id,
      { value: sokoBot.name, slug, data: participant },
    ] as const;
  });
  const entries: Array<
    readonly [string, MentionRecordEntry<RoomMentionParticipant>]
  > = [...humanEntries, ...coworkerEntries, ...sokoBotEntries];
  if (room && shouldIncludeRoomAllMention(room, currentUserId)) {
    // Pin @all first so the picker surfaces it above long member lists.
    entries.unshift([ROOM_MENTION_ALL_ID, buildRoomAllMentionRecord(allLabel)]);
  }

  return {
    coworkersById: new Map(coworkerMembers.map((c) => [c.id, c])),
    coworkersBySlug: new Map(coworkerMembers.map((c) => [c.slug, c])),
    sokoBotsById: new Map(sokoBotMembers.map((s) => [s.id, s])),
    sokoBotsBySlug: new Map(
      sokoBotMembers.map((s) => [sokoBotMentionSlug(s), s]),
    ),
    usersById: new Map(
      userMembers.map((user) => [
        user.id,
        { ...user, name: user.name || user.email },
      ]),
    ),
    usersBySlug: new Map(
      userMembers.map((user) => [slugifyMentionValue(user.name), user]),
    ),
    mentionRecords: Object.fromEntries(entries),
  };
}

/**
 * Splits the mention keys a composer resolved into the lists a send takes.
 * A key that names no member, such as the room-wide mention, goes in no list:
 * that mention travels in the message text. The sender never mentions
 * themselves.
 */
export function partitionRoomMentionIds(
  index: Pick<RoomMentionIndex, "coworkersById" | "sokoBotsById" | "usersById">,
  selectedKeys: readonly string[],
  currentUserId: string,
): PartitionedMentionIds {
  const mentionedCoworkerIds: string[] = [];
  const mentionedSokoBotIds: string[] = [];
  const mentionedUserIds: string[] = [];
  for (const id of selectedKeys) {
    if (index.coworkersById.has(id)) {
      mentionedCoworkerIds.push(id);
    } else if (index.sokoBotsById.has(id)) {
      mentionedSokoBotIds.push(id);
    } else if (index.usersById.has(id) && id !== currentUserId) {
      mentionedUserIds.push(id);
    }
  }
  return { mentionedCoworkerIds, mentionedSokoBotIds, mentionedUserIds };
}
