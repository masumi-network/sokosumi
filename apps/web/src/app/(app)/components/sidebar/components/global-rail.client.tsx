"use client";

import { MessageCircle, PanelLeftClose, PanelLeftOpen, X } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  type ComponentProps,
  type MouseEvent,
  Suspense,
  useSyncExternalStore,
} from "react";
import { useChatTabUnreadPresence } from "@/app/chat/components/use-chat-tab-unread-presence";
import {
  CHAT_WELCOME_PATH,
  isChatShellPathname,
  roomIdFromPath,
} from "@/app/chat/utils/chat-route-base";
import { useProjectScope } from "@/app/components/project-scope/use-project-scope";
import {
  getMembershipVisibleRooms,
  subscribeMembershipVisibleRooms,
} from "@/components/chat/membership-visible-rooms-store";
import { useNavPathname } from "@/components/navigation-progress.client";
import { RestingIntentLink } from "@/components/resting-intent-link";
import { Button } from "@/components/ui/button";
import { SheetClose } from "@/components/ui/sheet";
import { useSidebar } from "@/components/ui/sidebar";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useCloseCompactSidebarOnNavigation } from "@/hooks/effects/use-close-compact-sidebar-on-navigation";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { useRailCollapsed } from "@/hooks/effects/use-rail-collapsed";
import {
  lastCalendarPath,
  useRememberCalendarView,
} from "@/hooks/effects/use-remember-calendar-view";
import { useRememberSidebarDestination } from "@/hooks/effects/use-remember-sidebar-destination";
import useIsClient from "@/hooks/use-is-client";
import { isRoomOfWorkspace } from "@/lib/chat/room-workspace-scope";
import { cn } from "@/lib/utils";
import { useMailboxesWithUnread } from "./mailbox-unread.client";
import { useSidebarPanel } from "./sidebar-context-panel";
import {
  readSidebarDestination,
  type SidebarDestinationScope,
  subscribeSidebarDestination,
} from "./sidebar-destination-memory";
import {
  destinationIsActive,
  destinationTarget,
  NAV_GROUPS,
  resolveSidebarDestination,
  type SidebarDestination,
  type SidebarDestinationAccess,
  type SidebarSection,
  sidebarSection,
  visibleSidebarDestinations,
} from "./sidebar-sections";

interface GlobalRailProps extends SidebarDestinationAccess {
  mobile?: boolean;
  scope?: SidebarDestinationScope;
}

export function GlobalRail({ mobile = false, ...props }: GlobalRailProps) {
  const { isMobile } = useSidebar();
  if (mobile && !isMobile) return null;

  return (
    <Suspense
      fallback={
        mobile ? null : (
          <div className="bg-sidebar border-sidebar-border hidden mt-16 h-[calc(100dvh-4rem)] w-(--app-rail-width) shrink-0 border-e md:block" />
        )
      }
    >
      <RailControls mobile={mobile} {...props} />
    </Suspense>
  );
}

