import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { CoreAuthReadRetry } from "@/components/auth/core-auth-read-retry";
import { SearchablePageContent } from "@/components/searchable-page-content";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import {
  getSession,
  isXSignInEnabled,
  listUserAccounts,
} from "@/lib/auth/auth.server";
import { cn } from "@/lib/utils";

import { ConnectionsTabs } from "./connections-tabs";
import { McpActiveKeyView } from "./mcp-active-key-view";
import { SocialAccounts } from "./social-accounts";

export async function ConnectionsPage({
  xConnectError,
}: {
  xConnectError?: string | undefined;
} = {}) {
  const t = await getTranslations("App.Account.SocialAccounts");
  const tPage = await getTranslations("App.Connections");
  const session = await getSession();

  if (!session?.user) {
    return null;
  }

  const [accountsResult, xSignInEnabled] = await Promise.all([
    listUserAccounts(),
    isXSignInEnabled(),
  ]);

  const socialAccountsSection = accountsResult.isErr() ? (
    <CoreAuthReadRetry
      description={t("loadError")}
      retryLabel={t("retry")}
      title={t("loadErrorTitle")}
    />
  ) : (
    <SocialAccounts
      accounts={accountsResult.value}
      xSignInEnabled={xSignInEnabled}
    />
  );

  return (
    <div className="min-h-full w-full">
      <div className={cn(HOLDER_CLASS, "space-y-6 p-3")}>
        <div className="space-y-6">
          <SearchablePageContent
            heading={
              <header className="min-w-0 flex-1 space-y-1">
                <h1 className="text-2xl font-semibold tracking-tight">
                  {tPage("title")}
                </h1>
                <p className="text-muted-foreground text-sm">
                  {tPage("description")}
                </p>
              </header>
            }
          >
            <div className="space-y-6">
              <section className="space-y-3" data-testid="connections-sign-in">
                <div className="space-y-1">
                  <h2 className="text-lg font-semibold">{t("title")}</h2>
                  <p className="text-muted-foreground text-sm">
                    {t("description")}
                  </p>
                </div>
                {xConnectError && (
                  <Alert variant="destructive">
                    <AlertDescription>
                      {xConnectError === "x_link_session_required"
                        ? t("xLinkEmailRequired")
                        : t("error", { provider: "X" })}
                    </AlertDescription>
                  </Alert>
                )}
                {socialAccountsSection}
              </section>
              <ConnectionsTabs
                mcpContent={
                  <Suspense fallback={null}>
                    <McpActiveKeyView />
                  </Suspense>
                }
              />
            </div>
          </SearchablePageContent>
        </div>
      </div>
    </div>
  );
}
