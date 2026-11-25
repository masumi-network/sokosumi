import {
  FolderKanban,
  Home,
  ListTodo,
  type LucideIcon,
  MessageCircle,
} from "lucide-react";

import {
  CHAT_CATCH_UP_PATH,
  CHAT_CHATS_LIST_PATH,
  CHAT_FEED_PATH,
  CHAT_WELCOME_PATH,
  classifyChatChromeSurface,
} from "@/app/chat/utils/chat-route-base";
import { isOpenedYouRow } from "@/app/components/mobile-app-chrome";

type SearchParamsLike =
  | URLSearchParams
  | { get?: (key: string) => string | null }
  | null
  | undefined;

/**
 * Floating Apple tab bar sits at
 * `bottom-[max(0.75rem,env(safe-area-inset-bottom))]` with inner `h-16`.
 * Docked bar is `h-16` + `pb-[env(safe-area-inset-bottom)]`.
 * Clearance below must stay as full static Tailwind class strings.
 */

/**
 * Spacer height for the docked tab bar (bar + home-indicator safe area).
 * Used as an in-flow `h-*` sibling under page content — not `pb-*` on a
 * height-locked flex child (that fails to extend main's scroll overflow).
 */
export const CHAT_MOBILE_TAB_BAR_CLEARANCE =
  "h-[calc(4rem+env(safe-area-inset-bottom))]" as const;

/** Spacer height for the floating Apple tab bar (bar + float inset). */
export const CHAT_MOBILE_TAB_BAR_CLEARANCE_APPLE =
  "h-[calc(4rem+max(0.75rem,env(safe-area-inset-bottom)))]" as const;

export function chatMobileTabBarClearance(isApple: boolean): string {
  return isApple
    ? CHAT_MOBILE_TAB_BAR_CLEARANCE_APPLE
    : CHAT_MOBILE_TAB_BAR_CLEARANCE;
}

/**
 * Composer outer `pb-*` when the mobile tab is hidden (room).
 * Matches Apple float bottom inset: `max(0.75rem, env(safe-area-inset-bottom))`.
 * Drop on soft-keyboard open — layout already clears the home indicator.
 */
export const CHAT_MOBILE_COMPOSER_SAFE_AREA_PB =
  "pb-[max(0.75rem,env(safe-area-inset-bottom))]" as const;

/** Desktop composer outer `pb-*` (unchanged from prior md: path). */
export const CHAT_MOBILE_COMPOSER_SAFE_AREA_PB_MD =
  "md:pb-[max(1.5rem,env(safe-area-inset-bottom))]" as const;

/**
 * Mobile safe-area `pb-*` plus desktop `md:pb-*`.
 * When the keyboard is open, omit mobile inset so the composer sits flush
 * above the keyboard (md path unchanged).
 */
export function chatMobileComposerSafeAreaPbClass(
  keyboardOpen = false,
): string {
  if (keyboardOpen) {
    return CHAT_MOBILE_COMPOSER_SAFE_AREA_PB_MD;
  }
  return `${CHAT_MOBILE_COMPOSER_SAFE_AREA_PB} ${CHAT_MOBILE_COMPOSER_SAFE_AREA_PB_MD}`;
}

/**
 * Height shell when the mobile tab bar spacer is present.
 * Mobile fills the flex slot above the spacer; desktop keeps the dvh shell.
 * Apple float inset lives on the spacer, not here.
 * `4rem` matches header row; subtract top safe-area under cover.
 * Full static class strings so Tailwind JIT sees them.
 */
export const CHAT_MOBILE_HEIGHT_SHELL_CLASS =
  "h-[calc(100dvh-4rem-env(safe-area-inset-top))] max-md:h-full" as const;

/**
 * Full shell height when the mobile tab bar is hidden (room).
 * Matches desktop/`md` height — no tab-bar spacer below.
 * Same below-header calc as `APP_SHELL_BELOW_HEADER_MIN_HEIGHT_CLASS`.
 */
