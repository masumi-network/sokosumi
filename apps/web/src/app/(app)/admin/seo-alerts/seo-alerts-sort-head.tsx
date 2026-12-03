import { ArrowDown, ArrowUp } from "lucide-react";
import Link from "next/link";
import { TableHead } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import {
  activeOrder,
  type SeoAlertsQuery,
  type SortKey,
  sortHref,
} from "./seo-alerts-query";

/** A column header that sorts the whole list on the server: the link carries the heading, the header carries `aria-sort`. */
export function SeoAlertsSortHead({
  query,
  sortKey,
  label,
  className,
}: {
  query: SeoAlertsQuery;
  sortKey: SortKey;
  label: string;
  className?: string;
}) {
  const order = activeOrder(query, sortKey);
  const Arrow = order === "asc" ? ArrowUp : ArrowDown;
  return (
    <TableHead
      className={className}
      aria-sort={
        order ? (order === "asc" ? "ascending" : "descending") : undefined
      }
    >
      <Link
        href={sortHref(query, sortKey)}
        className={cn(
          "hover:text-foreground focus-visible:ring-ring inline-flex items-center gap-1 rounded-sm font-medium focus-visible:ring-2 focus-visible:outline-none",
          !order && "text-muted-foreground",
        )}
      >
        {label}
        {/* The slot stays when no arrow shows, so a sort click does not widen the heading. */}
        <span aria-hidden className="size-3 shrink-0">
          {order ? <Arrow className="size-3" /> : null}
        </span>
      </Link>
    </TableHead>
  );
}
