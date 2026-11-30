import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import type { CalendarType } from "@/app/calendar/calendar-types";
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
 * them: one calendar, filtered to leave, that moves with `?date=` and
 * `?view=` like the Calendar page does.
 */
export default async function CompanyHolidaysPage({
  searchParams,
}: {
  searchParams: Promise<CalendarPageSearchParams>;
}) {
  const [{ company }, t] = await Promise.all([
    loadCompanyPage(),
    getTranslations("App.Company"),
  ]);
  if (!company) return <PersonalWorkspaceNotice title={t("tabs.holidays")} />;
  const calendar = await loadWorkspaceCalendarPage({
    searchParams: searchParams.then((params) => ({
      ...params,
      // Task filters would hide leave on the Core read; the agenda list has no leave.
      assigneeId: undefined,
      assigneeUserId: undefined,
      status: undefined,
      view: params.view === "agenda" ? undefined : params.view,
    })),
    types: LEAVE_CALENDAR_TYPES,
  });
  return (
    <HolidaysPanel
      company={company}
      calendar={
        <WorkspaceCalendar
          activeOrganizationId={calendar.activeOrganizationId}
          coworkers={calendar.coworkerOptions}
          currentUserId={calendar.currentUserId}
          initialDate={calendar.initialDate}
          items={calendar.items}
          key={calendar.calendarKey}
          latestDate={calendar.latestDate}
          pagination={calendar.pagination}
          range={calendar.range}
          renderedTimezone={calendar.renderedTimezone}
          sources={calendar.sources}
          types={LEAVE_CALENDAR_TYPES}
          workspaceId={calendar.workspaceId}
        />
      }
    />
  );
}
