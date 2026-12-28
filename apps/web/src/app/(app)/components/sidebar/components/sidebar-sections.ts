import { AnnouncedFeature } from "@sokosumi/core-client";
import {
  AudioLines,
  Binoculars,
  BotMessageSquare,
  Building2,
  CalendarDays,
  CalendarOff,
  CalendarRange,
  Clapperboard,
  FolderArchive,
  HardDrive,
  ImagePlus,
  Inbox,
  Landmark,
  LayoutDashboard,
  Link2,
  ListTodo,
  LockKeyhole,
  Mail,
  Megaphone,
  PanelsTopLeft,
  Plug,
  Repeat,
  ScrollText,
  SearchCheck,
  Share2,
  Table2,
  Users,
} from "lucide-react";
import type { ComponentType, SVGProps } from "react";
import { TASK_SCHEDULES_PATH } from "@/app/tasks/utils/task-schedule-view";
import type { MailboxNavigation } from "@/lib/services/mailbox.service";
import { SOKO_BOT_ROUTE, SOKO_BOTS_ROUTE } from "@/lib/soko-bot/constants";
import { isPathActive } from "@/lib/utils/is-path-active";
import { mailboxNames } from "@/lib/utils/mailbox-names";

interface MenuItemConfig {
  key: string;
  href: string;
  labelKey: string;
  Icon: ComponentType<SVGProps<SVGSVGElement>>;
  /** The Badge campaign row this is, when the feature has one. */
  feature?: AnnouncedFeature;
  /**
   * A resting hover loads the page's content, not only its shell. Only for a
   * page whose reads are private-cached, or the prefetch renders for nothing.
   */
  prefetchContent?: true | undefined;
}

/** The headings the nav's destinations sit under, in the order they show. */
export const NAV_GROUPS = [
  { id: "work", Icon: ListTodo },
  { id: "calendar", Icon: CalendarDays },
  { id: "mailboxes", Icon: Inbox },
  { id: "records", Icon: FolderArchive },
  { id: "company", Icon: Building2 },
  { id: "marketing", Icon: PanelsTopLeft },
] as const;

export type NavGroup = (typeof NAV_GROUPS)[number]["id"];
export type NavSubGroup = "create" | "publish" | "research";

/** A page the nav leads to. Each one says which heading it sits under. */
export interface NavDestination extends MenuItemConfig {
  group: NavGroup;
  /** A name shown as it is, for a row that is data: a Mailbox. */
  label?: string;
  /** A second line under `label`: a named Mailbox's address. */
  detail?: string;
  /** Unread threads of the Mailbox the row opens. */
  unreadThreadCount?: number;
  /** Optional sub-group heading within the section (e.g. Marketing). */
  subGroup?: NavSubGroup;
  /** Render a divider above this row when preceded by another visible row. */
  dividerBefore?: true;
  /** Current only on its own path: a section's overview, whose siblings sit under it. */
  exact?: true;
  /** Left off the phone sheet, which reaches the page another way. */
  desktopOnly?: true;
  /**
   * Only on the phone sheet. On desktop the rail icon opens the page and the
   * column holds the page's own controls, so a row would repeat the rail.
   */
  mobileOnly?: true;
  requiresNewsletter?: true;
  /** For the organization's owner and admins; a member has no business there. */
  requiresCompanyManage?: true;
  /** Patrick-only Omi voice capture beta tab. */
  requiresOmiBeta?: true;
  /** Only for a reader with a Mailbox to open or manage (ADR 0098). */
  requiresMailboxes?: true;
  /** Render a subtle Beta badge beside the label. */
  betaBadge?: true;
  /** A query the row adds to `href`; current only when the page's own matches. */
  query?: Readonly<Record<string, string>>;
  /** A section of the page the row opens at. */
  hash?: string;
  /** Other paths that make this row current. */
  alsoActiveOn?: readonly string[];
  /** The row that is current on `href` without a query. */
  defaultForHref?: true;
}

