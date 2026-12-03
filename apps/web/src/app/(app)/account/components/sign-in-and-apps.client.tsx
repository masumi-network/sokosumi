"use client";

import type { Account } from "@sokosumi/utils";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";

import { OAuthAuthorizedClients } from "./authorized-clients";
import { SocialAccounts } from "./social-accounts";

/**
 * What lets a person in, and which apps they let in: the accounts they sign
 * in with, and the apps (MCP clients, the CLI) they authorized. Both used to
 * sit under Connections; Connections is for what Sokosumi connects to.
 */
export function SignInAndApps({
  accounts,
  xSignInEnabled,
  xConnectError,
  loadError,
}: {
  accounts: Account[];
  xSignInEnabled?: boolean;
  xConnectError?: string;
  loadError?: ReactNode;
}) {
  const t = useTranslations("App.Account.SignInApps");
  const tSocial = useTranslations("App.Account.SocialAccounts");
  const router = useRouter();
  return (
    <section id="sign-in-apps" className="scroll-mt-4 space-y-6">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">{t("title")}</h2>
        <p className="text-muted-foreground text-sm">{t("description")}</p>
      </div>
      <div className="space-y-3" data-testid="account-sign-in">
        <h3 className="text-sm font-medium">{t("signIn")}</h3>
        {xConnectError && (
          <Alert variant="destructive">
            <AlertDescription>
              {xConnectError === "x_link_session_required"
                ? tSocial("xLinkEmailRequired")
                : tSocial("error", { provider: "X" })}
            </AlertDescription>
          </Alert>
        )}
        {loadError ?? (
          <SocialAccounts accounts={accounts} xSignInEnabled={xSignInEnabled} />
        )}
      </div>
      <div>
        <OAuthAuthorizedClients
          onSetUpMcp={() => router.push("/connections#connections-agent-title")}
          onFocusFallback={() => undefined}
        />
      </div>
    </section>
  );
}
