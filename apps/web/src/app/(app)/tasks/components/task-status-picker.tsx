"use client";

import type { TaskStatus } from "@sokosumi/core-client";
import { Check, ChevronDown } from "lucide-react";
import { type KeyboardEvent, useMemo, useState } from "react";
import type { KanbanColumnId } from "@/app/tasks/types/task-board";
import { getColumnId } from "@/app/tasks/utils/task-column";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  getToneStyle,
  MARKER_ICONS,
  StatusMarker,
} from "@/components/ui/status-marker";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { cn } from "@/lib/utils";
import { isEditableKeyboardTarget } from "@/lib/utils/is-editable-keyboard-target";
import { TASK_STATUS_DISPLAY_ORDER } from "@/lib/utils/task-status-order";

import { COMPOSER_PILL_CLASS } from "./task-composer-pill";
import { getTaskStatusMarker } from "./task-status-badge";

export interface TaskStatusPickerLabels {
  statusLabels: Record<TaskStatus, string>;
  ariaLabel: string;
  searchPlaceholder: string;
  noResults: string;
  /** Board column titles, so typing "Done" finds Completed. */
  columnLabels?: Record<KanbanColumnId, string>;
}

interface TaskStatusPickerProps {
  value: TaskStatus;
  /** Statuses the actor may move to; the current one is added by the picker. */
  options: readonly TaskStatus[];
  labels: TaskStatusPickerLabels;
  onSelect: (status: TaskStatus) => void;
  /** Form-state gates that Core cannot know about yet (assignee or schedule being edited). */
  isOptionDisabled?: (status: TaskStatus) => boolean;
  isPending?: boolean;
  disabled?: boolean;
  /** Single letter that opens the picker from anywhere on the page, like Linear's S. */
  openShortcutKey?: string;
  align?: "start" | "end";
  /** `row` is the quiet icon + label used in the task properties sidebar. */
  variant?: "pill" | "row" | "composer";
}

/** The quiet full-width row trigger shared by the task properties sidebar pickers. */
export const ROW_TRIGGER_CLASS =
  "hover:bg-accent transition-colors -mx-2 flex h-8 w-[calc(100%+1rem)] items-center justify-start gap-2 rounded-md px-2 text-sm";

const DIGIT_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"] as const;

