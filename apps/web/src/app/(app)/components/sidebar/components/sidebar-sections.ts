import { AnnouncedFeature } from "@sokosumi/core-client";
import {
  Binoculars,
  Bot,
  Briefcase,
  Building2,
  CalendarDays,
  CalendarOff,
  CalendarRange,
  Clapperboard,
  FolderArchive,
  HardDrive,
  ImagePlus,
  Landmark,
  LayoutDashboard,
  LayoutGrid,
  Link2,
  ListOrdered,
  ListTodo,
  LockKeyhole,
  Mail,
  Megaphone,
  PanelsTopLeft,
  Repeat,
  ScrollText,
  SearchCheck,
  Share2,
  Users,
} from "lucide-react";
import type { ComponentType, SVGProps } from "react";
import { TASK_SCHEDULES_PATH } from "@/app/tasks/utils/task-schedule-view";
import { SOKO_BOT_ROUTE } from "@/lib/soko-bot/constants";
import { isPathActive } from "@/lib/utils/is-path-active";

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
  { id: "work", Icon: Briefcase },
  { id: "calendar", Icon: CalendarDays },
  { id: "records", Icon: FolderArchive },
  { id: "company", Icon: Building2 },
  { id: "marketing", Icon: PanelsTopLeft },
] as const;

type NavGroup = (typeof NAV_GROUPS)[number]["id"];

/** A page the nav leads to. Each one says which heading it sits under. */
interface NavDestination extends MenuItemConfig {
  group: NavGroup;
  /** Current only on its own path: a section's overview, whose siblings sit under it. */
  exact?: true;
  /** Left off the phone sheet, which reaches the page another way. */
  desktopOnly?: true;
  requiresNewsletter?: true;
  /** For the organization's owner and admins; a member has no business there. */
  requiresCompanyManage?: true;
  /**
   * A query the row adds to `href`: the Calendar's views are one page. The
   * row is current when the page's `view` matches, or none is set and this
   * is the default.
   */
  query?: Readonly<Record<string, string>>;
  /** The row that is current on `href` without a query. */
  defaultForHref?: true;
}

export const AGENTS_ROUTE = "/agents";

export const NAV_DESTINATIONS = [
  {
    key: "explore-agents",
    href: AGENTS_ROUTE,
    labelKey: "exploreAgents",
    Icon: Bot,
    feature: AnnouncedFeature.AGENTS,
    group: "work",
    prefetchContent: true,
  },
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
  // One calendar with layers (docs/adr/0089-one-calendar-with-layers.md):
  // the four views are one page, each row a `view`.
  {
    key: "calendar-week",
    href: "/calendar",
    query: { view: "week" },
    defaultForHref: true,
    labelKey: "calendarWeek",
    Icon: CalendarRange,
    group: "calendar",
    prefetchContent: true,
  },
  {
    key: "calendar-month",
    href: "/calendar",
    query: { view: "month" },
    labelKey: "calendarMonth",
    Icon: LayoutGrid,
    group: "calendar",
  },
  {
    key: "calendar-team",
    href: "/calendar",
    query: { view: "team" },
    labelKey: "calendarTeam",
    Icon: Users,
    group: "calendar",
  },
  {
    key: "calendar-agenda",
    href: "/calendar",
    query: { view: "agenda" },
    labelKey: "calendarAgenda",
    Icon: ListOrdered,
    group: "calendar",
  },
  {
    key: "calendar-connections",
    href: "/calendar/connections",
    labelKey: "calendarConnections",
    Icon: Link2,
    group: "calendar",
    exact: true,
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
    prefetchContent: true,
  },
  // Talking videos, scoped by `?projectId=` like the studio beside it.
  {
    key: "tiktok-studio",
    href: "/tiktok-studio",
    labelKey: "tiktokStudio",
    Icon: Clapperboard,
    group: "marketing",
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
    prefetchContent: true,
  },
  {
    key: "seo",
    href: "/seo",
    labelKey: "seo",
    Icon: SearchCheck,
    group: "marketing",
    prefetchContent: true,
  },
  {
    key: "ads",
    href: "/ads",
    labelKey: "ads",
    Icon: Megaphone,
    feature: AnnouncedFeature.SOCIAL,
    group: "marketing",
    prefetchContent: true,
  },
  // A project's competitors and its weekly check, scoped like Ads.
  {
    key: "competitors",
    href: "/competitors",
    labelKey: "competitors",
    Icon: Binoculars,
    group: "marketing",
  },
  {
    key: "newsletter",
    href: "/newsletter",
    labelKey: "newsletter",
    Icon: Mail,
    group: "marketing",
    requiresNewsletter: true,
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
    key: "company-data-rooms",
    href: "/company/data-rooms",
    labelKey: "companyDataRooms",
    Icon: LockKeyhole,
    group: "company",
  },
  {
    key: "company-team",
    href: "/company/team",
    labelKey: "companyTeam",
    Icon: Users,
    group: "company",
  },
  {
    key: "company-holidays",
    href: "/company/holidays",
    labelKey: "companyHolidays",
    Icon: CalendarOff,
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
  {
    key: "company-profile",
    href: "/company/profile",
    labelKey: "companyProfile",
    Icon: ScrollText,
    group: "company",
    requiresCompanyManage: true,
  },
] as const satisfies readonly NavDestination[];

export type SidebarDestination = NavDestination &
  (typeof NAV_DESTINATIONS)[number];

export type SidebarSection = NavGroup | "chats";

export function sidebarSection(pathname: string): SidebarSection | null {
  if (pathname === "/") return "chats";
  if (
    ["/chat", SOKO_BOT_ROUTE].some((route) => isPathActive(pathname, route))
  ) {
    return "chats";
  }

  if (isPathActive(pathname, "/projects")) return "work";
  return (
    NAV_DESTINATIONS.find(({ href }) => isPathActive(pathname, href))?.group ??
    null
  );
}
