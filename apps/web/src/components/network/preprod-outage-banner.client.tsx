"use client";

import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { runNetworkSwitch } from "@/components/network/preprod-strip.client";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useStalePreprodReset } from "@/hooks/effects/use-network-sync";
import { MAINNET } from "@/lib/network/network-choice";

/** Shown on a Preprod outage without clearing the saved Preprod cookie. */
export function PreprodOutageBanner({ onRetry }: { onRetry?: () => void }) {
  const t = useTranslations("App.Network.Notice");
  const tStrip = useTranslations("App.Network.Strip");
  const [isPending, startTransition] = useTransition();
  const switchMainnet = () =>
    startTransition(() => runNetworkSwitch(MAINNET, tStrip("switchError")));
  const retry = () => (onRetry ? onRetry() : window.location.reload());

  return (
    <div className="mx-auto flex min-h-[80dvh] max-w-4xl items-center justify-center px-4 py-6">
      <Card className="w-full max-w-md" data-testid="preprod-outage-banner">
        <CardHeader>
          <CardTitle>{t("outageTitle")}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-muted-foreground">{t("outageBody")}</p>
        </CardContent>
        <CardFooter className="gap-2">
          <Button
            className="flex-1"
            loading={isPending}
            onClick={switchMainnet}
            type="button"
            variant="primary"
          >
            {tStrip("switchToMainnet")}
          </Button>
          <Button
            className="flex-1"
            disabled={isPending}
            onClick={retry}
            type="button"
            variant="outline"
          >
            {t("retry")}
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}

/** Handles stale-cookie reset or Preprod outage before Network-scoped content renders. */
export function PreprodStatusGate({
  status,
}: {
  status: "stale" | "unavailable";
}) {
  const t = useTranslations("App.Network.Notice");
  useStalePreprodReset(status === "stale" ? t("unavailable") : null);
  return status === "unavailable" ? <PreprodOutageBanner /> : null;
}
