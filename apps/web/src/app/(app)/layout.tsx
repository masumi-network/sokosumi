import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { OtherWorkspaceRoomsLive } from "@/components/chat/use-other-workspace-rooms";
import { PreprodStatusGate } from "@/components/network/preprod-outage-banner.client";
import { SidebarProvider } from "@/components/ui/sidebar";
import QueryProvider from "@/contexts/query-provider";
import { ClientMessageBoundary } from "@/i18n/client-message-boundary";
import { APP_SHELL_MESSAGE_PATHS } from "@/i18n/message-namespaces";
import { PREPROD } from "@/lib/network/network-choice";
import { getRequestNetwork } from "@/lib/network/request-network.server";

import { AppShellLoadingFrame } from "./components/app-shell-loading-frame";
import { AuthSessionGuard } from "./components/auth-session-guard";
import AuthenticatedAppFrame from "./components/authenticated-app-frame";
import { SidebarPanelProvider } from "./components/sidebar/components/sidebar-context-panel";
import { SidebarBootScript } from "./components/sidebar-boot-script";

interface AppLayoutProps {
  children: React.ReactNode;
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Metadata");

  return {
    title: {
      default: t("Title.default"),
      template: t("Title.template"),
    },
    description: t("description"),
  };
}

export default async function AppLayout({ children }: AppLayoutProps) {
  const { network, status } = await getRequestNetwork();
  if (status === "stale" || status === "unavailable") {
    return (
      <ClientMessageBoundary paths={APP_SHELL_MESSAGE_PATHS}>
        <PreprodStatusGate status={status} />
      </ClientMessageBoundary>
    );
  }
  const isPreprod = network === PREPROD;

  return (
    <ClientMessageBoundary paths={APP_SHELL_MESSAGE_PATHS}>
      <QueryProvider>
        <AuthSessionGuard>
          <OtherWorkspaceRoomsLive />
          {/* Applies the hidden-sidebar preference to the streamed shell before
            paint; SidebarProvider takes over at hydration. */}
          <SidebarBootScript />
          <SidebarProvider
            // Sidebar cookie preference is restored client-side (boot script
            // before paint, SidebarProvider at hydration); this layout awaits
            // only the request's Network decision, a cookie read with no Core
            // call on Mainnet.
            defaultOpen
            data-app-shell
            className="flex max-w-svw overflow-clip [--app-rail-width:calc(var(--spacing)*18)] in-data-rail-collapsed:[--app-rail-width:calc(var(--spacing)*12)]"
          >
            {/* AuthenticatedAppFrame owns the session + workspace gate; the
              shell skeleton is the only fallback, so no blank frame. */}
            <SidebarPanelProvider>
              <Suspense
                fallback={
                  <AppShellLoadingFrame isPreprod={isPreprod}>
                    {children}
                  </AppShellLoadingFrame>
                }
              >
                <AuthenticatedAppFrame>{children}</AuthenticatedAppFrame>
              </Suspense>
            </SidebarPanelProvider>
          </SidebarProvider>
        </AuthSessionGuard>
      </QueryProvider>
    </ClientMessageBoundary>
  );
}
