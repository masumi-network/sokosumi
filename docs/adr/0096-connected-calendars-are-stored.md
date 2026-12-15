# Connected calendars are stored

- Status: Accepted; off until the privacy policy covers it
- Date: 2026-12-15
- Supersedes: the "no import table" option and "Nothing is stored in Sokosumi" in [ADR 0089](./0089-one-calendar-with-layers.md)

ADR 0089 read members' Google Calendars and Outlooks live through Composio on each Calendar read, behind a five-minute cache. A read with nothing cached waited for the slowest calendar (p95 1.6 to 1.9 s, up to 4.7 s), and each new range, time zone or Core instance started cold. The owner chose to keep a copy instead: Core stores each connected calendar's events and a background sync keeps them current, so a Calendar read is SQL and does not wait on a provider while the copy is current.

## Decisions

- **What is stored.** Title, time, place, links (the event's page and its Meet or Teams link), attendees' addresses and description: the fields the owner agreed to. With them go the metadata the Meetings layer needs: event kind (working location, out of office, focus time, birthday), the working location's label, the provider's status and private flag, and whether the owner declined. The organizer, contact references, the provider's raw payload and anything else are not stored. Declined and cancelled events are stored; the meeting rule still drops them on read.
- **Window.** Three months back to twelve months ahead, moved forward on each sync. A Calendar range outside it is read live as before, and is not stored.
- **Read.** A Calendar read takes a calendar from the copy only while the copy is current: its last sync complete, started under 45 minutes ago (three quarter-hour runs), with no failure since, and the range inside the window. Otherwise it reads the provider live as before the copy, so the copy never shows a calendar empty or unreadable that the provider can answer. A calendar the live read cannot answer either is unreadable, never free time.
- **Sync.** Every 15 minutes per connection (cron `/sync/connected-calendars` on the quarter hour), plus the first sync when a page finds a calendar never synced, plus a Refresh press. A read that stopped short (a later page failed, 5,000 events, or a reply without an event list) saves nothing and counts as a failure. A sync saves only while it still holds its connection, on the account it read; a read never overwrites an event Sokosumi edited or deleted after the read started. Provider change notifications are a later step.
- **Deletion.** The copy is deleted with the connection (disconnect, Soko Bot deletion, account deletion: foreign keys cascade), on reconnect to another account, when the member leaves the workspace, and when the provider says the grant itself is gone. A timeout, rate limit, 5xx or any failure without the provider's account code keeps the copy and retries with back-off; until the next complete sync the calendar is read live.
- **Visibility is unchanged.** A teammate's private calendar, or one whose owner left the workspace, is never read from the copy, checked as the events are read; busy, shared and hidden events are shaped at read time as in ADR 0089.
- **Refresh.** The owner of a calendar can sync it now, once a minute, and Connected calendars shows when it last synced. Teammates see neither.
- **Released behind `CONNECTED_CALENDAR_SYNC_ENABLED` and `CONNECTED_CALENDAR_SYNC_USER_IDS`.** Off by default until the privacy policy names the stored copy; while off the Calendar reads live exactly as before and the cron answers "Sync disabled". With it on, only the calendars of the listed accounts are synced, read from the copy and offered Refresh; every other calendar reads live. Taking an account off the list deletes its copy on the next sync run. The cron is scheduled; it does nothing while the flag is off.
- **Soko Bot readers stay live** for now (stand-up, briefings, meeting prep, runtime calendar, contact capture).

## Considered options

- **Shared fixed-window cache with a cron warm-up.** Rejected: still waits on unwarmed months, and Composio calls grow with every connection and window.
- **Meetings as a separate request after paint.** Rejected: moves the wait into a second call every client must make.
