import type { ReactNode } from "react";
import { OrganizationLoadingStatusRegion } from "@/app/organizations/[organizationSlug]/components/organization-loading-status";
import { ClientMessageBoundary } from "@/i18n/client-message-boundary";
import { ROUTE_MESSAGE_PATHS } from "@/i18n/message-namespaces";

export default function OrganizationsLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <ClientMessageBoundary paths={ROUTE_MESSAGE_PATHS.organizations}>
      {children}
      <OrganizationLoadingStatusRegion />
    </ClientMessageBoundary>
  );
}
