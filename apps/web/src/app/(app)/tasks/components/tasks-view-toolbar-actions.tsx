"use client";

import { Archive, Bookmark, Download } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { type ComponentProps, useRef, useState } from "react";
import type { exportTasks } from "@/app/tasks/actions";
import { Button } from "@/components/ui/button";
import { PopoverClose } from "@/components/ui/popover";

import { SaveFromBrowserDialog } from "./save-from-browser-dialog";
import { TasksExportDialog } from "./tasks-export-dialog";
import { TasksViewFilters } from "./tasks-view-filters";
import { ViewModeSwitch, type ViewModeSwitchProps } from "./view-mode-switch";

interface TasksViewToolbarActionsProps {
  filters: Omit<ComponentProps<typeof TasksViewFilters>, "display">;
  display: ViewModeSwitchProps;
  /** The filters and sort on screen, which Export as CSV exports. */
  exportFilters: Parameters<typeof exportTasks>[0];
  /** Only someone who can create Tasks gets the Save to Sokosumi bookmark. */
  canCreateTask?: boolean;
}

/**
 * The Tasks tab toolbar: the view switcher leads, and the Filters menu and
 * the view options menu take the right edge. Archived Tasks are another
 * way to see Tasks, so their link lives in the view options menu. New task
 * is the sidebar header's action; below md the create FAB covers creation.
 */
export function TasksViewToolbarActions({
  filters,
  display,
  exportFilters,
  canCreateTask = false,
}: TasksViewToolbarActionsProps) {
  const t = useTranslations("App.Tasks.Archived");
  const tExport = useTranslations("App.Tasks.Export");
  const tSave = useTranslations("App.Tasks.SaveFromBrowser");
  // Outside the menu: closing the menu must not close the dialogs.
  const [exportOpen, setExportOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);

  return (
    <TasksViewFilters
      {...filters}
      display={(activeFilters) => (
        <>
          <ViewModeSwitch {...display} triggerRef={menuTriggerRef}>
            <PopoverClose asChild>
              <Button
                variant="ghost"
                className="w-full justify-start gap-2 px-2"
                onClick={() => setExportOpen(true)}
              >
                <Download className="size-4" aria-hidden />
                {tExport("button")}
              </Button>
            </PopoverClose>
            {canCreateTask ? (
              <PopoverClose asChild>
                <Button
                  variant="ghost"
                  // Longer in German and Spanish: wrap inside the menu.
                  className="h-auto min-h-10 w-full justify-start gap-2 px-2 text-start whitespace-normal"
                  onClick={() => setSaveOpen(true)}
                >
                  <Bookmark className="size-4" aria-hidden />
                  {tSave("menuItem")}
                </Button>
              </PopoverClose>
            ) : null}
            <PopoverClose asChild>
              <Button
                variant="ghost"
                className="w-full justify-start gap-2 px-2"
                asChild
              >
                <Link href="/tasks/archived">
                  <Archive className="size-4" aria-hidden />
                  {t("link")}
                </Link>
              </Button>
            </PopoverClose>
          </ViewModeSwitch>
          <TasksExportDialog
            open={exportOpen}
            onOpenChange={setExportOpen}
            filters={exportFilters}
            activeFilters={activeFilters}
            sortLabel={display.labels.sortOptions[display.sort]}
            // The dialog opens from a menu item, which is gone by then;
            // return to the menu button the reader opened it from.
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              menuTriggerRef.current?.focus();
            }}
          />
          <SaveFromBrowserDialog
            open={saveOpen}
            onOpenChange={setSaveOpen}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              menuTriggerRef.current?.focus();
            }}
          />
        </>
      )}
    />
  );
}
