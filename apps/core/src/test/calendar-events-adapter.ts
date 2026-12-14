import type { SokoBotCalendarEvent } from "@sokosumi/soko-bot";

import type {
  CalendarEventsAdapter,
  EventRange,
} from "@/services/connected-calendar-events";

/**
 * The in-memory adapter of connected calendar events: each connection's
 * events, or the error its provider answers. `hold()` keeps every read
 * waiting until the returned function runs, like a slow provider.
 */
export function memoryCalendarEvents() {
  const calendars = new Map<string, SokoBotCalendarEvent[] | Error>();
  const reads: { connectionId: string; range: EventRange }[] = [];
  let held: Promise<void> | null = null;
  const adapter: CalendarEventsAdapter = {
    async listEvents(connection, range) {
      reads.push({ connectionId: connection.id, range });
      await held;
      const answer = calendars.get(connection.id) ?? [];
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  return {
    adapter,
    /** Every provider read, in order. */
    reads,
    set(connectionId: string, answer: SokoBotCalendarEvent[] | Error) {
      calendars.set(connectionId, answer);
    },
    hold(): () => void {
      let release = () => {};
      held = new Promise((resolve) => {
        release = () => {
          held = null;
          resolve();
        };
      });
      return release;
    },
    reset() {
      calendars.clear();
      reads.length = 0;
      held = null;
    },
  };
}
