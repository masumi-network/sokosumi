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
}: {
  /** The row's cells before the actions cell. */
  cells: ReactNode;
  /** The row's one primary action, shown before the toggle. */
  action?: ReactNode;
  detail: ReactNode;
  /** All columns of the table, the actions column included. */
  columns: number;
  label: string;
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
              onClick={() => setOpen((value) => !value)}
            >
              {label}
              <ChevronDown
                aria-hidden
                className={cn(
                  "size-4 transition-transform",
                  open && "rotate-180",
                )}
              />
            </Button>
          </div>
        </TableCell>
      </TableRow>
      <TableRow id={id} hidden={!open} className="hover:bg-transparent">
        <TableCell colSpan={columns} className="p-0 whitespace-normal">
          <div className="bg-muted p-4">{detail}</div>
        </TableCell>
      </TableRow>
    </>
  );
}
