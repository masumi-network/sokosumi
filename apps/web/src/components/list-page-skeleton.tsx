import { LIST_BOX_CLASS } from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { PageHeader } from "./page-header";

/**
 * `PageHeader` while its page loads, without copy. Pass what the loaded page
 * will have, so nothing below it moves.
 */
export function PageHeaderSkeleton({
  title,
  tabs = false,
  search = false,
  action = false,
}: {
  /** The real title, where the shell may translate. */
  title?: string;
  tabs?: boolean;
  search?: boolean;
  action?: boolean;
}) {
  return (
    <div aria-hidden={title ? undefined : true}>
      <PageHeader
        title={title ?? <Skeleton className="h-5 w-28" />}
        actions={
          action ? (
            <Skeleton className="hidden h-8 w-28 rounded-md md:block" />
          ) : null
        }
        search={
          search ? <Skeleton className="size-10 rounded-md md:size-8" /> : null
        }
        tabs={
          tabs ? (
            <Skeleton className="h-10 w-52 rounded-lg md:h-8" />
          ) : undefined
        }
      />
    </div>
  );
}

/** `ListTable` while its rows load: the same box, head and row heights. */
export function ListTableSkeleton({
  rows = 8,
  compact = false,
  className,
}: {
  rows?: number;
  /** As its `ListTable`. */
  compact?: boolean;
  className?: string;
}) {
  return (
    <div
      aria-hidden
      className={cn(LIST_BOX_CLASS, "divide-border divide-y", className)}
    >
      <div className="flex h-8 items-center px-3">
        <Skeleton className="h-3 w-12" />
      </div>
      {Array.from({ length: rows }, (_, index) => (
        <div
          key={index}
          className={cn(
            "flex items-center gap-2.5 px-3",
            compact ? "h-9" : "h-12",
          )}
        >
          <Skeleton className="size-5 shrink-0 rounded-sm" />
          <Skeleton className="h-4 w-48 max-w-full" />
          <Skeleton className="ms-auto h-3 w-24 max-sm:hidden" />
        </div>
      ))}
    </div>
  );
}
