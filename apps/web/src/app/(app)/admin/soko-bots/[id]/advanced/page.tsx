import { CMO_SOKO_BOT_VERSION_IDS } from "@sokosumi/soko-bot";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { AdminActionsLog } from "@/components/admin/soko-bots/admin-actions-log";
import { AdminDecisionsPanel } from "@/components/admin/soko-bots/admin-decisions-panel";
import { AdminLegacyHistoryPanel } from "@/components/admin/soko-bots/admin-legacy-history-panel";
import { AdminMemoryPanel } from "@/components/admin/soko-bots/admin-memory-panel";
import { AdminSchedulesPanel } from "@/components/admin/soko-bots/admin-schedules-panel";
import { AdminSokoBotAvatar } from "@/components/admin/soko-bots/admin-soko-bot-avatar.client";
import { AdminSokoBotDangerZone } from "@/components/admin/soko-bots/admin-soko-bot-danger-zone.client";
import { AdminSokoBotHeader } from "@/components/admin/soko-bots/admin-soko-bot-header";
import { AdminSokoBotNotice } from "@/components/admin/soko-bots/admin-soko-bot-notice.client";
import { AdminSokoBotVersion } from "@/components/admin/soko-bots/admin-soko-bot-version.client";
import { versionChoices } from "@/components/admin/soko-bots/version-choices";
import { botFaceSeed } from "@/components/soko-bot/bot-face";
import { ClientMessageBoundary } from "@/i18n/client-message-boundary";
import { adminSokoBotService } from "@/lib/services/admin-soko-bot.service";

export const instant = false;

export const metadata: Metadata = {
  title: "Soko Bot · Advanced",
  description: "Soko Bot operator controls",
};

interface AdminSokoBotAdvancedPageProps {
  params: Promise<{ id: string }>;
}

export default async function AdminSokoBotAdvancedPage({
  params,
}: AdminSokoBotAdvancedPageProps) {
  const { id } = await params;
  const [bot, versionList] = await Promise.all([
    adminSokoBotService.get(id),
    adminSokoBotService.listVersions(),
  ]);
  if (!bot) notFound();
  const choices = versionChoices(bot.versionId ?? null, versionList);

  return (
    <div className="min-h-full w-full">
      <div className="w-full space-y-6 py-2">
        <AdminSokoBotHeader bot={bot} active="advanced" />
        <AdminSokoBotVersion
          sokoBotId={bot.id}
          currentVersionId={bot.versionId ?? null}
          versions={choices.versions}
          defaultVersionId={choices.defaultVersionId}
        />
        {bot.versionId && CMO_SOKO_BOT_VERSION_IDS.includes(bot.versionId) ? (
          <AdminSokoBotNotice sokoBotId={bot.id} />
        ) : null}
        {/* The studio reads the owner console's copy, which the admin bag leaves out. */}
        <ClientMessageBoundary
          paths={[
            "App.Admin.SokoBots.Avatar",
            "App.SokoBot.Avatar",
            "App.SokoBot.AvatarStudio",
          ]}
        >
          <AdminSokoBotAvatar
            sokoBotId={bot.id}
            avatarCode={bot.avatarCode ?? null}
            avatarImageUrl={bot.avatarImageUrl ?? null}
            seed={botFaceSeed(bot, bot.userId)}
          />
        </ClientMessageBoundary>
        <AdminDecisionsPanel decisions={bot.pendingDecisions ?? []} />
        <AdminSchedulesPanel sokoBotId={bot.id} schedules={bot.schedules} />
        <AdminMemoryPanel bot={bot} />
        <AdminLegacyHistoryPanel messages={bot.legacyMessages ?? []} />
        <AdminActionsLog actions={bot.adminActions} />
        <AdminSokoBotDangerZone
          sokoBotId={bot.id}
          botName={bot.name ?? null}
          ownerEmail={bot.owner?.email ?? null}
        />
      </div>
    </div>
  );
}
