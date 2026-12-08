"use client";

import { Check, ListFilter, type LucideIcon, RotateCcw } from "lucide-react";
import { type ReactElement, type ReactNode, useMemo, useState } from "react";
import { AgentIcon } from "@/components/agents/agent-icon";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { getInitials } from "@/lib/utils/text";

export interface FilterDropdownMenuOption {
  value: string;
  label: string;
  /** Compact selected value; the full label wraps in the options and appears in a tooltip. */
  shortLabel?: string;
  mark?: ReactNode;
  avatarLabel?: string;
  image?: string | null;
  useAgentIcon?: boolean;
  searchKeywords?: string[];
  /** Heading for a run of options; searching its words finds them too. */
  group?: string;
}

export interface FilterDropdownMenuSectionPagination {
  nextCursor: string | null;
  onLoadMore: () => void;
  isLoadingMore?: boolean;
  loadMoreLabel: string;
}

export interface FilterDropdownMenuSection {
  id: string;
  label: string;
  icon: LucideIcon;
  value: string | null;
  options: FilterDropdownMenuOption[];
  allLabel?: string;
  onChange: (value: string | null) => void;
  pagination?: FilterDropdownMenuSectionPagination;
}

interface FilterDropdownMenuProps {
  buttonLabel: string;
  searchPlaceholder: string;
  emptyResultsLabel: string;
  sections: FilterDropdownMenuSection[];
  /** Direct choices appear above the expandable filter sections. */
  quickFilters?: { menu: ReactNode; sheet: ReactNode };
  dropdownOpen?: boolean;
  onDropdownOpenChange?: (open: boolean) => void;
  showMobileLabel?: boolean;
  showActiveIndicator?: boolean;
  /**
   * The trigger edge the desktop menu lines up with. `start` for a trigger at
   * the left of its toolbar, where `end` would open the menu over the sidebar.
   */
  align?: "start" | "end";
  /** How many filters are set, shown on the trigger; `label` reads it out ("2 active"). */
  activeCount?: { count: number; label: string };
  /**
   * Extra classes for the desktop and mobile triggers. Toolbars that set their
   * own control height need it: `size="sm"` is `h-8` at every width, which is
   * shorter than the 40px touch target the Files header row uses while it is
   * stacked.
   */
  triggerClassName?: string;
  /** Hide the built-in mobile sheet trigger (e.g. when another control opens the sheet). */
  hideMobileTrigger?: boolean;
  sheetOpen?: boolean;
  onSheetOpenChange?: (open: boolean) => void;
  /** A last item that resets every filter in the menu; omit it when none is set. */
  resetAction?: { label: string; onReset: () => void };
  /** A pick is still loading: the triggers sweep their loading bar and stay shut. */
  loading?: boolean;
}

const ALL_FILTER_VALUE = "__all__";

export const FILTER_DROPDOWN_OPTION_LABEL_CLASS = "min-w-0 w-0 flex-1 truncate";

