import {
  type FileStore,
  fetchFileSearchPage,
} from "@/lib/utils/file-search.client";
import {
  type DriveCatalogQueryParams,
  driveQueryKeys,
  splitDriveQueryKey,
} from "@/queries/drive";
import { useScopedInfiniteQuery } from "@/queries/scoped-queries";

/** The workspace's files for one search, a page at a time. */
export function useDriveCatalog(
  store: FileStore,
  params: DriveCatalogQueryParams,
  enabled = true,
) {
  return useScopedInfiniteQuery({
    ...splitDriveQueryKey(driveQueryKeys.catalog(store, params)),
    enabled,
    queryFn: ({ pageParam, signal }) =>
      fetchFileSearchPage({ store, ...params, cursor: pageParam, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) =>
      lastPage.search.hasMore
        ? (lastPage.search.nextCursor ?? undefined)
        : undefined,
  });
}
