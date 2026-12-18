import type { Metadata } from "next";
import { cookies } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import {
  CALENDAR_PREFS_COOKIE,
  parseCalendarPrefs,
} from "@/app/calendar/calendar-prefs";
import { coreClient } from "@/lib/clients/core.client";
import { reportCalendarConnectionsError } from "@/lib/sentry/report-calendar-connections-error";
import { CalendarConnections } from "./calendar-connections.client";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Calendar.connections");
  return { title: t("title") };
}

/** The viewer's connected Google and Outlook calendars and what teammates see of each. */
export default async function CalendarConnectionsPage() {
  await connection();
  const connections = await coreClient
    .getWorkspaceCalendarConnections()
    .then((result) => result.data)
    .catch((error: unknown) => {
      unstable_rethrow(error);
      reportCalendarConnectionsError(error);
      return [];
    });
  const prefs = parseCalendarPrefs(
    (await cookies()).get(CALENDAR_PREFS_COOKIE)?.value,
  );
  return <CalendarConnections connections={connections} prefs={prefs} />;
}
