"use client";

import { ChevronDown } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { TableCell, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

/**
 * One table row with a Details toggle in its last cell and a full-width row
 * under it. The server renders both parts; this only opens and closes.
 */
export function SeoAlertsDetailRow({
  cells,
  action,
  detail,
  columns,
  label,
  itemLabel,
}: {
  /** The row's cells before the actions cell. */
  cells: ReactNode;
  /** The row's one primary action, shown before the toggle. */
  action?: ReactNode;
  detail: ReactNode;
  /** All columns of the table, the actions column included. */
  columns: number;
  label: string;
  /** Full accessible name for the Details toggle so each row's button is distinct. */
  itemLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <TableRow className={cn(open && "border-b-0")}>
        {cells}
        <TableCell className="text-end">
          <div className="flex items-center justify-end gap-2">
            {action}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={open}
              aria-controls={id}
              aria-label={itemLabel}
              onClick={() => setOpen((value) => !value)}
            >
              <span aria-hidden>{label}</span>
              <ChevronDown
                aria-hidden
                className={cn(
                  "size-4 transition-transform motion-reduce:transition-none",
                  open && "rotate-180",
                )}
              />
            </Button>
          </div>
        </TableCell>
      </TableRow>
      <TableRow id={id} hidden={!open} className="hover:bg-transparent">
        <TableCell colSpan={columns} className="p-0 whitespace-normal">
          {/* The trigger is in the last column. Keep the detail inside the visible part of a scrolled table. */}
          <div className="bg-muted sticky start-0 w-[100cqw] max-w-full p-4 wrap-anywhere">
            {detail}
          </div>
        </TableCell>
      </TableRow>
    </>
  );
}
