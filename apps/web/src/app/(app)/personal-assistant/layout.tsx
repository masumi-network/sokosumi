import type { ReactNode } from "react";

import { OrganizationProductSeatRequired } from "@/components/billing/organization-product-seat-required";
import { LoadingStatusRegion } from "@/components/loading-status";
import { ClientMessageBoundary } from "@/i18n/client-message-boundary";
import { ROUTE_MESSAGE_PATHS } from "@/i18n/message-namespaces";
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
    <ClientMessageBoundary paths={ROUTE_MESSAGE_PATHS["soko-bot"]}>
      <LoadingStatusRegion />
      {children}
    </ClientMessageBoundary>
  );
}
