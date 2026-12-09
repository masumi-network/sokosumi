"use client";

/**
 * PROTOTYPE: the floating variant switcher, the per-variant layout CSS, and
 * the page memory variants B, C and D read (last page per section, recents).
 * Renders nothing in a production build.
 */
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useRef, useState } from "react";
import { useNavPathname } from "@/components/navigation-progress.client";
import { useSidebar } from "@/components/ui/sidebar";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { useRememberNavPages } from "@/hooks/effects/use-remember-nav-pages";
import { destinationIsActive } from "../sidebar/components/menu-items";
import {
  NAV_DESTINATIONS,
  type SidebarDestination,
  sidebarSection,
} from "../sidebar/components/sidebar-sections";
import {
  lastPageStore,
  NAV_PROTOTYPE_ENABLED,
  NAV_VARIANT_NAMES,
  NAV_VARIANTS,
  recentStore,
  setNavVariant,
  useNavVariant,
} from "./nav-variant";

const destinations: readonly SidebarDestination[] = NAV_DESTINATIONS;

const VARIANT_CSS = `
/* A: no rail while the tree shows. */
[data-nav-variant="a"]:has([data-slot="sidebar"][data-state="expanded"]) { --app-rail-width: 0px !important; }
/* B: the column floats over the page instead of taking its width. */
[data-nav-variant="b"] [data-slot="sidebar-gap"] { width: 0 !important; }
@media (min-width: 768px) {
  [data-nav-variant="b"] header.fixed { inset-inline-start: var(--app-rail-width) !important; }
  [data-nav-variant="b"] [data-slot="sidebar-container"] { z-index: 45; }
}
/* D: an icon-only rail. */
[data-nav-variant="d"] { --app-rail-width: 3rem !important; }
`;

function rememberPage(pathname: string, search: string) {
  const section = sidebarSection(pathname);
  if (!section) return;
  const params = new URLSearchParams(search);
  params.delete("nav");
  const query = params.toString();
  const href = query ? `${pathname}?${query}` : pathname;
  if (lastPageStore.get()[section] !== href) {
    lastPageStore.set({ ...lastPageStore.get(), [section]: href });
  }
  const current = destinations.find((d) =>
    destinationIsActive(d, pathname, params),
  );
  if (current && recentStore.get()[0] !== current.key) {
    recentStore.set(
      [
        current.key,
        ...recentStore.get().filter((k) => k !== current.key),
      ].slice(0, 8),
    );
  }
}

export function NavPrototypeSwitcher() {
  if (!NAV_PROTOTYPE_ENABLED) return null;
  return <Switcher />;
}

function Switcher() {
  const variant = useNavVariant();
  const navPathname = useNavPathname();
  const searchParams = useSearchParams();
  const { open, setOpen, isMobile } = useSidebar();
  const [minimised, setMinimised] = useState(false);

  useRememberNavPages(navPathname, searchParams.toString(), rememberPage);

  // B's flyout closes when the pointer leaves rail and flyout.
  const leaveTimer = useRef<number | undefined>(undefined);
  useEventListener(
    variant === "b" && !isMobile && open ? "document" : null,
    "pointermove",
    (event) => {
      const target = event.target as Element | null;
      const inside = target?.closest(
        '[data-global-rail], [data-slot="sidebar-container"], [data-radix-popper-content-wrapper], [role="dialog"]',
      );
      window.clearTimeout(leaveTimer.current);
      if (!inside)
        leaveTimer.current = window.setTimeout(() => setOpen(false), 350);
    },
  );

  const step = (by: number) => {
    const index = NAV_VARIANTS.indexOf(variant);
    const next =
      NAV_VARIANTS[(index + by + NAV_VARIANTS.length) % NAV_VARIANTS.length];
    if (next) setNavVariant(next);
  };

  // Alt+←/→ cycles variants from anywhere but a text field.
  useEventListener("window", "keydown", (event) => {
    if (
      !event.altKey ||
      (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
    )
      return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, textarea, [contenteditable='true']")) return;
    event.preventDefault();
    step(event.key === "ArrowLeft" ? -1 : 1);
  });

  return (
    <>
      <style>{VARIANT_CSS}</style>
      <div
        data-nav-prototype-switcher
        className="bg-foreground text-background fixed bottom-3 left-1/2 z-[70] flex h-9 -translate-x-1/2 items-center gap-1 rounded-full px-1 text-xs shadow-lg"
      >
        {minimised ? (
          <button
            type="button"
            className="rounded-full px-3 py-1"
            onClick={() => setMinimised(false)}
          >
            Nav {variant === "current" ? "today" : variant.toUpperCase()}
          </button>
        ) : (
          <>
            <button
              type="button"
              aria-label="Previous navigation variant"
              className="rounded-full p-1.5"
              onClick={() => step(-1)}
            >
              <ChevronLeft aria-hidden className="size-4" />
            </button>
            <span
              aria-live="polite"
              className="min-w-40 text-center font-medium whitespace-nowrap"
            >
              {NAV_VARIANT_NAMES[variant]}
            </span>
            <button
              type="button"
              aria-label="Next navigation variant"
              className="rounded-full p-1.5"
              onClick={() => step(1)}
            >
              <ChevronRight aria-hidden className="size-4" />
            </button>
            <button
              type="button"
              aria-label="Minimise the switcher"
              className="rounded-full p-1.5"
              onClick={() => setMinimised(true)}
            >
              <X aria-hidden className="size-3.5" />
            </button>
          </>
        )}
      </div>
    </>
  );
}
