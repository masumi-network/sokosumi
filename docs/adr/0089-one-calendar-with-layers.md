# One calendar with layers, a Team view and the team's connected calendars

- Status: Accepted
- Date: 2026-12-01

The workspace had three calendars wearing one name: Work › Calendar, the Social calendar tab and the embed on Company › Holidays were different components with different chips, filters and views. A loop that fires four times a day got one card per run, so a month read as a run log, and Week and Month disagreed about the same schedule. Nobody was in it: no view said who is away or whose post this is. Patrick asked for one calendar as a top-level tab that carries every dated thing in the workspace, the people who do it, and each person's own Google or Outlook calendar. This record fixes the shape and who sees what.

## Decisions

- **A rail group, one page.** "Calendar" is its own group in the sidebar, beside Work, Records, Company and Marketing, with rows Week, Month, Team, Agenda and Connected calendars. The rows are one page (`/calendar?view=…`); old `/calendar` links and `?types=` keep working. The Social calendar tab and the Holidays embed render the same component with a preset (`social` only, `leave` only) and lose their own calendars. Social keeps its status chips and network icons as how the social layer draws its entries.
- **One component, four densities.** Week is an hour grid with an all-day lane; Month shows four chips a day and "+n more"; Team puts people in rows across 14 days; Agenda lists plans by day. All four read through one Core call for the view's own range, drained whole on the server, so Week and Month can never disagree. Entries open a right panel, never a dialog or a page; the source keeps ownership and the panel offers the source's actions (move, skip, restore, open, reschedule, visibility).
- **Plans and runs are two kinds of time.** A run is a schedule firing; everything else is a plan a person made. With `collapse=day`, Core folds the runs of one schedule on one day into the first run with a `count`, for Month, Team and Agenda. Week shows runs one by one as thin rows. Agenda lists plans only and says how many loop runs it folded away. The month reads as a month again.
- **Every entry carries a person.** `person` is on every Calendar kind: who the Task is for or who owns its schedule, who scheduled the post, who created the issue or approved the plan, who added the contact, whose day away it is, whose calendar the meeting is from, whose bot runs. The rail lists the team with an away mark; Team rows come from the organization's members plus the Company team rows without an account; a member sees everyone's days away on the Calendar (the Company tab keeps its own narrower rule from ADR 0088).
- **Connected calendars are a layer, read through the connection that exists.** The Meetings layer reads each member's Google Calendar or Outlook events through the connection their personal Soko Bot already has (`fetchCalendarEvents`), for the visible range, cached per connection for five minutes. Nothing is written back; "Open in Google Calendar" edits the event where it lives. Bots keep the access they have today.
- **Visibility is the person's.** `calendarVisibility` (`PRIVATE`, `BUSY`, `SHARED`, default `BUSY`) sits on the integration connection, and `hiddenCalendarEventIds` hides single events. Core applies it before the response leaves: private is not in the payload, busy is kind, start, end, person and `busy: true`, shared adds the title. Guests, description, location and link reach the owner only, whatever the setting. Roles never override it; an owner or admin may read the Calendar `viewAs` a member, which shows less, never more. `GET` and `PATCH /workspaces/calendar/connections` and `POST …/{id}/hide` are the person's own; the CLI carries all three, MCP only the read.
- **Create by sentence, land where it belongs.** One box parses a sentence into kind, title, time, repeat and person with a small deterministic parser, shows what it understood, and on Enter writes through the API that exists: a task schedule or a one-off task, a draft post, a next step on a contact, days away. A meeting opens the provider with the fields prefilled until write access exists.
- **Keyboard and phone first.** `W M T A` switch views, `J K` move, `.` is today, `C` creates, `/` searches, `[` folds the rail, `?` lists the keys, Esc closes. On a phone Agenda opens first, Week shows three days, Month shows dots, Team shows bars and the panel is a sheet.
- **Filters say what they hide.** A chip row under the toolbar names hidden layers and chosen people with an × to clear. Empty states say why.
- **The look.** Tinted blocks (a `color-mix` of the layer colour and the card, 14 % light and 22 % dark) with the colour as text and a 2 px left bar, no borders or shadows; a hairline hour grid at 48 px per hour; weekend columns a shade darker; today's number in a filled ink circle; Iris only on the now-line (the brand keeps Iris off text). Layer colours come from the Masumi palette; meetings are slate.

## Considered options

- **Three calendars kept in step by convention.** Rejected: they had drifted within a week of the third one landing.
- **Collapsing runs in Web only.** Rejected: the CLI and MCP read the same Calendar and would keep reading a run log; Core folds, Web only stitches a day across a page boundary.
- **A `calendar_event` table of imported events.** Rejected: a copy of someone's calendar is a second truth and a privacy liability; a five-minute cache in front of the existing read is enough for a calendar view.
- **Owners see teammates' calendars in full.** Rejected on Patrick's answer: the setting is the person's, and planning needs busy time, not titles.
- **A model-backed sentence parser.** Rejected for now: five kinds and a handful of time shapes parse deterministically, instantly and offline; the preview shows what was understood before anything is written.

## Consequences

- Core's `/workspaces/calendar` grows `person` on every entry, `count` on runs, and the `meetings` type; clients that ignored unknown fields keep working.
- A connected calendar is read once per five minutes per Core instance, not per viewer; a provider outage empties the layer for that connection and logs one warning.
- The Company tab's "members see their own holidays" rule no longer holds on the Calendar, where every member sees who is away.
- `@fullcalendar/react` leaves the Web app; the grid is a few hundred lines of CSS grid and absolute positioning the team owns.
