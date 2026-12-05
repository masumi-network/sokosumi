import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect, unstable_rethrow } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { CalendarCreateTaskModal } from "@/app/calendar/components/calendar-create-task-modal";
import { WorkspaceCalendar } from "@/app/calendar/components/workspace-calendar";
import { SocialCalendarPreviewProvider } from "@/app/social/components/social-calendar-preview";
import { CreateTaskModalProvider } from "@/app/tasks/components/create-task-modal";
import { getPrivateCachedTask } from "@/app/tasks/utils/private-task-detail-cache";
import { taskHref } from "@/app/tasks/utils/task-href";
import { RefreshPrefetchedPage } from "@/components/refresh-prefetched-page.client";
import { stripInlineMarkdown } from "@/lib/utils/strip-markdown";
import { CALENDAR_PREFS_COOKIE, parseCalendarPrefs } from "./calendar-prefs";
import { calendarUrl } from "./calendar-url";
import {
  type CalendarPageSearchParams,
  loadWorkspaceCalendarPage,
} from "./load-calendar-page";

// Wait for the current session and project access before rendering.
export const instant = false;

interface CalendarPageProps {
  // `socialOnly` is the retired "Social posts only" switch, still in old links.
  searchParams: Promise<
    CalendarPageSearchParams & { socialOnly?: string; block?: string }
  >;
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Calendar.Metadata");

  return {
    title: t("title"),
    description: t("description"),
  };
}

/**
 * One calendar with layers (docs/adr/0089-one-calendar-with-layers.md): every
 * dated thing in the workspace, the team and their connected calendars. It
 * reads its project from `?projectId=`, the scope the sidebar's switcher sets.
 */
export default async function CalendarPage({
  searchParams,
}: CalendarPageProps) {
  const params = await searchParams;
  if (params.socialOnly !== undefined) redirect(calendarUrl(params));

  const [page, blockTask] = await Promise.all([
    loadWorkspaceCalendarPage({ searchParams: Promise.resolve(params) }),
    // "Block time" names a Task by id; Core reads it only for a viewer who may.
    params.block
      ? getPrivateCachedTask(params.block).catch((error: unknown) => {
          // A Core 401 is the sign-in redirect: let it through.
          unstable_rethrow(error);
          return null;
        })
      : null,
  ]);

  const prefs = parseCalendarPrefs(
    (await cookies()).get(CALENDAR_PREFS_COOKIE)?.value,
  );

  return (
    <CreateTaskModalProvider>
      <RefreshPrefetchedPage />
      <SocialCalendarPreviewProvider>
        <WorkspaceCalendar
          activeOrganizationId={page.activeOrganizationId}
          blockTask={
            blockTask
              ? {
                  id: blockTask.id,
                  name: stripInlineMarkdown(blockTask.name),
                  href: taskHref(blockTask),
                }
              : null
          }
          calendarKey={page.calendarKey}
          canViewAs={page.canViewAs}
          connections={page.connections}
          currentUserId={page.currentUserId}
          initialDate={page.initialDate}
          items={page.items}
          latestDate={page.latestDate}
          freeTimeRange={page.freeTimeRange}
          loadedView={page.view}
          newsletterEnabled={page.newsletterEnabled}
          people={page.people}
          prefs={prefs}
          renderedTimezone={page.renderedTimezone}
          sources={page.sources}
          todayKey={page.todayKey}
          workspaceId={page.workspaceId}
        />
      </SocialCalendarPreviewProvider>
      <CalendarCreateTaskModal
        coworkerOptions={page.coworkerOptions}
        projectOptions={page.projectOptions}
      />
    </CreateTaskModalProvider>
  );
}