export const AGENTS_ROUTE = "/agents";

export const NAV_DESTINATIONS = [
  {
    key: "task-manager",
    href: "/tasks",
    labelKey: "taskManager",
    Icon: ListTodo,
    feature: AnnouncedFeature.TASKS,
    group: "work",
    prefetchContent: true,
  },
  {
    key: "schedules",
    href: TASK_SCHEDULES_PATH,
    labelKey: "schedules",
    Icon: Repeat,
    feature: AnnouncedFeature.SCHEDULES,
    group: "work",
    prefetchContent: true,
  },
  // The team's bots, coworkers and the marketplace; a shared bot's console
  // opens from here too.
  {
    key: "agents",
    href: AGENTS_ROUTE,
    alsoActiveOn: [SOKO_BOTS_ROUTE],
    labelKey: "agentsNav",
    Icon: Users,
    group: "work",
    dividerBefore: true,
  },
  // Your own Soko Bot's settings.
  {
    key: "soko-bot",
    href: SOKO_BOT_ROUTE,
    labelKey: "sokoBotNav",
    Icon: BotMessageSquare,
    feature: AnnouncedFeature.SOKO_BOTS,
    group: "work",
  },
  // Every account that can be connected, and which features read it.
  {
    key: "connections",
    href: "/connections",
    labelKey: "connections",
    Icon: Plug,
    group: "work",
    dividerBefore: true,
  },
  // Private beta voice capture surface gated to the single beta tester.
  {
    key: "omi",
    href: "/omi",
    labelKey: "omi",
    Icon: AudioLines,
    group: "work",
    requiresOmiBeta: true,
    betaBadge: true,
  },
  // One calendar with layers (docs/adr/0089-one-calendar-with-layers.md):
  // the views are a switch in its toolbar, its filters fill the desktop
  // column. On desktop the rail icon opens it and "Manage" under Calendars
  // opens the connections, so both rows are the phone sheet's only.
  {
    key: "calendar",
    href: "/calendar",
    labelKey: "calendarPage",
    Icon: CalendarRange,
    group: "calendar",
    exact: true,
    mobileOnly: true,
  },
  {
    key: "calendar-connections",
    href: "/calendar/connections",
    labelKey: "calendarConnections",
    Icon: Link2,
    group: "calendar",
    exact: true,
    mobileOnly: true,
  },
  // Shared team Mailboxes (ADR 0098), a section of their own, opened by its
  // rail icon. Its column lists `mailboxRows` instead of this entry.
  {
    key: "mailboxes",
    href: "/mailboxes",
    labelKey: "mailboxes",
    Icon: Mail,
    group: "mailboxes",
    mobileOnly: true,
    requiresMailboxes: true,
  },
  // Mobile also keeps Files on the You page account surface.
  {
    key: "drive",
    href: "/drive",
    labelKey: "drive",
    Icon: HardDrive,
    feature: AnnouncedFeature.DRIVE,
    group: "records",
  },
  // Workspace-wide like Files and Contacts; opened from here, not from Files.
  {
    key: "tables",
    href: "/tables",
    labelKey: "tables",
    Icon: Table2,
    group: "records",
  },
  // Workspace-wide like Files, so it is not scoped to the reader's project.
  {
    key: "contacts",
    href: "/contacts",
    labelKey: "contacts",
    Icon: Users,
    group: "records",
  },
  // Scoped by `?projectId=` like the rows above it, so `hrefFor` carries the
  // reader's project across without the studio knowing about the switcher.
  {
    key: "studio",
    href: "/studio",
    labelKey: "contentStudio",
    Icon: ImagePlus,
    feature: AnnouncedFeature.CONTENT_STUDIO,
    group: "marketing",
    subGroup: "create",
    prefetchContent: true,
  },
  // Talking videos, scoped by `?projectId=` like the studio beside it.
  {
    key: "tiktok-studio",
    href: "/tiktok-studio",
    labelKey: "tiktokStudio",
    Icon: Clapperboard,
    group: "marketing",
    subGroup: "create",
    prefetchContent: true,
  },
  // Social scheduling is public and follows the studio's project scope.
  {
    key: "social",
    href: "/social",
    labelKey: "social",
    Icon: Share2,
    feature: AnnouncedFeature.SOCIAL,
    group: "marketing",
    subGroup: "publish",
    prefetchContent: true,
  },
  {
    key: "newsletter",
    href: "/newsletter",
    labelKey: "newsletter",
    Icon: Mail,
    group: "marketing",
    subGroup: "publish",
    requiresNewsletter: true,
  },
  {
    key: "ads",
    href: "/ads",
    labelKey: "ads",
    Icon: Megaphone,
    feature: AnnouncedFeature.SOCIAL,
    group: "marketing",
    subGroup: "publish",
    prefetchContent: true,
  },
  {
    key: "seo",
    href: "/seo",
    labelKey: "seo",
    Icon: SearchCheck,
    group: "marketing",
    subGroup: "research",
    prefetchContent: true,
  },
  // A project's competitors and its weekly check, scoped like Ads.
  {
    key: "competitors",
    href: "/competitors",
    labelKey: "competitors",
    Icon: Binoculars,
    group: "marketing",
    subGroup: "research",
  },
  // The organization's own records (docs/adr/0088-company-tab.md). The
  // overview is current on its own path only; every other row sits under it.
  {
    key: "company",
    href: "/company",
    labelKey: "companyOverview",
    Icon: LayoutDashboard,
    group: "company",
    exact: true,
  },
  {
    key: "company-team",
    href: "/company/team",
    labelKey: "companyTeam",
    Icon: Users,
    group: "company",
  },
  {
    key: "company-profile",
    href: "/company/profile",
    labelKey: "companyProfile",
    Icon: ScrollText,
    group: "company",
    requiresCompanyManage: true,
  },
  {
    key: "company-holidays",
    href: "/company/holidays",
    labelKey: "companyHolidays",
    Icon: CalendarOff,
    group: "company",
  },
  {
    key: "company-data-rooms",
    href: "/company/data-rooms",
    labelKey: "companyDataRooms",
    Icon: LockKeyhole,
    group: "company",
  },
  {
    key: "company-fundraising",
    href: "/company/fundraising",
    labelKey: "companyFundraising",
    Icon: Landmark,
    group: "company",
    requiresCompanyManage: true,
  },
] as const satisfies readonly NavDestination[];

