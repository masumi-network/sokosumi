"use client";

import type { ChatRoomSokoBotParticipant } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { sokoBotMentionSlug } from "./room-helpers";

/**
 * "Studio Helper answers when you mention it." with a button that mentions
 * it. Stays mounted without a bot, so its status region is in place before
 * the line appears and screen readers announce it.
 */
export function SokoBotMentionHint({
  sokoBot,
  onMention,
}: {
  sokoBot: Pick<ChatRoomSokoBotParticipant, "id" | "name"> | null;
  /** Gets the mention as composer markdown. */
  onMention: (mention: string) => void;
}) {
  const t = useTranslations("App.Channels.SokoBotMentionHint");
  return (
    <div
      className={cn(
        sokoBot
          ? "pointer-events-auto bg-background mb-1.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border px-3 py-2 text-sm"
          : "contents",
      )}
    >
      <p
        role="status"
        className={sokoBot ? "text-muted-foreground min-w-0 flex-1" : "sr-only"}
      >
        {sokoBot ? t("answersWhenMentioned", { name: sokoBot.name }) : null}
      </p>
      {sokoBot ? (
        <Button
          type="button"
          size="sm"
          onClick={() =>
            onMention(`@${sokoBot.id}:${sokoBotMentionSlug(sokoBot)}`)
          }
        >
          {t("mention", { name: sokoBot.name })}
        </Button>
      ) : null}
    </div>
  );
}
