import { Skeleton } from "@/components/ui/skeleton";

/** The loading shape of a workspace, inside the page shell: the route's loading state and a workspace chunk on its way. */
export function SeoWorkspaceSkeleton({ label }: { label: string }) {
  return (
    // The shape of the page that comes: the back link, title and pages line, the checks card, the tab bar and the
    // tab's panel. Four tiles of a layout the workspace no longer has made the page jump when it loaded.
    <div role="status" aria-label={label} className="space-y-6">
      <div className="space-y-2">
        <Skeleton className="h-4 w-20" />
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-4 w-24" />
      </div>
      <Skeleton className="h-48 w-full" />
      <Skeleton className="h-10 w-full max-w-sm" />
      <Skeleton className="h-96 w-full" />
    </div>
  );
}
