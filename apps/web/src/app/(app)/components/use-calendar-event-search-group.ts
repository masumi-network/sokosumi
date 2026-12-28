"use client";

import type { MeetingCalendarItem } from "@sokosumi/core-client";
import { useQuery } from "@tanstack/react-query";
import { coreClient } from "@/lib/clients/core.browser.client";

/**
 * The Events group inside global search: the viewer's own Calendar events
 * (Sokosumi and connected calendars) whose title matches. Like People, it
 * reads the dialog's debounced query, keys on the workspace, and a failure
 * only hides the group.
 */

export const GLOBAL_SEARCH_EVENTS_LIMIT = 5;

export function useCalendarEventSearchGroup(input: {
  open: boolean;
  activeOrganizationId: string | null;
  debouncedQuery: string;
}): { events: MeetingCalendarItem[]; isLoading: boolean } {
  const q = input.debouncedQuery.trim();
  const enabled = input.open && q.length > 0;
  const { data, isPending } = useQuery({
    queryKey: ["calendar-event-search-group", input.activeOrganizationId, q],
    queryFn: async () =>
      (
        await coreClient.searchCalendarEvents({
          q,
          limit: GLOBAL_SEARCH_EVENTS_LIMIT,
        })
      ).data,
    enabled,
  });
  return { events: data ?? [], isLoading: enabled && isPending };
}

/** The Calendar in Week view on the event's day, with its details open. */
export function calendarEventHref(
  event: Pick<MeetingCalendarItem, "id" | "scheduledAt" | "allDay">,
  timeZone: string,
): string {
  // An all-day event is a date, not a moment: never shift it a day.
  const date = event.allDay
    ? new Date(event.scheduledAt).toISOString().slice(0, 10)
    : new Intl.DateTimeFormat("en-CA", { timeZone }).format(
        new Date(event.scheduledAt),
      );
  // Week view: a phone's agenda starts today and would drop a past event,
  // and a full-width Day block leaves the tablet popover no room beside it.
  const query = new URLSearchParams({ date, view: "week", entry: event.id });
  return `/calendar?${query}`;
}

/** "Tue, Dec 9, 14:00", or the date and "All day" for an all-day event. */
export function formatCalendarEventWhen(
  event: Pick<MeetingCalendarItem, "scheduledAt" | "allDay">,
  locale: string | undefined,
  timeZone: string,
  allDayLabel: string,
): string {
  const date = new Date(event.scheduledAt);
  const day: Intl.DateTimeFormatOptions = {
    weekday: "short",
    month: "short",
    day: "numeric",
  };
  if (event.allDay) {
    const dayText = new Intl.DateTimeFormat(locale, {
      ...day,
      timeZone: "UTC",
    }).format(date);
    return `${dayText} · ${allDayLabel}`;
  }
  return new Intl.DateTimeFormat(locale, {
    ...day,
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).format(date);
}
