"use client";

import { MoreHorizontal } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/**
 * One menu for the actions of a table row; the children are its items.
 * A bright mark on every row reads as that many equal choices: the mark is quiet until the row is in use.
 * It is 40 px on a phone and 32 px from the width where a pointer is the rule.
 */
export function SeoRowMenu({
  label,
  loading,
  triggerRef,
  children,
}: {
  label: string;
  /** A command chosen here is still running. */
  loading?: boolean;
  /** Where focus returns after a dialog that an item opened. */
  triggerRef?: Ref<HTMLButtonElement>;
  children: ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          ref={triggerRef}
          loading={loading}
          variant="ghost"
          size="icon"
          className="text-muted-foreground hover:text-foreground md:size-8"
          aria-label={label}
        >
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}