export function FilterDropdownMenu({
  buttonLabel,
  searchPlaceholder,
  emptyResultsLabel,
  sections,
  quickFilters,
  dropdownOpen: dropdownOpenProp,
  onDropdownOpenChange,
  showMobileLabel = false,
  showActiveIndicator = false,
  align = "end",
  activeCount,
  triggerClassName,
  hideMobileTrigger = false,
  sheetOpen: sheetOpenProp,
  onSheetOpenChange,
  resetAction,
  loading = false,
}: FilterDropdownMenuProps) {
  const [uncontrolledDropdownOpen, setUncontrolledDropdownOpen] =
    useState(false);
  const dropdownOpen = dropdownOpenProp ?? uncontrolledDropdownOpen;
  function setDropdownOpen(open: boolean) {
    if (dropdownOpenProp === undefined) setUncontrolledDropdownOpen(open);
    onDropdownOpenChange?.(open);
  }
  const [uncontrolledSheetOpen, setUncontrolledSheetOpen] = useState(false);
  const [expandedSection, setExpandedSection] = useState<string | null>(null);

  const isSheetControlled = sheetOpenProp !== undefined;
  const sheetOpen = isSheetControlled ? sheetOpenProp : uncontrolledSheetOpen;

  function setSheetOpen(open: boolean) {
    if (!isSheetControlled) {
      setUncontrolledSheetOpen(open);
    }
    onSheetOpenChange?.(open);
  }

  if (sections.length === 0 && !quickFilters) {
    return null;
  }

  const triggerLabel = activeCount
    ? `${buttonLabel}, ${activeCount.label}`
    : buttonLabel;
  const countBadge = activeCount ? (
    <span
      aria-hidden
      className="bg-foreground text-background inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-2xs font-medium tabular-nums"
    >
      {activeCount.count}
    </span>
  ) : null;

  const handleClose = () => {
    setDropdownOpen(false);
    setSheetOpen(false);
    setExpandedSection(null);
  };

  return (
    <>
      <DropdownMenu open={dropdownOpen} onOpenChange={setDropdownOpen}>
        <DropdownMenuTrigger
          asChild
          className="hidden sm:flex"
          disabled={loading}
        >
          <Button
            variant="outline"
            size="sm"
            loading={loading}
            className={cn("relative gap-2", triggerClassName)}
            aria-label={activeCount ? triggerLabel : undefined}
          >
            <ListFilter className="size-4" aria-hidden />
            <span>{buttonLabel}</span>
            {countBadge}
            {showActiveIndicator && !activeCount ? (
              <span
                aria-hidden
                className="absolute top-1 right-1 size-1.5 rounded-full bg-foreground ring-2 ring-background"
              />
            ) : null}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align={align} className="w-64">
          {quickFilters?.menu}
          {quickFilters && sections.length > 0 ? (
            <DropdownMenuSeparator />
          ) : null}
          {sections.map((section) => (
            <FilterDropdownMenuSectionItem
              key={section.id}
              section={section}
              searchPlaceholder={searchPlaceholder}
              emptyResultsLabel={emptyResultsLabel}
              onSelect={handleClose}
            />
          ))}
          {resetAction ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => {
                  resetAction.onReset();
                  handleClose();
                }}
              >
                <RotateCcw aria-hidden />
                {resetAction.label}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      {!hideMobileTrigger ? (
        <Button
          variant="outline"
          size="sm"
          loading={loading}
          className={cn("relative gap-2 sm:hidden", triggerClassName)}
          aria-label={triggerLabel}
          onClick={() => setSheetOpen(true)}
        >
          <ListFilter className="size-4" aria-hidden />
          {showMobileLabel ? <span>{buttonLabel}</span> : null}
          {countBadge}
          {showActiveIndicator && !activeCount ? (
            <span
              aria-hidden
              className="absolute top-1 right-1 size-1.5 rounded-full bg-foreground ring-2 ring-background"
            />
          ) : null}
        </Button>
      ) : null}

      <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
        <SheetContent
          side="bottom"
          className="h-[80dvh] w-full max-w-[100vw] overflow-x-hidden"
        >
          <SheetHeader>
            <SheetTitle>{buttonLabel}</SheetTitle>
          </SheetHeader>
          <ScrollArea
            shrinkContent
            className="h-[calc(80dvh-5rem)] min-w-0 w-full px-4"
          >
            <div className="mt-4 w-full min-w-0 space-y-4">
              {quickFilters?.sheet}
              {sections.map((section) => (
                <FilterDropdownMenuSectionMobile
                  key={section.id}
                  section={section}
                  searchPlaceholder={searchPlaceholder}
                  emptyResultsLabel={emptyResultsLabel}
                  expanded={expandedSection === section.id}
                  onToggle={() =>
                    setExpandedSection(
                      expandedSection === section.id ? null : section.id,
                    )
                  }
                  onSelect={handleClose}
                />
              ))}
              {resetAction ? (
                <Button
                  variant="outline"
                  className="w-full"
                  onClick={() => {
                    resetAction.onReset();
                    handleClose();
                  }}
                >
                  <RotateCcw aria-hidden />
                  {resetAction.label}
                </Button>
              ) : null}
            </div>
          </ScrollArea>
        </SheetContent>
      </Sheet>
    </>
  );
}

interface FilterDropdownMenuSectionItemProps {
  section: FilterDropdownMenuSection;
  searchPlaceholder: string;
  emptyResultsLabel: string;
  onSelect: () => void;
}

