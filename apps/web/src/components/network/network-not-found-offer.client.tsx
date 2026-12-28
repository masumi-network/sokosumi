"use client";

import type { SokosumiNetwork } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { useDetailNetworkSwitch } from "@/components/network/preprod-strip.client";
import { Button } from "@/components/ui/button";
import * as C from "@/components/ui/card";
import { MAINNET, PREPROD } from "@/lib/network/network-choice";

interface OfferProps {
  kind: "agent" | "job";
  network: SokosumiNetwork;
  heading?: "h1" | "h2";
}

/** Plain cross-Network offer shown on a missing Agent or Job when Preprod is permitted. */
export function NetworkNotFoundOffer({ kind, network, heading }: OfferProps) {
  const t = useTranslations("App.Network.NotFound");
  const [isPending, switchNetwork] = useDetailNetworkSwitch();
  const isPreprod = network === PREPROD;
  const from = isPreprod ? "Preprod" : "Mainnet";
  const to = isPreprod ? "Mainnet" : "Preprod";
  const Heading = heading ?? "h2";
  const onClick = () => switchNetwork(isPreprod ? MAINNET : PREPROD);

  return (
    <div className="bg-card-background flex min-h-[50dvh] w-full flex-1 items-center justify-center rounded-xl p-4">
      <C.Card className="w-full max-w-md" data-testid="network-not-found-offer">
        <C.CardHeader>
          <Heading className="text-base leading-6 font-semibold tracking-tight">
            {t(`${kind}Title`, { network: from })}
          </Heading>
          <C.CardDescription>
            {t(`${kind}Description`, { network: from, other: to })}
          </C.CardDescription>
        </C.CardHeader>
        <C.CardFooter>
          <Button type="button" loading={isPending} onClick={onClick}>
            {t("openOn", { network: to })}
          </Button>
        </C.CardFooter>
      </C.Card>
    </div>
  );
}
