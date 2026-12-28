"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Fragment, Suspense, useId } from "react";
import { useProjectScope } from "@/app/components/project-scope/use-project-scope";
import { useNavPathname } from "@/components/navigation-progress.client";
import { RestingIntentLink } from "@/components/resting-intent-link";
import { SheetClose } from "@/components/ui/sheet";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRowSlot,
  SidebarSeparator,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  SIDEBAR_ROW_LABEL_CLASS,
  SIDEBAR_ROW_LINK_CLASS,
} from "@/components/ui/sidebar-classes";
import type { MailboxNavigation } from "@/lib/services/mailbox.service";
import { cn } from "@/lib/utils";
import { CalendarSidebarSlot } from "./calendar-sidebar-slot";
import { useMarkFeatureSeen } from "./feature-badges";
import {
  MailboxUnreadCount,
  useMailboxesWithUnread,
} from "./mailbox-unread.client";
import { useSidebarPanel } from "./sidebar-context-panel";
import {
  SIDEBAR_FEATURE_LABEL_CLASS,
  SidebarFeatureLabel,
} from "./sidebar-feature-label";
import {
  destinationIsActive,
  destinationTarget,
  documentOpenFromFiles,
  mailboxRows,
  type NavDestination,
  type NavSubGroup,
  visibleSidebarDestinations,
} from "./sidebar-sections";

interface DestinationSection {
  key: string;
  subGroup?: NavSubGroup;
  items: NavDestination[];
}

function groupDestinationsForDisplay(
  items: readonly NavDestination[],
): DestinationSection[] {
  const sections: DestinationSection[] = [];

  for (const item of items) {
    const last = sections.at(-1);
    if (item.subGroup) {
      if (last && last.subGroup === item.subGroup) {
        last.items.push(item);
      } else {
        sections.push({
          key: item.subGroup,
          subGroup: item.subGroup,
          items: [item],
        });
      }
      continue;
    }

    if (item.dividerBefore && last) {
      sections.push({ key: item.key, items: [item] });
      continue;
    }

    if (last && !last.subGroup) {
      last.items.push(item);
    } else {
      sections.push({ key: item.key, items: [item] });
    }
  }

  return sections;
}

/**
 * `newsletterEnabled` is off by default so the Instant Nav shell, which has
 * not resolved workspace availability yet, leaves the row out rather than
 * guessing it: a row that appears once is cheaper than one that appears and
 * then goes away.
 */
export default function MenuItems({
  newsletterEnabled = false,
  companyManage = false,
  omiBetaEnabled = false,
  mailboxes,
}: {
  newsletterEnabled?: boolean;
  /** The reader owns or administers the organization: the Company rows that are theirs show. */
  companyManage?: boolean;
  /** Patrick-only Omi voice capture beta visibility. */
  omiBetaEnabled?: boolean;
  /** The Mailboxes the reader can open or manage in this workspace. */
  mailboxes?: MailboxNavigation;
} = {}) {
  return (
    <Suspense fallback={null}>
      <ScopedMenuItems
        newsletterEnabled={newsletterEnabled}
        companyManage={companyManage}
        omiBetaEnabled={omiBetaEnabled}
        mailboxes={mailboxes}
      />
    </Suspense>
  );
}

