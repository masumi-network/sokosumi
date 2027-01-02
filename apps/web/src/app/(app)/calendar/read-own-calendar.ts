import { CALENDAR_MAX_PAGE_LIMIT } from "@sokosumi/utils";
import { coreClient } from "@/lib/clients/core.browser.client";
import { zonedDateTimeLocalToUtc } from "@/lib/schedules/zoned-datetime";
import { collectCursorPages } from "@/lib/utils/collect-cursor-pages";
import { type CalendarType, calendarTypesQuery } from "./calendar-types";

/** Core answers before a connected calendar is read; ask again this often, this many times. */
const MEETINGS_RETRY_MS = 1_000;
const MEETINGS_TRIES = 10;

/**
 * The Calendar from `fromDay` up to, not including, `toDay`, for a question
 * about the viewer's own time. It waits for their connected calendars still
 * loading and fails on one that cannot be read: a calendar not read would
 * look free. A teammate's unread calendar does not matter here.
 */
export async function readOwnCalendar({
  fromDay,
  toDay,
  timeZone,
  types,
  viewerId,
  signal,
}: {
  fromDay: string;
  toDay: string;
  timeZone: string;
  types: readonly CalendarType[];
  viewerId: string;
  signal?: AbortSignal;
}) {
  const from = zonedDateTimeLocalToUtc(`${fromDay}T00:00`, timeZone);
  const to = zonedDateTimeLocalToUtc(`${toDay}T00:00`, timeZone);
  if (!from || !to) throw new Error("Calendar range could not be placed");
  const read = (cursor?: string) =>
    coreClient.getWorkspaceCalendar({
      from,
      to,
      types: calendarTypesQuery(types),
      timeZone,
      limit: CALENDAR_MAX_PAGE_LIMIT,
      ...(cursor && { cursor }),
    });
  // Every page reports its connected calendars; one gap on any page means
  // the whole read is not yet complete, so it is read again from the start.
  for (let tries = 1; ; tries++) {
    signal?.throwIfAborted();
    let loading = false;
    const note = (page: Awaited<ReturnType<typeof read>>) => {
      const missing = page.meta?.pagination?.connectedCalendars;
      const isOwn = ({ person }: { person: { id: string } }) =>
        person.id === viewerId;
      if (missing?.unreadable.some(isOwn))
        throw new Error("A connected calendar could not be read");
      if (missing?.loading.some(isOwn)) loading = true;
      return page;
    };
    const first = note(await read());
    const entries = await collectCursorPages(
      first.data,
      first.meta?.pagination?.nextCursor,
      async (cursor) => {
        const page = note(await read(cursor));
        return {
          items: page.data,
          nextCursor: page.meta?.pagination?.nextCursor,
        };
      },
    );
    if (!loading) return entries;
    if (tries >= MEETINGS_TRIES)
      throw new Error("A connected calendar is still loading");
    await new Promise((resolve) => setTimeout(resolve, MEETINGS_RETRY_MS));
  }
}
