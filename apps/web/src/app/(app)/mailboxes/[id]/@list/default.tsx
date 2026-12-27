import { Suspense } from "react";

import MailboxListLoading from "../list-loading";
import { ThreadList } from "../thread-list";

// Wait for the gate and the roster before rendering (ADR 0098).
export const instant = false;

/** Beside a thread, a new email or the members opened by its address. */
export default async function MailboxListDefault({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    // A slow list must not hold back the page beside it.
    <Suspense fallback={<MailboxListLoading />}>
      <ThreadList mailboxId={id} view="open" beside />
    </Suspense>
  );
}