function ScopedMenuItems({
  newsletterEnabled,
  companyManage,
  omiBetaEnabled,
  mailboxes,
}: {
  newsletterEnabled: boolean;
  companyManage: boolean;
  omiBetaEnabled: boolean;
  mailboxes?: MailboxNavigation;
}) {
  const { hrefFor } = useProjectScope();
  const t = useTranslations("App.Sidebar.Content.MenuItems");
  const pathname = usePathname();
  const navPathname = useNavPathname();
  const searchParams = useSearchParams();
  const { isMobile } = useSidebar();
  const markFeatureSeen = useMarkFeatureSeen();
  const subGroupIdPrefix = useId();

  const mailboxesWithUnread = useMailboxesWithUnread(mailboxes);

  const { section: group } = useSidebarPanel();
  if (group === "chats") return null;

  function renderItem(destination: NavDestination) {
    const { key, href, labelKey, Icon, feature, betaBadge, prefetchContent } =
      destination;
    const { detail } = destination;
    const label = destination.label ?? t(labelKey);
    const isActive =
      destinationIsActive(destination, navPathname, searchParams) ||
      (href === "/drive" && documentOpenFromFiles(navPathname));
    const target = destinationTarget(destination, hrefFor);

    return (
      <SidebarMenuItem key={key}>
        <SidebarMenuButton asChild isActive={isActive} lines={detail ? 2 : 1}>
          <SheetClose asChild>
            <RestingIntentLink
              href={target}
              // The list on screen needs no prefetch of its own content. A
              // task detail page still marks Tasks active, so match exactly.
              prefetchContent={prefetchContent === true && pathname !== href}
              onClick={() => feature && markFeatureSeen(feature)}
              aria-current={isActive ? "page" : undefined}
              className={cn(
                isActive
                  ? "text-sidebar-accent-foreground"
                  : SIDEBAR_ROW_LINK_CLASS,
              )}
            >
              <SidebarRowSlot aria-hidden>
                <Icon aria-hidden />
              </SidebarRowSlot>
              <span
                className={cn(
                  SIDEBAR_ROW_LABEL_CLASS,
                  SIDEBAR_FEATURE_LABEL_CLASS,
                )}
              >
                {feature ? (
                  <SidebarFeatureLabel label={label} feature={feature} />
                ) : betaBadge ? (
                  <>
                    <span className="min-w-0 truncate">{label}</span>
                    <span
                      aria-hidden
                      className="bg-muted text-foreground shrink-0 rounded-sm px-1 py-0.5 text-2xs leading-none font-semibold tracking-wide uppercase"
                    >
                      {t("beta")}
                    </span>
                    <span className="sr-only">, {t("beta")}</span>
                  </>
                ) : detail ? (
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate leading-tight" title={label}>
                      {label}
                    </span>
                    <span className="sr-only">, </span>
                    <span
                      className="text-muted-foreground truncate text-xs"
                      title={detail}
                    >
                      {detail}
                    </span>
                  </span>
                ) : (
                  <span className="min-w-0 truncate" title={destination.label}>
                    {label}
                  </span>
                )}
                <MailboxUnreadCount
                  count={destination.unreadThreadCount ?? 0}
                />
              </span>
            </RestingIntentLink>
          </SheetClose>
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  }

  const sections = groupDestinationsForDisplay(
    group === "mailboxes"
      ? mailboxRows(mailboxesWithUnread, isMobile)
      : visibleSidebarDestinations(
          { newsletterEnabled, companyManage, omiBetaEnabled },
          isMobile,
        ).filter((destination) => destination.group === group),
  );

  return (
    <nav aria-label={t(`groups.${group}`)}>
      {/* Keep the padding on the group so destination rows share the
          same inset and top spacing as the Chats panel's rows. */}
      <SidebarGroup>
        <SidebarGroupContent>
          {sections.map((section, index) => {
            if (section.subGroup) {
              const headingId = `${subGroupIdPrefix}-${section.subGroup}`;
              return (
                <div
                  key={section.key}
                  className={index > 0 ? "mt-3" : undefined}
                >
                  <h2
                    id={headingId}
                    className="text-muted-foreground px-2 py-1 text-xs font-medium"
                  >
                    {t(`subGroups.${section.subGroup}`)}
                  </h2>
                  <SidebarMenu className="gap-0" aria-labelledby={headingId}>
                    {section.items.map(renderItem)}
                  </SidebarMenu>
                </div>
              );
            }

            return (
              <Fragment key={section.key}>
                {index > 0 ? <SidebarSeparator className="my-1.5" /> : null}
                <SidebarMenu className="gap-0">
                  {section.items.map(renderItem)}
                </SidebarMenu>
              </Fragment>
            );
          })}
          {group === "calendar" && !isMobile ? <CalendarSidebarSlot /> : null}
        </SidebarGroupContent>
      </SidebarGroup>
    </nav>
  );
}
