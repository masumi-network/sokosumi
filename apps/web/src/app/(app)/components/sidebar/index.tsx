import type { GetUsersByIdCreditsResponse } from "@sokosumi/core-client";
import { type ReactNode, Suspense } from "react";
import { resolveLowCreditsBillingPath } from "@/app/components/account-notice-state";
import { SidebarProjectScope } from "@/app/components/project-scope/sidebar-project-scope";
import { SidebarWorkspaceRow } from "@/app/components/workspace-switcher/sidebar-workspace-row";
import {
  Sidebar as ShadcnSidebar,
  SidebarContent,
  SidebarFooter,
} from "@/components/ui/sidebar";
import { SIDEBAR_PROJECT_SCOPED_CLASS } from "@/components/ui/sidebar-classes";
import type { MailboxNavigation } from "@/lib/services/mailbox.service";
import type { CreditUsage } from "@/lib/types/credit";

import type { CreditWalletScope } from "./components/account-summary-types";

import AnnouncementCards from "./components/announcement-cards";
import { GlobalRail, SidebarSheetClose } from "./components/global-rail.client";
import MenuItems from "./components/menu-items";
import { SidebarContextPanel } from "./components/sidebar-context-panel";

export type SidebarCreditsSubscription =
  GetUsersByIdCreditsResponse["data"]["subscription"];

/**
 * Subscription-period usage only exists once a paid period grants credits; the
 * free plan has no allowance to draw down, so the chip hides the bar entirely.
 */
export function resolveCreditUsage(
  subscription: SidebarCreditsSubscription | null,
): CreditUsage | null {
  const subscriptionCredits = subscription?.credits ?? null;
  if (!subscriptionCredits || subscriptionCredits.total <= 0) {
    return null;
  }

  const total = Math.max(subscriptionCredits.total, 0);
  const used = Math.min(Math.max(subscriptionCredits.used, 0), total);

  return {
    percentageUsed: Math.min(Math.max((used / total) * 100, 0), 100),
    remaining: Math.max(subscriptionCredits.remaining, 0),
    total,
    used,
  };
}

export interface AccountCreditsChrome {
  currentPlan: string;
  planForLabel: string | null;
  buyCreditsPath: string;
  currentTimestampMs: number;
  subscriptionPeriodEndMs: number | null;
  totalCredits: number | null;
  extraCredits: number | null;
  creditUsage: CreditUsage | null;
  creditScope: CreditWalletScope | null;
}

/** Shared header/sidebar mapping from a credits Core payload. */
export function mapAccountCreditsChrome(
  creditsResult: GetUsersByIdCreditsResponse | null,
): AccountCreditsChrome {
  const payload = creditsResult?.data ?? null;
  const subscription = payload?.subscription ?? null;
  const currentPlan = subscription?.plan ?? "free";
  const planForLabel = payload === null ? null : currentPlan;
  const subscriptionPeriodEnd = subscription?.periodEnd ?? null;

  return {
    currentPlan,
    planForLabel,
    buyCreditsPath: resolveLowCreditsBillingPath(currentPlan),
    currentTimestampMs: creditsResult?.meta?.timestamp
      ? new Date(creditsResult.meta.timestamp).getTime()
      : 0,
    subscriptionPeriodEndMs: subscriptionPeriodEnd
      ? new Date(subscriptionPeriodEnd).getTime()
      : null,
    totalCredits: payload?.spendable ?? null,
    extraCredits: payload?.extra.credits.remaining ?? null,
    creditUsage: resolveCreditUsage(subscription),
    creditScope: payload?.scope ?? null,
  };
}

interface SidebarProps {
  workspaceSwitcher: ReactNode;
  chatList: ReactNode;
  newsletterEnabled: boolean;
  companyManage: boolean;
  omiBetaEnabled?: boolean;
  mailboxes?: MailboxNavigation;
}

export default function Sidebar({
  workspaceSwitcher,
  chatList,
  newsletterEnabled,
  companyManage,
  omiBetaEnabled = false,
  mailboxes,
}: SidebarProps) {
  return (
    <ShadcnSidebar
      mobileTriggerId="app-sidebar-toggle"
      className="md:top-16 md:h-[calc(100dvh-4rem)] md:left-(--app-rail-width) md:group-data-[collapsible=offcanvas]:left-[calc(var(--app-rail-width)-var(--sidebar-width))]"
    >
      <SidebarWorkspaceRow mobile actions={<SidebarSheetClose />}>
        {workspaceSwitcher}
      </SidebarWorkspaceRow>
      <GlobalRail
        mobile
        newsletterEnabled={newsletterEnabled}
        companyManage={companyManage}
        omiBetaEnabled={omiBetaEnabled}
        mailboxes={mailboxes}
      />
      <SidebarContent className="min-h-0 w-full flex-1">
        {/* Grow with nav content (no min-h-0 shrink) so SidebarContent can scroll. */}
        <div className="flex w-full flex-col gap-0">
          <SidebarContextPanel chats={chatList}>
            {/* The project scope titles the nav groups it scopes; the chat
              area after them is outside it. */}
            <Suspense fallback={null}>
              <SidebarProjectScope />
            </Suspense>
            <div className={SIDEBAR_PROJECT_SCOPED_CLASS}>
              <MenuItems
                newsletterEnabled={newsletterEnabled}
                companyManage={companyManage}
                omiBetaEnabled={omiBetaEnabled}
                mailboxes={mailboxes}
              />
            </div>
          </SidebarContextPanel>
        </div>
      </SidebarContent>
      {/*
        The hairline is the twin of SidebarHeader's `border-b`: without it the
        scroll region runs straight into the account chip, and at the scroll
        position where a DM row lands flush against it the chip reads as one
        more room. It marks the footer as chrome.
      */}
      <SidebarFooter className="border-sidebar-border relative mt-auto shrink-0 gap-0 p-0">
        <AnnouncementCards />
        {/* Zero padding on `SidebarFooter` so its height matches the fixed
            `h-12` `SidebarAccountRow` at the bottom of the rail and sidebar
            without leaving an empty band above the account row hairline. */}
        <div aria-hidden className="hidden h-12 md:block" />
      </SidebarFooter>
    </ShadcnSidebar>
  );
}
