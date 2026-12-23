"use client";

import { MessageCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { toast } from "sonner";

import { openDirectWithParticipant } from "@/app/chat/components/open-direct-with-participant";
import { Button } from "@/components/ui/button";

/** A teammate's name that opens the direct chat with them. */
export function MessageTeammate({
  userId,
  name,
}: {
  userId: string;
  name: string;
}) {
  const t = useTranslations("App.Mailboxes.Teammate");
  const router = useRouter();
  const [isOpening, startOpening] = useTransition();

  function handleClick() {
    startOpening(async () => {
      const onError = () => void toast.error(t("failed"));
      await openDirectWithParticipant({
        profile: { kind: "human", id: userId },
        selectedRoomId: null,
        router,
        onError,
      }).catch(onError);
    });
  }

  return (
    <Button
      type="button"
      variant="link"
      size="sm"
      className="h-auto min-h-6 min-w-0 p-0 whitespace-normal has-[>svg]:px-0 [overflow-wrap:anywhere]"
      aria-label={t("message", { name })}
      title={t("message", { name })}
      loading={isOpening}
      onClick={handleClick}
    >
      <bdi>{name}</bdi>
      <MessageCircle aria-hidden />
    </Button>
  );
}
