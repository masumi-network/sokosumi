import type { ReactNode } from "react";

import { ClientMessageBoundary } from "@/i18n/client-message-boundary";
import { ROUTE_MESSAGE_PATHS } from "@/i18n/message-namespaces";

export default function SeoLayout({ children }: { children: ReactNode }) {
  return (
    <ClientMessageBoundary paths={ROUTE_MESSAGE_PATHS.seo}>
      {children}
    </ClientMessageBoundary>
  );
}
