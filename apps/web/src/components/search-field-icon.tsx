import { Loader2, SearchIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The glyph at the start of a search field: a magnifier, or a spinner while the search runs.
 * Give the field `aria-busy` with the same flag; the glyph itself is hidden from screen readers.
 */
export function SearchFieldIcon({
  loading,
  className,
}: {
  loading?: boolean;
  className?: string;
}) {
  return loading ? (
    <Loader2
      aria-hidden="true"
      data-testid="search-field-loading"
      className={cn("animate-spin motion-reduce:animate-none", className)}
    />
  ) : (
    <SearchIcon aria-hidden="true" className={className} />
  );
}
