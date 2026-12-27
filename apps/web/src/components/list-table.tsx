import Link from "next/link";
import type { ComponentType, ReactNode } from "react";
import { LIST_BOX_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";

export interface ListColumn<Id extends string = string> {
  id: Id;
  label: ReactNode;
  /**
   * Its width, and from which list width it shows:
   * `"hidden w-44 @4xl/list:table-cell"`. A row must read well without it.
   */
  className?: string;
}

/** The one list of records on a page: a box, a head and hairlines. */
export function ListTable<Id extends string>({
  label,
  title,
  columns,
  actionsLabel,
  actionsClassName = "w-14",
  footer,
  compact = false,
  className,
  children,
}: {
  /** Names the table for a screen reader. */
  label: string;
  /** Head of the first column. */
  title: ReactNode;
  columns: readonly ListColumn<Id>[];
  /** Set it when rows carry `actions`: it names their column. */
  actionsLabel?: string;
  /** Its width, when a row carries more than its ⋯ menu. */
  actionsClassName?: string;
  /** Load more. */
  footer?: ReactNode;
  /** Lower rows, for a page with a density choice. */
  compact?: boolean;
  className?: string;
  /** `ListRow`s. */
  children: ReactNode;
}) {
  return (
    <div
      data-compact={compact || undefined}
      className={cn("@container/list", LIST_BOX_CLASS, className)}
    >
      <table aria-label={label} className="w-full table-fixed text-xs">
        <thead className="text-muted-foreground">
          <tr className="border-border border-b">
            <th scope="col" className="h-8 px-3 text-start font-medium">
              {title}
            </th>
            {columns.map((column) => (
              <th
                key={column.id}
                scope="col"
                className={cn(
                  "h-8 px-3 text-start font-medium",
                  column.className,
                )}
              >
                {column.label}
              </th>
            ))}
            {actionsLabel ? (
              <th scope="col" className={actionsClassName}>
                <span className="sr-only">{actionsLabel}</span>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody className="divide-border divide-y">{children}</tbody>
      </table>
      {footer ? (
        <div className="border-border border-t p-3">{footer}</div>
      ) : null}
    </div>
  );
}

/**
 * The values of columns a narrow list hides, on a `below` line. Order them by
 * the width at which their column shows, narrowest first, so each leaves the
 * line as its column arrives.
 */
export function ListRowDetails({
  className,
  items,
}: {
  className?: string;
  items: {
    id: string;
    value: ReactNode;
    /** From which list width its column shows: `"@xl/list:hidden"`. */
    className: string;
  }[];
}) {
  const shown = items.filter((item) => item.value);
  if (shown.length === 0) return null;
  return (
    <p className={cn("text-muted-foreground truncate", className)}>
      {shown.map((item, index) => (
        <span key={item.id} className={item.className}>
          {item.value}
          {index < shown.length - 1 ? " · " : null}
        </span>
      ))}
    </p>
  );
}

const CELL_CLASS = "h-12 px-3 in-data-compact:h-9";

// The link covers its row, so the whole row opens the record.
const OPEN_CLASS =
  "text-foreground min-w-0 truncate text-start text-sm font-medium outline-hidden after:absolute after:inset-0 focus-visible:after:ring-ring focus-visible:after:ring-2 focus-visible:after:ring-inset";

export function ListRow<Id extends string>({
  columns,
  cells,
  lead,
  title,
  meta,
  sub,
  below,
  href,
  link: RowLink = Link,
  onOpen,
  busy = false,
  actions,
  className,
}: {
  /** The same columns its `ListTable` has. */
  columns: readonly ListColumn<Id>[];
  cells: Partial<Record<Id, ReactNode>>;
  /** 20px mark: a logo, a face, a type icon. */
  lead?: ReactNode;
  title: ReactNode;
  /** A badge or a mark right after the title. */
  meta?: ReactNode;
  /** One plain line beside the title, where the list is wide. */
  sub?: ReactNode;
  /** A second line under the title: why a search listed it, its sub-tasks. */
  below?: ReactNode;
  href?: string;
  /** Opens `href` in place of `Link`, for a page that prefetches its own way. */
  link?: ComponentType<{
    href: string;
    className?: string;
    children: ReactNode;
  }>;
  onOpen?: () => void;
  /** Not saved yet: there is nothing to open. */
  busy?: boolean;
  /** Sits above the row's link. */
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <tr
      aria-busy={busy || undefined}
      className={cn(
        "hover:bg-accent relative transition-colors",
        busy && "opacity-60",
        className,
      )}
    >
      <td className={CELL_CLASS}>
        <div className="flex min-w-0 items-center gap-2.5">
          {lead ? (
            <span className="flex size-5 shrink-0 items-center justify-center">
              {lead}
            </span>
          ) : null}
          {href ? (
            <RowLink href={href} className={OPEN_CLASS}>
              {title}
            </RowLink>
          ) : onOpen ? (
            <button
              type="button"
              onClick={onOpen}
              className={cn(OPEN_CLASS, "cursor-pointer")}
            >
              {title}
            </button>
          ) : (
            <span className="min-w-0 truncate text-sm font-medium">
              {title}
            </span>
          )}
          {meta}
          {sub ? (
            <span className="text-muted-foreground hidden min-w-0 flex-1 truncate @3xl/list:block">
              {sub}
            </span>
          ) : null}
        </div>
        {below}
      </td>
      {columns.map((column) => (
        <td
          key={column.id}
          className={cn(
            "text-muted-foreground tabular-nums",
            CELL_CLASS,
            column.className,
          )}
        >
          <div className="flex min-w-0 items-center truncate">
            {cells[column.id]}
          </div>
        </td>
      ))}
      {actions === undefined ? null : (
        <td className="pe-2">
          <div className="relative z-10 flex justify-end">{actions}</div>
        </td>
      )}
    </tr>
  );
}
