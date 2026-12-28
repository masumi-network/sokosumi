import { LIST_MOBILE_CREATE_FAB_CLEARANCE } from "@/app/components/mobile-create-fab-geometry";
import { DriveListSkeleton } from "@/app/drive/components/drive-list-skeleton";
import { PageHeaderSkeleton } from "@/components/list-page-skeleton";
import { cn } from "@/lib/utils";

/** Sync shell only — no cookies/`connection()` (Instant Nav). */
export default function DriveLoading() {
  return (
    <div className={cn("w-full", LIST_MOBILE_CREATE_FAB_CLEARANCE)}>
      <PageHeaderSkeleton tabs search />
      <DriveListSkeleton />
    </div>
  );
}
