import { GlobalRail } from "@/app/components/sidebar/components/global-rail.client";
import { SidebarEdgeHandle } from "@/app/components/sidebar/components/sidebar-edge-handle.client";
import { LiveChatRoomsProvider } from "@/components/chat/use-live-chat-rooms";
import { AccountNoticeProvider } from "@/contexts/account-notice-provider";
import { NotificationFallbackProvider } from "@/contexts/notification-provider";
import { OrganizationSeatContext } from "@/contexts/organization-seat-context";
import { cn } from "@/lib/utils";
import { AppHeaderFallback } from "./app-header-fallback";
import { AppMobileChrome } from "./app-mobile-chrome.client";
import {
  APP_CONTENT_MD_PT_CLASS,
  APP_MAIN_MOBILE_PT_CLASS,
  APP_PREPROD_STRIP_STYLE,
  APP_SHELL_BELOW_HEADER_MD_MAX_HEIGHT_CLASS,
  APP_SHELL_BELOW_HEADER_MD_MIN_HEIGHT_CLASS,
} from "./app-shell-safe-area";
import { AppSidebarFallback } from "./app-sidebar-fallback";
import { NoticeDialogProvider } from "./notice-dialog-context";
import {
  RailWorkspaceCell,
  SidebarWorkspaceRow,
} from "./workspace-switcher/sidebar-workspace-row";
import { WorkspaceSwitcherSkeleton } from "./workspace-switcher/workspace-switcher-skeleton";

/** Stub session id for Instant Nav Suspense fallback (not a real session). */
const INSTANT_NAV_SHELL_FALLBACK_SESSION_ID = "instant-nav-shell-fallback";

interface AppShellLoadingFrameProps {
  children: React.ReactNode;
  isPreprod?: boolean;
}

export function AppShellLoadingFrame({
  children,
  isPreprod = false,
}: AppShellLoadingFrameProps) {
  return (
    <LiveChatRoomsProvider>
      <SidebarWorkspaceRow
        actions={["search", "new-task"].map((action) => (
          <span
            key={action}
            aria-hidden
            className="bg-muted size-8 shrink-0 animate-pulse rounded-md"
          />
        ))}
      >
        <WorkspaceSwitcherSkeleton placement="sidebar" />
      </SidebarWorkspaceRow>
      <RailWorkspaceCell>
        <WorkspaceSwitcherSkeleton placement="rail" />
      </RailWorkspaceCell>
      <GlobalRail />
      <AppSidebarFallback />
      <SidebarEdgeHandle />
      <div
        className={cn(
          "flex min-w-0 flex-1 overflow-clip",
          APP_CONTENT_MD_PT_CLASS,
        )}
        data-app-content
        style={isPreprod ? APP_PREPROD_STRIP_STYLE : undefined}
      >
        <div
          className="flex min-w-0 flex-1 flex-col overflow-clip"
          data-app-content-inner
        >
          <AppHeaderFallback
            className="px-4 py-3 md:px-4 md:py-0"
            isPreprod={isPreprod}
          />
          <main
            className={cn(
              "app-scrollbar relative flex max-h-dvh min-h-dvh flex-1 flex-col overflow-x-hidden overflow-y-auto p-4 [scrollbar-gutter:stable] md:pt-4",
              APP_MAIN_MOBILE_PT_CLASS,
              APP_SHELL_BELOW_HEADER_MD_MIN_HEIGHT_CLASS,
              APP_SHELL_BELOW_HEADER_MD_MAX_HEIGHT_CLASS,
            )}
            data-app-main
          >
            <div
              className="flex min-h-full flex-1 flex-col overflow-visible"
              data-app-main-inner
            >
              <AccountNoticeProvider
                notice={null}
                sessionId={INSTANT_NAV_SHELL_FALLBACK_SESSION_ID}
              >
                <NotificationFallbackProvider>
                  <OrganizationSeatContext value={false}>
                    <NoticeDialogProvider
                      announcementNotices={[]}
                      legalNotices={[]}
                    >
                      <AppMobileChrome>{children}</AppMobileChrome>
                    </NoticeDialogProvider>
                  </OrganizationSeatContext>
                </NotificationFallbackProvider>
              </AccountNoticeProvider>
            </div>
          </main>
        </div>
      </div>
    </LiveChatRoomsProvider>
  );
}
