import type { ReactNode } from "react";
import { RefreshOnFocus } from "./refresh-on-focus.client";

export default function MailboxesLayout({ children }: { children: ReactNode }) {
  // Session replay records no mail content or address (spec T16).
  return (
    <div data-sentry-block className="flex w-full flex-col gap-4">
      <RefreshOnFocus />
      {children}
    </div>
  );
}
