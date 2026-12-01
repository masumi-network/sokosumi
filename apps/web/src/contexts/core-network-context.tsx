"use client";

import type { SokosumiNetwork } from "@sokosumi/core-client";
import { createContext, type ReactNode, useContext } from "react";
import { MAINNET } from "@/lib/network/network-choice";

const CoreNetworkContext = createContext<SokosumiNetwork>(MAINNET);

export function CoreNetworkProvider({
  network,
  children,
}: {
  network: SokosumiNetwork;
  children: ReactNode;
}) {
  return <CoreNetworkContext value={network}>{children}</CoreNetworkContext>;
}

export function useCoreNetwork() {
  return useContext(CoreNetworkContext);
}
