"use client";

import type {
  ChatRoomMessage,
  ChatRoomSokoBotParticipant,
} from "@sokosumi/core-client";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";

import { sokoBotMentionSlug } from "./room-helpers";

type RoomBot = Pick<ChatRoomSokoBotParticipant, "id" | "name" | "sharedRoomId">;

/**
 * The shared bot whose own room this is, when my latest message there names
 * no one: the bot answers only mentions, so that message gets no reply.
 */
export function unansweredSokoBotOfRoom<T extends RoomBot>(
  room: { id: string; sokoBotMembers: readonly T[] },
  last: ChatRoomMessage | undefined,
  currentUserId: string,
): T | null {
  if (
    !last ||
    last.deletedAt ||
    last.sender.type !== "user" ||
    last.sender.user.id !== currentUserId ||
    last.mentions.length > 0
  )
    return null;
  return (
    room.sokoBotMembers.find((bot) => bot.sharedRoomId === room.id) ?? null
  );
}

/** "Studio Helper answers when you mention it." with a button that mentions it. */
export function SokoBotMentionHint({
  sokoBot,
  onMention,
}: {
  sokoBot: Pick<ChatRoomSokoBotParticipant, "id" | "name">;
  /** Gets the mention as composer markdown. */
  onMention: (mention: string) => void;
}) {
  const t = useTranslations("App.Channels.SokoBotMentionHint");
  return (
    <div className="pointer-events-auto bg-background mb-1.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border px-3 py-2 text-sm">
      <p className="text-muted-foreground min-w-0 flex-1">
        {t("answersWhenMentioned", { name: sokoBot.name })}
      </p>
      <Button
        type="button"
        size="sm"
        onClick={() =>
          onMention(`@${sokoBot.id}:${sokoBotMentionSlug(sokoBot)}`)
        }
      >
        {t("mention", { name: sokoBot.name })}
      </Button>
    </div>
  );
}
