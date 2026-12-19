import type { ComponentProps, ReactNode } from "react";

import { cn } from "@/lib/utils";

/** The row every list filter sits in: chips first, narrowing controls after, all on one baseline. */
export const SEO_FILTER_ROW_CLASS =
  "flex flex-col gap-x-2 gap-y-3 px-2 sm:flex-row sm:flex-wrap sm:items-end";

/** One look for every Select that narrows a list on a panel. */
export const SEO_FILTER_SELECT_CLASS =
  "bg-background border-control-border h-8 max-w-60 gap-1.5 rounded-lg px-2.5 text-xs font-medium shadow-none max-sm:h-10 max-sm:w-full max-sm:max-w-none";

/**
 * The slot a control without a name above it stands in. Chips are 40px high and a Select or search box 32px: the slot
 * centres the lower control on the chips beside it.
 */
export const SEO_FILTER_SLOT_CLASS =
  "flex max-w-full min-w-0 items-center sm:min-h-10";

/** The count beside a filter chip's name. */
export const SEO_FILTER_COUNT_CLASS =
  "text-muted-foreground text-xs tabular-nums";

/**
 * A filter control with its name above it, so a row of filters reads as a row of questions. The name is for the eye
 * only: the control inside keeps its own accessible name (a legend or an aria-label).
 */
export function SeoFilterField({
  label,
  className,
  children,
  ...props
}: { label: string; children: ReactNode } & ComponentProps<"div">) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)} {...props}>
      <span
        aria-hidden
        className="text-muted-foreground block text-xs font-medium"
      >
        {label}
      </span>
      <div className={SEO_FILTER_SLOT_CLASS}>{children}</div>
    </div>
  );
}
