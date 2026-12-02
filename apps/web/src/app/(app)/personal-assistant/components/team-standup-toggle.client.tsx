"use client";

import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";

import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { setSokoBotTeamStandupAction } from "@/lib/actions/soko-bot/action";
import { useSokoBotTargetId } from "./soko-bot-target";

/** Whether the bot joins #Stand-up and, for personal bots, shares sanitized work context. */
export function TeamStandupToggle({
  initial,
  initialShareWorkContext = true,
  isPersonal = true,
}: {
  initial: boolean;
  initialShareWorkContext?: boolean;
  isPersonal?: boolean;
}) {
  const t = useTranslations("App.SokoBot.Settings");
  const id = useId();
  const workContextId = useId();
  const botId = useSokoBotTargetId();
  const [enabled, setEnabled] = useState(initial);
  const [shareWorkContext, setShareWorkContext] = useState(
    initialShareWorkContext,
  );
  const [isPending, startTransition] = useTransition();
  const [isWorkContextPending, startWorkContextTransition] = useTransition();

  function handleChange(next: boolean) {
    setEnabled(next);
    startTransition(async () => {
      const result = await setSokoBotTeamStandupAction({
        enabled: next,
        botId,
      });
      if (!result.ok) {
        setEnabled(!next);
        toast.error(result.error.message ?? t("teamStandupError"));
      }
    });
  }

  function handleWorkContextChange(next: boolean) {
    setShareWorkContext(next);
    startWorkContextTransition(async () => {
      const result = await setSokoBotTeamStandupAction({
        shareWorkContext: next,
        botId,
      });
      if (!result.ok) {
        setShareWorkContext(!next);
        toast.error(result.error.message ?? t("teamStandupWorkContextError"));
      }
    });
  }

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5">
          <Label htmlFor={id} className="text-sm font-medium">
            {t("teamStandupTitle")}
          </Label>
          <p className="text-muted-foreground text-xs">
            {t("teamStandupDescription")}
          </p>
        </div>
        <Switch
          id={id}
          checked={enabled}
          disabled={isPending}
          onCheckedChange={handleChange}
        />
      </div>
      {enabled && isPersonal ? (
        <div className="border-border ml-4 flex items-start justify-between gap-3 border-l pl-3">
          <div className="space-y-0.5">
            <Label htmlFor={workContextId} className="text-sm font-medium">
              {t("teamStandupWorkContextTitle")}
            </Label>
            <p className="text-muted-foreground text-xs">
              {t("teamStandupWorkContextDescription")}
            </p>
          </div>
          <Switch
            id={workContextId}
            checked={shareWorkContext}
            disabled={isWorkContextPending}
            onCheckedChange={handleWorkContextChange}
          />
        </div>
      ) : null}
    </div>
  );
}
