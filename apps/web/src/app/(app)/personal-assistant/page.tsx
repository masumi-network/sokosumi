import { hasAdminRole } from "@sokosumi/utils";
import { Bot } from "lucide-react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { PageEmpty } from "@/components/common/page-empty";
import { PageHeader } from "@/components/page-header";
import { getSessionOrRedirect } from "@/lib/auth/auth.server";
import { CoreApiRequestError } from "@/lib/clients/core.client";
import { sokoBotService } from "@/lib/services/soko-bot.service";
import { userService } from "@/lib/services/user.service";
import type { SokoBotChatState } from "@/lib/soko-bot/chat-state";
import { ADMIN_SOKO_BOTS_ROUTE } from "@/lib/soko-bot/constants";
import { loadBotAdAccounts } from "@/lib/soko-bot/load-bot-ad-accounts";

import { SokoBotConsole } from "./components/console/console.client";
import { CreateState } from "./components/create-state.client";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.SokoBot.Metadata");
  return { title: t("title"), description: t("description") };
}

type StateLoad =
  | { kind: "ok"; state: SokoBotChatState | null }
  | { kind: "unavailable" }
  | { kind: "disabled"; reason: string | null };

async function loadState(): Promise<StateLoad> {
  try {
    return { kind: "ok", state: await sokoBotService.getChatState() };
  } catch (error) {
    // Core answers 404 while the feature flag is off; surface that plainly
    // instead of the create form (which would fail the same way).
    if (error instanceof CoreApiRequestError && error.status === 404) {
      return { kind: "unavailable" };
    }
    // 503 is the administrator switch: say so, rather than showing the same
    // shrug as a feature that was never turned on.
    if (error instanceof CoreApiRequestError && error.status === 503) {
      const detail = error.details as { message?: unknown } | undefined;
      return {
        kind: "disabled",
        reason: typeof detail?.message === "string" ? detail.message : null,
      };
    }
    throw error;
  }
}

/** The bot's MCP servers, setup commands and keys; null when Core fails. */
async function loadOwnTools(botId: string) {
  return Promise.all([
    sokoBotService.listMcpServers(botId),
    sokoBotService.getSandboxSetup(botId),
    sokoBotService.listSecrets(botId),
  ])
    .then(([mcpServers, setupCommands, secrets]) => ({
      mcpServers,
      setupCommands,
      secrets,
    }))
    .catch(() => null);
}

export const instant = false;

interface SokoBotPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** The assistant console; the conversation itself lives in chat. */
export default async function SokoBotPage({ searchParams }: SokoBotPageProps) {
  await connection();
  const [session, load, t, params, activeOrganizationId] = await Promise.all([
    getSessionOrRedirect(),
    loadState(),
    getTranslations("App.SokoBot"),
    searchParams,
    userService.getActiveOrganizationId(),
  ]);
  const paidByOrganization = activeOrganizationId != null;
  const focusTurnId = typeof params.turn === "string" ? params.turn : null;
  const integrationOutcome =
    typeof params.integration === "string" ? params.integration : null;
  const connectProvider =
    typeof params.connect === "string" ? params.connect : null;

  if (load.kind === "disabled") {
    return (
      <div className="content-in w-full">
        <PageHeader title={t("Metadata.title")} />
        <PageEmpty
          kind="none"
          icon={Bot}
          title={t("Disabled.title")}
          description={load.reason ?? t("Disabled.description")}
        />
      </div>
    );
  }
  if (load.kind === "unavailable") {
    return (
      <div className="w-full">
        <PageHeader title={t("Metadata.title")} />
        <PageEmpty
          kind="none"
          icon={Bot}
          title={t("Unavailable.title")}
          description={t("Unavailable.description")}
        />
      </div>
    );
  }

  const state = load.state;
  if (!state) {
    return <CreateState paidByOrganization={paidByOrganization} />;
  }

  // Skills, the version chip and ad accounts are only rendered behind
  // Advanced, which is off by default; the connectors need integrations in both.
  const wantsAdvanced = params.view === "advanced" || focusTurnId !== null;
  const [
    versions,
    installedSkills,
    stats,
    usage,
    integrations,
    adAccounts,
    ownTools,
  ] = await Promise.all([
    wantsAdvanced ? sokoBotService.listVersions().catch(() => []) : [],
    wantsAdvanced ? sokoBotService.listSkills().catch(() => []) : [],
    sokoBotService.getStats().catch(() => null),
    sokoBotService.getMyUsage().catch(() => null),
    sokoBotService.listIntegrations().catch(() => null),
    wantsAdvanced
      ? loadBotAdAccounts({ projectId: null }).catch(() => null)
      : null,
    wantsAdvanced ? loadOwnTools(state.bot.id) : null,
  ]);
  const version =
    versions.find((v) => v.id === state.bot.versionId) ?? versions[0] ?? null;
  const isAdmin = hasAdminRole(
    (session.user as typeof session.user & { role?: string | null }).role,
  );

  return (
    <SokoBotConsole
      initialState={state}
      version={version}
      installedSkills={installedSkills}
      stats={stats}
      usage={usage}
      integrations={integrations}
      integrationOutcome={integrationOutcome}
      connectProvider={connectProvider}
      userName={session.user.name ?? null}
      userImageUrl={session.user.image ?? null}
      focusTurnId={focusTurnId}
      paidByOrganization={paidByOrganization}
      botId={null}
      canManage={state.bot.viewerCanManage}
      sharedRoomId={null}
      ads={adAccounts && { accounts: adAccounts, projectId: null }}
      ownTools={ownTools}
      adminHref={
        isAdmin
          ? `${ADMIN_SOKO_BOTS_ROUTE}/${encodeURIComponent(state.bot.id)}`
          : null
      }
    />
  );
}
