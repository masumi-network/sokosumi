import { getMessages } from "next-intl/server";

import { MergedMessagesProvider } from "@/i18n/merged-messages-provider";
import { pickMessages } from "@/i18n/pick-messages";

interface ClientMessageBoundaryProps {
  children: React.ReactNode;
  paths: readonly string[];
}

/**
 * Ships `paths` to the client components below, on top of what the boundaries
 * above already ship. `client-message-coverage.test.ts` checks every route's
 * bags against the namespaces its client components read.
 */
export async function ClientMessageBoundary({
  children,
  paths,
}: ClientMessageBoundaryProps) {
  const picked = pickMessages(await getMessages(), paths);

  return (
    <MergedMessagesProvider messages={picked}>
      {children}
    </MergedMessagesProvider>
  );
}
