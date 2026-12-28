"use client";

import { useTranslations } from "next-intl";
import { MailboxUnreadCount } from "./mailbox-unread.client";
import { SidebarFeatureLabel } from "./sidebar-feature-label";
import type { NavDestination } from "./sidebar-sections";

/** A destination's name with its New pill, Beta badge, address or unread count. */
export function DestinationLabel({
  destination,
}: {
  destination: NavDestination;
}) {
  const t = useTranslations("App.Sidebar.Content.MenuItems");
  const { feature, betaBadge, detail } = destination;
  const label = destination.label ?? t(destination.labelKey);

  return (
    <>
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
      <MailboxUnreadCount count={destination.unreadThreadCount ?? 0} />
    </>
  );
}
