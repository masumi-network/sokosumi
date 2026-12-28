"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { NotificationNeedsYouRequests } from "@/app/components/notification-needs-you-requests";
import { NotificationCenterList } from "@/components/notifications/notification-center-list";
import {
  NotificationCenterViewFilter,
  useNeedsYouCount,
} from "@/components/notifications/notification-center-view-filter";
import { useMarkAllRead } from "@/components/notifications/use-mark-all-read";
import { PageHeader } from "@/components/page-header";
import { usePageSearchControl } from "@/components/page-list-search";
import { PageSearchNoMatches } from "@/components/page-search-no-matches";
import { SearchablePageContent } from "@/components/searchable-page-content";
import { Button } from "@/components/ui/button";
import { LIST_BOX_CLASS } from "@/components/ui/holder-surface";
import { useNotifications } from "@/contexts/notification-provider";
import { cn } from "@/lib/utils";

/**
 * The Notification Center at full width, and the only frame it has on a
 * phone. The same list as the header panel, over the same state: the page
 * adds its heading and the box around it, and nothing else.
 */
export function NotificationsPageContent() {
  const t = useTranslations("Components.NotificationCenter");
  const { unreadCount, isMarkingAllRead, handleMarkAllRead } = useMarkAllRead();

  const { notifications, view, isLoading, hasFetchError } = useNotifications();
  const needsYouCount = useNeedsYouCount();
  const isFirstUse =
    view === "all" &&
    notifications.length === 0 &&
    needsYouCount === 0 &&
    !isLoading &&
    !hasFetchError;

  // The frame holds the tabs as well as the rows: "Show all" hands its focus
  // to the tab it switches to.
  return (
    <div data-notification-frame="" className="pb-4">
      <NotificationCenterViewFilter
        renderPage={(tabs, panel) => (
          <SearchablePageContent
            renderHeader={(search) => (
              // The heading comes first, before anything the page has to say. A
              // notice or a push primer above it pushed the page's own title into
              // the middle of the screen, so the first thing a reader met was an
              // aside about a setting. Mark all read rides on the heading row: the
              // button outlives the last unread row, and a row of its own would
              // collapse under the reader's pointer the moment that row was
              // read.
              <div data-testid="notifications-page-header">
                <PageHeader
                  title={t("pageTitle")}
                  search={isFirstUse ? null : search}
                  tabs={tabs}
                  // Outline, not filled: a filled button marks the one primary
                  // action of a view, and clearing state in bulk is not it.
                  actions={
                    unreadCount > 0 ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={handleMarkAllRead}
                        loading={isMarkingAllRead}
                      >
                        {t("markAllRead")}
                      </Button>
                    ) : null
                  }
                />
              </div>
            )}
          >
            <NotificationsBox>{panel}</NotificationsBox>
          </SearchablePageContent>
        )}
      >
        <NotificationNeedsYouRequests variant="page" />
        <NotificationCenterList />
      </NotificationCenterViewFilter>
    </div>
  );
}

/**
 * The rows' box. It stays mounted without a match, so the rows keep counting,
 * and in view while a list loads or failed, so its Retry can be reached.
 */
function NotificationsBox({ children }: { children: ReactNode }) {
  const { query, hits, partial } = usePageSearchControl();
  return (
    <>
      <div
        className={cn(
          LIST_BOX_CLASS,
          query && hits === 0 && !partial && "hidden",
        )}
      >
        {children}
      </div>
      <PageSearchNoMatches />
    </>
  );
}
