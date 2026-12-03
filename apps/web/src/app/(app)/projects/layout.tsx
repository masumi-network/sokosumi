import type { ReactNode } from "react";
import { ClientMessageBoundary } from "@/i18n/client-message-boundary";
import { ROUTE_MESSAGE_PATHS } from "@/i18n/message-namespaces";
import { OrganizationProductLayout } from "@/lib/auth/organization-product-layout";

export default function ProjectsLayout({ children }: { children: ReactNode }) {
  return (
    <ClientMessageBoundary paths={ROUTE_MESSAGE_PATHS.projects}>
      <OrganizationProductLayout>{children}</OrganizationProductLayout>
    </ClientMessageBoundary>
  );
}
