import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import type { CalendarType } from "@/app/calendar/calendar-types";
import { CalendarUrlAdapter } from "@/app/calendar/components/calendar-url-adapter";
import { WorkspaceCalendar } from "@/app/calendar/components/workspace-calendar";
import {
  type CalendarPageSearchParams,
  loadWorkspaceCalendarPage,
} from "@/app/calendar/load-calendar-page";
import { PersonalWorkspaceNotice } from "../components/company-page";
import { HolidaysPanel } from "../components/holidays-panel";
import { loadCompanyPage } from "../load-company";

export const instant = false;

/** The Holidays page's calendar shows days away and asks Core for nothing else. */
const LEAVE_CALENDAR_TYPES: readonly CalendarType[] = ["leave"];

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Company");
  return { title: `${t("tabs.holidays")} · ${t("title")}` };
}

/**
 * Days away as records, and the same days on the workspace Calendar below
 * them: the one calendar with its leave layer on, opening on the Team view,
 * that moves with `?date=` and `?view=` like the Calendar page does.
 */
export default async function CompanyHolidaysPage({
  searchParams,
}: {
  searchParams: Promise<CalendarPageSearchParams>;
}) {
  const [{ session, company }, t] = await Promise.all([
    loadCompanyPage(),
    getTranslations("App.Company"),
  ]);
  if (!company) return <PersonalWorkspaceNotice title={t("tabs.holidays")} />;
  const calendar = await loadWorkspaceCalendarPage({
    searchParams,
    types: LEAVE_CALENDAR_TYPES,
    defaultView: "team",
  });
  return (
    <HolidaysPanel
      company={company}
      viewerUserId={session.user.id}
      calendar={
        <CalendarUrlAdapter>
          <WorkspaceCalendar
            calendarKey={calendar.calendarKey}
            canViewAs={false}
            currentUserId={calendar.currentUserId}
            defaultView="team"
            initialDate={calendar.initialDate}
            items={calendar.items}
            latestDate={calendar.latestDate}
            people={calendar.people}
            preset="leave"
            renderedTimezone={calendar.renderedTimezone}
            todayKey={calendar.todayKey}
            workspaceId={calendar.workspaceId}
          />
        </CalendarUrlAdapter>
      }
    />
  );
}
