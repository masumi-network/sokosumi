import type { ReactNode } from "react";

import { BillingMainnetSync } from "@/components/network/billing-mainnet-sync.client";
import { ClientMessageBoundary } from "@/i18n/client-message-boundary";
import { ROUTE_MESSAGE_PATHS } from "@/i18n/message-namespaces";

export default function BillingLayout({ children }: { children: ReactNode }) {
  return (
    <ClientMessageBoundary paths={ROUTE_MESSAGE_PATHS.billing}>
      <BillingMainnetSync />
      {children}
    </ClientMessageBoundary>
  );
}
