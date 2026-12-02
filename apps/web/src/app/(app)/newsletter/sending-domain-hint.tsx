"use client";

import { type ReactNode, useId, useState } from "react";

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export function RecordHint({
  label,
  hint,
  className,
}: {
  label: string;
  hint: string;
  className?: string;
}) {
  return (
    <Hint
      hint={hint}
      className={cn(
        "decoration-muted-foreground min-h-6 underline decoration-dotted underline-offset-4",
        className,
      )}
    >
      {label}
    </Hint>
  );
}

// Hover, keyboard focus and a tap all show the hint; screen readers always get it.
export function Hint({
  hint,
  className,
  children,
}: {
  hint: string;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const descriptionId = useId();
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger
        type="button"
        aria-describedby={descriptionId}
        className={cn(
          "focus-visible:ring-ring inline-flex w-fit cursor-help items-center rounded-sm outline-none focus-visible:ring-2",
          className,
        )}
        onClick={(event) => {
          // Radix closes on click, and on touch a click is the only way to open.
          event.preventDefault();
          setOpen((current) => !current);
        }}
      >
        {children}
      </TooltipTrigger>
      <span className="sr-only" id={descriptionId}>
        {hint}
      </span>
      <TooltipContent
        className="max-w-64 break-words text-pretty"
        side="top"
        sideOffset={6}
      >
        {hint}
      </TooltipContent>
    </Tooltip>
  );
}