export const CHAT_MOBILE_HEIGHT_SHELL_NO_TAB_BAR_CLASS =
  "h-[calc(100dvh-4rem-env(safe-area-inset-top))]" as const;

/** Height class for chat views: rooms drop tab-bar spacer offset. */
export function chatMobileHeightShellClass(
  pathname: string | null | undefined,
  _isApple = false,
  searchParams?: SearchParamsLike,
): string {
  const surface = classifyChatChromeSurface(pathname, searchParams);
  if (surface === "room") {
    return CHAT_MOBILE_HEIGHT_SHELL_NO_TAB_BAR_CLASS;
  }
  return CHAT_MOBILE_HEIGHT_SHELL_CLASS;
}

export type ChatMobileTabId = "home" | "tasks" | "chats" | "projects" | "you";
export type ChatMobileTabLabelKey =
  | "home"
  | "tasks"
  | "chats"
  | "projects"
  | "you";

export type ChatMobileTab =
  | {
      kind: "link";
      id: Exclude<ChatMobileTabId, "you">;
      href:
        | typeof CHAT_WELCOME_PATH
        | typeof CHAT_CHATS_LIST_PATH
        | "/tasks"
        | "/projects";
      labelKey: Exclude<ChatMobileTabLabelKey, "you">;
      icon: LucideIcon;
      isActive: (pathname: string, searchParams?: SearchParamsLike) => boolean;
    }
  | {
      kind: "link";
      id: "you";
      href: "/you";
      labelKey: "you";
      /** Avatar affordance rendered by the bottom nav (not a Lucide icon). */
      affordance: "avatar";
      isActive: (pathname: string, searchParams?: SearchParamsLike) => boolean;
    };

export const CHAT_MOBILE_TABS: readonly ChatMobileTab[] = [
  {
    id: "home",
    kind: "link",
    href: CHAT_WELCOME_PATH,
    labelKey: "home",
    icon: Home,
    isActive: (pathname, searchParams) =>
      !isOpenedYouRow(pathname, searchParams) &&
      (classifyChatChromeSurface(pathname, searchParams) === "home" ||
        pathname === "/agents" ||
        pathname === "/drive" ||
        pathname === "/calendar" ||
        pathname === "/schedules" ||
        pathname === "/contacts" ||
        pathname === "/social" ||
        pathname === "/newsletter" ||
        pathname.startsWith("/newsletter/") ||
        pathname === "/studio" ||
        pathname === "/tiktok-studio" ||
        pathname === "/notifications" ||
        pathname === "/history"),
  },
  {
    id: "tasks",
    kind: "link",
    href: "/tasks",
    labelKey: "tasks",
    icon: ListTodo,
    isActive: (pathname) => pathname === "/tasks",
  },
  {
    id: "chats",
    kind: "link",
    href: CHAT_CHATS_LIST_PATH,
    labelKey: "chats",
    icon: MessageCircle,
    // Catch up sits above the room list in this tab, so the tab stays lit
    // while the reader is in it. In feed mode the Feed row replaces the room
    // list here, so the Feed page keeps the tab lit the same way.
    isActive: (pathname, searchParams) =>
      classifyChatChromeSurface(pathname, searchParams) === "chats" ||
      pathname.startsWith(CHAT_CATCH_UP_PATH) ||
      pathname.startsWith(CHAT_FEED_PATH),
  },
  {
    id: "projects",
    kind: "link",
    href: "/projects",
    labelKey: "projects",
    icon: FolderKanban,
    isActive: (pathname) => pathname === "/projects",
  },
  {
    id: "you",
    kind: "link",
    href: "/you",
    labelKey: "you",
    affordance: "avatar",
    // A You row opened from You keeps You lit.
    isActive: (pathname, searchParams) =>
      pathname === "/you" || isOpenedYouRow(pathname, searchParams),
  },
];
