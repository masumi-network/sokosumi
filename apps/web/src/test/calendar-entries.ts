import type {
  CompanyLeaveCalendarItem,
  MeetingCalendarItem,
} from "@sokosumi/core-client";

const SOURCE = {
  sourceId: "workspace:w1",
  sourceProjectId: null,
  sourceWorkspaceId: "11111111-1111-7111-8111-111111111111",
  sourceType: "WORKSPACE",
} as const;

const person = (id: string) => ({ id, name: id, image: null });

/** A teammate's timed meeting from a connected calendar, as Core sends it. */
export function meetingEntry(
  who: string,
  from: string,
  to: string,
  overrides: Partial<MeetingCalendarItem> = {},
): MeetingCalendarItem {
  return {
    id: `meeting:${who}:${from}`,
    kind: "meeting",
    scheduledAt: new Date(from),
    endsAt: new Date(to),
    allDay: false,
    connectionId: "22222222-2222-7222-8222-222222222222",
    provider: "googlecalendar",
    eventId: `${who}-${from}`,
    busy: true,
    eventType: "meeting",
    workingLocation: null,
    title: null,
    own: false,
    visibility: null,
    location: null,
    guests: [],
    description: null,
    link: null,
    joinUrl: null,
    person: person(who),
    ...SOURCE,
    ...overrides,
  };
}

/** One day of a teammate's Company leave, as a member reads it. */
export function leaveEntry(
  who: string,
  date: string,
): CompanyLeaveCalendarItem {
  return {
    id: `leave:${who}:${date}`,
    kind: "companyLeave",
    scheduledAt: new Date(`${date}T00:00:00.000Z`),
    leaveId: "33333333-3333-7333-8333-333333333333",
    personId: "44444444-4444-7444-8444-444444444444",
    personName: who,
    userId: who,
    leaveKind: null,
    date,
    from: date,
    to: date,
    allDay: true,
    person: person(who),
    ...SOURCE,
  };
}