function FilterDropdownMenuSectionItem({
  section,
  searchPlaceholder,
  emptyResultsLabel,
  onSelect,
}: FilterDropdownMenuSectionItemProps) {
  const [submenuOpen, setSubmenuOpen] = useState(false);
  const selectedOption = useMemo(
    () =>
      section.options.find((option) => option.value === section.value) ?? null,
    [section.options, section.value],
  );
  const hasGroups = section.options.some((option) => option.group);
  const optionItems = useMemo<FilterDropdownMenuOption[]>(() => {
    if (!section.allLabel) {
      return section.options;
    }

    return [
      {
        value: ALL_FILTER_VALUE,
        label: section.allLabel,
      },
      ...section.options,
    ];
  }, [section.allLabel, section.options]);

  return (
    <DropdownMenuSub
      open={submenuOpen}
      onOpenChange={(nextOpen) => setSubmenuOpen(nextOpen)}
    >
      <FilterDropdownMenuSelectionTooltip option={selectedOption}>
        <DropdownMenuSubTrigger className="gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <section.icon
                className="size-4 text-muted-foreground"
                aria-hidden
              />
              <span className="truncate">{section.label}</span>
            </div>
            <span className="min-w-0 max-w-28 truncate text-right text-xs text-muted-foreground">
              {selectedOption?.shortLabel ??
                selectedOption?.label ??
                section.allLabel}
            </span>
          </div>
        </DropdownMenuSubTrigger>
      </FilterDropdownMenuSelectionTooltip>
      <DropdownMenuSubContent className="w-72 p-0">
        <Command
          className="**:data-[slot=command-list]:max-h-72"
          shouldFilter
          filter={hasGroups ? matchGroupedOption : undefined}
          label={searchPlaceholder}
        >
          <CommandInput autoFocus placeholder={searchPlaceholder} />
          <CommandList>
            <CommandEmpty>{emptyResultsLabel}</CommandEmpty>
            {groupFilterOptions(optionItems).map(
              ({ group, options }, index) => (
                <FilterOptionGroup key={group ?? ""} heading={group}>
                  {options.map((option) => {
                    const isAllOption = option.value === ALL_FILTER_VALUE;
                    const isSelected = isAllOption
                      ? section.value === null
                      : option.value === section.value;
                    const filterKeywords = [
                      option.label,
                      ...(option.group ? [option.group] : []),
                      ...(option.searchKeywords ?? []),
                    ];

                    return (
                      <CommandItem
                        key={option.value}
                        value={option.value}
                        keywords={filterKeywords}
                        className="min-w-0"
                        onSelect={() => {
                          section.onChange(isAllOption ? null : option.value);
                          onSelect();
                        }}
                      >
                        <FilterDropdownMenuOptionAvatar option={option} />
                        <span
                          className={
                            option.shortLabel
                              ? "min-w-0 flex-1 whitespace-normal break-words"
                              : FILTER_DROPDOWN_OPTION_LABEL_CLASS
                          }
                        >
                          {option.label}
                        </span>
                        <Check
                          className={cn(
                            "size-4 shrink-0",
                            isSelected ? "opacity-100" : "opacity-0",
                          )}
                          aria-hidden
                        />
                      </CommandItem>
                    );
                  })}
                </FilterOptionGroup>
              ),
            )}
            {section.pagination?.nextCursor ? (
              <CommandItem
                key={`${section.id}-load-more`}
                value={`${section.id}-load-more`}
                forceMount
                onSelect={() => {
                  section.pagination?.onLoadMore();
                }}
                disabled={section.pagination.isLoadingMore}
                className="text-muted-foreground justify-center text-xs"
              >
                {section.pagination.loadMoreLabel}
              </CommandItem>
            ) : null}
          </CommandList>
        </Command>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/**
 * Grouped sections match each typed word anywhere in an option's label or
 * group, so a group name finds its options. cmdk's default fuzzy score would
 * also list stray letter matches first ("Done" hit "Authentication
 * required"), because cmdk 1.1.1 never re-sorts groups by score.
 */
function matchGroupedOption(
  _value: string,
  search: string,
  keywords: string[] = [],
): number {
  const text = keywords.join(" ").toLocaleLowerCase();
  return search
    .toLocaleLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word))
    ? 1
    : 0;
}

/** Splits options into runs that share a `group`, keeping their order. */
function groupFilterOptions(options: FilterDropdownMenuOption[]) {
  const runs: { group?: string; options: FilterDropdownMenuOption[] }[] = [];
  for (const option of options) {
    const last = runs.at(-1);
    if (last && last.group === option.group) {
      last.options.push(option);
    } else {
      runs.push({ group: option.group, options: [option] });
    }
  }
  return runs;
}

function FilterOptionGroup({
  heading,
  children,
}: {
  heading?: string;
  children: ReactNode;
}) {
  if (!heading) return children;
  return (
    <CommandGroup heading={heading} className="p-0">
      {children}
    </CommandGroup>
  );
}

function FilterDropdownMenuSelectionTooltip({
  option,
  children,
}: {
  option: FilterDropdownMenuOption | null;
  children: ReactElement;
}) {
  if (!option?.shortLabel) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{option.label}</TooltipContent>
    </Tooltip>
  );
}

function FilterDropdownMenuOptionAvatar({
  option,
}: {
  option: Pick<
    FilterDropdownMenuOption,
    "avatarLabel" | "image" | "useAgentIcon" | "mark"
  >;
}) {
  if (option.mark) return option.mark;
  if (!option.avatarLabel) {
    return null;
  }

  if (option.useAgentIcon) {
    return (
      <span className="flex size-5 shrink-0 items-center justify-center text-current">
        <AgentIcon
          agent={{
            name: option.avatarLabel,
            icon: option.image ?? null,
          }}
          className="size-4 shrink-0"
        />
      </span>
    );
  }

  const fallback = getInitials(option.avatarLabel);

  return (
    <Avatar className="size-5 shrink-0">
      {option.image ? (
        <AvatarImage src={option.image} alt={option.avatarLabel} />
      ) : null}
      <AvatarFallback className="bg-muted text-2xs font-medium">
        {fallback}
      </AvatarFallback>
    </Avatar>
  );
}

