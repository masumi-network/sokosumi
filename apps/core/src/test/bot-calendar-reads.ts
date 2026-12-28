import type { SokoBotCalendarEvent } from "@sokosumi/soko-bot";

import type { ConnectedCalendarEvents } from "@/services/connected-calendar-events";

/**
 * A `connectedCalendarEvents.readForBot` for unit tests that mock the bot's
 * integrations and one provider read per connection: each connection's
 * events, or the error its read threw. Events come back as the stored copy
 * keeps them (ADR 0096): no organizer, no `attendeesIncomplete`, so a test
 * of a reader that needs either fails when it reads through the copy.
 */
export function botCalendarReads(
  integrations: (
    sokoBotId: string,
    kind: "calendar",
    provider?: string,
  ) => Promise<unknown[]> | unknown[],
  read: (
    integration: never,
    range: { from: Date; to: Date },
  ) => Promise<SokoBotCalendarEvent[]> | SokoBotCalendarEvent[],
): ConnectedCalendarEvents["readForBot"] {
  return async (sokoBotId, range, provider) =>
    Promise.all(
      ((await integrations(sokoBotId, "calendar", provider)) ?? []).map(
        (integration) =>
          Promise.resolve()
            .then(() => read(integration as never, range))
            .then(
              (events) => ({
                events: events.map(
                  ({ attendeesIncomplete: _omitted, ...event }) => ({
                    ...event,
                    organizer: null,
                  }),
                ),
              }),
              (error: unknown) => ({ error }),
            ),
      ),
    );
}
