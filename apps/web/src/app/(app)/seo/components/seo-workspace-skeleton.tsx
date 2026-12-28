import { PageHeaderSkeleton } from "@/components/list-page-skeleton";
import { Skeleton } from "@/components/ui/skeleton";

/** The loading shape of a workspace, inside the page shell, while the workspace chunk is on its way. */
export function SeoWorkspaceSkeleton({ label }: { label: string }) {
  return (
    // The shape of the page that comes: the page header, the checks card, the tab bar and the
    // tab's panel. Four tiles of a layout the workspace no longer has made the page jump when it loaded.
    <div role="status" aria-label={label} className="space-y-6">
      <PageHeaderSkeleton search action />
      <Skeleton className="h-48 w-full" />
      <Skeleton className="h-10 w-full max-w-sm" />
      <Skeleton className="h-96 w-full" />
    </div>
  );
}
