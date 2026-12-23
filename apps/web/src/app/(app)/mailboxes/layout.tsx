import type { ReactNode } from "react";

import { ClientMessageBoundary } from "@/i18n/client-message-boundary";
import { ROUTE_MESSAGE_PATHS } from "@/i18n/message-namespaces";
import { RefreshOnFocus } from "./refresh-on-focus.client";

export default function MailboxesLayout({ children }: { children: ReactNode }) {
  // Session replay records no mail content or address (spec T16).
  return (
    <ClientMessageBoundary paths={ROUTE_MESSAGE_PATHS.mailboxes}>
      <div data-sentry-block className="flex w-full flex-col gap-4">
        <RefreshOnFocus />
        {children}
      </div>
    </ClientMessageBoundary>
  );
}