interface FilterDropdownMenuSectionMobileProps {
  section: FilterDropdownMenuSection;
  searchPlaceholder: string;
  emptyResultsLabel: string;
  expanded: boolean;
  onToggle: () => void;
  onSelect: () => void;
}

function FilterDropdownMenuSectionMobile({
  section,
  searchPlaceholder,
  emptyResultsLabel,
  expanded,
  onToggle,
  onSelect,
}: FilterDropdownMenuSectionMobileProps) {
  const selectedOption = useMemo(
    () =>
      section.options.find((option) => option.value === section.value) ?? null,
    [section.options, section.value],
  );
  const hasGroups = section.options.some((option) => option.group);
  const optionItems = useMemo<FilterDropdownMenuOption[]>(() => {
    if (!section.allLabel) {
      return section.options;
    }

    return [
      {
        value: ALL_FILTER_VALUE,
        label: section.allLabel,
      },
      ...section.options,
    ];
  }, [section.allLabel, section.options]);

  return (
    <div className="min-w-0 border-b pb-4 last:border-b-0">
      <FilterDropdownMenuSelectionTooltip option={selectedOption}>
        <button
          type="button"
          onClick={onToggle}
          className="focus:bg-accent flex w-full min-w-0 items-center gap-2 overflow-hidden rounded-md px-3 py-3 text-left transition-colors press hover:bg-accent"
        >
          <div className="flex min-w-0 w-0 flex-1 items-center gap-2">
            <section.icon
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden
            />
            <span className="truncate font-medium">{section.label}</span>
          </div>
          <span className="min-w-0 max-w-28 shrink-0 truncate text-right text-xs text-muted-foreground">
            {selectedOption?.shortLabel ??
              selectedOption?.label ??
              section.allLabel}
          </span>
        </button>
      </FilterDropdownMenuSelectionTooltip>
      {expanded ? (
        <div className="mt-2 w-full min-w-0 overflow-hidden rounded-md border bg-card p-2">
          <Command
            className="min-w-0 w-full overflow-hidden **:data-[slot=command-list]:max-h-[40dvh]"
            shouldFilter
            filter={hasGroups ? matchGroupedOption : undefined}
            label={searchPlaceholder}
          >
            <CommandInput autoFocus placeholder={searchPlaceholder} />
            <CommandList>
              <CommandEmpty>{emptyResultsLabel}</CommandEmpty>
              {groupFilterOptions(optionItems).map(
                ({ group, options }, index) => (
                  <FilterOptionGroup key={group ?? ""} heading={group}>
                    {options.map((option) => {
                      const isAllOption = option.value === ALL_FILTER_VALUE;
                      const isSelected = isAllOption
                        ? section.value === null
                        : option.value === section.value;
                      const filterKeywords = [
                        option.label,
                        ...(option.group ? [option.group] : []),
                        ...(option.searchKeywords ?? []),
                      ];

                      return (
                        <CommandItem
                          key={option.value}
                          value={option.value}
                          keywords={filterKeywords}
                          className="min-w-0 overflow-hidden"
                          onSelect={() => {
                            section.onChange(isAllOption ? null : option.value);
                            onSelect();
                          }}
                        >
                          <FilterDropdownMenuOptionAvatar option={option} />
                          <span
                            className={
                              option.shortLabel
                                ? "min-w-0 flex-1 whitespace-normal break-words"
                                : FILTER_DROPDOWN_OPTION_LABEL_CLASS
                            }
                          >
                            {option.label}
                          </span>
                          <Check
                            className={cn(
                              "size-4",
                              isSelected ? "opacity-100" : "opacity-0",
                            )}
                            aria-hidden
                          />
                        </CommandItem>
                      );
                    })}
                  </FilterOptionGroup>
                ),
              )}
              {section.pagination?.nextCursor ? (
                <CommandItem
                  key={`${section.id}-load-more`}
                  value={`${section.id}-load-more`}
                  forceMount
                  onSelect={() => {
                    section.pagination?.onLoadMore();
                  }}
                  disabled={section.pagination.isLoadingMore}
                  className="text-muted-foreground justify-center text-xs"
                >
                  {section.pagination.loadMoreLabel}
                </CommandItem>
              ) : null}
            </CommandList>
          </Command>
        </div>
      ) : null}
    </div>
  );
}
