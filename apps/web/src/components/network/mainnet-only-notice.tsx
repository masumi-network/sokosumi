"use client";

import { Lock } from "lucide-react";
import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { runNetworkSwitch } from "@/components/network/preprod-strip.client";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { MAINNET } from "@/lib/network/network-choice";
import { cn } from "@/lib/utils";

/** In-page notice for features available only on Mainnet, with one-click switch. */
export function MainnetOnlyNotice({
  variant = "default",
  returnTo,
  className,
}: {
  variant?: "default" | "billing";
  returnTo?: string;
  className?: string;
}) {
  const t = useTranslations("App.Network.MainnetOnly");
  const tStrip = useTranslations("App.Network.Strip");
  const [isPending, startTransition] = useTransition();
  const isBilling = variant === "billing";

  return (
    <Alert
      role="note"
      data-testid="mainnet-only-notice"
      className={cn(
        "flex flex-wrap items-center justify-between gap-3",
        className,
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        <Lock aria-hidden className="mt-0.5 size-4 shrink-0" />
        <div className="min-w-0 space-y-0.5">
          <AlertTitle>{t("title")}</AlertTitle>
          <AlertDescription>
            {t(isBilling ? "billingNotice" : "description")}
          </AlertDescription>
        </div>
      </div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="shrink-0"
        loading={isPending}
        onClick={() =>
          startTransition(() =>
            runNetworkSwitch(MAINNET, tStrip("switchError"), returnTo),
          )
        }
      >
        {t(isBilling ? "openMainnetBilling" : "switchButton")}
      </Button>
    </Alert>
  );
}
