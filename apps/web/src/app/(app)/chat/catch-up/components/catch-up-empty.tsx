"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Hash, MessageSquare, Sunrise } from "lucide-react";
import { useTranslations } from "next-intl";
import { ChatEmptyState } from "@/app/chat/components/chat-unread-view-header";
import { CreateChannelDialog } from "@/app/chat/components/create-channel-dialog";
import { CreateDirectDialog } from "@/app/chat/components/create-direct-dialog";
import { useOrganizationChatRoomsChanged } from "@/components/chat/organization-chat-events";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { chatQueryKeys } from "@/queries/chat";
import { catchUpFirstStepsQuery } from "./catch-up-first-steps";

interface CatchUpEmptyProps {
  currentUserId: string;
  organizationId: string | null;
}

/** Catch up with nothing unread: caught up, or for a new reader, where to start. */
export function CatchUpEmpty({
  currentUserId,
  organizationId,
}: CatchUpEmptyProps) {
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
  const { data: firstSteps, isPending } = useQuery(
    catchUpFirstStepsQuery(currentUserId, organizationId),
  );

  return (
    <div className={HOLDER_CLASS}>
      <div className={HOLDER_ITEM_CLASS}>
        {isPending ? (
          <div className="flex flex-col items-center gap-2 px-4 py-6" aria-busy>
            <Skeleton className="size-8 rounded-full" />
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-5 w-64 max-w-full" />
          </div>
        ) : firstSteps ? (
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
