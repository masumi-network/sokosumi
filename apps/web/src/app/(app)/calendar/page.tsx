import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { CalendarUrlAdapter } from "@/app/calendar/components/calendar-url-adapter";
import { WorkspaceCalendar } from "@/app/calendar/components/workspace-calendar";
import { SocialCalendarPreviewProvider } from "@/app/social/components/social-calendar-preview";
import {
  CreateTaskModal,
  CreateTaskModalProvider,
} from "@/app/tasks/components/create-task-modal";
import { RefreshPrefetchedPage } from "@/components/refresh-prefetched-page.client";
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
  searchParams: Promise<CalendarPageSearchParams & { socialOnly?: string }>;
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

  const page = await loadWorkspaceCalendarPage({
    searchParams: Promise.resolve(params),
  });

  const prefs = parseCalendarPrefs(
    (await cookies()).get(CALENDAR_PREFS_COOKIE)?.value,
  );

  return (
    <CreateTaskModalProvider>
      <RefreshPrefetchedPage />
      <SocialCalendarPreviewProvider>
        <CalendarUrlAdapter>
          <WorkspaceCalendar
            calendarKey={page.calendarKey}
            canViewAs={page.canViewAs}
            connections={page.connections}
            currentUserId={page.currentUserId}
            initialDate={page.initialDate}
            items={page.items}
            latestDate={page.latestDate}
            loadedAt={page.loadedAt}
            freeTimeRange={page.freeTimeRange}
            missingCalendars={page.missingCalendars}
            newsletterEnabled={page.newsletterEnabled}
            people={page.people}
            prefs={prefs}
            renderedTimezone={page.renderedTimezone}
            todayKey={page.todayKey}
            workspaceId={page.workspaceId}
          />
        </CalendarUrlAdapter>
      </SocialCalendarPreviewProvider>
      {/* A Calendar slot opens the ordinary create form with the slot's time as
          its Run at; the Task is created like any other (ADR 0041). */}
      <CreateTaskModal
        coworkerOptions={page.coworkerOptions}
        projectOptions={page.projectOptions}
      />
    </CreateTaskModalProvider>
  );
}
