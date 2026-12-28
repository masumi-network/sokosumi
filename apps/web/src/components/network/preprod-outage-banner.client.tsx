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

/** Handles stale-cookie reset, billing Mainnet reset, or Preprod outage before Network-scoped content renders. */
export function PreprodStatusGate({
  status,
}: {
  status: "stale" | "unavailable" | "billing";
}) {
  const t = useTranslations("App.Network.Notice");
  const tStrip = useTranslations("App.Network.Strip");
  const tMainnetOnly = useTranslations("App.Network.MainnetOnly");
  const [isPending, startTransition] = useTransition();
  const isBilling = status === "billing";
  const isAutoReset = status === "stale" || isBilling;
  const noticeMessage = isBilling
    ? tMainnetOnly("billingNotice")
    : status === "stale"
      ? t("unavailable")
      : null;
  const { failed, retry } = useStalePreprodReset(noticeMessage);

  const switchMainnet = () =>
    startTransition(() =>
      isAutoReset ? retry() : runNetworkSwitch(MAINNET, tStrip("switchError")),
    );

  return (
    <div className="mx-auto flex min-h-[80dvh] max-w-4xl items-center justify-center px-4 py-6">
      <Card
        className="w-full max-w-md"
        data-testid={
          isBilling
            ? "preprod-billing-fallback"
            : isAutoReset
              ? "preprod-stale-fallback"
              : "preprod-outage-banner"
        }
        role={isAutoReset && !failed ? "status" : "alert"}
      >
        <CardHeader>
          <h1 className="leading-none font-semibold">
            {isBilling ? tMainnetOnly("title") : t("outageTitle")}
          </h1>
        </CardHeader>
        <CardContent>
          <p className="text-muted-foreground">
            {isBilling
              ? tMainnetOnly("billingNotice")
              : t(isAutoReset ? "staleBody" : "outageBody")}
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
            {isBilling
              ? tMainnetOnly("openMainnetBilling")
              : tStrip("switchToMainnet")}
          </Button>
          {!isAutoReset && (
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
