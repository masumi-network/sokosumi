import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { ConnectInboxForm } from "@/components/admin/mailboxes/connect-inbox-form";
import { ConnectedMailboxes } from "@/components/admin/mailboxes/connected-mailboxes";
import { CreateMailboxForm } from "@/components/admin/mailboxes/create-mailbox-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { adminMailboxService } from "@/lib/services/admin-mailbox.service";

export const metadata: Metadata = {
  title: "Mailboxes",
  description:
    "Create, connect, disconnect and close the mailboxes of organizations",
};

export default async function AdminMailboxesPage() {
  const [t, inboxes, connected] = await Promise.all([
    getTranslations("App.Admin.Mailboxes"),
    adminMailboxService.inboxes(),
    adminMailboxService.connected(),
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

        {connected.status === "off" ? null : (
          <Card>
            <CardHeader>
              <h2 className="font-semibold">{t("Create.heading")}</h2>
            </CardHeader>
            <CardContent>
              <CreateMailboxForm />
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <h2 className="font-semibold">{t("connectTitle")}</h2>
          </CardHeader>
          <CardContent>
            {inboxes.status !== "found" ? (
              <p className="text-muted-foreground text-sm">
                {t(inboxes.status)}
              </p>
            ) : inboxes.value.length === 0 ? (
              <p className="text-muted-foreground text-sm">{t("empty")}</p>
            ) : (
              <ConnectInboxForm inboxes={inboxes.value} />
            )}
          </CardContent>
        </Card>

        {connected.status === "off" ? null : (
          <Card>
            <CardHeader>
              <h2 className="font-semibold">{t("Connected.heading")}</h2>
            </CardHeader>
            <CardContent>
              {connected.status === "unavailable" ? (
                <p className="text-muted-foreground text-sm">
                  {t("Connected.unavailable")}
                </p>
              ) : connected.value.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  {t("Connected.empty")}
                </p>
              ) : (
                <ConnectedMailboxes mailboxes={connected.value} />
              )}
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
