import type { MailboxView } from "@/lib/clients/core.mailboxes";

/** The query of one page of a tab. A thread's address carries it as `list`, for the way back. */
export function listQuery(view: MailboxView, cursor?: string): string {
  return new URLSearchParams({
    ...(view === "sent" && { folder: view }),
    ...((view === "mine" || view === "done") && { view }),
    ...(cursor && { cursor }),
  }).toString();
}

export function readListQuery({
  folder,
  view,
  cursor,
}: {
  folder?: unknown;
  view?: unknown;
  cursor?: unknown;
}): { view: MailboxView; cursor?: string } {
  return {
    view:
      folder === "sent"
        ? "sent"
        : view === "mine" || view === "done"
          ? view
          : "open",
    cursor: typeof cursor === "string" ? cursor : undefined,
  };
}

export function listHref(mailboxId: string, query: string): string {
  return `/mailboxes/${mailboxId}${query ? `?${query}` : ""}`;
}
