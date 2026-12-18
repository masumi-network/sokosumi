"use client";

import { useQuery } from "@tanstack/react-query";
import { Check, ChevronsUpDown, X } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Command,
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
import { getEnvPublicConfig } from "@/config/env.public";
import { useTimeout } from "@/hooks/effects/use-timeout";
import { cn } from "@/lib/utils";

export interface AsyncSearchComboboxLabels {
  /** Shown on the trigger when nothing is selected. */
  placeholder: string;
  /** Placeholder text inside the search input. */
  searchPlaceholder: string;
  /** Shown while a query is debouncing or a request is in flight. */
  loading: string;
  /** Shown when a non-empty query returns no matches. */
  empty: string;
  /** Shown when the search request fails. */
  error: string;
  /** Shown before the admin has typed anything (we never pre-load options). */
  idle: string;
  /** Accessible label for the inline clear control on the trigger. */
  clear?: string;
}

/**
 * Translator for a combobox-labels namespace (e.g. `Components.OrganizationCombobox`,
 * `Components.UserCombobox`) that exposes the standard label keys.
 */
type ComboboxLabelTranslator = (
  key: "placeholder" | "search" | "empty" | "loading" | "error" | "idle",
) => string;

/**
 * Builds the {@link AsyncSearchComboboxLabels} from a namespace translator,
 * collapsing the repeated `t(...)` wiring at each call site. Pass `overrides`
 * to customise the trigger placeholder or clear label (e.g. a filter that shows
 * "All organizations").
 */
export function buildComboboxLabels(
  t: ComboboxLabelTranslator,
  overrides: Partial<AsyncSearchComboboxLabels> & { clear: string },
): AsyncSearchComboboxLabels & { clear: string };
export function buildComboboxLabels(
  t: ComboboxLabelTranslator,
  overrides?: Partial<AsyncSearchComboboxLabels>,
): AsyncSearchComboboxLabels;
export function buildComboboxLabels(
  t: ComboboxLabelTranslator,
  overrides?: Partial<AsyncSearchComboboxLabels>,
): AsyncSearchComboboxLabels {
  return {
    placeholder: t("placeholder"),
    searchPlaceholder: t("search"),
    empty: t("empty"),
    loading: t("loading"),
    error: t("error"),
    idle: t("idle"),
    ...overrides,
  };
}

interface AsyncSearchComboboxBaseProps<T> {
  /** The currently selected option (the caller owns it so the trigger label
   * renders without a fetch-by-id round trip), or null when none is selected. */
  value: T | null;
  onChange: (option: T | null) => void;
  /** Async search invoked after the debounce. Must return matching options. */
  search: (query: string) => Promise<T[]>;
  getKey: (option: T) => string;
  renderOption: (option: T) => ReactNode;
  getTriggerLabel: (option: T) => string;
  disabled?: boolean;
  id?: string;
  /** Id of the element that describes the trigger, such as its help text. */
  "aria-describedby"?: string;
}

type AsyncSearchComboboxProps<T> = AsyncSearchComboboxBaseProps<T> &
  (
    | {
        /** When true, shows a sibling clear button next to the trigger when a value is set. */
        allowClear: true;
        labels: AsyncSearchComboboxLabels & { clear: string };
      }
    | {
        allowClear?: false;
        labels: AsyncSearchComboboxLabels;
      }
  );

export function AsyncSearchCombobox<T>({
  value,
  onChange,
  search,
  getKey,
  renderOption,
  getTriggerLabel,
  labels,
  allowClear,
  disabled,
  id,
  "aria-describedby": describedBy,
}: AsyncSearchComboboxProps<T>) {
  const debounceTime =
    getEnvPublicConfig().NEXT_PUBLIC_KEYBOARD_INPUT_DEBOUNCE_TIME;

  const instanceId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [searchSession, setSearchSession] = useState(0);

  // Debounce: mirror the input into `debouncedQuery` after the configured delay.
  useTimeout(
    () => {
      setDebouncedQuery(query.trim());
    },
    debounceTime,
    query,
  );

  const activeQuery = open && debouncedQuery.length > 0;
  const searchQuery = useQuery({
    queryKey: [
      "async-search-combobox",
      instanceId,
      searchSession,
      debouncedQuery,
    ],
    queryFn: () => search(debouncedQuery),
    enabled: activeQuery,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    networkMode: "always",
    refetchOnWindowFocus: false,
  });

  const results = activeQuery ? (searchQuery.data ?? []) : [];
  const isLoading = activeQuery && searchQuery.isFetching;
  const hasError = activeQuery && searchQuery.isError;

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      // Reset transient search state and cancel any in-flight response.
      setSearchSession((current) => current + 1);
      setQuery("");
      setDebouncedQuery("");
    }
  }

  const selectedKey = value ? getKey(value) : null;
  // A query is "settled" only once the debounced value caught up with the input.
  const isPending = query.trim() !== debouncedQuery;
  const showLoading = query.trim().length > 0 && (isLoading || isPending);
  const showIdle = query.trim().length === 0;
  const showEmpty =
    !showLoading && !hasError && !showIdle && results.length === 0;
  const showInlineClear = Boolean(allowClear && value && !disabled);

  function handleClearSelection() {
    if (disabled) return;
    onChange(null);
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <div className="flex w-full min-w-0 items-center gap-1.5">
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-describedby={describedBy}
            disabled={disabled}
            className="min-w-0 flex-1 justify-between gap-2 overflow-hidden font-normal"
          >
            <span
              className={cn(
                "min-w-0 truncate",
                !value && "text-muted-foreground",
              )}
              title={value ? getTriggerLabel(value) : undefined}
            >
              {value ? getTriggerLabel(value) : labels.placeholder}
            </span>
            <ChevronsUpDown className="size-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        {showInlineClear ? (
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={labels.clear}
            onClick={handleClearSelection}
            className="text-muted-foreground hover:text-foreground size-10 shrink-0 md:size-8"
          >
            <X className="size-4" />
          </Button>
        ) : null}
      </div>
      <PopoverContent
        className="w-(--radix-popover-trigger-width) p-0"
        align="start"
      >
        <Command shouldFilter={false}>
          <CommandInput
            placeholder={labels.searchPlaceholder}
            value={query}
            onValueChange={setQuery}
            loading={showLoading}
          />
          <CommandList>
            {showLoading ? (
              <div className="text-muted-foreground py-6 text-center text-sm">
                {labels.loading}
              </div>
            ) : null}
            {!showLoading && hasError ? (
              <div className="text-destructive py-6 text-center text-sm">
                {labels.error}
              </div>
            ) : null}
            {!showLoading && !hasError && showIdle ? (
              <div className="text-muted-foreground py-6 text-center text-sm">
                {labels.idle}
              </div>
            ) : null}
            {showEmpty ? (
              <div className="text-muted-foreground py-6 text-center text-sm">
                {labels.empty}
              </div>
            ) : null}
            {!showLoading && !hasError && results.length > 0 ? (
              <CommandGroup>
                {results.map((option) => {
                  const key = getKey(option);
                  return (
                    <CommandItem
                      key={key}
                      value={key}
                      onSelect={() => {
                        onChange(option);
                        handleOpenChange(false);
                      }}
                    >
                      <Check
                        className={cn(
                          "size-4",
                          selectedKey === key ? "opacity-100" : "opacity-0",
                        )}
                      />
                      {renderOption(option)}
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
