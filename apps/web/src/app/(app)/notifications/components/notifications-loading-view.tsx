import { PageHeaderSkeleton } from "@/components/list-page-skeleton";
import { LIST_BOX_CLASS } from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";

/** The message widths the bones use, so no two rows read as one block. */
const ROW_WIDTHS = ["w-[82%]", "w-[68%]", "w-[90%]", "w-[74%]", "w-[60%]"];

/**
 * The rows themselves, without a frame, so the live list can wear the same
 * bones inside the card it is already in.
 *
 * The bones carry the row's geometry, not just its text: the 2px rail
 * gutter, the 32px disc and the two lines beside them. A skeleton that
 * dropped those made every message slide sideways the moment the real rows
 * arrived.
 * Sync only (no cookies/`connection()`/i18n).
 */
export function NotificationsSkeletonRows(): React.ReactElement {
  return (
    <div
      data-testid="notifications-loading-list"
      className="divide-border divide-y"
    >
      {ROW_WIDTHS.map((width, index) => (
        <div key={index} className="flex items-start">
          {/* The rail's width, unpainted: an unread bar here would claim a
              state the page has not loaded yet. */}
          <span className="w-0.5 shrink-0" aria-hidden />
          <div className="flex min-w-0 flex-1 items-start gap-3 p-3">
            <Skeleton className="size-8 shrink-0 rounded-full" />
            {/* A bone stands for a line box, not for the ink in it: the
                message is text-sm (20px) over text-xs (16px), so a shorter
                bone leaves the row 6px short and the whole list jumps up
                when the live rows land. */}
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <Skeleton className={`h-5 ${width}`} />
              <Skeleton className="h-4 w-16" />
            </div>
          </div>
          {/* The read toggle's box. It is `shrink-0` on a real row, so
              leaving it out here would hand the message ~56px the live row
              never gives it. */}
          <span className="w-14 shrink-0" aria-hidden />
        </div>
      ))}
    </div>
  );
}

/** List card bones for Instant `loading.tsx`. */
export function NotificationsListSkeleton(): React.ReactElement {
  return (
    <div className={LIST_BOX_CLASS}>
      <NotificationsSkeletonRows />
    </div>
  );
}

/**
 * Sync Instant Nav shell for `/notifications`.
 */
export function NotificationsPageSkeleton(): React.ReactElement {
  return (
    <div data-testid="notifications-loading" className="pb-4">
      {/* The page heading's bones, so the card does not jump down the page
          when the live heading lands above it. */}
      <PageHeaderSkeleton tabs search />
      <NotificationsListSkeleton />
    </div>
  );
}
