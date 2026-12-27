import Link from "next/link";
import type { ReactNode } from "react";
import { WORKSPACE_COLUMN_FOCUS_RING } from "@/app/projects/components/workspace-column-row";
import { LIST_BOX_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";

/** Rows each Overview section shows; its link opens the rest. */
export const PROJECT_SECTION_ROWS = 5;

/**
 * One kind of record on Project Overview: its name, how many, a link to the
 * full page, and a `ListTable` of the newest. With no records it says so in
 * one line.
 */
export function ProjectOverviewSection({
  testId,
  title,
  count,
  link,
  empty,
  children,
}: {
  testId: string;
  title: string;
  /** Left out when more exist than the section holds. */
  count?: number;
  link?: { href: string; label: string };
  /** The line shown in place of the table. */
  empty?: string | null;
  children?: ReactNode;
}) {
  return (
    <section
      data-testid={testId}
      aria-label={title}
      className="flex flex-col gap-2"
    >
      <div className="flex min-h-6 items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">
          {title}
          {count ? (
            <span className="text-muted-foreground ms-1.5 font-normal tabular-nums">
              {count}
            </span>
          ) : null}
        </h2>
        {link ? (
          <Link
            href={link.href}
            aria-label={`${link.label}: ${title}`}
            className={cn(
              WORKSPACE_COLUMN_FOCUS_RING,
              "text-muted-foreground hover:text-foreground hit-area inline-flex min-h-6 items-center rounded-sm text-xs font-medium transition-colors",
            )}
          >
            {link.label}
          </Link>
        ) : null}
      </div>
      {empty ? (
        <p
          className={cn(
            LIST_BOX_CLASS,
            "text-muted-foreground px-3 py-2.5 text-sm",
          )}
        >
          {empty}
        </p>
      ) : (
        children
      )}
    </section>
  );
}
