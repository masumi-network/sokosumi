import { PROJECTS_LIST_CARD_MIN_H_CLASS } from "@/app/projects/constants";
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

/**
 * Height of a control in the Files **header row** — the row that holds the view
 * tabs. 40px while that row is stacked, 32px once it is a single centred row.
 *
 * The breakpoint is the row's own container query, `@xl`, and it has to be:
 * that is the exact width at which the row becomes `@xl:flex-row
 * @xl:items-center` (`drive-page-client.tsx`). From there the row's height is
 * whatever its tallest child is and the 36px tab strip is centred inside it, so
 * any control taller than the strip lifts the row and moves the strip — and the
 * whole page under it — by half the difference. Below `@xl` the row is
 * `flex-col`, nothing competes, and the controls keep the 40px a finger needs.
 *
 * Two things this must NOT be:
 * - a **viewport** query (`md:`). The row's layout is driven by container
 *   queries, and the two disagree: between them the row is already centred
 *   while the controls are still 40px, which is the 2px tab-switch jump this
 *   constant exists to remove. It shipped as `md:h-8` and was measurably still
 *   broken at 624px, 700px and 760px.
 * - `@2xl`. The other tabs' controls are all `hidden @2xl:*`, but the Tables
 *   tab's `Filter` and `New table` render at every width, so between `@xl` and
 *   `@2xl` the Tables row would still be 40px while every other tab's is 36px.
 *
 * Not to be confused with the table editor's own toolbar constant: that route
 * has no `@container` ancestor, so it steps on a viewport query instead.
 */
export const DRIVE_HEADER_CONTROL_CLASS = "h-10 @xl:h-8";

/**
 * The app's large-surface panel: the background and corner every big component
 * on a page sits on, without the item list's own inner padding. The members
 * data table (`rounded-xl bg-card-background p-2`) is the same treatment.
 *
 * `bg-card-background` and not `bg-card`: `--card` equals `--background` in
 * dark mode and white-on-white in light, so a `bg-card` panel is invisible
 * against the page in both themes and reads as bare page with a border.
 */
export const DRIVE_SURFACE_PANEL_CLASS =
  "bg-card-background overflow-hidden rounded-2xl";

/**
 * `fillsThePage` reserves the list's minimum height.
 *
 * True everywhere a list is the whole answer on screen, so a short list does not
 * leave the page looking broken. False for the folder strip at the Workspace
 * root, where the catalog sits directly underneath: there the minimum reserves a
 * screen of blank space between two or three folders and the search field below
 * them, which reads as a list that failed to load. Also false for Recents once
 * it has rows: its loading and empty states keep the reserved height, and a
 * short list ends under its last file.
 */
export function driveItemsPanelClass(
  viewMode: FilesViewMode,
  options: { fillsThePage?: boolean } = {},
): string {
  const { fillsThePage = true } = options;
  return cn(
    DRIVE_SURFACE_PANEL_CLASS,
    viewMode === "grid" ? "p-4 sm:p-5" : "p-2",
    fillsThePage && PROJECTS_LIST_CARD_MIN_H_CLASS,
  );
}

export function driveItemsListClass(viewMode: FilesViewMode): string {
  return viewMode === "grid"
    ? DRIVE_ITEMS_GRID_CLASS
    : "bg-background divide-border divide-y overflow-hidden rounded-xl border border-border";
}

export function driveRecentsDayItemsClass(viewMode: FilesViewMode): string {
  return viewMode === "grid"
    ? DRIVE_ITEMS_GRID_CLASS
    : "bg-background divide-border divide-y overflow-hidden rounded-xl border border-border";
}

export function driveItemArticleClass(viewMode: FilesViewMode): string {
  return viewMode === "grid"
    ? "group bg-background relative flex items-center gap-3 rounded-xl border border-border p-4 hover:bg-card-background-hover transition-colors"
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