function RailControls({ mobile, scope, ...access }: GlobalRailProps) {
  const t = useTranslations("App.Sidebar.Content.MenuItems");
  const nav = useTranslations("App.Channels.MobileNav");
  const context = useSidebar();
  const { openMobile, setOpen } = context;
  // This Suspense boundary can hydrate after the provider has read the window
  // width and the saved preference, so hydrate with the server's values first.
  const isClient = useIsClient();
  const isCompact = isClient && context.isCompact;
  const open = isClient ? context.open : true;
  const pathname = usePathname();
  const navPathname = useNavPathname();
  const currentSection = sidebarSection(navPathname);
  const router = useRouter();
  const { hrefFor } = useProjectScope();
  const searchParams = useSearchParams();
  useRememberCalendarView(navPathname, searchParams.get("view"));
  const visible = visibleSidebarDestinations(access);
  const currentDestination = visible.find(
    (destination) =>
      destination.group !== "calendar" &&
      destinationIsActive(destination, pathname, searchParams),
  );
  const workspaceId = scope?.organizationId ?? null;
  const getWorkspaceRooms = () => getMembershipVisibleRooms(workspaceId);
  const workspaceRooms = useSyncExternalStore(
    subscribeMembershipVisibleRooms,
    getWorkspaceRooms,
    getWorkspaceRooms,
  );
  const roomId = roomIdFromPath(pathname);
  // Chats reopens the last chat page: a room, Catch up or Home. An Elsewhere
  // room belongs to another workspace, so it never becomes this one's target.
  const isWorkspaceChat =
    (pathname === "/" || isChatShellPathname(pathname)) &&
    (!roomId ||
      workspaceRooms.some(
        (room) => room.id === roomId && isRoomOfWorkspace(room, workspaceId),
      ));
  useRememberSidebarDestination(
    scope,
    currentDestination ??
      (isWorkspaceChat ? { group: "chats", key: pathname } : undefined),
  );
  useCloseCompactSidebarOnNavigation(!mobile && isCompact, setOpen);
  useEventListener(
    !mobile && isCompact && open ? "document" : null,
    "keydown",
    (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (
        document.querySelector(
          '[role="dialog"][data-state="open"], [role="menu"][data-state="open"]',
        )
      )
        return;
      const panel = document.getElementById("app-sidebar-panel");
      if (panel?.contains(document.activeElement)) {
        document
          .querySelector<HTMLElement>("[data-global-rail] [data-panel-active]")
          ?.focus();
      }
      setOpen(false);
    },
  );
  const [railCollapsed, toggleRail] = useRailCollapsed();
  const mini = railCollapsed && !mobile;
  const toggleLabel = nav(railCollapsed ? "expandRail" : "collapseRail");
  const { showUnreadDot } = useChatTabUnreadPresence();
  const hasUnreadMail = useMailboxesWithUnread(access.mailboxes)?.openable.some(
    ({ unreadThreadCount }) => unreadThreadCount > 0,
  );
  // What each section's dot says in words.
  const unreadLabels: Partial<Record<SidebarSection, string>> = {
    ...(isClient && showUnreadDot && { chats: nav("chatsUnread") }),
    ...(hasUnreadMail && { mailboxes: t("unreadMail") }),
  };
  const { section, selectSection } = useSidebarPanel();
  const sections = [
    {
      id: "chats" as const,
      Icon: MessageCircle,
      label: nav("chats"),
    },
    // A section with nothing in it for this reader has no icon.
    ...NAV_GROUPS.filter(({ id }) =>
      visibleSidebarDestinations(access, true).some(
        (destination) => destination.group === id,
      ),
    ).map(({ id, Icon }) => ({
      id,
      Icon,
      label: t(`groups.${id}`),
    })),
  ];

  return (
    <nav
      aria-label={nav("ariaLabel")}
      data-global-rail={mobile ? undefined : ""}
      className={cn(
        "bg-sidebar text-sidebar-foreground border-sidebar-border items-center gap-1",
        mobile
          ? "flex shrink-0 justify-around gap-0.5 border-b px-1 py-1 md:hidden"
          : "relative z-20 max-lg:z-[41] hidden mt-16 h-[calc(100dvh-4rem)] w-(--app-rail-width) shrink-0 flex-col border-e pt-3 md:flex",
      )}
    >
      {sections
        .filter(({ id }) => !mobile || id !== "chats")
        .map(({ id, Icon, label }) => {
          const isActive = id === section && (mobile ? openMobile : open);
          const isCurrent = id === currentSection;
          const unread = unreadLabels[id];
          // Calendar and Mailboxes have no desktop rows: the icon opens the page.
          const opensPage = id === "calendar" || id === "mailboxes";
          const isLink =
            scope !== undefined && !mobile && !isCompact && !opensPage;

          function openPanel() {
            if (!mobile && isCompact && isActive) {
              setOpen(false);
              return false;
            }
            selectSection?.(id);
            if (!mobile && !open) setOpen(true);
            return true;
          }

          function handlePanelClick(event: MouseEvent<HTMLButtonElement>) {
            if (!openPanel()) return;
            if (opensPage && !mobile) {
              // Calendar reopens on the view last used.
              router.push(
                hrefFor(id === "calendar" ? lastCalendarPath() : "/mailboxes"),
              );
            }
            if (event.detail === 0) {
              requestAnimationFrame(() => {
                const panel = document.querySelector(
                  "#app-sidebar-panel > div:not([hidden])",
                );
                const focusable = panel?.querySelectorAll<HTMLElement>(
                  "a[href], button:not(:disabled)",
                );
                const first = Array.from(focusable ?? []).find(
                  (element) =>
                    element.checkVisibility?.({ visibilityProperty: true }) !==
                    false,
                );
                first?.focus();
              });
            }
          }

          const content = (
            <>
              <Icon aria-hidden className="size-4 shrink-0 md:size-3.5" />
              <span
                aria-hidden
                className={cn(
                  "max-w-full truncate",
                  !mobile && "in-data-rail-collapsed:hidden",
                )}
              >
                {label}
              </span>
              {unread ? (
                <span
                  aria-hidden
                  className="bg-foreground ring-sidebar absolute end-1 top-1 size-1.5 rounded-full ring-2"
                />
              ) : null}
            </>
          );

          const button = (
            <Button
              key={id}
              asChild={isLink}
              type={isLink ? undefined : "button"}
              variant="ghost"
              size="icon"
              className={cn(
                "relative h-12 min-w-0 flex-col gap-0.5 px-0.5 text-2xs",
                mobile
                  ? "w-auto min-w-11 flex-auto"
                  : "w-16 in-data-rail-collapsed:w-10",
                isCurrent &&
                  "after:bg-current after:absolute after:rounded-full md:after:inset-s-0 md:after:h-4 md:after:w-0.5 max-md:after:bottom-0 max-md:after:h-0.5 max-md:after:w-4",
                isActive
                  ? "bg-sidebar-accent text-sidebar-accent-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                  : "hover:bg-sidebar-hover hover:text-sidebar-accent-foreground",
              )}
              aria-label={unread ? `${label}, ${unread}` : label}
              aria-controls="app-sidebar-panel"
              aria-current={isCurrent ? "location" : undefined}
              aria-pressed={isLink ? undefined : isActive}
              data-panel-active={isActive ? "" : undefined}
              onClick={isLink ? undefined : handlePanelClick}
            >
              {isLink ? (
                <RailDestinationLink
                  group={id}
                  scope={scope}
                  visible={visible}
                  current={currentDestination}
                  pathname={pathname}
                  hrefFor={hrefFor}
                  onNavigate={openPanel}
                >
                  {content}
                </RailDestinationLink>
              ) : (
                content
              )}
            </Button>
          );
          return mini ? (
            <Tooltip key={id}>
              <TooltipTrigger asChild>{button}</TooltipTrigger>
              <TooltipContent side="right">{label}</TooltipContent>
            </Tooltip>
          ) : (
            button
          );
        })}
      {mobile ? null : (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="hover:bg-sidebar-hover hover:text-sidebar-accent-foreground mt-auto mb-14 size-10 shrink-0 md:size-8"
              aria-label={toggleLabel}
              aria-expanded={!railCollapsed}
              onClick={toggleRail}
            >
              {railCollapsed ? (
                <PanelLeftOpen aria-hidden className="size-4" />
              ) : (
                <PanelLeftClose aria-hidden className="size-4" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="right">{toggleLabel}</TooltipContent>
        </Tooltip>
      )}
    </nav>
  );
}

/** Closes the phone sheet. Beside the Workspace switcher: the rail has no room. */
export function SidebarSheetClose() {
  const t = useTranslations("App.Sidebar");
  if (!useSidebar().isMobile) return null;

  return (
    <SheetClose asChild>
      <Button
        variant="ghost"
        size="icon"
        className="hover:bg-sidebar-hover hover:text-sidebar-accent-foreground size-11 shrink-0"
        aria-label={t("hide")}
      >
        <X aria-hidden />
      </Button>
    </SheetClose>
  );
}

interface RailDestinationLinkProps
  extends Omit<ComponentProps<typeof RestingIntentLink>, "href"> {
  group: SidebarSection;
  scope: SidebarDestinationScope;
  visible: readonly SidebarDestination[];
  current: SidebarDestination | undefined;
  pathname: string;
  hrefFor: (href: string) => string;
}

function RailDestinationLink({
  group,
  scope,
  visible,
  current,
  pathname,
  hrefFor,
  ...props
}: RailDestinationLinkProps) {
  const remembered = useSyncExternalStore(
    subscribeSidebarDestination,
    () => readSidebarDestination(scope, group),
    () => null,
  );
  if (group === "chats") {
    return (
      <RestingIntentLink {...props} href={remembered ?? CHAT_WELCOME_PATH} />
    );
  }
  const destination =
    current?.group === group
      ? current
      : resolveSidebarDestination(visible, group, remembered);
  if (!destination) return null;

  return (
    <RestingIntentLink
      {...props}
      href={destinationTarget(destination, hrefFor)}
      prefetchContent={
        destination.prefetchContent === true && pathname !== destination.href
      }
    />
  );
}
