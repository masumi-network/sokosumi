"use client";

import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";

import type { ConnectLinkTarget } from "@/components/soko-bot/connect-link-target";
import { SOKO_BOT_PROVIDER_LOGOS } from "@/components/soko-bot/provider-logos";
import { Button } from "@/components/ui/button";

/**
 * Starts the app's sign-in right from the message, instead of opening the
 * bot page first, and comes back to the same chat afterwards.
 */
export function ConnectLinkButton({
  target,
  children,
}: {
  target: ConnectLinkTarget;
  children: ReactNode;
}) {
  const t = useTranslations("Components.ConnectLink");
  const [pending, setPending] = useState(false);
  const Logo = SOKO_BOT_PROVIDER_LOGOS[target.provider];

  async function connect() {
    if (pending) return;
    setPending(true);
    try {
      // Loaded on click: every message renders through Markdown, and only this
      // button needs the connect action.
      const { startSokoBotConnect } = await import(
        "@/lib/soko-bot/start-integration-connect"
      );
      const error = await startSokoBotConnect(target.provider, {
        botId: target.botId,
        returnTo: `${window.location.pathname}${window.location.search}`,
      });
      if (error) {
        setPending(false);
        toast.error(error.message ?? t("error"));
      }
    } catch {
      setPending(false);
      toast.error(t("error"));
    }
  }

  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      loading={pending}
      onClick={() => void connect()}
      className="not-prose mx-0.5 inline-flex align-middle no-underline"
    >
      {Logo ? (
        <Logo className="size-4 shrink-0" />
      ) : (
        <img
          src={`https://logos.composio.dev/api/${target.provider}`}
          alt=""
          className="size-4 shrink-0 rounded-sm object-contain dark:bg-foreground"
        />
      )}
      {children}
    </Button>
  );
}
