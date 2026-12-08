"use client";

import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { setAdminAgentShownAction } from "@/lib/actions/admin-agents/action";

interface AgentVisibilityToggleProps {
  agentId: string;
  initialIsShown: boolean;
}

/** Shows or hides the Agent in the catalog. The switch moves only after Core confirms. */
export function AgentVisibilityToggle({
  agentId,
  initialIsShown,
}: AgentVisibilityToggleProps) {
  const t = useTranslations("App.Admin.Agents.AgentDetail.visibility");
  const id = useId();
  const [isShown, setIsShown] = useState(initialIsShown);
  const [isPending, startTransition] = useTransition();

  function onCheckedChange(next: boolean) {
    startTransition(async () => {
      const result = await setAdminAgentShownAction({
        agentId,
        isShown: next,
      });
      if (!result.ok) {
        toast.error(result.error.message ?? t("error"));
        return;
      }
      setIsShown(result.value.registry.isShown);
      toast.success(
        result.value.registry.isShown ? t("shownSuccess") : t("hiddenSuccess"),
      );
    });
  }

  return (
    <div className="flex items-center gap-2">
      <Switch
        id={id}
        checked={isShown}
        disabled={isPending}
        aria-describedby={`${id}-state`}
        onCheckedChange={onCheckedChange}
      />
      <Label htmlFor={id}>{t("label")}</Label>
      <span id={`${id}-state`} className="text-muted-foreground text-sm">
        {isPending ? t("saving") : isShown ? t("shown") : t("hidden")}
      </span>
    </div>
  );
}
