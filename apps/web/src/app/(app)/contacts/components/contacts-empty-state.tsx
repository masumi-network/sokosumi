"use client";
import { Bot, Check, FileSpreadsheet, UserPlus, Users } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { SOKO_BOT_PROVIDER_LOGOS } from "@/components/soko-bot/provider-logos";
import { Button } from "@/components/ui/button";
import { LIST_BOX_CLASS } from "@/components/ui/holder-surface";
import type { ContactsSyncState } from "@/lib/soko-bot/connect-prompt";
import { SOKO_BOT_ROUTE } from "@/lib/soko-bot/constants";
import { startSokoBotConnect } from "@/lib/soko-bot/start-integration-connect";
import { cn } from "@/lib/utils";

/**
 * No contacts yet. They arrive on their own, but only through a Soko Bot's
 * connected mail, calendar and Slack, so it says which step is missing: a
 * bot, its connections, or just the first sync.
 */
export function ContactsEmptyState({
  sync,
  onAdd,
  onImport,
}: {
  sync: ContactsSyncState | null;
  onAdd: () => void;
  onImport: () => void;
}) {
  const t = useTranslations("App.Contacts.empty");
  const [busy, setBusy] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  function connect(provider: string) {
    setBusy(provider);
    startTransition(async () => {
      const error = await startSokoBotConnect(provider, {
        returnTo: "/contacts",
      });
      if (error) {
        setBusy(null);
        toast.error(error.message ?? t("connectFailed"));
      }
    });
  }

  return (
    <div
      className={cn(
        LIST_BOX_CLASS,
        "content-rise flex min-h-60 flex-col items-center justify-center gap-4 px-6 py-10 text-center",
      )}
    >
      <span
        aria-hidden
        className="bg-quinary text-muted-foreground flex size-10 items-center justify-center rounded-full"
      >
        <Users className="size-5" />
      </span>
      <div className="grid justify-items-center gap-1">
        <h2 className="text-base font-semibold text-balance">{t("title")}</h2>
        <p className="text-muted-foreground max-w-[44ch] text-sm text-pretty">
          {sync?.kind === "noBot"
            ? t("needsBot")
            : sync?.kind === "connect"
              ? t("needsConnections")
              : sync?.kind === "syncing"
                ? t("syncing", { bot: sync.botName })
                : t("description")}
        </p>
      </div>
      {sync?.kind === "noBot" ? (
        <Button asChild variant="primary">
          <Link href={SOKO_BOT_ROUTE}>
            <Bot aria-hidden className="size-4" />
            {t("setUpBot")}
          </Link>
        </Button>
      ) : sync?.kind === "connect" ? (
        <div className="grid w-full max-w-md gap-2">
          {sync.offers.map((offer) => {
            const Logo = SOKO_BOT_PROVIDER_LOGOS[offer.provider];
            return (
              <Button
                key={offer.provider}
                variant="outline"
                className="w-full justify-start"
                disabled={offer.connected || busy !== null}
                loading={busy === offer.provider}
                onClick={() => connect(offer.provider)}
              >
                {Logo ? <Logo className="size-4 shrink-0" /> : null}
                <span className="flex-1 text-start">
                  {offer.connected
                    ? t("connected", { name: offer.name })
                    : t("connect", { name: offer.name })}
                </span>
                {offer.connected ? (
                  <Check aria-hidden className="text-muted-foreground size-4" />
                ) : null}
              </Button>
            );
          })}
        </div>
      ) : (
        <Button asChild variant="outline">
          <Link href={SOKO_BOT_ROUTE}>{t("manageConnections")}</Link>
        </Button>
      )}
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button variant="ghost" size="sm" onClick={onAdd}>
          <UserPlus aria-hidden className="size-4" />
          {t("addByHand")}
        </Button>
        <Button variant="ghost" size="sm" onClick={onImport}>
          <FileSpreadsheet aria-hidden className="size-4" />
          {t("import")}
        </Button>
      </div>
    </div>
  );
}
