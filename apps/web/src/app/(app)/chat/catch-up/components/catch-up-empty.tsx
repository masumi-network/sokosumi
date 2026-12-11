"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Hash, MessageSquare, Sunrise } from "lucide-react";
import { useTranslations } from "next-intl";
import { ChatEmptyState } from "@/app/chat/components/chat-unread-view-header";
import { CreateChannelDialog } from "@/app/chat/components/create-channel-dialog";
import { CreateDirectDialog } from "@/app/chat/components/create-direct-dialog";
import { useOrganizationChatRoomsChanged } from "@/components/chat/organization-chat-events";
import { Button } from "@/components/ui/button";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { chatQueryKeys } from "@/queries/chat";
import type { FirstSteps } from "./catch-up-first-steps";

interface CatchUpEmptyProps {
  /**
   * The overview's first-steps answer, read beside the summary: null or
   * missing (not read) means simply caught up.
   */
  firstSteps: FirstSteps | null | undefined;
}

/** Catch up with nothing unread: caught up, or for a new reader, where to start. */
export function CatchUpEmpty({ firstSteps }: CatchUpEmptyProps) {
  const t = useTranslations("App.Channels.Signals");
  const queryClient = useQueryClient();
  // A room created, joined or left (the dialogs and the control channel both
  // announce it) can end or bring back the first visit: ask again.
  const refresh = () => {
    void queryClient.invalidateQueries({
      queryKey: chatQueryKeys.anyCatchUpFirstSteps(),
    });
  };
  useOrganizationChatRoomsChanged({
    onRemoved: refresh,
    onRoom: refresh,
    onInvalidated: refresh,
  });

  return (
    <div className={HOLDER_CLASS}>
      {/* The panel holds the message on its own, as on Threads: a card would
          frame nothing. The icon disc is `quinary`, the panel's own colour in
          dark mode, so it takes the page background. */}
      <div className="[&_[data-testid=chat-caught-up]>span]:bg-background">
        {firstSteps ? (
          <ChatEmptyState
            icon={Sunrise}
            title={t("firstCatchUpTitle")}
            description={t("firstCatchUpDescription")}
          >
            {firstSteps.canCreateChannel || firstSteps.hasTeammates ? (
              <div className="mt-2 flex flex-wrap justify-center gap-2">
                {firstSteps.canCreateChannel ? (
                  <CreateChannelDialog
                    trigger={
                      <Button type="button" variant="primary" size="sm">
                        <Hash aria-hidden />
                        {t("firstCatchUpCreateChannel")}
                      </Button>
                    }
                  />
                ) : null}
                {firstSteps.hasTeammates ? (
                  <CreateDirectDialog
                    trigger={
                      <Button type="button" variant="secondary" size="sm">
                        <MessageSquare aria-hidden />
                        {t("firstCatchUpMessageTeammate")}
                      </Button>
                    }
                  />
                ) : null}
              </div>
            ) : null}
          </ChatEmptyState>
        ) : (
          <ChatEmptyState
            title={t("caughtUpTitle")}
            description={t("caughtUpDescription")}
          />
        )}
      </div>
    </div>
  );
}
