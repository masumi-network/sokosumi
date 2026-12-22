import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { ConnectInboxForm } from "@/components/admin/mailboxes/connect-inbox-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { adminMailboxService } from "@/lib/services/admin-mailbox.service";

export const metadata: Metadata = {
  title: "Connect inbox",
  description: "Connect a Resend inbox to an organization as a mailbox",
};

export default async function AdminMailboxesPage() {
  const [t, result] = await Promise.all([
    getTranslations("App.Admin.Mailboxes"),
    adminMailboxService.inboxes(),
  ]);

  return (
    // Session replay records no address (spec T16).
    <div data-sentry-block className="min-h-full w-full">
      <div className="w-full space-y-6 py-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold tracking-tight">
              {t("title")}
            </h1>
            <p className="text-muted-foreground text-sm">{t("description")}</p>
          </div>
          <Button variant="outline" asChild>
            <Link href="/admin">{t("backToAdmin")}</Link>
          </Button>
        </div>

        <Card>
          <CardContent>
            {result.status !== "found" ? (
              <p className="text-muted-foreground text-sm">
                {t(result.status)}
              </p>
            ) : result.inboxes.length === 0 ? (
              <p className="text-muted-foreground text-sm">{t("empty")}</p>
            ) : (
              <ConnectInboxForm inboxes={result.inboxes} />
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
