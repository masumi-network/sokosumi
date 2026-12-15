import { cn } from "@/lib/utils";

/**
 * Fades the results while their search is still loading. The fade waits a moment, so a fast
 * answer does not flash, and it lifts at once when the results land.
 */
export function searchResultsClass(loading: boolean) {
  return cn(
    "transition-opacity duration-150 motion-reduce:transition-none",
    loading && "opacity-60 delay-150",
  );
}

/**
 * The bar that sweeps the top edge of results a search is still loading. The parent needs
 * `relative`. The bar clips its own sweep and follows the parent's top corners, so the parent
 * can keep menus that overflow it.
 * Screen readers get the field's `aria-busy` instead, so the bar is hidden from them.
 */
export function SearchResultsLoadingBar({
  loading,
  className,
}: {
  loading: boolean;
  className?: string;
}) {
  if (!loading) return null;
  return (
    <span
      aria-hidden="true"
      data-testid="search-results-loading"
      className={cn(
        "pointer-events-none absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden rounded-t-[inherit]",
        className,
      )}
    >
      <span className="animate-button-loading-sweep bg-muted-foreground block h-full w-2/5 motion-reduce:w-full motion-reduce:animate-pulse" />
    </span>
  );
}
