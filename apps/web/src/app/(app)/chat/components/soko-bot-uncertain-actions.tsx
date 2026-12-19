"use client";

import {
  type SokoBotUncertainAction,
  SokoBotUncertainActionOutcome,
} from "@sokosumi/core-client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  listMySokoBotUncertainActionsAction,
  resolveMySokoBotUncertainActionAction,
} from "@/lib/actions/soko-bot/action";
import { useSession } from "@/lib/auth/auth.client";
import { sokoBotTurnId } from "./soko-bot-message-footer";

const UNCERTAIN_ACTIONS_KEY = ["soko-bot", "uncertain-actions"] as const;

/**
 * Under a reply of the owner's own bot: an MCP write it sent that the server
 * never confirmed. The bot will not send it again until the owner, who can
 * check the server, says whether it ran.
 */
export function SokoBotUncertainActions({ metadata }: { metadata: unknown }) {
  const t = useTranslations("App.Chat.SokoBot.uncertain");
  const queryClient = useQueryClient();
  const { data: session } = useSession();
  const [settling, setSettling] = useState<string | null>(null);
  const turnId = sokoBotTurnId(metadata);
  // Read per turn: a new reply is a new key, so it is read when it arrives,
  // and a turn of any age stays reachable.
  const { data: actions = [] } = useQuery({
    queryKey: [
      ...UNCERTAIN_ACTIONS_KEY,
      session?.user.id,
      session?.session.activeOrganizationId ?? null,
      turnId,
    ],
    queryFn: async (): Promise<SokoBotUncertainAction[]> => {
      const result = await listMySokoBotUncertainActionsAction({ turnId });
      return result.ok ? result.value : [];
    },
    enabled: turnId !== null,
    staleTime: 30_000,
  });
  if (actions.length === 0) return null;

  async function handleSettle(
    actionId: string,
    outcome: SokoBotUncertainActionOutcome,
  ) {
    setSettling(actionId);
    const result = await resolveMySokoBotUncertainActionAction({
      actionId,
      outcome,
    });
    setSettling(null);
    // Also after a failure: another tab may have settled it already.
    await queryClient.invalidateQueries({ queryKey: UNCERTAIN_ACTIONS_KEY });
    if (!result.ok) {
      toast.error(t("error"));
      return;
    }
    toast.success(
      outcome === SokoBotUncertainActionOutcome.RAN
        ? t("settledRan")
        : t("settledDidNotRun"),
    );
  }

  return (
    <div className="mt-2 flex flex-col gap-2">
      {actions.map((action) => (
        <div
          key={action.id}
          className="border-border bg-card flex max-w-xl flex-col gap-2 rounded-md border px-3 py-2 text-sm"
        >
          <p className="flex items-start gap-1.5 font-medium">
            <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            {t("title", { server: action.server, tool: action.tool })}
          </p>
          <p className="text-muted-foreground text-xs">
            {t("body", { server: action.server })}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={settling === action.id}
              onClick={() =>
                handleSettle(action.id, SokoBotUncertainActionOutcome.RAN)
              }
            >
              {t("ran")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={settling === action.id}
              onClick={() =>
                handleSettle(
                  action.id,
                  SokoBotUncertainActionOutcome.DID_NOT_RUN,
                )
              }
            >
              {t("didNotRun")}
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}
