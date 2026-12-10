"use client";

import { NETWORK_QUERY_PARAM } from "@sokosumi/utils";
import { usePathname, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { useDetailNetworkSwitch } from "@/components/network/preprod-strip.client";
import * as Alert from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useCoreNetwork } from "@/contexts/core-network-context";
import { MAINNET, PREPROD } from "@/lib/network/network-choice";
import { isMainnetOnlyPath } from "@/lib/network/network-switch-target";

/** Prompts before switching when a link names another Network (`?network=`). Mounted only where Preprod is permitted. */
export function NetworkSwitchPrompt() {
  const current = useCoreNetwork();
  const pathname = usePathname();
  const params = useSearchParams();
  const t = useTranslations("App.Network");
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [isPending, switchNetwork] = useDetailNetworkSwitch();

  const raw = params.get(NETWORK_QUERY_PARAM);
  const target = raw === MAINNET || raw === PREPROD ? raw : null;
  const key = `${pathname}?${params.toString()}`;
  if (
    !target ||
    target === current ||
    dismissed === key ||
    isMainnetOnlyPath(pathname) ||
    params.has("workspace")
  )
    return null;

  const network = target === PREPROD ? "Preprod" : "Mainnet";
  const cancel = () => !isPending && setDismissed(key);
  const confirm = () => switchNetwork(target);

  return (
    <Alert.AlertDialog open onOpenChange={(open) => !open && cancel()}>
      <Alert.AlertDialogContent data-testid="network-switch-prompt">
        <Alert.AlertDialogHeader>
          <Alert.AlertDialogTitle>
            {t("LinkPrompt.title", { network })}
          </Alert.AlertDialogTitle>
          <Alert.AlertDialogDescription>
            {t("LinkPrompt.description", { network })}
          </Alert.AlertDialogDescription>
        </Alert.AlertDialogHeader>
        <Alert.AlertDialogFooter>
          <Alert.AlertDialogCancel disabled={isPending} onClick={cancel}>
            {t("LinkPrompt.cancel")}
          </Alert.AlertDialogCancel>
          <Button loading={isPending} onClick={confirm}>
            {t("LinkPrompt.confirm", { network })}
          </Button>
        </Alert.AlertDialogFooter>
      </Alert.AlertDialogContent>
    </Alert.AlertDialog>
  );
}