export function TaskStatusPicker({
  value,
  options,
  labels,
  onSelect,
  isOptionDisabled,
  isPending = false,
  disabled = false,
  openShortcutKey,
  align = "end",
  variant = "pill",
}: TaskStatusPickerProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const rows = useMemo(() => {
    const offered = new Set<TaskStatus>([value, ...options]);
    let nextDigit = 0;
    return TASK_STATUS_DISPLAY_ORDER.filter((status) =>
      offered.has(status),
    ).map((status) => {
      const isDisabled = isOptionDisabled?.(status) ?? false;
      const digit =
        !isDisabled && nextDigit < DIGIT_KEYS.length
          ? DIGIT_KEYS[nextDigit++]
          : null;
      return { status, isDisabled, digit };
    });
  }, [value, options, isOptionDisabled]);

  useEventListener(
    openShortcutKey && !disabled && !isPending ? "window" : null,
    "keydown",
    (event) => {
      if (event.defaultPrevented || event.repeat) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
        return;
      }
      if (event.key.toLowerCase() !== openShortcutKey) return;
      if (isEditableKeyboardTarget(event.target)) return;
      event.preventDefault();
      setOpen(true);
    },
  );

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
    if (!nextOpen) setSearch("");
  }

  function handleSelect(status: TaskStatus) {
    handleOpenChange(false);
    if (status !== value) onSelect(status);
  }

  function handleListKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // Digits address the full list; once a filter hides rows they are typed.
    if (search || event.metaKey || event.ctrlKey || event.altKey) return;
    const row = rows.find((candidate) => candidate.digit === event.key);
    if (!row) return;
    event.preventDefault();
    handleSelect(row.status);
  }

  const marker = getTaskStatusMarker(value);
  const style = getToneStyle(marker.tone);
  const statusMarker = (
    <StatusMarker
      spec={
        isPending
          ? { tone: marker.tone, icon: MARKER_ICONS.running, spin: true }
          : marker
      }
      tone={variant === "row" ? style.onSurface : undefined}
    />
  );

  const trigger = (
    <button
      type="button"
      role="combobox"
      aria-expanded={open}
      aria-label={
        variant === "composer"
          ? `${labels.ariaLabel}: ${labels.statusLabels[value]}`
          : labels.ariaLabel
      }
      disabled={disabled || isPending}
      data-filled={variant === "composer" || undefined}
      className={
        variant === "composer"
          ? COMPOSER_PILL_CLASS
          : cn(
              "focus-visible:ring-ring focus-visible:inset-ring-1 focus-visible:inset-ring-ring rounded-sm outline-none focus-visible:ring-2 disabled:cursor-not-allowed",
              variant === "row" && ROW_TRIGGER_CLASS,
            )
      }
    >
      {variant === "composer" ? (
        <>
          <StatusMarker spec={marker} tone={style.onSurface} live={false} />
          <span className="truncate">{labels.statusLabels[value]}</span>
        </>
      ) : variant === "row" ? (
        <>
          <span className="flex size-5 shrink-0 items-center justify-center">
            {statusMarker}
          </span>
          <span className="truncate">{labels.statusLabels[value]}</span>
        </>
      ) : (
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-sm border px-2.5 py-1 text-xs font-medium",
            style.box,
            style.label,
          )}
        >
          {statusMarker}
          <span>{labels.statusLabels[value]}</span>
          <ChevronDown className="size-3 opacity-70" aria-hidden />
        </span>
      )}
    </button>
  );

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      {variant === "row" ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>{trigger}</PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="left">{labels.ariaLabel}</TooltipContent>
        </Tooltip>
      ) : (
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      )}
      <PopoverContent
        align={align}
        className="w-64 p-0"
        aria-label={labels.ariaLabel}
      >
        <Command
          onKeyDown={handleListKeyDown}
          label={labels.searchPlaceholder}
          defaultValue={value}
        >
          <div className="relative">
            <CommandInput
              autoFocus
              hideIcon
              placeholder={labels.searchPlaceholder}
              value={search}
              onValueChange={setSearch}
            />
            {openShortcutKey ? (
              <kbd
                aria-hidden
                className="text-muted-foreground bg-muted pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 rounded-sm border px-1.5 py-0.5 font-sans text-xs uppercase"
              >
                {openShortcutKey}
              </kbd>
            ) : null}
          </div>
          {/* p-1 + item px-2 puts row icons on the input text's left edge. */}
          <CommandList className="p-1">
            <CommandEmpty>{labels.noResults}</CommandEmpty>
            {rows.map(({ status, isDisabled, digit }) => {
              const rowMarker = getTaskStatusMarker(status);
              const isCurrent = status === value;
              return (
                <CommandItem
                  key={status}
                  value={status}
                  keywords={[
                    labels.statusLabels[status],
                    labels.columnLabels?.[getColumnId(status)] ?? "",
                  ]}
                  disabled={isDisabled}
                  data-current={isCurrent || undefined}
                  onSelect={() => handleSelect(status)}
                >
                  <StatusMarker
                    spec={rowMarker}
                    // A menu row paints no fill, so the glyph reads with the
                    // word rather than on a box, and takes the same colour.
                    //
                    // Not `mark`, which is the colour of a mark on the tone's
                    // own box: for the solid fault tone that is the near-white
                    // label, invisible here. Not `onSurface` either. That is
                    // measured against --card-background, and cmdk paints the
                    // selected row --accent, which in dark is lighter; the
                    // fault glyph measures 2.53:1 there, under the 3:1 SC
                    // 1.4.11 asks. Selection is a resting state, reached by
                    // arrow key, not a hover garnish. `onSurface` is the
                    // readable form of the same hue and measures 4.72 on that
                    // row in dark, 6.01 in light.
                    tone={getToneStyle(rowMarker.tone).onSurface}
                    // A status you could pick, not one that is running.
                    live={false}
                  />
                  <span className="flex-1 truncate">
                    {labels.statusLabels[status]}
                  </span>
                  {isCurrent ? <Check className="size-4" aria-hidden /> : null}
                  {digit ? <CommandShortcut>{digit}</CommandShortcut> : null}
                </CommandItem>
              );
            })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
