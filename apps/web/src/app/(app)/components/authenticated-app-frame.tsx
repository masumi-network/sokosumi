import type { Notice } from "@sokosumi/core-client";
import { hasAdminRole, isOmiBetaUserEmail } from "@sokosumi/utils";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { AuthenticatedRoomCache } from "@/app/chat/components/authenticated-room-cache";
import { HistorySearchDialogProvider } from "@/app/components/history-search-dialog-provider";
import { GlobalRail } from "@/app/components/sidebar/components/global-rail.client";
import { SidebarEdgeHandle } from "@/app/components/sidebar/components/sidebar-edge-handle.client";
import { WorkspaceSwitcherProvider } from "@/app/components/workspace-switcher/workspace-switcher.client";
import { LiveChatRoomsProvider } from "@/components/chat/use-live-chat-rooms";
import { EmergencyDialog } from "@/components/emergency-dialog/emergency-dialog";
import { ImpersonationBanner } from "@/components/impersonation/impersonation-banner";
import { WarmLikelyPages } from "@/components/warm-likely-pages.client";
import { AccountNoticeProvider } from "@/contexts/account-notice-provider";
import { CoreNetworkProvider } from "@/contexts/core-network-context";
import { NotificationProvider } from "@/contexts/notification-provider";
import { OrgPresenceProvider } from "@/contexts/org-presence-provider";
import { OrganizationSeatContext } from "@/contexts/organization-seat-context";
import { SocialProviderAvailabilityProvider } from "@/contexts/social-provider-availability-context";
import { getRequestPath, signInRedirectPath } from "@/lib/auth/auth.server";
import { readRenderRouteSession } from "@/lib/auth/route-session";
import { coreClient } from "@/lib/clients/core.client";
import { PREPROD, readNetworkChoice } from "@/lib/network/network-choice";
import { getRequestNetwork } from "@/lib/network/request-network.server";
import { isNewsletterEnabled } from "@/lib/newsletter-access.server";
import { mailboxService } from "@/lib/services/mailbox.service";
import { organizationSeatService } from "@/lib/services/organization-seat.service";
import { userService } from "@/lib/services/user.service";
import { cn } from "@/lib/utils";
import {
  isWorkspaceReady,
  needsWorkspaceChoice,
  workspaceAccessFrom,
  workspaceChoicePath,
  workspaceGatePath,
} from "@/lib/workspace-gate";
import { AccountNoticeToast } from "./account-notice-toast.client";
import { ActivityProvider } from "./activity/activity-widget";
import { AppMobileChrome } from "./app-mobile-chrome.client";
import AppShellOverlays from "./app-shell-overlays";
import {
  APP_CONTENT_MD_PT_CLASS,
  APP_MAIN_MOBILE_PT_CLASS,
  APP_MAIN_MOBILE_SCROLL_PT_CLASS,
  APP_PREPROD_STRIP_STYLE,
  APP_SHELL_BELOW_HEADER_MD_MAX_HEIGHT_CLASS,
  APP_SHELL_BELOW_HEADER_MD_MIN_HEIGHT_CLASS,
} from "./app-shell-safe-area";
import { AuthSessionHydrator } from "./auth-session-hydrator.client";
import {
  CoreNetworkHydrator,
  NetworkSync,
} from "./core-network-hydrator.client";
import { CoreUnavailableNotice } from "./core-unavailable-notice.client";
import Header from "./header";
import { NetworkSwitchPrompt } from "./network-switch-prompt.client";
import { NewTaskWizardProvider } from "./new-task-wizard-provider";
import { NoticeDialogProvider } from "./notice-dialog-context";
import { NotificationToaster } from "./notification-toaster.client";
import PrivateCachedAppSidebar from "./private-cached-app-sidebar";
import {
  type BadgeCampaignSummary,
  FeatureBadgesProvider,
} from "./sidebar/components/feature-badges";
import { MailboxUnreadProvider } from "./sidebar/components/mailbox-unread.client";
import { SidebarNewTaskButton } from "./sidebar/components/sidebar-new-task-button.client";
import { SidebarSearchButton } from "./sidebar/components/sidebar-search-button.client";
import SidebarDeferredAccount, {
  SidebarAccountChipFallback,
} from "./sidebar-deferred-account";
import { SkipToContentLink } from "./skip-to-content-link.client";
import {
  RailWorkspaceCell,
  SidebarAccountRow,
  SidebarWorkspaceRow,
} from "./workspace-switcher/sidebar-workspace-row";
import WorkspaceSwitcherMenu from "./workspace-switcher/workspace-switcher-menu.client";

