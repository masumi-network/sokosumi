import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import type { Ref } from "react";
import { TableHead } from "@/components/ui/table";

/** A column header that sorts its table: the button carries the heading, the header carries `aria-sort`. */
export function SeoSortHead({
  ref,
  label,
  active,
  ascending,
  onSort,
  className,
}: {
  ref?: Ref<HTMLButtonElement>;
  label: string;
  active: boolean;
  ascending: boolean;
  onSort: () => void;
  className?: string;
}) {
  const Arrow = ascending ? ArrowUp : ArrowDown;
  return (
    <TableHead
      className={className}
      aria-sort={active ? (ascending ? "ascending" : "descending") : undefined}
    >
      <button
        ref={ref}
        type="button"
        className="hover:text-foreground focus-visible:ring-ring focus-visible:ring-offset-background inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-sm py-1 font-medium focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
        onClick={onSort}
      >
        {label}
        {/* The slot stays when no arrow shows, so a sort click does not widen the heading. */}
        <span aria-hidden className="size-3 shrink-0">
          {active ? (
            <Arrow className="size-3" />
          ) : (
            <ArrowUpDown className="text-muted-foreground size-3" />
          )}
        </span>
      </button>
    </TableHead>
  );
}
