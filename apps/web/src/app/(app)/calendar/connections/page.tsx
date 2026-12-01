import type { Metadata } from "next";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { coreClient } from "@/lib/clients/core.client";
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
    .catch(() => []);
  return <CalendarConnections connections={connections} />;
}
