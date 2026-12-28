"use client";

import { Check, ChevronsUpDown } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { SeoMarketOption } from "./seo-market-options";
import { SEO_DIALOG_CONTENT_SELECTOR } from "./seo-scroll-dialog";

/** A searchable list of countries or languages by name. The form gets the code of the chosen one. */
export function SeoMarketSelect({
  id,
  name,
  label,
  value,
  options,
  found = [],
  foundLabel,
  searchLabel,
  emptyLabel,
  pendingLabel,
  onValueChange,
  "aria-invalid": invalid,
  "aria-describedby": describedBy,
}: {
  id: string;
  name: string;
  label: string;
  value: string;
  options: SeoMarketOption[];
  /** The codes the page itself names: they lead the list. */
  found?: readonly string[];
  foundLabel?: string;
  searchLabel: string;
  emptyLabel: string;
  /** Shown in place of the value while the page is still read. */
  pendingLabel?: string;
  onValueChange: (value: string) => void;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
}) {
  const [open, setOpen] = useState(false);
  const [container, setContainer] = useState<HTMLElement>();
  const trigger = useRef<HTMLButtonElement>(null);
  const chosen = options.find((option) => option.value === value);
  const leading = options.filter((option) => found.includes(option.value));
  const rest = options.filter((option) => !found.includes(option.value));
  const item = (option: SeoMarketOption) => (
    <CommandItem
      key={option.value}
      className="min-h-10 md:min-h-8"
      value={option.label}
      keywords={option.keywords}
      aria-checked={option.value === value}
      onSelect={() => {
        onValueChange(option.value);
        setOpen(false);
      }}
    >
      <bdi className="min-w-0 flex-1 truncate">{option.label}</bdi>
      <Check
        aria-hidden="true"
        className={cn("text-foreground", option.value !== value && "opacity-0")}
      />
    </CommandItem>
  );
  return (
    <>
      <input type="hidden" name={name} value={value} />
      <Popover
        open={open}
        onOpenChange={(next) => {
          // Inside the dialog, so its scroll lock lets a touch scroll the list.
          setContainer(
            trigger.current?.closest<HTMLElement>(
              SEO_DIALOG_CONTENT_SELECTOR,
            ) ?? undefined,
          );
          setOpen(next);
        }}
      >
        <PopoverTrigger asChild>
          <Button
            ref={trigger}
            id={id}
            type="button"
            role="combobox"
            aria-expanded={open}
            aria-haspopup="dialog"
            aria-invalid={invalid}
            aria-describedby={describedBy}
            variant="outline"
            className="w-full min-w-0 justify-between gap-2 font-normal"
          >
            <bdi
              className={cn(
                "truncate",
                pendingLabel && "text-muted-foreground",
              )}
            >
              {pendingLabel ?? chosen?.label ?? value}
            </bdi>
            <ChevronsUpDown
              aria-hidden="true"
              className="text-muted-foreground size-4"
            />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          container={container}
          collisionBoundary={container}
          collisionPadding={8}
          aria-label={label}
          className="w-(--radix-popover-trigger-width) max-w-(--radix-popover-content-available-width) p-0"
        >
          <Command
            className="h-auto max-h-[calc(var(--radix-popover-content-available-height)-2px)] [&_[cmdk-input-wrapper]]:shrink-0"
            label={searchLabel}
            defaultValue={chosen?.label}
          >
            <CommandInput placeholder={searchLabel} autoCorrect="off" />
            <CommandList label={label} className="max-h-60">
              <CommandEmpty>{emptyLabel}</CommandEmpty>
              {leading.length > 0 ? (
                <CommandGroup heading={foundLabel}>
                  {leading.map(item)}
                </CommandGroup>
              ) : null}
              <CommandGroup>{rest.map(item)}</CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </>
  );
}