const EMPTY_NOTICES: Notice[] = [];

/** Never rejects: a Core failure costs the sidebar its New badges, not its nav. */
function loadBadgeCampaigns(): Promise<BadgeCampaignSummary[]> {
  return coreClient.getMyBadgeCampaigns().catch((error: unknown) => {
    console.error("Failed to load badge campaigns for the sidebar", error);
    return [];
  });
}

interface AuthenticatedAppFrameProps {
  children: React.ReactNode;
}

export default async function AuthenticatedAppFrame({
  children,
}: AuthenticatedAppFrameProps) {
  // Request time only: a runtime prefetch must not keep a Core outage (or
  // the session it read) in the browser, and the rest reads Core uncached.
  await connection();
  // Both reads authenticate from the cookie, so the Workspaces read runs
  // beside the session read. Each is the request's one read: the page's
  // private caches share it.
  const workspacesRead = userService.getRenderWorkspaces().then(
    (data) => ({ data }),
    (error: unknown) => ({ error }),
  );
  const sessionRead = await readRenderRouteSession();
  if (sessionRead.status === "unavailable") {
    return <CoreUnavailableNotice />;
  }
  if (sessionRead.status === "signedOut") {
    redirect(await signInRedirectPath());
  }
  const session = sessionRead.session;
  const activeOrganizationId = session.session.activeOrganizationId ?? null;
  // Neither read needs the workspace gate's answer, so both start beside it.
  // The seat gate is a single read the frame already has to finish before it
  // paints nav. Newsletter's workspace availability resolves alongside it.
  const hasAssignedSeatRead = organizationSeatService
    .hasAssignedSeat(activeOrganizationId)
    .catch((error) => {
      console.error("Failed to resolve assigned organization seat", error);
      return activeOrganizationId == null;
    });
  const newsletterEnabledRead = isNewsletterEnabled();
  const mailboxesRead = mailboxService.navigation();

  // Workspace gate is the only access decision for product chrome — not
  // `onboardingCompleted`. Fail closed: not-ready or a failed workspaces read → gate
  // (gate page distinguishes identity vs temporary load failure for the user).
  let workspaceGate: string | null = null;
  const workspacesResult = await workspacesRead;
  if ("error" in workspacesResult) {
    console.error(
      "Failed to load workspace access for app frame",
      workspacesResult.error,
    );
  } else {
    workspaceGate = workspaceAccessFrom(workspacesResult.data).gate;
  }
  if (!isWorkspaceReady(workspaceGate)) {
    redirect(workspaceGatePath(await getRequestPath()));
  }

  const adminMenuEnabled = hasAdminRole(
    (session.user as typeof session.user & { role?: string | null }).role,
  );

  // One Core read (ADR 0051, cached per request): the Workspace switcher's
  // list and the active workspace's social providers.
  const workspaces =
    "data" in workspacesResult ? workspacesResult.data.workspaces : [];
  if (needsWorkspaceChoice(workspaces, activeOrganizationId)) {
    redirect(workspaceChoicePath(await getRequestPath()));
  }
  const activeWorkspace = workspaces.find(
    (workspace) => workspace.organizationId === activeOrganizationId,
  );
  const enabledSocialProviders = activeWorkspace?.enabledSocialProviders ?? [];
  // The Company rows that are the owner's and admins' (ADR 0088).
  const companyManage =
    activeWorkspace?.role === "owner" || activeWorkspace?.role === "admin";
  const omiBetaEnabled = isOmiBetaUserEmail(session.user.email);
  const [hasAssignedSeat, newsletterEnabled, mailboxes] = await Promise.all([
    hasAssignedSeatRead,
    newsletterEnabledRead,
    mailboxesRead,
  ]);

  const requestNetwork = await getRequestNetwork();
  const isPreprod = requestNetwork.network === PREPROD;
  const syncNetwork = activeWorkspace?.canUsePreprod === true;
  const receivedWorkspaceId = syncNetwork
    ? (readNetworkChoice((await headers()).get("cookie"))?.workspaceId ?? null)
    : null;

  // AuthSessionHydrator must be an earlier sibling, not a wrapper.
  // Wrapping chrome would flush Header/Drive layout effects first.
  return (
    <CoreNetworkProvider network={requestNetwork.network}>
      <SkipToContentLink />
      <AuthSessionHydrator session={session} />
      {requestNetwork.workspaceId ? (
        <CoreNetworkHydrator workspaceId={requestNetwork.workspaceId} />
      ) : null}
      {syncNetwork ? (
        <NetworkSync receivedWorkspaceId={receivedWorkspaceId} />
      ) : null}
      {syncNetwork ? (
        <Suspense fallback={null}>
          <NetworkSwitchPrompt />
        </Suspense>
      ) : null}
      <LiveChatRoomsProvider>
        <OrganizationSeatContext value={hasAssignedSeat}>
          <NotificationProvider
            key={session.user.id}
            userId={session.user.id}
            organizationId={activeOrganizationId}
            sessionId={session.session.id}
            sessionCreatedAt={new Date(session.session.createdAt).getTime()}
          >
            <OrgPresenceProvider organizationId={activeOrganizationId}>
              <AccountNoticeProvider
                notice={null}
                sessionId={session.session.id}
              >
                <NoticeDialogProvider
                  legalNotices={EMPTY_NOTICES}
                  announcementNotices={EMPTY_NOTICES}
                >
                  <NotificationToaster />
                  <AccountNoticeToast />
                  {/* Sidebar "New Task" opens the wizard in place, so the
                  provider wraps sidebar and content; Search's "Mention in
                  a new Task" opens it too, so it wraps Search as well. */}
                  <NewTaskWizardProvider>
                    <HistorySearchDialogProvider
                      activeOrganizationId={activeOrganizationId}
                      currentUserId={session.user.id}
                    >
                      <AuthenticatedRoomCache
                        currentUserId={session.user.id}
                        workspaceId={activeOrganizationId}
                      >
                        {/* The sidebar header and the phone's top bar each
                          place a switcher trigger; this owns what is behind
                          them, once. */}
                        <WorkspaceSwitcherProvider
                          sessionUser={session.user}
                          workspaces={workspaces}
                          activeOrganizationId={activeOrganizationId}
                        >
                          <FeatureBadgesProvider
                            userId={session.user.id}
                            campaigns={loadBadgeCampaigns()}
                          >
                            <MailboxUnreadProvider
                              scope={{
                                userId: session.user.id,
                                organizationId: activeOrganizationId,
                              }}
                              mailboxes={mailboxes}
                            >
                              <SidebarWorkspaceRow
                                actions={
                                  <>
                                    <SidebarSearchButton />
                                    <SidebarNewTaskButton mobile={false} />
                                  </>
                                }
                              >
                                <WorkspaceSwitcherMenu placement="sidebar" />
                              </SidebarWorkspaceRow>
                              <RailWorkspaceCell>
                                <WorkspaceSwitcherMenu placement="rail" />
                              </RailWorkspaceCell>
                              <SidebarAccountRow>
                                <Suspense
                                  fallback={<SidebarAccountChipFallback />}
                                >
                                  <SidebarDeferredAccount
                                    sessionUser={session.user}
                                    activeOrganizationId={activeOrganizationId}
                                    adminMenuEnabled={adminMenuEnabled}
                                  />
                                </Suspense>
                              </SidebarAccountRow>
                              <GlobalRail
                                scope={{
                                  userId: session.user.id,
                                  organizationId: activeOrganizationId,
                                }}
                                newsletterEnabled={newsletterEnabled}
                                companyManage={companyManage}
                                omiBetaEnabled={omiBetaEnabled}
                                mailboxes={mailboxes}
                              />
                              <PrivateCachedAppSidebar
                                sessionUser={session.user}
                                activeOrganizationId={activeOrganizationId}
                                newsletterEnabled={newsletterEnabled}
                                companyManage={companyManage}
                                omiBetaEnabled={omiBetaEnabled}
                                mailboxes={mailboxes}
                              />
                              {/* Right after the sidebar: it follows the sidebar's
                          `data-state` as its peer. */}
                              <SidebarEdgeHandle />
                              <Suspense fallback={null}>
                                <AppShellOverlays />
                              </Suspense>
                              {/* Reads the project scope from the URL's search
                            params, which wait for the request. */}
                              <Suspense fallback={null}>
                                <WarmLikelyPages />
                              </Suspense>
                              <div
                                className={cn(
                                  "flex min-w-0 flex-1 overflow-clip",
                                  APP_CONTENT_MD_PT_CLASS,
                                )}
                                data-app-content
                                style={
                                  isPreprod
                                    ? APP_PREPROD_STRIP_STYLE
                                    : undefined
                                }
                              >
                                <div
                                  className="flex min-w-0 flex-1 flex-col overflow-clip"
                                  data-app-content-inner
                                >
                                  <ImpersonationBanner
                                    name={session.user.name}
                                    email={session.user.email}
                                    impersonatedBy={
                                      session.session.impersonatedBy ?? null
                                    }
                                  />
                                  <Header
                                    // Horizontal pad only on md: vertical py would fight the
                                    // shared h-16 hairline with SidebarHeader.
                                    className="px-4 py-3 md:px-4 md:py-0"
                                    isPreprod={isPreprod}
                                  />
                                  <main
                                    id="main-content"
                                    tabIndex={-1}
                                    className={cn(
                                      // p-4 is the app's single horizontal gutter. Pages must not add one
                                      // of their own: a rule that spans the view escapes exactly this
                                      // much, so a second level of padding leaves it short.
                                      //
                                      // scrollbar-gutter: stable reserves the scrollbar's width whether
                                      // or not it is showing. Without it this scroll container takes that
                                      // width out of the content box on the right only, and every
                                      // full-bleed rule stops further from the right edge than the left.
                                      "app-scrollbar relative flex max-h-dvh min-h-dvh flex-1 flex-col overflow-x-hidden overflow-y-auto p-4 [scrollbar-gutter:stable] outline-hidden md:pt-4",
                                      APP_MAIN_MOBILE_PT_CLASS,
                                      APP_MAIN_MOBILE_SCROLL_PT_CLASS,
                                      APP_SHELL_BELOW_HEADER_MD_MIN_HEIGHT_CLASS,
                                      APP_SHELL_BELOW_HEADER_MD_MAX_HEIGHT_CLASS,
                                    )}
                                    data-app-main
                                  >
                                    <EmergencyDialog />
                                    <div
                                      className="flex min-h-full flex-1 flex-col overflow-visible"
                                      data-app-main-inner
                                    >
                                      <SocialProviderAvailabilityProvider
                                        enabledProviders={
                                          enabledSocialProviders
                                        }
                                      >
                                        <ActivityProvider>
                                          <AppMobileChrome>
                                            {children}
                                          </AppMobileChrome>
                                        </ActivityProvider>
                                      </SocialProviderAvailabilityProvider>
                                    </div>
                                  </main>
                                </div>
                              </div>
                            </MailboxUnreadProvider>
                          </FeatureBadgesProvider>
                        </WorkspaceSwitcherProvider>
                      </AuthenticatedRoomCache>
                    </HistorySearchDialogProvider>
                  </NewTaskWizardProvider>
                </NoticeDialogProvider>
              </AccountNoticeProvider>
            </OrgPresenceProvider>
          </NotificationProvider>
        </OrganizationSeatContext>
      </LiveChatRoomsProvider>
    </CoreNetworkProvider>
  );
}
