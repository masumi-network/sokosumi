"use client";

import { resolveAccountDisplayName, type SessionUser } from "@sokosumi/utils";
import {
  AudioLines,
  Binoculars,
  Bot,
  CalendarDays,
  Clapperboard,
  Code2,
  Coins,
  HardDrive,
  History,
  ImagePlus,
  LifeBuoy,
  LogOut,
  Mail,
  Megaphone,
  Repeat,
  Scale,
  SearchCheck,
  Share2,
  ShieldCheck,
  Users,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type ComponentProps, type ReactElement } from "react";
import { withYouEntry } from "@/app/components/mobile-app-chrome";
import {
  MobileStackedMenuGroup,
  MobileStackedMenuLink,
} from "@/app/components/mobile-stacked-menu/mobile-stacked-menu";
import { useProjectScope } from "@/app/components/project-scope/use-project-scope";
import { getAccountNavItems } from "@/app/components/sidebar/components/account-menu-config";
import type {
  AccountAdminSettingsChrome,
  AccountSummaryCreditProps,
} from "@/app/components/sidebar/components/account-summary-types";
import { CreditsCycleOverview } from "@/app/components/sidebar/components/credits-cycle-overview.client";
import { TASK_SCHEDULES_PATH } from "@/app/tasks/utils/task-schedule-view";
import {
  YOU_DEVELOPER_PATH,
  YOU_HELP_PATH,
  YOU_LEGAL_PATH,
} from "@/app/you/you-submenu-paths";
import { PresenceDot } from "@/components/chat/presence-dot";
import { useGlobalModalsContext } from "@/components/modals/global-modals-context";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { useSelfPresence } from "@/hooks/effects/use-self-presence";
import { getInitials } from "@/lib/utils/text";

const ADMIN_HREF = "/admin";
const AGENTS_HREF = "/agents";
const CONTACTS_HREF = "/contacts";
const TIKTOK_STUDIO_HREF = "/tiktok-studio";
const DRIVE_HREF = "/drive";
const HISTORY_HREF = "/history";
const STUDIO_HREF = "/studio";
const SOCIAL_HREF = "/social";
const SEO_HREF = "/seo";
const ADS_HREF = "/ads";

export interface YouPageClientProps extends AccountSummaryCreditProps {
  sessionUser: SessionUser;
  adminSettingsChrome: AccountAdminSettingsChrome;
  newsletterEnabled?: boolean;
  omiBetaEnabled?: boolean;
}

