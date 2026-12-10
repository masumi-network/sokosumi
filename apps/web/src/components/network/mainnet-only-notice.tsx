"use client";

import { Lock } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useTransition } from "react";
import { runNetworkSwitch } from "@/components/network/preprod-strip.client";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useFocusWhen } from "@/hooks/effects/use-focus-when";
import { MAINNET } from "@/lib/network/network-choice";
import { cn } from "@/lib/utils";

/** In-page notice for features available only on Mainnet, with one-click switch. */
export function MainnetOnlyNotice({
  variant = "default",
  announce = false,
  className,
}: {
  variant?: "default" | "billing";
  announce?: boolean;
  className?: string;
}) {
  const t = useTranslations("App.Network.MainnetOnly");
  const tStrip = useTranslations("App.Network.Strip");
  const [isPending, startTransition] = useTransition();
  const actionRef = useRef<HTMLButtonElement>(null);
  const isBilling = variant === "billing";

  useFocusWhen(actionRef, announce);

  return (
    <Alert
      role={announce ? "status" : "note"}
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
        ref={actionRef}
        type="button"
        size="sm"
        variant="outline"
        className="shrink-0"
        loading={isPending}
        onClick={() =>
          startTransition(() =>
            runNetworkSwitch(MAINNET, tStrip("switchError")),
          )
        }
      >
        {isBilling ? t("openMainnetBilling") : tStrip("switchToMainnet")}
      </Button>
    </Alert>
  );
}
