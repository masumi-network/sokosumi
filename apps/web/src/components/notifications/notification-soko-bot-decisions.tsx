"use client";

import type { SokoBotWaitingDecision } from "@sokosumi/core-client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useId } from "react";
import { DecisionCard } from "@/app/personal-assistant/components/chat/decision-card";
import { SokoBotTargetContext } from "@/app/personal-assistant/components/soko-bot-target";
import { usePageListSearch } from "@/components/page-list-search";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/auth/auth.client";
import type { ChatDecision } from "@/lib/soko-bot/chat-state";
import { sokoBotConsoleRoute } from "@/lib/soko-bot/constants";
import { useNotificationTimeFormatter } from "@/lib/utils/notification-time";
import {
  NEEDS_YOU_SOKO_BOT_DECISIONS_QUERY_KEY,
  needsYouSokoBotDecisionsQueryOptions,
} from "@/queries/needs-you-soko-bot-decisions";

/** The Soko Bot decisions waiting on the reader, shared by the tab count and the rows. */
export function useNeedsYouSokoBotDecisions() {
  const { data: session } = useSession();

  return useQuery(
    needsYouSokoBotDecisionsQueryOptions(
      session?.user.id,
      session?.session.activeOrganizationId ?? null,
    ),
  );
}

/** The chat card's shape: it reads dates as ISO strings. */
function toChatDecision(decision: SokoBotWaitingDecision): ChatDecision {
  return {
    ...decision,
    expiresAt: new Date(decision.expiresAt).toISOString(),
    resolvedAt: decision.resolvedAt
      ? new Date(decision.resolvedAt).toISOString()
      : null,
    createdAt: new Date(decision.createdAt).toISOString(),
  };
}

interface NotificationSokoBotDecisionsProps {
  /** Closes the surrounding panel, which navigation does not unmount. */
  onNavigate?: () => void;
}

/**
 * What the reader's Soko Bots asked before acting, as Needs you lists them,
 * newest first. Each row is the same decision card the bot's chat shows, so
 * Accept and Reject work here and resolving it takes the row away; Open
 * chat leads to the conversation it came from.
 */
export function NotificationSokoBotDecisions({
  onNavigate,
}: NotificationSokoBotDecisionsProps) {
  const t = useTranslations("Components.NotificationCenter.SokoBotDecisions");
  const tCenter = useTranslations("Components.NotificationCenter");
  const formatTime = useNotificationTimeFormatter();
  const queryClient = useQueryClient();
  const { data, isError, refetch } = useNeedsYouSokoBotDecisions();
  // The panel and the page can both be open, so the heading id is per frame.
  const headingId = useId();
  const decisions = usePageListSearch(data?.decisions ?? [], (decision) => ({
    primary: [decision.reason],
    secondary: [decision.sokoBotName ?? ""],
  }));

  if (isError) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 p-3">
        <p className="text-muted-foreground text-sm">{t("loadError")}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void refetch()}
        >
          {tCenter("retry")}
        </Button>
      </div>
    );
  }

  const total = data?.total ?? 0;
  if (total === 0 || !decisions.length) return null;

  return (
    <section aria-labelledby={headingId}>
      <div className="px-3 pt-3 pb-1">
        <h2 id={headingId} className="text-sm font-medium">
          {t("heading", { count: total })}
        </h2>
      </div>
      <ul className="divide-border divide-y">
        {decisions.map((decision) => {
          const bot = decision.sokoBotName ?? t("unnamedBot");
          return (
            <li key={decision.id} className="flex flex-col gap-2 p-3">
              <div className="flex min-w-0 items-center gap-3">
                <span
                  aria-hidden
                  className="bg-quinary flex size-8 shrink-0 items-center justify-center rounded-full"
                >
                  <Bot className="size-4" />
                </span>
                <p className="text-muted-foreground min-w-0 flex-1 text-xs break-words">
                  {t("byline", { bot })}
                  {" · "}
                  <span className="tabular-nums">
                    {formatTime(decision.createdAt)}
                  </span>
                </p>
                <Link
                  href={sokoBotConsoleRoute(decision.sokoBotId)}
                  onClick={onNavigate}
                  aria-label={t("openChatLabel", { bot })}
                  className="text-foreground shrink-0 rounded-sm text-xs font-medium underline-offset-4 hover:underline focus-visible:ring-ring inline-flex min-h-6 items-center outline-none focus-visible:ring-2"
                >
                  {t("openChat")}
                </Link>
              </div>
              <SokoBotTargetContext value={decision.sokoBotId}>
                <DecisionCard
                  decision={toChatDecision(decision)}
                  onResolved={() =>
                    void queryClient.invalidateQueries({
                      queryKey: NEEDS_YOU_SOKO_BOT_DECISIONS_QUERY_KEY,
                    })
                  }
                />
              </SokoBotTargetContext>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
