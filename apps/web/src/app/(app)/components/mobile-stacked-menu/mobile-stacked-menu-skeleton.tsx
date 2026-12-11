import { Skeleton } from "@/components/ui/skeleton";

import { MOBILE_STACKED_MENU_GROUP_CLASS } from "./mobile-stacked-menu-classes";

/**
 * Placeholder for one `MobileStackedMenuGroup`: the same bordered card and
 * row height, so the list does not jump from pills to a card when it loads.
 */
export function MobileStackedMenuGroupSkeleton({
  rows,
}: {
  rows: number;
}): React.ReactElement {
  return (
    <div className={MOBILE_STACKED_MENU_GROUP_CLASS}>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex h-11 items-center gap-2 px-3 md:h-10">
          <Skeleton className="size-4 shrink-0 rounded-sm" />
          <Skeleton className="h-4 w-32" />
        </div>
      ))}
    </div>
  );
}

/** Sync Instant Nav shell for stacked menu screens (no cookies/`connection()`). */
export function MobileStackedMenuSkeleton({
  rows = 4,
}: {
  rows?: number;
}): React.ReactElement {
  return (
    <div
      className="w-full pb-6 md:pb-8"
      data-testid="mobile-stacked-menu-loading"
    >
      <div className="space-y-6">
        <Skeleton className="h-6 w-32" />
        <MobileStackedMenuGroupSkeleton rows={rows} />
      </div>
    </div>
  );
}
