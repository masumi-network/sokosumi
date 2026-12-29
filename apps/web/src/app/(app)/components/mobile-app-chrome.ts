import {
  adsSearchParams,
  campaignDetailsHref,
  campaignsHref,
} from "@/app/ads/ads-query";
import {
  CHAT_CHATS_LIST_PATH,
  CHAT_WELCOME_PATH,
  isChatRoomPathname,
  isChatShellPathname,
} from "@/app/chat/utils/chat-route-base";
import {
  PROJECT_SCOPE_PARAM,
  scopedHref,
} from "@/app/components/project-scope/project-scope-href";
import { NAV_DESTINATIONS } from "@/app/components/sidebar/components/sidebar-sections";
import { YOU_COMPANY_PATH } from "@/app/you/you-submenu-paths";

/**
 * One rule for the phone's bottom bar and Back: every page sits one step under
 * another (`parentPath`), up to one of the bar's tabs.
 *
 * - Back goes to that parent, however the reader came.
 * - The lit tab is the one the steps end at.
 * - The bar shows on tabs, Menu pages and section pages, not on one record or
 *   an editor.
 *
 * `mobile-app-chrome.test.ts` lists every page and fails for a new one.
 */

export const MENU_PATH = "/you";

const TAB_PATHS = [
  "/",
  CHAT_WELCOME_PATH,
  "/tasks",
  CHAT_CHATS_LIST_PATH,
  "/projects",
  MENU_PATH,
] as const;

export type MobileTabPath = Exclude<(typeof TAB_PATHS)[number], "/">;

function isTabPath(pathname: string): pathname is (typeof TAB_PATHS)[number] {
  return (TAB_PATHS as readonly string[]).includes(pathname);
}

/** Rows of the Menu page: the nav's destinations, then its account rows. */
const MENU_PAGES = new Set<string>([
  ...NAV_DESTINATIONS.map(({ href }) => href),
  "/history",
  "/admin",
  "/account",
  "/account/notifications",
  "/organization",
  "/billing",
]);

/** A Mailbox has its own Menu row; an organization's own address shows `/organization`. */
const MENU_RECORD_PAGE = /^\/(?:mailboxes|organizations)\/[^/]+$/;

/** Sections whose pages are lists or settings, one step below the section. */
const SECTION_PAGE =
  /^\/(?:(?:admin|developer|newsletter|you)\/[^/]+|admin\/soko-bots\/(?:evaluations|lab|versions)|tasks\/archived|fundraising)$/;

/** Pages whose parent is not the address one step up. */
const PARENTS: Readonly<Record<string, string>> = {
  "/chat/catch-up": CHAT_CHATS_LIST_PATH,
  "/chat/invites": CHAT_CHATS_LIST_PATH,
  "/chat/join": CHAT_CHATS_LIST_PATH,
  "/developer": "/you/developer",
  "/documents": "/drive",
  "/fundraising": "/contacts",
  "/soko-bots": "/agents",
  // Menu lists the Company pages in a list of their own.
  ...Object.fromEntries(
    NAV_DESTINATIONS.filter(({ group }) => group === "company").map(
      ({ href }) => [href, YOU_COMPANY_PATH],
    ),
  ),
};

/**
 * Address steps Back passes over: they have no page, or their pages are tabs
 * of one page (Catch up, Newsletter). An agent's job opens on that agent's
 * jobs page, so both go back to the agent.
 */
const PASSED_OVER =
  /^\/(?:account\/design-md|admin\/evals\/runs(?:\/[^/]+\/cases)?|ads\/campaigns|agents\/(?:coworkers|soko-bots|[^/]+\/jobs)|chat\/(?:catch-up|invites|join)|developer|documents|drive\/files|mailboxes\/[^/]+\/threads|newsletter|organizations\/[^/]+\/design-md|soko-bots)$/;

