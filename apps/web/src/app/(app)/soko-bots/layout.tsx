import type { ReactNode } from "react";

import { LoadingStatusRegion } from "@/components/loading-status";
import { ClientMessageBoundary } from "@/i18n/client-message-boundary";
import { ROUTE_MESSAGE_PATHS } from "@/i18n/message-namespaces";

export default function SokoBotsLayout({ children }: { children: ReactNode }) {
  return (
    <ClientMessageBoundary paths={ROUTE_MESSAGE_PATHS["soko-bot"]}>
      <LoadingStatusRegion />
      {children}
    </ClientMessageBoundary>
  );
}
