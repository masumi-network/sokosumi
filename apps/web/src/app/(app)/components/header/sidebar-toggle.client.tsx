"use client";

import { PanelLeft } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { useSidebar } from "@/components/ui/sidebar";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import useIsApplePlatform from "@/hooks/use-is-apple-platform";

/**
 * Toggle the contextual panel; the global rail stays available on desktop.
 * Phones have no toggle: Menu in the bottom bar lists every page.
 */
export function SidebarToggle() {
  const t = useTranslations("App.Sidebar");
  const { open, toggleSidebar } = useSidebar();
  const isApple = useIsApplePlatform();
  const shortcut = isApple ? "⌘B" : "Ctrl+B";
  const label = open ? t("hide") : t("show");

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={label}
          aria-expanded={open}
          aria-keyshortcuts="Meta+B Control+B"
          id="app-sidebar-toggle"
          onClick={toggleSidebar}
          className="hidden size-10 shrink-0 md:-ml-2 md:inline-flex md:size-8"
        >
          <PanelLeft aria-hidden />
        </Button>
      </TooltipTrigger>
      <TooltipContent
        side="bottom"
        sideOffset={6}
        className="flex items-center gap-2"
      >
        {label}
        <Kbd className="opacity-70">{shortcut}</Kbd>
      </TooltipContent>
    </Tooltip>
  );
}
