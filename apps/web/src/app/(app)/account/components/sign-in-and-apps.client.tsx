"use client";

import type { Account } from "@sokosumi/utils";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { OAuthAuthorizedClients } from "./authorized-clients";
import { SocialAccounts } from "./social-accounts";

/**
 * What lets a person in, and which apps they let in: the accounts they sign
 * in with, and the apps (MCP clients, the CLI) they authorized. Both used to
 * sit under Connections; Connections is for what Sokosumi connects to.
 */
export function SignInAndApps({
  accounts,
  loadError,
}: {
  accounts: Account[];
  loadError?: ReactNode;
}) {
  const t = useTranslations("App.Account.SignInApps");
  const router = useRouter();
  return (
    <section id="sign-in-apps" className="scroll-mt-4 space-y-6">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">{t("title")}</h2>
        <p className="text-muted-foreground text-sm">{t("description")}</p>
      </div>
      <div className="space-y-3" data-testid="account-sign-in">
        <h3 className="text-sm font-medium">{t("signIn")}</h3>
        {loadError ?? <SocialAccounts accounts={accounts} />}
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
