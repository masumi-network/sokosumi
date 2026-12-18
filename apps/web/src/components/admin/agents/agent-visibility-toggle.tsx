"use client";

import { AgentEntryType, AgentStatus } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { setAdminAgentShownAction } from "@/lib/actions/admin-agents/action";

interface AgentVisibilityToggleProps {
  agentId: string;
  initialIsShown: boolean;
  status: AgentStatus;
  type: AgentEntryType;
}

/**
 * Sets the Agent's isShown flag. The switch moves only after Core confirms.
 * The flag alone does not list an Agent: the hint names the status and type
 * cases where it does not decide.
 */
export function AgentVisibilityToggle({
  agentId,
  initialIsShown,
  status,
  type,
}: AgentVisibilityToggleProps) {
  const t = useTranslations("App.Admin.Agents.AgentDetail.visibility");
  const id = useId();
  const [isShown, setIsShown] = useState(initialIsShown);
  const [isPending, startTransition] = useTransition();
  const busyRef = useRef(false);

  function onCheckedChange(next: boolean) {
    if (busyRef.current || isPending) {
      return;
    }
    busyRef.current = true;
    startTransition(async () => {
      try {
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
          result.value.registry.isShown
            ? t("shownSuccess")
            : t("hiddenSuccess"),
        );
      } catch {
        toast.error(t("error"));
      } finally {
        busyRef.current = false;
      }
    });
  }

  // Catalog rules: only ONLINE Agents are listed, and Preprod lists online
  // x402 and OpenAPI Agents without curation (requiresX402AgentCuration).
  const hints = [
    status !== AgentStatus.ONLINE ? t("notOnlineHint", { status }) : null,
    type === AgentEntryType.X402 || type === AgentEntryType.OPEN_API
      ? t("preprodHint")
      : null,
  ].filter(Boolean);
  const hint = hints.length > 0 ? hints.join(" ") : null;

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <Switch
          id={id}
          checked={isShown}
          disabled={isPending}
          aria-describedby={hint ? `${id}-state ${id}-hint` : `${id}-state`}
          onCheckedChange={onCheckedChange}
        />
        <Label htmlFor={id}>{t("label")}</Label>
        <span id={`${id}-state`} className="text-muted-foreground text-sm">
          {isPending ? t("saving") : isShown ? t("shown") : t("hidden")}
        </span>
      </div>
      {hint ? (
        <p
          id={`${id}-hint`}
          className="text-muted-foreground max-w-prose text-xs"
        >
          {hint}
        </p>
      ) : null}
    </div>
  );
}
