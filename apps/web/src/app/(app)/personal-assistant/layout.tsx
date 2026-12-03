import type { ReactNode } from "react";

import { AgentsTabs } from "@/components/agents/directory/agents-tabs.client";
import { OrganizationProductSeatRequired } from "@/components/billing/organization-product-seat-required";
import { ClientMessageBoundary } from "@/i18n/client-message-boundary";
import { SOKO_BOT_MESSAGE_PATHS } from "@/i18n/message-namespaces";
import { isOrganizationProductLocked } from "@/lib/auth/is-organization-product-locked";

export const instant = false;

interface SokoBotLayoutProps {
  children: ReactNode;
}

export default async function SokoBotLayout({ children }: SokoBotLayoutProps) {
  if (await isOrganizationProductLocked()) {
    return <OrganizationProductSeatRequired />;
  }

  return (
    <ClientMessageBoundary paths={SOKO_BOT_MESSAGE_PATHS}>
      <AgentsTabs />
      {children}
    </ClientMessageBoundary>
  );
}
