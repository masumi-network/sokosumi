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
} from "@/components/ui/card";
import { useStalePreprodReset } from "@/hooks/effects/use-network-sync";
import { MAINNET } from "@/lib/network/network-choice";

/** Handles stale-cookie reset or Preprod outage before Network-scoped content renders. */
export function PreprodStatusGate({
  status,
}: {
  status: "stale" | "unavailable";
}) {
  const t = useTranslations("App.Network.Notice");
  const tStrip = useTranslations("App.Network.Strip");
  const [isPending, startTransition] = useTransition();
  const isStale = status === "stale";
  const { failed, retry } = useStalePreprodReset(
    isStale ? t("unavailable") : null,
  );

  const switchMainnet = () =>
    startTransition(() =>
      isStale ? retry() : runNetworkSwitch(MAINNET, tStrip("switchError")),
    );

  return (
    <div className="mx-auto flex min-h-[80dvh] max-w-4xl items-center justify-center px-4 py-6">
      <Card
        className="w-full max-w-md"
        data-testid={
          isStale ? "preprod-stale-fallback" : "preprod-outage-banner"
        }
        role={isStale && !failed ? "status" : "alert"}
      >
        <CardHeader>
          <h1 className="leading-none font-semibold">{t("outageTitle")}</h1>
        </CardHeader>
        <CardContent>
          <p className="text-muted-foreground">
            {t(isStale ? "staleBody" : "outageBody")}
          </p>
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
          {!isStale && (
            <Button
              className="flex-1"
              disabled={isPending}
              onClick={() => window.location.reload()}
              type="button"
              variant="outline"
            >
              {t("retry")}
            </Button>
          )}
        </CardFooter>
      </Card>
    </div>
  );
}
