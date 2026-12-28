import { FlaskConical, GitBranch, Scale } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { FleetDays } from "@/components/admin/soko-bots/fleet-days";
import { FleetHealthSummary } from "@/components/admin/soko-bots/fleet-health-summary";
import { QualityOverview } from "@/components/admin/soko-bots/quality-overview";
import { SokoBotFleetTable } from "@/components/admin/soko-bots/soko-bot-fleet-table.client";
import { SokoBotKillSwitch } from "@/components/admin/soko-bots/soko-bot-kill-switch.client";
import { StandupPauseSwitch } from "@/components/admin/soko-bots/standup-pause-switch.client";
import { Button } from "@/components/ui/button";
import { adminSokoBotService } from "@/lib/services/admin-soko-bot.service";

export const instant = false;

export const metadata: Metadata = {
  title: "Soko Bots",
  description: "Soko Bot fleet health and operator controls",
};

const FLEET_PAGE_LIMIT = 100;
const FLEET_DAYS = 30;

interface AdminSokoBotsPageProps {
  searchParams: Promise<{
    qualityVersion?: string | string[];
  }>;
}

export default async function AdminSokoBotsPage({
  searchParams,
}: AdminSokoBotsPageProps) {
  const params = await searchParams;
  const qualityVersion =
    typeof params.qualityVersion === "string"
      ? params.qualityVersion.trim() || undefined
      : undefined;
  const [t, list, quality, fetchedAvailability, fleetDays] = await Promise.all([
    getTranslations("App.Admin.SokoBots"),
    adminSokoBotService.list({ limit: FLEET_PAGE_LIMIT }),
    adminSokoBotService.quality({ versionId: qualityVersion }),
    adminSokoBotService.getAvailability().catch(() => null),
    adminSokoBotService.fleetDays(FLEET_DAYS).catch(() => null),
  ]);
  const availabilityUnavailable = fetchedAvailability === null;
  const availability = fetchedAvailability ?? {
    disabled: false,
    disabledAt: null,
    disabledReason: null,
    standupPaused: false,
  };
  const selectedVersionId = quality.versions.some(
    (version) => version.versionId === qualityVersion,
  )
    ? qualityVersion
    : null;

  return (
    <div className="min-h-full w-full">
      <div className="w-full space-y-6 py-2">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold tracking-tight">
              {t("title")}
            </h1>
            <p className="text-muted-foreground text-sm">{t("description")}</p>
            {availability.disabled ? null : (
              <SokoBotKillSwitch
                initial={availability}
                disabled={availabilityUnavailable}
              />
            )}
            <StandupPauseSwitch
              initial={availability}
              disabled={availabilityUnavailable}
            />
          </div>
          <div className="flex gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href="/admin/soko-bots/versions">
                <GitBranch aria-hidden className="size-4" />
                {t("versionsLink")}
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href="/admin/evals">
                <FlaskConical aria-hidden className="size-4" />
                {t("evalsLink")}
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href="/admin/soko-bots/evaluations">
                <Scale aria-hidden className="size-4" />
                {t("evaluationsLink")}
              </Link>
            </Button>
          </div>
        </div>

        {availability.disabled ? (
          <SokoBotKillSwitch initial={availability} />
        ) : null}
        <FleetHealthSummary summary={list.summary} />
        {fleetDays ? <FleetDays fleet={fleetDays} /> : null}
        <QualityOverview
          quality={quality}
          selectedVersionId={selectedVersionId}
        />
        <SokoBotFleetTable initialList={list} limit={FLEET_PAGE_LIMIT} />
      </div>
    </div>
  );
}
