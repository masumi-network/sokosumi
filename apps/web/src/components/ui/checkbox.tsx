"use client"

import * as React from "react"
import { Checkbox as CheckboxPrimitive } from "radix-ui"
import { CheckIcon, MinusIcon } from "lucide-react"

import { cn } from "@/lib/utils"

function Checkbox({
  className,
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        // Match the selected edge to the fill while keeping the shared unchecked and focus styles.
        "peer hit-area border-input dark:bg-quinary not-data-[state=unchecked]:bg-primary not-data-[state=unchecked]:text-primary-foreground dark:not-data-[state=unchecked]:bg-primary not-data-[state=unchecked]:border-transparent focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring forced-colors:focus-visible:[outline:2px_solid_Highlight] forced-colors:focus-visible:outline-offset-2 aria-invalid:border-destructive size-4.5 shrink-0 rounded-[calc(var(--radius)-6px)] border transition-[background-color,transform] duration-150 ease-out press outline-hidden disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="group/indicator flex items-center justify-center text-current motion-safe:animate-in motion-safe:zoom-in-50 fade-in-0 duration-150"
      >
        <CheckIcon className="size-3.5 group-data-[state=indeterminate]/indicator:hidden" />
        <MinusIcon className="hidden size-3.5 group-data-[state=indeterminate]/indicator:block" />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox }
