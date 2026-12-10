"use client";

import { NETWORK_QUERY_PARAM } from "@sokosumi/utils";
import {
  unstable_rethrow,
  usePathname,
  useRouter,
  useSearchParams,
} from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import * as Alert from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useCoreNetwork } from "@/contexts/core-network-context";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import { setNetworkAction } from "@/lib/actions/network/set-network-action";
import { MAINNET, PREPROD } from "@/lib/network/network-choice";
import {
  isMainnetOnlyPath,
  stripNetworkQuery,
} from "@/lib/network/network-switch-target";

/** Prompts before switching when a link names another Network (`?network=`). Mounted only where Preprod is permitted. */
export function NetworkSwitchPrompt() {
  const current = useCoreNetwork();
  const pathname = usePathname();
  const params = useSearchParams();
  const router = useRouter();
  const t = useTranslations("App.Network");
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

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
  const confirm = () =>
    startTransition(async () => {
      const returnTo = `${location.pathname}${location.search}${location.hash}`;
      try {
        const input = { network: target, returnTo, preserveDetail: true };
        const res = await setNetworkAction(input);
        if (!res || res.ok) return;
        const refused = res.error.code === CommonErrorCode.UNAUTHORIZED;
        toast.error(t(refused ? "Notice.outageTitle" : "Strip.switchError"));
        if (refused)
          router.replace(stripNetworkQuery(returnTo, location.origin));
      } catch (error) {
        unstable_rethrow(error);
        toast.error(t("Strip.switchError"));
      }
    });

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
