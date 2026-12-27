import {
  ListTableSkeleton,
  PageHeaderSkeleton,
} from "@/components/list-page-skeleton";

/**
 * Sync Instant Nav shell for `/history` (no cookies/`connection()`/i18n).
 * Mirrors the header and list of the Search tab destination.
 */
export function HistoryPageSkeleton(): React.ReactElement {
  return (
    <div className="w-full pb-6">
      <div data-testid="history-loading-toolbar">
        <PageHeaderSkeleton tabs search action />
      </div>
      <div data-testid="history-loading-list">
        <ListTableSkeleton rows={6} />
      </div>
    </div>
  );
}
