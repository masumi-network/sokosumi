"use client";

/**
 * PROTOTYPE (branch prototype/nav-variants, never merge): which navigation
 * variant the app shell renders. Question: "How should the app navigation
 * work?" Four variants beside today's, switchable with `?nav=a|b|c|d` or the
 * floating switcher. Off in production builds: `useNavVariant` is then
 * always "current" and the shell renders exactly what main renders.
 */
import { useSyncExternalStore } from "react";
import { lastCalendarPath } from "@/hooks/effects/use-remember-calendar-view";
import {
  NAV_DESTINATIONS,
  type SidebarDestination,
  type SidebarSection,
} from "../sidebar/components/sidebar-sections";

export const NAV_VARIANTS = ["current", "a", "b", "c", "d"] as const;
export type NavVariant = (typeof NAV_VARIANTS)[number];

export const NAV_VARIANT_NAMES: Record<NavVariant, string> = {
  current: "Today: rail + sub-menu",
  a: "A · One tree sidebar",
  b: "B · Rail + flyout",
  c: "C · Rail + page tabs",
  d: "D · Rail + ⌘K jump",
};

export const NAV_PROTOTYPE_ENABLED =
  process.env.NODE_ENV !== "production" ||
  process.env.NEXT_PUBLIC_VERCEL_ENV === "preview";

const VARIANT_KEY = "sokosumi.prototype.nav";
const LAST_KEY = "sokosumi.prototype.nav.last";
const RECENT_KEY = "sokosumi.prototype.nav.recent";
const PINNED_KEY = "sokosumi.prototype.nav.pinned";
const TREE_KEY = "sokosumi.prototype.nav.tree";
const CHANGE = "sokosumi-prototype-nav-change";

function isVariant(value: unknown): value is NavVariant {
  return NAV_VARIANTS.includes(value as NavVariant);
}

function readRaw(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeRaw(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage blocked: the prototype forgets between loads.
  }
  window.dispatchEvent(new Event(CHANGE));
}

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGE, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGE, onChange);
    window.removeEventListener("storage", onChange);
  };
}

function variantSnapshot(): NavVariant {
  if (!NAV_PROTOTYPE_ENABLED) return "current";
  const fromUrl = new URLSearchParams(window.location.search).get("nav");
  if (isVariant(fromUrl)) {
    if (readRaw(VARIANT_KEY) !== fromUrl) {
      try {
        localStorage.setItem(VARIANT_KEY, fromUrl);
      } catch {}
    }
    return fromUrl;
  }
  const stored = readRaw(VARIANT_KEY);
  return isVariant(stored) ? stored : "current";
}

export function useNavVariant(): NavVariant {
  return useSyncExternalStore(subscribe, variantSnapshot, () => "current");
}

export function setNavVariant(variant: NavVariant) {
  const url = new URL(window.location.href);
  url.searchParams.set("nav", variant);
  window.history.replaceState(window.history.state, "", url);
  writeRaw(VARIANT_KEY, variant);
}

/** A JSON value in localStorage, re-read only when its raw string changes. */
function jsonStore<T>(key: string, fallback: T) {
  let lastRaw: string | null | undefined;
  let lastValue = fallback;
  const snapshot = () => {
    const raw = readRaw(key);
    if (raw !== lastRaw) {
      lastRaw = raw;
      try {
        lastValue = raw ? (JSON.parse(raw) as T) : fallback;
      } catch {
        lastValue = fallback;
      }
    }
    return lastValue;
  };
  return {
    get: snapshot,
    set: (value: T) => writeRaw(key, JSON.stringify(value)),
    use: () => useSyncExternalStore(subscribe, snapshot, () => fallback),
  };
}

export const lastPageStore = jsonStore<Partial<Record<SidebarSection, string>>>(
  LAST_KEY,
  {},
);
export const recentStore = jsonStore<string[]>(RECENT_KEY, []);
export const pinnedStore = jsonStore<string[]>(PINNED_KEY, []);
/** Variant A: the sections the reader opened or closed by hand. */
export const treeStore = jsonStore<Partial<Record<SidebarSection, boolean>>>(
  TREE_KEY,
  {},
);

export function togglePinned(key: string) {
  const pinned = pinnedStore.get();
  pinnedStore.set(
    pinned.includes(key) ? pinned.filter((k) => k !== key) : [...pinned, key],
  );
}

const destinations: readonly SidebarDestination[] = NAV_DESTINATIONS;

/** Where a section's icon leads: the page last used in it, else its first page. */
export function lastPageFor(
  section: SidebarSection,
  hrefFor: (href: string) => string,
): string {
  const remembered = lastPageStore.get()[section];
  if (remembered) return remembered;
  if (section === "chats") return "/";
  if (section === "calendar") return hrefFor(lastCalendarPath());
  const first = destinations.find((d) => d.group === section);
  return first ? hrefFor(first.href) : "/";
}

export interface DestinationAccess {
  newsletterEnabled: boolean;
  companyManage: boolean;
}

/** The destinations this reader may see: the same rules as the sidebar's rows. */
export function visibleDestinations(
  { newsletterEnabled, companyManage }: DestinationAccess,
  isMobile = false,
): SidebarDestination[] {
  return destinations.filter(
    (d) =>
      !(isMobile && d.desktopOnly) &&
      (newsletterEnabled || !d.requiresNewsletter) &&
      (companyManage || !d.requiresCompanyManage),
  );
}
