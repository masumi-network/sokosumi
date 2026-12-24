import type { MailboxView } from "@/lib/clients/core.mailboxes";
import { ThreadList } from "../thread-list";

// Wait for the gate and the roster before rendering (ADR 0098).
export const instant = false;

export default async function MailboxListPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    cursor?: string | string[];
    folder?: string | string[];
    view?: string | string[];
  }>;
}) {
  const [{ id }, { cursor, folder, view: rawView }] = await Promise.all([
    params,
    searchParams,
  ]);
  const view: MailboxView =
    folder === "sent"
      ? "sent"
      : rawView === "mine" || rawView === "done"
        ? rawView
        : "open";
  return (
    <ThreadList
      mailboxId={id}
      view={view}
      cursor={typeof cursor === "string" ? cursor : undefined}
    />
  );
}
