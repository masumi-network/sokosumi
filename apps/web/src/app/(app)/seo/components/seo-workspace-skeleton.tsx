import { Skeleton } from "@/components/ui/skeleton";

/** The loading shape of a workspace, inside the page shell: the route's loading state and a workspace chunk on its way. */
export function SeoWorkspaceSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="space-y-6">
      <Skeleton className="h-10 w-full" />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {["views", "users", "clicks", "impressions"].map((key) => (
          <Skeleton key={key} className="h-48 w-full" />
        ))}
      </div>
      <Skeleton className="h-64 w-full" />
    </div>
  );
}
