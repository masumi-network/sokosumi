import { ThreadList } from "../thread-list";

// Wait for the gate and the roster before rendering (ADR 0098).
export const instant = false;

/**
 * Beside a thread or a new email that was opened by its address, which does not
 * name the tab: the inbox.
 */
export default async function MailboxListDefault({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ThreadList mailboxId={id} view="open" beside />;
}
