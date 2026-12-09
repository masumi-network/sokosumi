"use client";

/** PROTOTYPE variant D: the jump button and the reader's pinned pages, under the rail's sections. */
import { Search } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useProjectScope } from "@/app/components/project-scope/use-project-scope";
import { useNavPathname } from "@/components/navigation-progress.client";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  destinationIsActive,
  destinationTarget,
} from "../sidebar/components/menu-items";
import {
  NAV_DESTINATIONS,
  type SidebarDestination,
} from "../sidebar/components/sidebar-sections";
import { pinnedStore } from "./nav-variant";

export const OPEN_NAV_PALETTE = "sokosumi-prototype-open-palette";

const destinations: readonly SidebarDestination[] = NAV_DESTINATIONS;

export function RailPinnedPages() {
  const t = useTranslations("App.Sidebar.Content.MenuItems");
  const pinned = pinnedStore.use();
  const navPathname = useNavPathname();
  const searchParams = useSearchParams();
  const { hrefFor } = useProjectScope();

  return (
    <>
      <div aria-hidden className="bg-sidebar-border my-2 h-px w-8" />
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-10"
        aria-label="Jump to a page"
        aria-keyshortcuts="Meta+K Control+K"
        title="Jump to a page (⌘K)"
        onClick={() => window.dispatchEvent(new Event(OPEN_NAV_PALETTE))}
      >
        <Search aria-hidden className="size-3.5" />
      </Button>
      {pinned.map((key) => {
        const destination = destinations.find((d) => d.key === key);
        if (!destination) return null;
        const { Icon } = destination;
        const label = t(destination.labelKey);
        const active = destinationIsActive(
          destination,
          navPathname,
          searchParams,
        );
        return (
          <Button
            key={key}
            asChild
            variant="ghost"
            size="icon"
            className={cn(
              "size-10",
              active && "bg-sidebar-accent text-sidebar-accent-foreground",
            )}
          >
            <Link
              href={destinationTarget(destination, hrefFor)}
              aria-label={`${label}, pinned`}
              aria-current={active ? "page" : undefined}
              title={label}
            >
              <Icon aria-hidden className="size-3.5" />
            </Link>
          </Button>
        );
      })}
    </>
  );
}
