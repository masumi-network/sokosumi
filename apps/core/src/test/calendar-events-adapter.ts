import type { SokoBotCalendarEvent } from "@sokosumi/soko-bot";

import type { CalendarEventsAdapter } from "@/services/connected-calendar-events";
import type { EventRange } from "@/services/connected-calendar-store";

/**
 * The in-memory adapter of connected calendar events: each connection's
 * events, or the error its provider answers. `hold()` keeps every read
 * waiting until the returned function runs, like a slow provider; a read
 * answers what was set when it started. `holdWindows()` holds only sync
 * reads, after the provider answered.
 * `incomplete()` makes a connection's sync reads stop short of the last page.
 */
export function memoryCalendarEvents() {
  const calendars = new Map<string, SokoBotCalendarEvent[] | Error>();
  const short = new Set<string>();
  const reads: { connectionId: string; range: EventRange }[] = [];
  let held: Promise<void> | null = null;
  let heldWindows: Promise<void> | null = null;
  const adapter: CalendarEventsAdapter = {
    async listEvents(connection, range) {
      reads.push({ connectionId: connection.id, range });
      // The provider answers as of the request, however long it takes.
      const answer = calendars.get(connection.id) ?? [];
      await held;
      if (answer instanceof Error) throw answer;
      return answer;
    },
    async readWindow(connection, range, shouldContinue) {
      const events = await adapter.listEvents(connection, range);
      await heldWindows;
      // A run out of time stops before the next page.
      return {
        events,
        complete: !short.has(connection.id) && shouldContinue(),
      };
    },
  };
  return {
    adapter,
    /** Every provider read, in order. */
    reads,
    set(connectionId: string, answer: SokoBotCalendarEvent[] | Error) {
      calendars.set(connectionId, answer);
    },
    incomplete(connectionId: string, on = true) {
      if (on) short.add(connectionId);
      else short.delete(connectionId);
    },
    holdWindows(): () => void {
      let release = () => {};
      heldWindows = new Promise((resolve) => {
        release = () => {
          heldWindows = null;
          resolve();
        };
      });
      return release;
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
      short.clear();
      reads.length = 0;
      held = null;
      heldWindows = null;
    },
  };
}
