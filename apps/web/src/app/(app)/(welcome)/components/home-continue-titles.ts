import type { RecentOpen } from "@/hooks/use-recent-opens";
import { dataTableService } from "@/lib/services/data-table.client";
import { fetchFileResource } from "@/lib/utils/file-search.client";

const HOME_CONTINUE_LIMIT = 5;

export interface TitledOpen extends RecentOpen {
  name: string;
}

export const recentOpenKey = ({ kind, id }: Pick<RecentOpen, "kind" | "id">) =>
  `${kind}:${id}`;

/**
 * Each open's current title by `recentOpenKey`, read from Core with the
 * reader's own access. One the reader can no longer open (deleted, unshared,
 * failed) has no entry, so Home never shows a title it should not.
 */
export async function titleRecentOpens(
  opens: readonly RecentOpen[],
  organizationId: string | null,
  signal?: AbortSignal,
): Promise<Record<string, string>> {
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
  return Object.fromEntries(
    opens.flatMap((open, index) => {
      const title = titles[index];
      return title?.status === "fulfilled"
        ? [[recentOpenKey(open), title.value]]
        : [];
    }),
  );
}

/** The current opens that have a title, newest first, at most five. */
export function joinTitles(
  opens: readonly RecentOpen[],
  titles: Readonly<Record<string, string>>,
): TitledOpen[] {
  return opens
    .flatMap((open) => {
      const name = titles[recentOpenKey(open)];
      return name === undefined ? [] : [{ ...open, name }];
    })
    .slice(0, HOME_CONTINUE_LIMIT);
}
