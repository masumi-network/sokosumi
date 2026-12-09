"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Suspense } from "react";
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
  useSidebar,
} from "@/components/ui/sidebar";
import {
  SIDEBAR_ROW_LABEL_CLASS,
  SIDEBAR_ROW_LINK_CLASS,
} from "@/components/ui/sidebar-classes";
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
  documentOpenFromFiles,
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
  if (group === "chats") return null;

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
      exact || query
        ? navPathname === href
        : isPathActive(navPathname, href) ||
          (href === "/drive" && documentOpenFromFiles(navPathname));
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
      </SidebarMenuItem>
    );
  }

  return (
    <nav aria-label={t(`groups.${group}`)}>
      {/* Keep the padding on the group so destination rows share the
          same inset and top spacing as the Chats panel's rows. */}
      <SidebarGroup>
        <SidebarGroupContent>
          <SidebarMenu className="gap-0">
            {destinations
              .filter(
                (destination) =>
                  destination.group === group &&
                  !(isMobile && destination.desktopOnly) &&
                  (newsletterEnabled || !destination.requiresNewsletter) &&
                  (companyManage || !destination.requiresCompanyManage),
              )
              .map(renderItem)}
          </SidebarMenu>
          {group === "calendar" && !isMobile ? <CalendarSidebarSlot /> : null}
        </SidebarGroupContent>
      </SidebarGroup>
    </nav>
  );
}