const AGENT_JOBS_PATH = /^\/agents\/([^/]+)\/jobs(?:\/|$)/;

type SearchParamsLike =
  | URLSearchParams
  | { get?: (key: string) => string | null }
  | null
  | undefined;

export type MobileAppBackLabelKey =
  | "backToChats"
  | "back"
  | "goHome"
  | "backToYou";

export interface MobileAppBackTarget {
  href: string;
  labelKey: MobileAppBackLabelKey;
}

/** The page one level up, or null on a tab. */
function parentPath(pathname: string): string | null {
  if (isTabPath(pathname)) {
    return null;
  }
  const listedParent = PARENTS[pathname];
  if (listedParent) {
    return listedParent;
  }
  if (MENU_PAGES.has(pathname) || MENU_RECORD_PAGE.test(pathname)) {
    return MENU_PATH;
  }
  const up = pathname.slice(0, pathname.lastIndexOf("/")) || CHAT_WELCOME_PATH;
  return PASSED_OVER.test(up) ? parentPath(up) : up;
}

/** The tab a page belongs to: where the steps up from it end. */
export function mobileTabPath(pathname: string): MobileTabPath {
  if (isTabPath(pathname)) {
    return pathname === "/" ? CHAT_WELCOME_PATH : pathname;
  }
  return mobileTabPath(parentPath(pathname) ?? CHAT_WELCOME_PATH);
}

/** Agent id when the path is one of that agent's jobs pages, else null. */
export function getAgentJobsPathAgentId(
  pathname: string | null | undefined,
): string | null {
  return (pathname && AGENT_JOBS_PATH.exec(pathname)?.[1]) || null;
}

/** The parent as the reader left it: an Ads or Newsletter page's project. */
function parentHref(
  pathname: string,
  parent: string,
  searchParams: SearchParamsLike,
): string {
  const projectId = searchParams?.get?.(PROJECT_SCOPE_PARAM) ?? null;
  if (parent === "/newsletter/issues") {
    return scopedHref(parent, projectId);
  }
  const accountId = searchParams?.get?.("accountId");
  if (!pathname.startsWith("/ads/") || !projectId || !accountId) {
    return parent;
  }
  const range = adsSearchParams.range.parse(searchParams?.get?.("range") ?? "");
  const campaignId = /^\/ads\/campaigns\/([^/]+)$/.exec(parent)?.[1];
  return campaignId
    ? campaignDetailsHref(
        projectId,
        accountId,
        decodeURIComponent(campaignId),
        range ?? adsSearchParams.range.defaultValue,
      )
    : campaignsHref(projectId, accountId, range ?? undefined);
}

const BACK_LABELS: Readonly<Record<string, MobileAppBackLabelKey>> = {
  [CHAT_WELCOME_PATH]: "goHome",
  [CHAT_CHATS_LIST_PATH]: "backToChats",
  [MENU_PATH]: "backToYou",
};

/** Where the top bar's Back leads: one level up, or null on a tab. */
export function resolveMobileAppBackTarget(
  pathname: string | null | undefined,
  searchParams?: SearchParamsLike,
): MobileAppBackTarget | null {
  const parent = pathname ? parentPath(pathname) : null;
  if (!pathname || !parent) {
    return null;
  }
  return {
    href: parentHref(pathname, parent, searchParams),
    labelKey: BACK_LABELS[parent] ?? "back",
  };
}

/** The bar shows on tabs, Menu pages and sections, not on a record or editor. */
export function shouldShowMobileBottomNav(
  pathname: string | null | undefined,
): boolean {
  if (!pathname || isChatRoomPathname(pathname)) {
    return false;
  }
  return (
    isTabPath(pathname) ||
    MENU_PAGES.has(pathname) ||
    MENU_RECORD_PAGE.test(pathname) ||
    SECTION_PAGE.test(pathname) ||
    isChatShellPathname(pathname) ||
    pathname === "/notifications"
  );
}
