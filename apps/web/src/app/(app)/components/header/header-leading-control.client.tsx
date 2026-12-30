"use client";

import { ChevronLeft } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { type MouseEvent, Suspense, useSyncExternalStore } from "react";

import { CHAT_MOBILE_TABS } from "@/app/chat/components/chat-mobile-tab-registry";
import { useChromePathname } from "@/app/chat/components/room-cache-provider";
import { isChatRoomPathname } from "@/app/chat/utils/chat-route-base";
import {
  getAgentJobsPathAgentId,
  type MobileAppBackTarget,
  resolveMobileAppBackTarget,
} from "@/app/components/mobile-app-chrome";
import { projectPageSection } from "@/app/components/project-scope/project-scope-href";
import { getDeveloperNavItems } from "@/app/components/sidebar/components/developer-menu-config";
import { NAV_DESTINATIONS } from "@/app/components/sidebar/components/sidebar-sections";
import { useIsAgentUnavailable } from "@/app/components/unavailable-agent.client";
import WorkspaceSwitcherMenu from "@/app/components/workspace-switcher/workspace-switcher-menu.client";
import { getStoredTasksReturnPath } from "@/app/tasks/components/task-navigation";
import { useTasksReturnPath } from "@/app/tasks/components/use-tasks-return-path";
import { YOU_COMPANY_PATH } from "@/app/you/you-submenu-paths";
import { BackLink } from "@/components/back-link";
import { navigateBack, openedFrom } from "@/lib/navigation/navigate-back";
import { cn } from "@/lib/utils";

const noSubscription = () => () => {};
const noCalendarPath = () => null;

/**
 * The start of the phone's top bar: the Workspace switcher on a tab, else Back
 * one level up (`resolveMobileAppBackTarget`). It takes the width the controls
 * beside it leave, except in a chat room, whose title takes it.
 */
export function HeaderLeadingControl(): React.ReactElement {
  const pathname = useChromePathname();
  return (
    <div
      data-testid="header-leading"
      className={cn(
        "flex items-center md:hidden",
        isChatRoomPathname(pathname) ? "shrink-0" : "min-w-0 flex-1",
      )}
    >
      {resolveMobileAppBackTarget(pathname) ? (
        <Suspense fallback={null}>
          <HeaderBack pathname={pathname} />
        </Suspense>
      ) : (
        <WorkspaceSwitcherMenu placement="topBar" />
      )}
    </div>
  );
}

/**
 * Back, with the name of the page it leads to. Back to Tasks opens the stored
 * list URL (view/filters) when present; a task opened from the Calendar goes
 * back to that Calendar view.
 */
function HeaderBack({ pathname }: { pathname: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const appBack = resolveMobileAppBackTarget(pathname, searchParams);
  // Only a task's own page goes back to the Calendar it was opened from. Read
  // from this tab's history, not stored: the wider screens' button reads the
  // stored path and stays on the board.
  const readCalendarPath = () =>
    isTaskDetailPathname(pathname) ? openedFrom("/calendar") : null;
  const calendarPath = useSyncExternalStore(
    noSubscription,
    readCalendarPath,
    noCalendarPath,
  );
  const boardPath = useTasksReturnPath();
  const tasksReturnPath = calendarPath ?? boardPath;
  const agentUnavailable = useIsAgentUnavailable(
    getAgentJobsPathAgentId(pathname),
  );

  if (!appBack) return null;

  const isTasksBack = appBack.href === "/tasks";
  const href = isTasksBack
    ? (tasksReturnPath ?? appBack.href)
    : agentUnavailable
      ? "/agents"
      : appBack.href;

  function handleTasksBackClick(event: MouseEvent<HTMLAnchorElement>) {
    // Read storage at click time: header stays mounted across list→detail,
    // so href state can lag behind TaskDetailLink writing the return path.
    event.preventDefault();
    navigateBack(router, readCalendarPath() ?? getStoredTasksReturnPath());
  }

  return (
    <AppBackLink
      href={href}
      labelKey={appBack.labelKey}
      onClick={isTasksBack ? handleTasksBackClick : undefined}
      prefetchOnMount={!isTasksBack || tasksReturnPath !== null}
    />
  );
}

/** Chevron and the parent's name, shortened when the row is full. */
function AppBackLink({
  labelKey,
  ...props
}: {
  href: string;
  labelKey: MobileAppBackTarget["labelKey"];
  onClick: ((event: MouseEvent<HTMLAnchorElement>) => void) | undefined;
  prefetchOnMount: boolean;
}) {
  const t = useTranslations("App.Channels.MobileNav");
  const name = usePageName(props.href.split("?")[0]);
  return (
    <BackLink
      {...props}
      aria-label={
        labelKey === "back" && name ? t("backTo", { name }) : t(labelKey)
      }
      className="text-foreground press hover:bg-accent inline-flex h-10 min-w-0 items-center gap-0.5 rounded-md ps-1 pe-2.5 text-sm font-medium"
    >
      <ChevronLeft className="size-5 shrink-0" aria-hidden />
      <span className="truncate">{name ?? t("back")}</span>
    </BackLink>
  );
}

/**
 * The name the nav gives a page Back can lead to. Null for a record whose name the top bar does not have, and for the admin
 * sections, whose names only the admin pages ship.
 */
function usePageName(pathname: string): string | null {
  const tTabs = useTranslations("App.Channels.MobileNav");
  const tNav = useTranslations("App.Sidebar.Content.MenuItems");
  const tAccount = useTranslations("Components.UserAvatar");
  const tDeveloper = useTranslations("App.Developer.tabs");
  const tArchived = useTranslations("App.Tasks.Archived");
  const tProject = useTranslations("App.Projects.Detail.tabs");

  const tab = CHAT_MOBILE_TABS.find(({ href }) => href === pathname);
  if (tab) return tTabs(tab.labelKey);
  const destination = NAV_DESTINATIONS.find(({ href }) => href === pathname);
  if (destination) return tNav(destination.labelKey);
  const developerItem = getDeveloperNavItems({ showVendors: true }).find(
    ({ href }) => href === pathname,
  );
  if (developerItem) return tDeveloper(developerItem.translationKey);
  if (pathname.startsWith("/organizations/")) return tAccount("organization");
  // The tab, not the project: its name is the title of every one of its tabs.
  const section = projectPageSection(pathname);
  if (section === "") return tProject("overview");
  if (section === "/design-md") return tProject("design");
  switch (pathname) {
    case "/account":
      return tAccount("account");
    case YOU_COMPANY_PATH:
      return tNav("groups.company");
    case "/you/developer":
      return tAccount("developer");
    case "/admin":
      return tNav("admin");
    case "/newsletter/issues":
      return tNav("newsletter");
    case "/tasks/archived":
      return tArchived("title");
    default:
      return null;
  }
}

function isTaskDetailPathname(pathname: string) {
  return /^\/tasks\/[^/]+$/.test(pathname) && pathname !== "/tasks/archived";
}
