"use client";

/** PROTOTYPE variant C: the current section's pages as tabs at the top of the page. */
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useProjectScope } from "@/app/components/project-scope/use-project-scope";
import { useNavPathname } from "@/components/navigation-progress.client";
import { useSidebar } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import {
  destinationIsActive,
  destinationTarget,
} from "../sidebar/components/menu-items";
import { sidebarSection } from "../sidebar/components/sidebar-sections";
import {
  type DestinationAccess,
  useNavVariant,
  visibleDestinations,
} from "./nav-variant";

export function SectionTabs(access: DestinationAccess) {
  const variant = useNavVariant();
  const t = useTranslations("App.Sidebar.Content.MenuItems");
  const navPathname = useNavPathname();
  const searchParams = useSearchParams();
  const { hrefFor } = useProjectScope();
  const { isMobile } = useSidebar();
  if (variant !== "c") return null;

  const section = sidebarSection(navPathname);
  if (!section || section === "chats") return null;
  const tabs = visibleDestinations(access, isMobile).filter(
    (d) => d.group === section,
  );
  if (tabs.length < 2) return null;

  return (
    <nav
      aria-label={t(`groups.${section}`)}
      className="bg-background border-border sticky -top-4 z-20 -mx-4 -mt-4 mb-4 flex shrink-0 gap-1 overflow-x-auto border-b px-4"
    >
      {tabs.map((destination) => {
        const active = destinationIsActive(
          destination,
          navPathname,
          searchParams,
        );
        const { Icon } = destination;
        return (
          <Link
            key={destination.key}
            href={destinationTarget(destination, hrefFor)}
            aria-current={active ? "page" : undefined}
            className={cn(
              // Selected: ink and an underline. Hover: a fill only. Focus: a ring.
              "relative my-1 inline-flex h-9 shrink-0 items-center gap-2 rounded-md px-3 text-sm whitespace-nowrap outline-none transition-colors",
              "focus-visible:ring-ring focus-visible:ring-2",
              active
                ? "text-foreground font-medium after:bg-foreground after:absolute after:inset-x-2 after:-bottom-1 after:h-0.5 after:rounded-full"
                : "text-muted-foreground hover:bg-quinary hover:text-foreground",
            )}
          >
            <Icon aria-hidden className="size-3.5" />
            {t(destination.labelKey)}
          </Link>
        );
      })}
    </nav>
  );
}
