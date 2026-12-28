"use client";
import type {
  MeetingCalendarItem,
  WorkspaceCalendarEntry,
} from "@sokosumi/core-client";
import Link from "next/link";
import { useFormatter, useTimeZone, useTranslations } from "next-intl";
import { addDays, dayKeyOf } from "@/app/calendar/calendar-model";
import { readOwnCalendar } from "@/app/calendar/read-own-calendar";
import { calendarEventHref } from "@/app/components/use-calendar-event-search-group";
import { Button } from "@/components/ui/button";
import { useScopedQuery } from "@/queries/scoped-queries";
import { useCompanyOrganization } from "../use-company";

const SHOWN = 5;
/** Core reads 90 days ahead of now; two fewer keep a whole day and a clock change inside. */
const AHEAD_DAYS = 88;

/** Your own meetings that touch the days from `from` to `to`, both included. */
export function meetingsOnDays(
  entries: readonly WorkspaceCalendarEntry[],
  from: string,
  to: string,
): MeetingCalendarItem[] {
  return entries.filter((entry): entry is MeetingCalendarItem => {
    if (entry.kind !== "meeting" || !entry.own || entry.eventType !== "meeting")
      return false;
    if (!entry.allDay) return true;
    // An all-day event is a date at UTC midnight, so a read that starts at
    // local midnight also returns the day before or after.
    const first = entry.scheduledAt.toISOString().slice(0, 10);
    const last = entry.endsAt
      ? new Date(entry.endsAt.getTime() - 1).toISOString().slice(0, 10)
      : first;
    return first <= to && last >= from;
  });
}

/**
 * What is on your own calendar in the days you are about to record as away.
 * Only a complete read may say there is nothing: loading, a failed read and
 * days further out than Core reads each say so instead.
 */
export function LeaveMeetings({
  from,
  to,
  viewerUserId,
}: {
  from: string;
  to: string;
  viewerUserId: string;
}) {
  const t = useTranslations("App.Company.holidays.meetings");
  const format = useFormatter();
  const timeZone = useTimeZone() ?? "UTC";
  const organizationId = useCompanyOrganization();
  const today = dayKeyOf(new Date(), timeZone);
  const limit = addDays(today, AHEAD_DAYS);
  // Days already over cannot clash.
  const firstDay = from > today ? from : today;
  const lastDay = to < limit ? to : limit;
  const inReach = firstDay <= lastDay;
  const query = useScopedQuery({
    scope: organizationId,
    queryKey: ["leave-meetings", viewerUserId, firstDay, lastDay, timeZone],
    queryFn: async ({ signal }) =>
      meetingsOnDays(
        await readOwnCalendar({
          fromDay: firstDay,
          toDay: addDays(lastDay, 1),
          timeZone,
          types: ["meetings"],
          viewerId: viewerUserId,
          signal,
        }),
        firstDay,
        lastDay,
      ),
    enabled: organizationId !== null && inReach,
    // An earlier answer may be out of date: every opening asks again.
    gcTime: 0,
  });
  if (!from || !to || to < from || to < today) return null;

  const day = (key: string) =>
    format.dateTime(new Date(`${key}T00:00:00Z`), {
      dateStyle: "medium",
      timeZone: "UTC",
    });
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
  const meetings = query.data ?? [];

  return (
    <div className="grid min-w-0 gap-2 text-sm">
      <p role="status" className="text-muted-foreground">
        {!inReach
          ? null
          : query.isFetching || query.isPending
            ? t("loading")
            : query.isError
              ? t("failed")
              : meetings.length === 0
                ? t("none")
                : t("found", { count: meetings.length })}
        {to > limit ? ` ${t("limit", { date: day(limit) })}` : null}
      </p>
      {inReach && query.isError && !query.isFetching ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="justify-self-start"
          onClick={() => void query.refetch()}
        >
          {t("retry")}
        </Button>
      ) : null}
      {!query.isFetching && meetings.length > 0 ? (
        <ul className="border-border divide-border min-w-0 divide-y rounded-md border">
          {meetings.slice(0, SHOWN).map((meeting) => (
            <li key={meeting.id}>
              <Link
                href={calendarEventHref(meeting, timeZone)}
                // The form stays open with what was typed.
                target="_blank"
                className="hover:bg-quinary focus-visible:ring-ring flex min-w-0 items-baseline justify-between gap-3 rounded-md px-3 py-2 outline-none focus-visible:ring-2"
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
      ) : null}
      {!query.isFetching && meetings.length > SHOWN ? (
        <Link
          href={`/calendar?date=${firstDay}&view=month`}
          target="_blank"
          className="justify-self-start underline underline-offset-4"
        >
          {t("more", { count: meetings.length - SHOWN })}
          <span className="sr-only"> {t("newTab")}</span>
        </Link>
      ) : null}
    </div>
  );
}
