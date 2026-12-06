import type { RecentOpen } from "@/hooks/use-recent-opens";
import { dataTableService } from "@/lib/services/data-table.client";
import { fetchFileResource } from "@/lib/utils/file-search.client";

const HOME_CONTINUE_LIMIT = 5;

export interface TitledOpen extends RecentOpen {
  name: string;
}

/**
 * Each open's current title, read from Core with the reader's own access.
 * One the reader can no longer open (deleted, unshared, failed) drops out,
 * so Home never shows a title it should not.
 */
export async function titleRecentOpens(
  opens: readonly RecentOpen[],
  organizationId: string | null,
  signal?: AbortSignal,
): Promise<TitledOpen[]> {
  const store = organizationId
    ? { scope: "org" as const, organizationId }
    : { scope: "me" as const };
  const titles = await Promise.allSettled(
    opens.map((open) =>
      open.kind === "table"
        ? dataTableService.get(open.id).then((table) => table.title)
        : fetchFileResource({ store, resourceId: open.id, signal }).then(
            (file) => file.displayName,
          ),
    ),
  );
  return opens
    .flatMap((open, index) => {
      const title = titles[index];
      return title?.status === "fulfilled"
        ? [{ ...open, name: title.value }]
        : [];
    })
    .slice(0, HOME_CONTINUE_LIMIT);
}
