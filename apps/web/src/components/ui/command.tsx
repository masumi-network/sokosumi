"use client"

import * as React from "react"
import { Command as CommandPrimitive } from "cmdk"

import { SearchFieldIcon } from "@/components/search-field-icon"
import { cn } from "@/lib/utils"
import { withEditableTextSize } from "@/lib/utils/editable-text-size"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useUiMessages } from "@/components/ui/use-ui-messages"

function Command({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive>) {
  return (
    <CommandPrimitive
      data-slot="command"
      className={cn(
        "bg-popover text-popover-foreground flex size-full flex-col overflow-hidden rounded-md",
        className
      )}
      {...props}
    />
  )
}

function CommandDialog({
  title,
  description,
  children,
  contentProps,
  commandProps,
  onCloseAutoFocus,
  showHeader = false,
  ...props
}: React.ComponentProps<typeof Dialog> & {
  title?: string
  description?: string
  /** Shows the title and description; otherwise only screen readers get them. */
  showHeader?: boolean
  commandProps?: React.ComponentProps<typeof CommandPrimitive>
  /** Extra `DialogContent` props; close focus goes through `onCloseAutoFocus`. */
  contentProps?: Omit<
    React.ComponentProps<typeof DialogContent>,
    "onCloseAutoFocus"
  >
  onCloseAutoFocus?: React.ComponentProps<typeof DialogContent>["onCloseAutoFocus"]
}) {
  const t = useUiMessages()
  const resolvedTitle = title ?? t("commandPaletteTitle")
  const resolvedDescription = description ?? t("commandPaletteDescription")

  return (
    <Dialog {...props}>
      <DialogContent
        {...contentProps}
        className={cn("overflow-hidden p-0", contentProps?.className)}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {/* Inside the content, so a closed dialog leaves no heading behind. */}
        <DialogHeader
          className={showHeader ? "px-4 pt-4 pr-12 text-left" : "sr-only"}
        >
          <DialogTitle>{resolvedTitle}</DialogTitle>
          <DialogDescription>{resolvedDescription}</DialogDescription>
        </DialogHeader>
        <Command
          {...commandProps}
          className={cn(
            "[&_[cmdk-group-heading]]:text-muted-foreground **:data-[slot=command-input-wrapper]:h-12 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group]]:px-2 [&_[cmdk-group]:not([hidden])_~[cmdk-group]]:pt-0 [&_[cmdk-input-wrapper]_svg]:size-5 [&_[cmdk-input]]:h-12 [&_[cmdk-item]]:px-2 [&_[cmdk-item]]:py-3 [&_[cmdk-item]>svg]:size-4",
            commandProps?.className
          )}
        >
          {children}
        </Command>
      </DialogContent>
    </Dialog>
  )
}

function CommandInput({
  className,
  hideIcon = false,
  loading = false,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Input> & {
  /** Omit the leading search glyph so the input text lines up with row icons. */
  hideIcon?: boolean
  /** The search behind the list is still running: a spinner takes the glyph's place. */
  loading?: boolean
}) {
  return (
    <div
      data-slot="command-input-wrapper"
      className="flex h-10 items-center gap-2 border-b px-3"
    >
      {hideIcon ? null : (
        <SearchFieldIcon
          className="size-4 shrink-0 opacity-50"
          loading={loading}
        />
      )}
      <CommandPrimitive.Input
        aria-busy={loading || undefined}
        data-slot="command-input"
        className={withEditableTextSize(
          "placeholder:text-muted-foreground flex h-10 w-full rounded-md bg-transparent py-3 outline-hidden disabled:cursor-not-allowed disabled:opacity-50",
          className
        )}
        {...props}
      />
      {hideIcon && loading ? (
        <SearchFieldIcon
          className="size-4 shrink-0 opacity-50"
          loading
        />
      ) : null}
    </div>
  )
}

function CommandList({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.List>) {
  return (
    <CommandPrimitive.List
      data-slot="command-list"
      className={cn(
        "app-scrollbar max-h-[300px] scroll-py-1 overflow-x-hidden overflow-y-auto overscroll-contain",
        className
      )}
      {...props}
    />
  )
}

function CommandEmpty({
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Empty>) {
  return (
    <CommandPrimitive.Empty
      data-slot="command-empty"
      className="py-6 text-center text-sm"
      {...props}
    />
  )
}

function CommandGroup({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Group>) {
  return (
    <CommandPrimitive.Group
      data-slot="command-group"
      className={cn(
        "text-foreground [&_[cmdk-group-heading]]:text-muted-foreground overflow-hidden p-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium",
        className
      )}
      {...props}
    />
  )
}

function CommandItem({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Item>) {
  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      className={cn(
        "data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground [&_svg:not([class*='text-'])]:text-muted-foreground relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm transition-colors outline-hidden select-none data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    />
  )
}

function CommandShortcut({
  className,
  ...props
}: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="command-shortcut"
      className={cn(
        "text-muted-foreground ml-auto text-xs tracking-widest",
        className
      )}
      {...props}
    />
  )
}

export {
  Command,
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
}
