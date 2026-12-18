"use client";

import type { Account } from "@sokosumi/utils";
import { Plug, Unplug } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { usePageListSearch } from "@/components/page-list-search";
import { XIcon } from "@/components/social-icons";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth/auth.client";
import { getAbsoluteAuthRedirectUrl } from "@/lib/auth/auth.utils";
import {
  SOCIAL_PROVIDER_ICONS,
  SOCIAL_PROVIDER_NAMES,
  SOCIAL_PROVIDERS,
} from "@/lib/auth/social-providers";
import { AccountProvider } from "@/lib/auth/types";
import { cn } from "@/lib/utils";

import DisconnectModal from "./disconnect-modal";

interface SocialAccountsProps {
  /** Every linked account, including the credential one. */
  accounts: Account[];
  xSignInEnabled?: boolean;
}

export function SocialAccounts({
  accounts,
  xSignInEnabled,
}: SocialAccountsProps) {
  const socialAccounts = accounts.filter(
    (account) => account.providerId !== AccountProvider.CREDENTIAL,
  );
  const t = useTranslations("App.Account.SocialAccounts");
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [account, setAccount] = useState<Account | null>(null);

  const providers = SOCIAL_PROVIDERS.map((provider) => {
    const account = socialAccounts.find(
      (entry) => entry.providerId === provider,
    );
    const name = SOCIAL_PROVIDER_NAMES[provider];
    const label = t(account ? "connected" : "notConnected", { provider: name });
    return { provider, account, name, label };
  }).filter(
    ({ provider, account }) =>
      provider !== AccountProvider.TWITTER || xSignInEnabled || account,
  );
  const visible = usePageListSearch(providers, (entry) => ({
    primary: [entry.name],
    secondary: [entry.label],
  }));

  const handleConnectAccount = async (
    provider: Exclude<AccountProvider, AccountProvider.CREDENTIAL>,
  ) => {
    setLoading(true);
    try {
      const callbackURL = getAbsoluteAuthRedirectUrl("/account");
      const result = await authClient.linkSocial({
        provider,
        callbackURL,
        ...(provider === AccountProvider.TWITTER
          ? { errorCallbackURL: callbackURL }
          : {}),
      });
      if (result.error)
        toast.error(
          result.error.message ??
            t("error", { provider: SOCIAL_PROVIDER_NAMES[provider] }),
        );
    } catch {
      toast.error(t("error", { provider: SOCIAL_PROVIDER_NAMES[provider] }));
    } finally {
      setLoading(false);
    }
  };

  const handleDisconnectAccount = (account: Account) => {
    setAccount(account);
    setOpen(true);
  };

  // The page filter matched none: its own "No matches" says so, not an empty box.
  if (visible.length === 0) {
    return null;
  }

  return (
    <div className="bg-background flex flex-col divide-y rounded-xl border py-2">
      {visible.map(({ provider, account, label }) => (
        <div key={provider} className="flex items-center gap-2 px-4 py-4">
          {provider === AccountProvider.TWITTER ? (
            <XIcon />
          ) : (
            SOCIAL_PROVIDER_ICONS[provider]
          )}
          <p className="min-w-0 flex-1 text-sm">{label}</p>
          {/* Bordered Connect, quiet Disconnect: a filled button marks a
                view's one primary action, and two providers would share it. */}
          <Button
            disabled={loading}
            variant={account ? "ghost" : "default"}
            className={cn("shrink-0", loading && "motion-safe:animate-pulse")}
            aria-label={t(account ? "disconnect" : "connect", {
              provider: SOCIAL_PROVIDER_NAMES[provider],
            })}
            onClick={async () => {
              if (account) {
                handleDisconnectAccount(account);
              } else {
                await handleConnectAccount(provider);
              }
            }}
          >
            {account ? <Unplug aria-hidden /> : <Plug aria-hidden />}
            {t(account ? "disconnectAction" : "connectAction")}
          </Button>
        </div>
      ))}
      {account && (
        <DisconnectModal
          account={account}
          accounts={accounts}
          open={open}
          setOpen={setOpen}
        />
      )}
    </div>
  );
}
