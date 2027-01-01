"use client";

import type { Connection } from "@sokosumi/core-client";
import { MoreHorizontal, Plug } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { AgentTile } from "@/components/agents/directory/agent-tile";
import { Button } from "@/components/ui/button";
import { SOKO_BOT_ROUTE } from "@/lib/soko-bot/constants";
import { AccountFace, BotsLine } from "./connection-avatars";
import { ConnectionStatus } from "./connection-status.client";

export function ConnectionTile({
  c,
  needsAssistant,
  missingGithubApp,
  busy,
  onOpen,
  onConnect,
}: {
  c: Connection;
  needsAssistant?: boolean;
  missingGithubApp: boolean;
  busy: boolean;
  onOpen: () => void;
  onConnect: () => void;
}) {
  const t = useTranslations("App.Connections.List");
  const githubText = useTranslations("App.SokoBot.Integrations");
  const team = c.owner === "team";
  const connected = c.status === "connected" || team;
  const reconnect = c.status === "needs_reconnect" && !team;
  const names = c.usedBy.map((u) => t(`uses.${u.feature}`));
  const uses =
    names.slice(0, 2).join(" · ") +
    (names.length > 2 ? ` · +${names.length - 2}` : "");
  const first = c.accounts[0];
  const more = c.accounts.length - 1;
  // Connected cards always show the account; a connection with several shows
  // the first and how many more.
  const accountLine =
    (connected || reconnect) && !team && first ? (
      <span className="flex min-w-0 items-center gap-1.5">
        {first.label ? (
          <AccountFace account={first} className="size-4" />
        ) : null}
        <span className="truncate">
          {first.label ?? t("accountHidden")}
          {more > 0 ? ` · ${t("moreAccounts", { count: more })}` : ""}
        </span>
      </span>
    ) : null;
  return (
    <AgentTile
      onOpen={onOpen}
      avatar={
        c.logoUrl ? (
          // Dark: a light plate, the recipe of the Soko Bot connectors, so a
          // black mark on a transparent logo stays visible on the dark card.
          // biome-ignore lint/performance/noImgElement: small remote provider logo
          <img
            src={c.logoUrl}
            alt=""
            className="dark:bg-foreground size-10 rounded-lg object-contain dark:rounded-md dark:p-1"
          />
        ) : (
          <Plug aria-hidden className="text-muted-foreground size-6" />
        )
      }
      name={c.name}
      purpose={
        needsAssistant
          ? githubText("githubAssistantRequired")
          : missingGithubApp && !connected
            ? githubText("githubUnavailable")
            : c.description
      }
      extra={accountLine ?? (c.via === "soko-bot" ? t("viaSokoBot") : null)}
      status={
        connected || reconnect ? <ConnectionStatus connection={c} /> : null
      }
      meta={
        team ? (
          <span className="truncate">
            {t("connectedBy", { name: c.ownerName ?? t("teammate") })}
          </span>
        ) : connected && c.bots.length > 0 ? (
          <BotsLine bots={c.bots} />
        ) : (
          <span className="truncate">{uses}</span>
        )
      }
      action={
        needsAssistant ? (
          <Button asChild size="sm">
            <Link href={SOKO_BOT_ROUTE}>
              {githubText("githubSetupAssistant")}
            </Link>
          </Button>
        ) : connected && !reconnect ? (
          <Button
            size="icon"
            className="size-10 md:size-8"
            onClick={onOpen}
            aria-label={`${t("actions.manage")} ${c.name}`}
          >
            <MoreHorizontal aria-hidden className="size-4" />
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={busy || missingGithubApp}
            onClick={onConnect}
            aria-label={`${t(`actions.${reconnect ? "reconnect" : "connect"}`)} ${c.name}`}
          >
            {t(`actions.${reconnect ? "reconnect" : "connect"}`)}
          </Button>
        )
      }
    />
  );
}
