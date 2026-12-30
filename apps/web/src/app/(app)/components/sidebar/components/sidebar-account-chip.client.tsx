"use client";

import { resolveAccountDisplayName } from "@sokosumi/utils";
import gravatarUrl from "gravatar-url";
import { AlertTriangle } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import type { ReactElement } from "react";
import {
  WORKSPACE_SWITCHER_AVATAR_CLASS,
  WORKSPACE_SWITCHER_NAME_CLASS,
  WORKSPACE_SWITCHER_ROW_CLASS,
  WorkspaceSwitcherArrows,
} from "@/app/components/workspace-switcher/workspace-switcher-skeleton";
import { PresenceDot } from "@/components/chat/presence-dot";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useSidebar } from "@/components/ui/sidebar";
import { SIDEBAR_CONTROL_INTERACTION_CLASS } from "@/components/ui/sidebar-classes";
import { useCoreNetwork } from "@/contexts/core-network-context";
import { useSelfPresence } from "@/hooks/effects/use-self-presence";
import { PREPROD } from "@/lib/network/network-choice";
import { cn } from "@/lib/utils";
import { getInitials } from "@/lib/utils/text";
import {
  ACCOUNT_SUMMARY_POPOVER_CONTENT_CLASS,
  isLowCreditsBalance,
  resolveAccountCreditsLabel,
  resolveAccountSummaryLabel,
} from "./account-summary-labels";
import { AccountSummaryMenu } from "./account-summary-menu.client";
import type {
  AccountAdminSettingsChrome,
  AccountSummaryCreditProps,
  AccountSummaryIdentityProps,
} from "./account-summary-types";
import { useAccountSummaryOpenState } from "./use-account-summary-open-state";

const GRAVATAR_SIZE = 80;

export interface SidebarAccountChipProps
  extends AccountSummaryCreditProps,
    AccountSummaryIdentityProps {
  adminSettingsChrome: AccountAdminSettingsChrome;
}

/**
 * Desktop sidebar account/credits control. Mobile uses the Menu tab/page
 * for account actions, so this returns null on mobile.
 *
 * Open state lives in the desktop-only child so mobile unmount drops it and
 * remount on desktop starts closed (no local-state reset Effect).
 */
export function SidebarAccountChip(
  props: SidebarAccountChipProps,
): ReactElement | null {
  const { isMobile } = useSidebar();
  if (isMobile) {
    return null;
  }

  return <SidebarAccountChipDesktop {...props} />;
}

function SidebarAccountChipDesktop({
  sessionUser,
  planName,
  totalCredits,
  extraCredits,
  creditUsage,
  subscriptionPeriodEndMs,
  currentTimestampMs,
  lowCreditsThreshold,
  buyCreditsLabel,
  buyCreditsPath,
  adminSettingsChrome,
}: SidebarAccountChipProps): ReactElement {
  const t = useTranslations("App.Sidebar.Account");
  const tBilling = useTranslations("App.Billing");
  const tPresence = useTranslations("App.Channels.Presence");
  const format = useFormatter();
  const presence = useSelfPresence();
  const isPreprod = useCoreNetwork() === PREPROD;
  const { isOpen, menuInstance, handleOpenChange, closeMenu } =
    useAccountSummaryOpenState();

  const displayName = resolveAccountDisplayName(
    sessionUser.name,
    sessionUser.email,
  );
  const presenceLabel = tPresence(presence);
  const credits = isPreprod ? null : totalCredits;
  const creditsLabel = resolveAccountCreditsLabel(credits, (value) =>
    tBilling("balanceCreditsLabel", { credits: value }),
  );
  // At a glance: "943.5K credits", cut rather than rounded up, so the chip
  // never shows more than the account holds. The exact figure stays in the
  // accessible name.
  const compactCreditsLabel = resolveAccountCreditsLabel(credits, (value) =>
    t("compactCredits", {
      count: value,
      credits: format.number(value, {
        notation: "compact",
        maximumFractionDigits: 1,
        roundingMode: "trunc",
      }),
    }),
  );
  const isLowCredits = isLowCreditsBalance(credits, lowCreditsThreshold);
  const summary = isPreprod
    ? (planName ?? "Preprod")
    : resolveAccountSummaryLabel({
        planName,
        creditsLabel,
        planAndCredits: (plan, value) =>
          t("planAndCredits", { plan, credits: value }),
        detailsUnavailable: t("detailsUnavailable"),
      });

  // The organization switcher's row, from the top of the sidebar: one 32 px
  // pill, a 20 px face, the name, then what is left of the account.
  const trigger = (
    <button
      type="button"
      aria-label={t("openSummary", {
        name: displayName,
        presence: presenceLabel,
        summary,
      })}
      className={cn(
        WORKSPACE_SWITCHER_ROW_CLASS,
        SIDEBAR_CONTROL_INTERACTION_CLASS,
        "text-foreground press w-full cursor-pointer rounded-full transition-[opacity,background-color] md:sidebar-hidden:w-auto md:sidebar-hidden:px-1.5",
      )}
    >
      <span className="relative shrink-0">
        <Avatar className={WORKSPACE_SWITCHER_AVATAR_CLASS}>
          <AvatarImage
            src={
              sessionUser.image ??
              gravatarUrl(sessionUser.email, {
                size: GRAVATAR_SIZE,
                default: "404",
              })
            }
            alt=""
          />
          <AvatarFallback className="bg-sidebar-accent text-muted-foreground text-2xs font-medium">
            {getInitials(displayName)}
          </AvatarFallback>
        </Avatar>
        <PresenceDot
          presence={presence}
          ground="sidebar"
          className="absolute -right-0.5 -bottom-0.5"
          title={presenceLabel}
        />
      </span>
      <span
        className={cn(
          WORKSPACE_SWITCHER_NAME_CLASS,
          "flex-1 md:sidebar-hidden:hidden",
        )}
      >
        {displayName}
      </span>
      {!isPreprod ? (
        <span
          className={cn(
            "flex shrink-0 items-center gap-1 text-xs md:sidebar-hidden:hidden",
            isLowCredits ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {isLowCredits ? (
            <AlertTriangle className="size-3 shrink-0" aria-hidden />
          ) : null}
          <span className="tabular-nums">
            {compactCreditsLabel ?? t("detailsUnavailable")}
          </span>
        </span>
      ) : null}
      <span className="md:sidebar-hidden:hidden">
        <WorkspaceSwitcherArrows placement="sidebar" />
      </span>
    </button>
  );

  return (
    <Popover open={isOpen} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        container={null}
        className={ACCOUNT_SUMMARY_POPOVER_CONTENT_CLASS}
      >
        <AccountSummaryMenu
          key={menuInstance}
          sessionUser={sessionUser}
          planName={planName}
          totalCredits={totalCredits}
          extraCredits={extraCredits}
          creditUsage={creditUsage}
          subscriptionPeriodEndMs={subscriptionPeriodEndMs}
          currentTimestampMs={currentTimestampMs}
          lowCreditsThreshold={lowCreditsThreshold}
          buyCreditsLabel={buyCreditsLabel}
          buyCreditsPath={buyCreditsPath}
          adminSettingsChrome={adminSettingsChrome}
          onRequestClose={closeMenu}
        />
      </PopoverContent>
    </Popover>
  );
}