export function YouPageClient({
  sessionUser,
  planName,
  extraCredits,
  creditUsage,
  subscriptionPeriodEndMs,
  currentTimestampMs,
  buyCreditsLabel,
  buyCreditsPath,
  adminSettingsChrome,
  newsletterEnabled = false,
  omiBetaEnabled = false,
}: YouPageClientProps): ReactElement {
  const t = useTranslations("App.Sidebar.Account");
  const tCredit = useTranslations("Components.UserAvatar");
  const tPresence = useTranslations("App.Channels.Presence");
  const tMenu = useTranslations("App.Sidebar.Content.MenuItems");
  const tYou = useTranslations("App.You.Metadata");
  const { showLogoutModal } = useGlobalModalsContext();
  const router = useRouter();
  const presence = useSelfPresence();
  const { hrefFor } = useProjectScope();

  const displayName = resolveAccountDisplayName(
    sessionUser.name,
    sessionUser.email,
  );
  const presenceLabel = tPresence(presence);

  const accountNavItems = getAccountNavItems({
    activeOrganizationId: adminSettingsChrome.activeOrganizationId,
    members: adminSettingsChrome.members,
  });

  function handleLogout() {
    showLogoutModal({ id: sessionUser.id, email: sessionUser.email });
  }

  function getAccountItemLabel(translationKey: string): string {
    // The header bell is the inbox, "Notifications"; this row opens settings.
    if (translationKey === "notifications") {
      return tCredit("notificationSettings");
    }
    return tCredit(
      translationKey as "account" | "billing" | "connections" | "organization",
    );
  }

  return (
    <div className="w-full pb-6 md:pb-8" data-testid="you-page">
      <div className="space-y-6">
        <header className="flex items-start gap-4">
          <YouPageAvatar sessionUser={sessionUser} displayName={displayName} />
          <div className="min-w-0 flex-1 space-y-1">
            <h1 className="truncate text-xl leading-tight font-semibold">
              {displayName}
            </h1>
            <p className="text-muted-foreground truncate text-sm">
              {sessionUser.email}
            </p>
            <div
              className="flex items-center gap-2"
              data-testid="you-status-plan"
            >
              <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
                <PresenceDot
                  presence={presence}
                  className="size-2 shrink-0 border-0"
                />
                {presenceLabel}
              </span>
              {planName !== null ? (
                <span className="bg-muted rounded-full px-2 py-0.5 text-2xs font-medium">
                  <span className="sr-only">{`${t("planLabel")}: `}</span>
                  {planName}
                </span>
              ) : null}
            </div>
          </div>
        </header>

        <section
          className="space-y-4"
          aria-labelledby={
            (extraCredits !== null && extraCredits > 0) || creditUsage !== null
              ? "you-credits-heading"
              : undefined
          }
        >
          <CreditsCycleOverview
            creditUsage={creditUsage}
            extraCredits={extraCredits}
            subscriptionPeriodEndMs={subscriptionPeriodEndMs}
            currentTimestampMs={currentTimestampMs}
            headingId="you-credits-heading"
          />
          <Button
            type="button"
            size="sm"
            onClick={() => router.push(buyCreditsPath)}
            className="h-11 w-full justify-center gap-1.5 md:h-8"
            data-testid="you-buy-credits"
          >
            <Coins className="size-4 shrink-0" aria-hidden />
            {buyCreditsLabel}
          </Button>
        </section>

        <nav aria-label={tYou("title")} className="space-y-6">
          <MobileStackedMenuGroup>
            <YouRowLink
              href={HISTORY_HREF}
              icon={<History className="size-4 shrink-0" aria-hidden />}
              label={tMenu("history")}
              testId="you-history"
            />
          </MobileStackedMenuGroup>

          <MobileStackedMenuGroup>
            {/* The sidebar's Agents, TikTok Studio and Contacts rows: phones
                have no other way in. */}
            <YouRowLink
              href={AGENTS_HREF}
              icon={<Bot className="size-4 shrink-0" aria-hidden />}
              label={tMenu("exploreAgents")}
              testId="you-agents"
            />
            <YouRowLink
              href={TASK_SCHEDULES_PATH}
              icon={<Repeat className="size-4 shrink-0" aria-hidden />}
              label={tMenu("schedules")}
              testId="you-schedules"
            />
            {/* The sidebar's Calendar row: phones have no other way in. */}
            <YouRowLink
              href="/calendar"
              icon={<CalendarDays className="size-4 shrink-0" aria-hidden />}
              label={tMenu("calendarPage")}
              testId="you-calendar"
            />
            <YouRowLink
              href={STUDIO_HREF}
              icon={<ImagePlus className="size-4 shrink-0" aria-hidden />}
              label={tMenu("contentStudio")}
              testId="you-studio"
            />
            <YouRowLink
              href={hrefFor(TIKTOK_STUDIO_HREF)}
              icon={<Clapperboard className="size-4 shrink-0" aria-hidden />}
              label={tMenu("tiktokStudio")}
              testId="you-tiktok-studio"
            />
            {/* The sidebar's Social, SEO and Ads rows, for phones, where the
                You page is the menu. */}
            <YouRowLink
              href={SOCIAL_HREF}
              icon={<Share2 className="size-4 shrink-0" aria-hidden />}
              label={tMenu("social")}
              testId="you-social"
            />
            <YouRowLink
              href={SEO_HREF}
              icon={<SearchCheck className="size-4 shrink-0" aria-hidden />}
              label={tMenu("seo")}
              testId="you-seo"
            />
            <YouRowLink
              href={ADS_HREF}
              icon={<Megaphone className="size-4 shrink-0" aria-hidden />}
              label={tMenu("ads")}
              testId="you-ads"
            />
            {/* The sidebar's Competitors row, scoped to the project like it. */}
            <YouRowLink
              href={hrefFor("/competitors")}
              icon={<Binoculars className="size-4 shrink-0" aria-hidden />}
              label={tMenu("competitors")}
              testId="you-competitors"
            />
            {newsletterEnabled ? (
              <YouRowLink
                href="/newsletter"
                icon={<Mail className="size-4 shrink-0" />}
                label={tMenu("newsletter")}
                testId="you-newsletter"
              />
            ) : null}
            {omiBetaEnabled ? (
              <YouRowLink
                href="/omi"
                icon={<AudioLines className="size-4 shrink-0" aria-hidden />}
                label={tMenu("omi")}
                testId="you-omi"
              />
            ) : null}
            <YouRowLink
              href={CONTACTS_HREF}
              icon={<Users className="size-4 shrink-0" aria-hidden />}
              label={tMenu("contacts")}
              testId="you-contacts"
            />
            <YouRowLink
              href={DRIVE_HREF}
              icon={<HardDrive className="size-4 shrink-0" aria-hidden />}
              label={tMenu("drive")}
              testId="you-files"
            />
          </MobileStackedMenuGroup>

          {adminSettingsChrome.adminMenuEnabled ? (
            <MobileStackedMenuGroup>
              <MobileStackedMenuLink
                href={ADMIN_HREF}
                icon={<ShieldCheck className="size-4 shrink-0" aria-hidden />}
                label={tMenu("admin")}
                testId="you-admin"
              />
            </MobileStackedMenuGroup>
          ) : null}

          <MobileStackedMenuGroup>
            {accountNavItems.map(({ key, href, translationKey, Icon }) => (
              <MobileStackedMenuLink
                key={key}
                href={href}
                icon={<Icon className="size-4 shrink-0" aria-hidden />}
                label={getAccountItemLabel(translationKey)}
                testId={`you-${key}`}
              />
            ))}
          </MobileStackedMenuGroup>

          <MobileStackedMenuGroup>
            <MobileStackedMenuLink
              href={YOU_DEVELOPER_PATH}
              icon={<Code2 className="size-4 shrink-0" aria-hidden />}
              label={tCredit("developer")}
              testId="you-developer"
            />
            <MobileStackedMenuLink
              href={YOU_HELP_PATH}
              icon={<LifeBuoy className="size-4 shrink-0" aria-hidden />}
              label={tCredit("help")}
              testId="you-help"
            />
            <MobileStackedMenuLink
              href={YOU_LEGAL_PATH}
              icon={<Scale className="size-4 shrink-0" aria-hidden />}
              label={tCredit("legal")}
              testId="you-legal"
            />
          </MobileStackedMenuGroup>
        </nav>

        <Button
          type="button"
          variant="link"
          size="sm"
          onClick={handleLogout}
          className="text-muted-foreground hover:text-foreground h-11 w-full justify-center gap-2 px-0 font-normal no-underline hover:no-underline md:h-8"
          data-testid="you-logout"
        >
          <LogOut className="size-4 shrink-0" aria-hidden />
          {tCredit("logout")}
        </Button>
      </div>
    </div>
  );
}

/** A destination row: the page it opens keeps You on phones. */
function YouRowLink({
  href,
  ...props
}: ComponentProps<typeof MobileStackedMenuLink>) {
  return <MobileStackedMenuLink {...props} href={withYouEntry(href)} />;
}

function YouPageAvatar({
  sessionUser,
  displayName,
}: {
  sessionUser: SessionUser;
  displayName: string;
}) {
  return (
    <Avatar className="size-16 shrink-0">
      {sessionUser.image ? (
        <AvatarImage src={sessionUser.image} alt="" />
      ) : null}
      <AvatarFallback className="bg-muted text-muted-foreground text-lg font-medium">
        {getInitials(displayName)}
      </AvatarFallback>
    </Avatar>
  );
}
