"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { type ReactNode, Suspense, useState } from "react";
import { useProjectScope } from "@/app/components/project-scope/use-project-scope";
import { useNavPathname } from "@/components/navigation-progress.client";
import { RestingIntentLink } from "@/components/resting-intent-link";
import { Collapsible } from "@/components/ui/collapsible";
import { SheetClose } from "@/components/ui/sheet";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarRowSlot,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  SIDEBAR_ROW_CLASS,
  SIDEBAR_ROW_LABEL_CLASS,
  SIDEBAR_ROW_LINK_CLASS,
} from "@/components/ui/sidebar-classes";
import {
  SidebarSectionContent,
  SidebarSectionTrigger,
} from "@/components/ui/sidebar-section";
import { SOKO_BOT_ROUTE } from "@/lib/soko-bot/constants";
import { cn } from "@/lib/utils";
import { isPathActive } from "@/lib/utils/is-path-active";
import { CalendarSidebarSlot } from "./calendar-sidebar-slot";
import { useMarkFeatureSeen } from "./feature-badges";
import { useSidebarPanel } from "./sidebar-context-panel";
import {
  SIDEBAR_FEATURE_LABEL_CLASS,
  SidebarFeatureLabel,
} from "./sidebar-feature-label";
import {
  AGENTS_ROUTE,
  NAV_DESTINATIONS,
  type SidebarDestination,
} from "./sidebar-sections";

/**
 * `newsletterEnabled` is off by default so the Instant Nav shell, which has
 * not resolved workspace availability yet, leaves the row out rather than
 * guessing it: a row that appears once is cheaper than one that appears and
 * then goes away.
 */
export default function MenuItems({
  newsletterEnabled = false,
  companyManage = false,
}: {
  newsletterEnabled?: boolean;
  /** The reader owns or administers the organization: the Company rows that are theirs show. */
  companyManage?: boolean;
} = {}) {
  return (
    <Suspense fallback={null}>
      <ScopedMenuItems
        newsletterEnabled={newsletterEnabled}
        companyManage={companyManage}
      />
    </Suspense>
  );
}

const destinations: readonly SidebarDestination[] = NAV_DESTINATIONS;

function ScopedMenuItems({
  newsletterEnabled,
  companyManage,
}: {
  newsletterEnabled: boolean;
  companyManage: boolean;
}) {
  const { hrefFor } = useProjectScope();
  const t = useTranslations("App.Sidebar.Content.MenuItems");
  const pathname = usePathname();
  const navPathname = useNavPathname();
  const searchParams = useSearchParams();
  const { isMobile } = useSidebar();
  const markFeatureSeen = useMarkFeatureSeen();

  const { section: group } = useSidebarPanel();

  function renderItem({
    key,
    href,
    labelKey,
    Icon,
    feature,
    prefetchContent,
    exact,
    query,
    defaultForHref,
    alsoActiveOn,
    hash,
  }: SidebarDestination) {
    const label = t(labelKey);
    // A query row is one view of its page, so a child path is another row.
    const onPath =
      exact || query ? navPathname === href : isPathActive(navPathname, href);
    const viaOtherPath =
      alsoActiveOn?.some((path) => isPathActive(navPathname, path)) ?? false;
    // A row with a query is one view of a shared page: current only for its view.
    const isActive =
      viaOtherPath ||
      (onPath &&
        (!query ||
          Object.entries(query).every(
            ([key, value]) =>
              searchParams.get(key) === value ||
              (defaultForHref === true && searchParams.get(key) === null),
          )));
    const scoped = hrefFor(href);
    const target = `${
      query
        ? `${scoped}${scoped.includes("?") ? "&" : "?"}${new URLSearchParams(query)}`
        : scoped
    }${hash ? `#${hash}` : ""}`;

    return (
      <SidebarMenuItem key={key}>
        <SidebarMenuButton asChild isActive={isActive}>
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
                ) : (
                  <span className="min-w-0 truncate">{label}</span>
                )}
              </span>
            </RestingIntentLink>
          </SheetClose>
        </SidebarMenuButton>
        {key === "soko-bots" && isActive ? (
          <SidebarMenuSub>
            {[
              { href: SOKO_BOT_ROUTE, label: t("yourSokoBot") },
              {
                href: `${AGENTS_ROUTE}?section=bots#agents-soko-bots`,
                label: t("sokoBotsTeam"),
              },
            ].map((sub) => {
              const subActive =
                sub.href === SOKO_BOT_ROUTE
                  ? isPathActive(navPathname, SOKO_BOT_ROUTE)
                  : !isPathActive(navPathname, SOKO_BOT_ROUTE);
              return (
                <SidebarMenuSubItem key={sub.href}>
                  <SidebarMenuSubButton asChild isActive={subActive}>
                    <SheetClose asChild>
                      <Link
                        href={sub.href}
                        aria-current={subActive ? "page" : undefined}
                      >
                        <span>{sub.label}</span>
                      </Link>
                    </SheetClose>
                  </SidebarMenuSubButton>
                </SidebarMenuSubItem>
              );
            })}
          </SidebarMenuSub>
        ) : null}
      </SidebarMenuItem>
    );
  }

  return (
    // `px-2` here rather than on the item, so a nav row's `SidebarMenuItem`
    // is the same box a Chat row's is.
    <SidebarGroup className="w-full px-2 py-0">
      {/* 4px over Work, so the first heading sits just under the project
          title it hangs from. The 8px under the last group stacks on the
          Chats group's own 8px: that wider gap is what separates the
          project-scoped nav from the workspace-wide chats from md, where the
          scope's hairline is gone. */}
      <SidebarGroupContent className="pt-1 pb-2">
        {group !== "chats" ? (
          <MenuGroup key={group} title={t(`groups.${group}`)}>
            {destinations
              .filter(
                (destination) =>
                  destination.group === group &&
                  !(isMobile && destination.desktopOnly) &&
                  (newsletterEnabled || !destination.requiresNewsletter) &&
                  (companyManage || !destination.requiresCompanyManage),
              )
              .map(renderItem)}
          </MenuGroup>
        ) : null}
        {group === "calendar" && !isMobile ? <CalendarSidebarSlot /> : null}
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

/**
 * A nav group under its heading, which folds it. Open on every load: the
 * state is in memory only, so a group folded away comes back on reload.
 */
function MenuGroup({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className={SIDEBAR_ROW_CLASS}>
        <SidebarSectionTrigger title={title} />
      </div>
      <SidebarSectionContent>
        <SidebarMenu className="gap-0">{children}</SidebarMenu>
      </SidebarSectionContent>
    </Collapsible>
  );
}
