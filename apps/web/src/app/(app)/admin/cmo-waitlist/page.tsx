import type { AdminCmoWaitlistList } from "@sokosumi/core-client";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";

import { CmoWaitlistForm } from "@/components/admin/cmo-waitlist/cmo-waitlist-form";
import { CmoWaitlistTable } from "@/components/admin/cmo-waitlist/cmo-waitlist-table";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { requireAdminSession } from "@/lib/auth/admin-access";
import { coreClient } from "@/lib/clients/core.client";
import { cn } from "@/lib/utils";

export const instant = false;

export const metadata: Metadata = {
  title: "CMO waitlist",
  description:
    "Manage CMO.XYZ waitlist signups, referrals, Cuso cards, and VIP skip-the-waitlist invites",
};

export default async function AdminCmoWaitlistPage() {
  const [session, t, formatter] = await Promise.all([
    requireAdminSession(),
    getTranslations("App.Admin.CmoWaitlist"),
    getFormatter(),
  ]);

  let waitlist: AdminCmoWaitlistList | null = null;
  try {
    waitlist = await coreClient.listAdminCmoWaitlist();
  } catch {
    waitlist = null;
  }

  const defaultInviterName = session.user.name || "Patrick Tobler";

  const stats = waitlist
    ? [
        { key: "total", value: waitlist.summary.total },
        { key: "waitlist", value: waitlist.summary.waitlistCount },
        { key: "vipInvited", value: waitlist.summary.vipInvitedCount },
        { key: "registered", value: waitlist.summary.registeredCount },
        { key: "referrals", value: waitlist.summary.totalReferrals },
        { key: "cardsDrawn", value: waitlist.summary.cardsDrawnCount },
        { key: "xShared", value: waitlist.summary.xSharedCount },
      ]
    : [];

  return (
    <div className="min-h-full w-full">
      <div className="w-full space-y-6 px-4 py-2">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">
            {t("title")}
          </h1>
          <p className="text-muted-foreground text-sm">{t("description")}</p>
        </div>

        {waitlist ? (
          <>
            <section className={HOLDER_CLASS}>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
                {stats.map((stat) => (
                  <div
                    key={stat.key}
                    className={cn(HOLDER_ITEM_CLASS, "space-y-1 p-3")}
                  >
                    <p className="text-muted-foreground text-xs">
                      {t(`Stats.${stat.key}`)}
                    </p>
                    <p className="text-2xl font-semibold tracking-tight">
                      {formatter.number(stat.value)}
                    </p>
                  </div>
                ))}
              </div>
            </section>

            <CmoWaitlistForm defaultInviterName={defaultInviterName} />

            <CmoWaitlistTable
              entries={waitlist.entries}
              defaultInviterName={defaultInviterName}
            />
          </>
        ) : (
          <p className="text-destructive text-sm">{t("loadFailed")}</p>
        )}
      </div>
    </div>
  );
}
