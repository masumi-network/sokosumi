import { SEARCH_PARAM } from "@/lib/analytics/mailbox-search";
import type { MailboxFolder, MailboxView } from "@/lib/clients/core.mailboxes";

/** The folders beside the tabs. */
export const MAILBOX_FOLDERS = [
  "archive",
  "spam",
  "trash",
] as const satisfies MailboxFolder[];

/** A tab or folder; drafts are no threads, so Core lists them apart. */
export type ListView = MailboxView | "drafts";

/** The query of one page of a tab, or of a search, which is in no tab. A thread's address carries it as `list`, for the way back. */
export function listQuery(
  view: ListView,
  cursor?: string,
  search?: string,
): string {
  return new URLSearchParams({
    ...(search
      ? { [SEARCH_PARAM]: search }
      : {
          ...(view === "mine" || view === "done"
            ? { view }
            : view !== "open" && { folder: view }),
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
}): { view: ListView; cursor?: string; search?: string } {
  return {
    view:
      (["sent", "drafts", ...MAILBOX_FOLDERS] as const).find(
        (option) => option === folder,
      ) ?? (view === "mine" || view === "done" ? view : "open"),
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
