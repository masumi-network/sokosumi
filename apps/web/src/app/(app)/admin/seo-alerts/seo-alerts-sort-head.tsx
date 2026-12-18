import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import Link from "next/link";
import { TableHead } from "@/components/ui/table";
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
  align = "start",
  className,
}: {
  query: SeoAlertsQuery;
  sortKey: SortKey;
  label: string;
  align?: "start" | "end";
  className?: string;
}) {
  const order = activeOrder(query, sortKey);
  const Arrow = order === "asc" ? ArrowUp : ArrowDown;
  const endAligned = align === "end";
  const icon = (
    <span aria-hidden className="size-3 shrink-0">
      {order ? (
        <Arrow className="size-3" />
      ) : (
        <ArrowUpDown className="text-muted-foreground size-3" />
      )}
    </span>
  );
  return (
    <TableHead
      className={className}
      aria-sort={
        order ? (order === "asc" ? "ascending" : "descending") : "none"
      }
    >
      <Link
        href={sortHref(query, sortKey)}
        className="text-foreground focus-visible:ring-ring inline-flex items-center gap-1 rounded-sm font-medium focus-visible:ring-2 focus-visible:outline-none"
      >
        {endAligned ? icon : null}
        {label}
        {/* The slot stays when no arrow shows, so a sort click does not widen the heading. */}
        {endAligned ? null : icon}
      </Link>
    </TableHead>
  );
}