export type SidebarDestination = NavDestination &
  (typeof NAV_DESTINATIONS)[number];

export type SidebarSection = NavGroup | "chats";

export interface SidebarDestinationAccess {
  newsletterEnabled?: boolean;
  companyManage?: boolean;
  omiBetaEnabled?: boolean;
  /** The Mailboxes the reader can open or manage. */
  mailboxes?: MailboxNavigation;
}

const destinations: readonly SidebarDestination[] = NAV_DESTINATIONS;

export function visibleSidebarDestinations(
  {
    newsletterEnabled,
    companyManage,
    omiBetaEnabled,
    mailboxes,
  }: SidebarDestinationAccess,
  isMobile = false,
): SidebarDestination[] {
  return destinations.filter(
    (destination) =>
      !(isMobile && destination.desktopOnly) &&
      (isMobile || !destination.mobileOnly) &&
      (newsletterEnabled || !destination.requiresNewsletter) &&
      (companyManage || !destination.requiresCompanyManage) &&
      (omiBetaEnabled || !destination.requiresOmiBeta) &&
      (mailboxes?.openable.length ||
        mailboxes?.manages ||
        !destination.requiresMailboxes),
  );
}

/**
 * The Mailboxes column: one row for each the reader can open, current on its
 * thread pages too. On the phone, whose rail icon opens no page, a manager
 * also gets a row to the overview, where they reach the members.
 */
