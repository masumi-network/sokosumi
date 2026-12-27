import { LIST_BOX_CLASS } from "@/components/ui/holder-surface";
import type { FilesViewMode } from "@/lib/ui-preferences/files-view-mode";
import { cn } from "@/lib/utils";

/**
 * Row geometry shared by live `ProjectListItem`, Instant skeleton, and Drive lists
 * (72px intrinsic).
 * Moved here from the projects constants once the Projects list became a card
 * grid (`PROJECTS_CARD_LAYOUT_CLASS`): Drive lists are its only rows now.
 */
const DRIVE_LIST_ROW_LAYOUT_CLASS =
  "[content-visibility:auto] [contain-intrinsic-size:auto_72px]";

const DRIVE_ITEMS_GRID_CLASS =
  "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4";

/** The box a list stands in. Cards in a grid stand on the page itself. */
export function driveItemsPanelClass(viewMode: FilesViewMode): string {
  return viewMode === "grid" ? "" : LIST_BOX_CLASS;
}

export function driveItemsListClass(viewMode: FilesViewMode): string {
  return viewMode === "grid"
    ? DRIVE_ITEMS_GRID_CLASS
    : "divide-border divide-y";
}

/** Each day of Recents is a box of its own. */
export function driveRecentsDayItemsClass(viewMode: FilesViewMode): string {
  return viewMode === "grid"
    ? DRIVE_ITEMS_GRID_CLASS
    : cn(LIST_BOX_CLASS, "divide-border divide-y");
}

export function driveItemArticleClass(viewMode: FilesViewMode): string {
  return viewMode === "grid"
    ? "group bg-background relative flex items-center gap-3 rounded-lg border border-border p-3.5 hover:bg-card-background-hover transition-colors"
    : cn(
        "group relative flex items-center gap-1 px-3 hover:bg-quinary transition-colors",
        DRIVE_LIST_ROW_LAYOUT_CLASS,
      );
}

export function driveItemBodyClass(viewMode: FilesViewMode): string {
  return viewMode === "grid"
    ? "flex min-w-0 flex-1 items-center gap-3"
    : "flex min-w-0 flex-1 items-center gap-3.5 py-3 px-1";
}

export function driveItemIconWellClass(viewMode: FilesViewMode): string {
  return viewMode === "grid"
    ? "flex size-8 shrink-0 items-center justify-center"
    : "flex size-7 shrink-0 items-center justify-center";
}

/** Matches Lucide Folder `size-5`; flex centers the svg (keeps 40×48 aspect). */
export const DRIVE_FILE_TYPE_ICON_CLASS =
  "flex size-5 shrink-0 items-center justify-center [&_svg]:h-5 [&_svg]:w-auto";

/** Grid: one-line size · date. List: mobile-only row; desktop uses `driveItemMetaDesktopClass`. */
export function driveItemMetaMobileClass(viewMode: FilesViewMode): string {
  return viewMode === "grid"
    ? "text-muted-foreground flex items-center text-xs [&>span+span]:before:mx-1.5 [&>span+span]:before:content-['·']"
    : "text-muted-foreground flex items-center gap-3 text-xs md:hidden";
}

export function driveItemMetaDesktopClass(viewMode: FilesViewMode): string {
  return viewMode === "grid"
    ? "hidden"
    : "text-muted-foreground hidden shrink-0 items-center gap-3 text-xs md:flex";
}

export function driveItemActionsClass(viewMode: FilesViewMode): string {
  return viewMode === "grid" ? "shrink-0 pl-1" : "shrink-0 pl-2";
}

export function driveItemNameClass(): string {
  return "text-foreground line-clamp-2 text-sm font-semibold tracking-tight";
}
