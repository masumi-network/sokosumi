"use client";
import type { MeetingCalendarItem } from "@sokosumi/core-client";
import Link from "next/link";
import { useFormatter, useTimeZone, useTranslations } from "next-intl";
import { addDays, dayKeyOf } from "@/app/calendar/calendar-model";
import { readOwnCalendar } from "@/app/calendar/read-own-calendar";
import { calendarEventHref } from "@/app/components/use-calendar-event-search-group";
import { Button } from "@/components/ui/button";
import { coreClient } from "@/lib/clients/core.browser.client";
import { useScopedQuery } from "@/queries/scoped-queries";
import { meetingsOnDays } from "../company-view";
import { useCompanyOrganization } from "../use-company";

const SHOWN = 5;
/** Core reads 90 days ahead of now; two fewer keep a whole day and a clock change inside. */
const AHEAD_DAYS = 88;

/** A calendar of yours lost access: Core leaves it out of every read without a word. */
class NeedsReconnect extends Error {}

async function checkConnections() {
  const { data } = await coreClient.getWorkspaceCalendarConnections();
  if (data.some(({ status }) => status === "NEEDS_RECONNECT"))
    throw new NeedsReconnect("A connected calendar needs reconnecting");
}

type Outcome = "loading" | "reconnect" | "failed" | "none" | "found";

function outcomeOf(query: {
  data: MeetingCalendarItem[] | undefined;
  error: Error | null;
  isFetching: boolean;
}): Outcome {
  if (query.isFetching) return "loading";
  if (query.error instanceof NeedsReconnect) return "reconnect";
  if (query.error) return "failed";
  // Not asked yet, while the session loads.
  if (!query.data) return "loading";
  return query.data.length === 0 ? "none" : "found";
}

type LeaveDays = { from: string; to: string; viewerUserId: string };

/**
 * What is on your own calendar in the days you are about to record as away.
 * Only a complete read may say there is nothing: loading, a failed read and
 * days further out than Core reads each say so instead.
 */
export function LeaveMeetings(props: LeaveDays) {
  const { from, to } = props;
  const timeZone = useTimeZone() ?? "UTC";
  const today = dayKeyOf(new Date(), timeZone);
  // A cleared date, or days already over, ask nothing.
  if (!from || !to || to < from || to < today) return null;
  return <MeetingsCheck {...props} today={today} timeZone={timeZone} />;
}

function MeetingsCheck({
  from,
  to,
  viewerUserId,
  today,
  timeZone,
}: LeaveDays & { today: string; timeZone: string }) {
  const t = useTranslations("App.Company.holidays.meetings");
  const format = useFormatter();
  const organizationId = useCompanyOrganization();
  const limit = addDays(today, AHEAD_DAYS);
  // Days already over cannot clash.
  const firstDay = from > today ? from : today;
  const lastDay = to < limit ? to : limit;
  const inReach = firstDay <= lastDay;
  const query = useScopedQuery({
    scope: organizationId,
    queryKey: ["leave-meetings", viewerUserId, firstDay, lastDay, timeZone],
    queryFn: async ({ signal }) => {
      const [entries] = await Promise.all([
        readOwnCalendar({
          fromDay: firstDay,
          toDay: addDays(lastDay, 1),
          timeZone,
          types: ["meetings"],
          viewerId: viewerUserId,
          signal,
        }),
        checkConnections(),
      ]);
      return meetingsOnDays(entries, firstDay, lastDay);
    },
    enabled: organizationId !== null && inReach,
    // An earlier answer may be out of date: every opening asks again.
    gcTime: 0,
  });

  const day = (key: string) =>
    format.dateTime(new Date(`${key}T00:00:00Z`), {
      dateStyle: "medium",
      timeZone: "UTC",
    });
  const outcome = inReach ? outcomeOf(query) : null;
  const meetings = outcome === "found" ? (query.data ?? []) : [];

  return (
    <div className="grid min-w-0 gap-2 text-sm">
      <p role="status" className="text-muted-foreground">
        {outcome ? t(outcome, { count: meetings.length }) : null}
        {to > limit ? ` ${t("limit", { date: day(limit) })}` : null}
      </p>
      {outcome === "reconnect" || outcome === "failed" ? (
        <div className="flex flex-wrap items-center gap-2">
          {outcome === "reconnect" ? (
            <Button asChild size="sm" variant="outline">
              <Link href="/calendar/connections" target="_blank">
                {t("openConnections")}
                <span className="sr-only"> {t("newTab")}</span>
              </Link>
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void query.refetch()}
          >
            {t("retry")}
          </Button>
        </div>
      ) : null}
      {meetings.length > 0 ? (
        <MeetingLinks
          meetings={meetings}
          firstDay={firstDay}
          timeZone={timeZone}
        />
      ) : null}
    </div>
  );
}

/** The first few meetings, each opening on the Calendar in a new tab, so the form keeps what was typed. */
function MeetingLinks({
  meetings,
  firstDay,
  timeZone,
}: {
  meetings: MeetingCalendarItem[];
  firstDay: string;
  timeZone: string;
}) {
  const t = useTranslations("App.Company.holidays.meetings");
  const format = useFormatter();
  const when = (meeting: MeetingCalendarItem) => {
    const date = format.dateTime(meeting.scheduledAt, {
      weekday: "short",
      day: "numeric",
      month: "short",
      timeZone: meeting.allDay ? "UTC" : timeZone,
    });
    return meeting.allDay
      ? `${date} · ${t("allDay")}`
      : `${date}, ${format.dateTime(meeting.scheduledAt, "time", { timeZone })}`;
  };
  return (
    <>
      <ul className="border-border divide-border min-w-0 divide-y overflow-hidden rounded-md border">
        {meetings.slice(0, SHOWN).map((meeting) => (
          <li key={meeting.id}>
            <Link
              href={calendarEventHref(meeting, timeZone)}
              target="_blank"
              className="hover:bg-accent focus-visible:ring-ring flex min-w-0 flex-col gap-0.5 px-3 py-2 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset sm:flex-row sm:items-baseline sm:justify-between sm:gap-3"
            >
              <span className="min-w-0 truncate" title={meeting.title ?? ""}>
                {meeting.title || t("untitled")}
              </span>
              <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                {when(meeting)}
                <span className="sr-only"> {t("newTab")}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {meetings.length > SHOWN ? (
        <Link
          href={`/calendar?date=${firstDay}&view=month`}
          target="_blank"
          className="justify-self-start underline underline-offset-4"
        >
          {t("more", { count: meetings.length - SHOWN })}
          <span className="sr-only"> {t("newTab")}</span>
        </Link>
      ) : null}
    </>
  );
}