export function mailboxRows(
  mailboxes: MailboxNavigation | undefined,
  isMobile: boolean,
): NavDestination[] {
  const rows = (mailboxes?.openable ?? []).map(
    ({ id, unreadThreadCount, ...mailbox }): NavDestination => {
      const { name, detail } = mailboxNames(mailbox);
      return {
        key: id,
        href: `/mailboxes/${id}`,
        label: name,
        detail,
        unreadThreadCount,
        labelKey: "mailboxes",
        Icon: Mail,
        group: "mailboxes",
      };
    },
  );
  if (!isMobile || !mailboxes?.manages) return rows;
  return [
    {
      key: "allMailboxes",
      href: "/mailboxes",
      labelKey: "allMailboxes",
      Icon: Inbox,
      group: "mailboxes",
      exact: true,
    },
    ...rows,
  ];
}

/** Whether the page belongs to this destination's row. */
export function destinationIsActive(
  { href, exact, query, defaultForHref, alsoActiveOn }: NavDestination,
  pathname: string,
  searchParams: Pick<URLSearchParams, "get">,
): boolean {
  // A query row is one view of its page, so a child path is another row.
  const onPath =
    exact || query ? pathname === href : isPathActive(pathname, href);
  const viaOtherPath =
    alsoActiveOn?.some((path) => isPathActive(pathname, path)) ?? false;
  // A row with a query is one view of a shared page: current only for its view.
  return (
    viaOtherPath ||
    (onPath &&
      (!query ||
        Object.entries(query).every(
          ([key, value]) =>
            searchParams.get(key) === value ||
            (defaultForHref === true && searchParams.get(key) === null),
        )))
  );
}

export function destinationTarget(
  { href, query, hash }: NavDestination,
  hrefFor: (href: string) => string,
): string {
  const scoped = hrefFor(href);
  return `${
    query
      ? `${scoped}${scoped.includes("?") ? "&" : "?"}${new URLSearchParams(query)}`
      : scoped
  }${hash ? `#${hash}` : ""}`;
}

export function resolveSidebarDestination(
  visible: readonly SidebarDestination[],
  group: NavGroup,
  remembered: string | null,
): SidebarDestination | undefined {
  return (
    visible.find(
      (destination) =>
        destination.group === group && destination.key === remembered,
    ) ?? visible.find((destination) => destination.group === group)
  );
}

/**
 * The section the reader was last in. A Document opens from Files, a project,
 * a job or a chat and has no section of its own, so it keeps whichever one
 * they came from (Records when nothing came before it, as on a pasted link).
 * Browser only: on the server this would be shared between readers.
 */
let lastSection: SidebarSection = "records";

function sectionOf(pathname: string): SidebarSection | null {
  if (pathname === "/") return "chats";
  if (isPathActive(pathname, "/chat")) return "chats";
  // The bot's console and the team's Agents page are pages of Agents, not of
  // the chat list.
  if (isPathActive(pathname, SOKO_BOT_ROUTE)) return "work";
  if (isPathActive(pathname, AGENTS_ROUTE)) return "work";

  if (isPathActive(pathname, "/projects")) return "work";
  // A shared bot's console opens from its Agents profile.
  if (isPathActive(pathname, SOKO_BOTS_ROUTE)) return "work";
  return (
    NAV_DESTINATIONS.find(({ href }) => isPathActive(pathname, href))?.group ??
    null
  );
}

export function sidebarSection(pathname: string): SidebarSection | null {
  if (isPathActive(pathname, "/documents")) {
    return typeof window === "undefined" ? "records" : lastSection;
  }
  const section = sectionOf(pathname);
  if (section && typeof window !== "undefined") lastSection = section;
  return section;
}

/** Whether a Document is open under the Files row (it came from Records). */
export function documentOpenFromFiles(pathname: string): boolean {
  return (
    isPathActive(pathname, "/documents") &&
    sidebarSection(pathname) === "records"
  );
}
