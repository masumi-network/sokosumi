import type { ReactNode } from "react";
import { ClientMessageBoundary } from "@/i18n/client-message-boundary";
import { ROUTE_MESSAGE_PATHS } from "@/i18n/message-namespaces";
import { OrganizationProductLayout } from "@/lib/auth/organization-product-layout";

export default function TablesLayout({ children }: { children: ReactNode }) {
  return (
    <ClientMessageBoundary paths={ROUTE_MESSAGE_PATHS.tables}>
      <OrganizationProductLayout>{children}</OrganizationProductLayout>
    </ClientMessageBoundary>
  );
}
