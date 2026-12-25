import { SEARCH_PARAM } from "@/lib/analytics/mailbox-search";
import type { MailboxView } from "@/lib/clients/core.mailboxes";

/** The query of one page of a tab, or of a search, which is in no tab. A thread's address carries it as `list`, for the way back. */
export function listQuery(
  view: MailboxView,
  cursor?: string,
  search?: string,
): string {
  return new URLSearchParams({
    ...(search
      ? { [SEARCH_PARAM]: search }
      : {
          ...(view === "sent" && { folder: view }),
          ...((view === "mine" || view === "done") && { view }),
        }),
    ...(cursor && { cursor }),
  }).toString();
}

export function readListQuery({
  folder,
  view,
  cursor,
  [SEARCH_PARAM]: search,
}: {
  folder?: unknown;
  view?: unknown;
  cursor?: unknown;
  [SEARCH_PARAM]?: unknown;
}): { view: MailboxView; cursor?: string; search?: string } {
  return {
    view:
      folder === "sent"
        ? "sent"
        : view === "mine" || view === "done"
          ? view
          : "open",
    cursor: typeof cursor === "string" ? cursor : undefined,
    search: (typeof search === "string" && search.trim()) || undefined,
  };
}

export function listHref(mailboxId: string, query: string): string {
  return `/mailboxes/${mailboxId}${query ? `?${query}` : ""}`;
}

/** Whether a page's query shows a search, or a thread opened from one. */
export function hasSearch(query: string): boolean {
  const params = new URLSearchParams(query);
  return [params, new URLSearchParams(params.get("list") ?? "")].some((page) =>
    page.get(SEARCH_PARAM)?.trim(),
  );
}
