"use client";

import type { SokosumiNetwork } from "@sokosumi/core-client";
import { unstable_rethrow } from "next/navigation";
import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { toast } from "sonner";
import { APP_PREPROD_STRIP_STYLE } from "@/app/components/app-shell-safe-area";
import { Button } from "@/components/ui/button";
import { setNetworkAction } from "@/lib/actions/network/set-network-action";
import { MAINNET } from "@/lib/network/network-choice";

/** Look C (inverted neutral): keep the strip colours and fixed single-line height in one place. */
const PREPROD_STRIP_SURFACE_CLASS =
  "relative z-10 flex h-[var(--app-strip-height)] w-full items-center justify-between gap-2 bg-foreground px-3 text-background md:gap-3 md:px-4";
const PREPROD_STRIP_ACTION_CLASS =
  "shrink-0 border-background bg-background text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-background focus-visible:ring-offset-foreground";

export async function runNetworkSwitch(
  network: SokosumiNetwork,
  errorMessage: string,
  returnTo?: string,
): Promise<void> {
  const target =
    returnTo ??
    (typeof window !== "undefined"
      ? `${window.location.pathname}${window.location.search}`
      : "/");
  try {
    const result = await setNetworkAction({ network, returnTo: target });
    if (result && !result.ok) toast.error(errorMessage);
  } catch (error) {
    unstable_rethrow(error);
    toast.error(errorMessage);
  }
}

/** Persistent Preprod strip inside fixed app chrome; mounted only on Preprod. */
export function PreprodStrip() {
  const t = useTranslations("App.Network.Strip");
  const [isPending, startTransition] = useTransition();

  return (
    <div
      data-testid="preprod-strip"
      className={PREPROD_STRIP_SURFACE_CLASS}
      style={APP_PREPROD_STRIP_STYLE}
    >
      <p
        className="min-w-0 flex-1 truncate text-xs leading-4 font-medium md:text-sm md:leading-5"
        title={t("message")}
      >
        {t("message")}
      </p>
      <Button
        type="button"
        size="sm"
        loading={isPending}
        onClick={() => {
          startTransition(() => runNetworkSwitch(MAINNET, t("switchError")));
        }}
        className={PREPROD_STRIP_ACTION_CLASS}
      >
        {t("switchToMainnet")}
      </Button>
    </div>
  );
}
