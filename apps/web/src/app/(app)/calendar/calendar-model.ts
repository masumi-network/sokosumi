import type {
  CalendarPerson,
  CompanyLeaveCalendarItem,
  MeetingCalendarItem,
  SokoBotRunCalendarItem,
  WorkspaceCalendarEntry,
  WorkspaceCalendarItem,
} from "@sokosumi/core-client";
import { taskRef } from "@/app/chat/utils/room-message-task-links";
import { newsletterHref } from "@/app/newsletter/newsletter-tabs";
import { taskSchedulePath } from "@/app/tasks/utils/task-schedule-view";
import { sokoBotConsoleRoute } from "@/lib/soko-bot/constants";
import {
  type CalendarType,
  calendarTypeOf,
  type FoldableType,
  isFoldable,
} from "./calendar-types";

/** The layer colour, a `globals.css` token, read as `--k` by `.calendar-block`. */
export const LAYER_COLOR: Record<CalendarType, string> = {
  tasks: "var(--calendar-task)",
  sokoBot: "var(--calendar-bot)",
  social: "var(--calendar-social)",
  newsletter: "var(--calendar-newsletter)",
  marketing: "var(--calendar-marketing)",
  contacts: "var(--calendar-contact)",
  leave: "var(--calendar-leave)",
  meetings: "var(--calendar-meeting)",
};

export function layerStyle(type: CalendarType) {
  return { "--k": LAYER_COLOR[type] } as React.CSSProperties;
}

/**
 * Two colours only: your own meetings in the meeting blue, everything else
 * (plans, a teammate's time) in neutral. The layer hues live in the Show
 * popover's dots and the panel's kind label.
 */
export function blockStyle(
  entry: WorkspaceCalendarEntry,
  viewerId: string | null,
) {
  const mine =
    entry.kind === "meeting" &&
    !entry.busy &&
    (entry.own || entry.person?.id === viewerId);
  return {
    "--k": mine
      ? entry.provider === "outlook"
        ? "var(--calendar-outlook)"
        : entry.provider === "sokosumi"
          ? "var(--calendar-meeting)"
          : "var(--calendar-google)"
      : "var(--calendar-contact)",
  } as React.CSSProperties;
}

/** The person's own Sokosumi calendar: always there, no connection behind it. */
export const SOKOSUMI_CALENDAR = "sokosumi";

/** Short provider name for toasts and labels. */
export function providerLabel(provider: string): string {
  return provider === "outlook"
    ? "Outlook"
    : provider === "sokosumi"
      ? "Sokosumi"
      : "Google";
}

/** The calendar a new event goes to: the last one used, else a connected one, else Sokosumi's own. */
export function defaultCalendar<T extends { id: string; provider: string }>(
  connections: readonly T[],
  lastUsedId: string | null,
): T | null {
  return (
    connections.find((row) => row.id === lastUsedId) ??
    connections.find((row) => row.provider !== SOKOSUMI_CALENDAR) ??
    connections[0] ??
    null
  );
}

export const HOUR_PX = 44;
/** Agenda and Team look two weeks ahead. */
export const AGENDA_DAYS = 14;
/** A run has no duration; it is drawn as a thin row of 20 minutes. */
const RUN_MS = 20 * 60 * 1000;
/** A plan without an end (a post, an issue) is drawn half an hour tall. */
const PLAN_MS = 30 * 60 * 1000;

/** `yyyy-MM-dd` of an instant in a zone. */
export function dayKeyOf(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}-${value("month")}-${value("day")}`;
}

/** Hours since the day began in a zone, with minutes as a fraction. */
export function hourOf(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? "0");
  return value("hour") + value("minute") / 60;
}

export function addDays(dayKey: string, days: number): string {
  const date = new Date(`${dayKey}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The Monday of the week a `yyyy-MM-dd` day is in. */
export function weekStartOf(dayKey: string): string {
  const date = new Date(`${dayKey}T12:00:00Z`);
  return addDays(dayKey, -((date.getUTCDay() + 6) % 7));
}

export function dayKeys(from: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => addDays(from, index));
}

/** The 42 `yyyy-MM-dd` days of the Month grid around `date`, Monday first. */
export function monthGridDays(date: string): string[] {
  return dayKeys(weekStartOf(`${date.slice(0, 7)}-01`), 42);
}

/** 0 is Monday, 6 is Sunday. */
export function weekdayOf(dayKey: string): number {
  return (new Date(`${dayKey}T12:00:00Z`).getUTCDay() + 6) % 7;
}

export function isWeekend(dayKey: string): boolean {
  return weekdayOf(dayKey) >= 5;
}

/** A Task Schedule Run or a Soko Bot run: the two kinds Core folds per day. */
export function isRun(
  entry: WorkspaceCalendarEntry,
): entry is WorkspaceCalendarEntry &
  (WorkspaceCalendarItem | SokoBotRunCalendarItem) {
  return entry.kind === "RUN" || entry.kind === "sokoBotRun";
}

/** How many runs the entry stands for; 1 for anything that is not a folded run. */
export function runCount(entry: WorkspaceCalendarEntry): number {
  return isRun(entry) ? (entry.count ?? 1) : 1;
}

/** A schedule's runs folded by Core: more than one run that day. */
export function isLoop(entry: WorkspaceCalendarEntry): boolean {
  return runCount(entry) > 1;
}

/** The ids of automation: what a schedule, a Soko Bot run or a post feed fires. Core flags it. */
export function loopIds(
  entries: readonly WorkspaceCalendarEntry[],
): Set<string> {
  return new Set(
    entries
      .filter((entry) => "automation" in entry && entry.automation === true)
      .map((entry) => entry.id),
  );
}

/** Loops per foldable layer on one day, for the pills and the Month fold-line. */
export function foldCounts(
  entries: readonly WorkspaceCalendarEntry[],
  loops: ReadonlySet<string>,
  folded: readonly FoldableType[],
  day: string,
  timeZone: string,
): { type: FoldableType; count: number }[] {
  const counts = new Map<FoldableType, number>();
  for (const entry of entries) {
    const type = calendarTypeOf(entry);
    if (!isFoldable(type) || !folded.includes(type) || !loops.has(entry.id))
      continue;
    if (dayKeyOf(entry.scheduledAt, timeZone) !== day) continue;
    counts.set(type, (counts.get(type) ?? 0) + runCount(entry));
  }
  return [...counts].map(([type, count]) => ({ type, count }));
}

/** A folded loop: off the grid, in its day's pill. */
export function isFolded(
  entry: WorkspaceCalendarEntry,
  loops: ReadonlySet<string>,
  folded: readonly FoldableType[],
): boolean {
  const type = calendarTypeOf(entry);
  return isFoldable(type) && folded.includes(type) && loops.has(entry.id);
}

/** Google's working location: a chip beside the day number, never an entry. */
export function isMarker(entry: WorkspaceCalendarEntry): boolean {
  return entry.kind === "meeting" && entry.eventType === "workingLocation";
}

/** Out of office from a connected calendar: an away strip, like days away. */
export function isOutOfOffice(
  entry: WorkspaceCalendarEntry,
): entry is WorkspaceCalendarEntry & MeetingCalendarItem {
  return entry.kind === "meeting" && entry.eventType === "outOfOffice";
}

/** The owner's working location on a day, if Google says one. */
export function workingLocationOn(
  entries: readonly WorkspaceCalendarEntry[],
  day: string,
  timeZone: string,
): string | null {
  for (const entry of entries) {
    if (
      entry.kind === "meeting" &&
      entry.eventType === "workingLocation" &&
      dayKeyOf(entry.scheduledAt, timeZone) === day
    )
      return entry.workingLocation ?? "office";
  }
  return null;
}

export interface Away {
  entry: WorkspaceCalendarEntry;
  person: CalendarPerson | null;
  name: string;
  /** A leave kind, or `outOfOffice`. */
  kind:
    | NonNullable<CompanyLeaveCalendarItem["leaveKind"]>
    | "AWAY"
    | "outOfOffice";
}

/** Who is away on a day: days away from Company and out of office from a calendar. */
export function awayOn(
  entries: readonly WorkspaceCalendarEntry[],
  day: string,
  timeZone: string,
): Away[] {
  const out: Away[] = [];
  for (const entry of entries) {
    if (entry.kind === "companyLeave" && entry.date === day) {
      out.push({
        entry,
        person: entry.person ?? null,
        name: entry.personName,
        // A member sees a teammate's dates only, not the kind.
        kind: entry.leaveKind ?? "AWAY",
      });
    } else if (isOutOfOffice(entry)) {
      const from = dayKeyOf(entry.scheduledAt, timeZone);
      const to = entry.endsAt
        ? dayKeyOf(new Date(entry.endsAt.getTime() - 1), timeZone)
        : from;
      if (day >= from && day <= to)
        out.push({
          entry,
          person: entry.person ?? null,
          name: entry.person?.name ?? "",
          kind: "outOfOffice",
        });
    }
  }
  return out;
}

export function isAllDay(entry: WorkspaceCalendarEntry): boolean {
  return (
    entry.kind === "contactFollowUp" ||
    entry.kind === "companyLeave" ||
    (entry.kind === "meeting" && entry.allDay)
  );
}

/** A link the owner can join from: Meet, Teams or a link typed as the place. */
export function joinLink(entry: WorkspaceCalendarEntry): string | null {
  if (entry.kind !== "meeting" || !entry.own) return null;
  if (entry.joinUrl) return entry.joinUrl;
  const place = entry.location ?? "";
  return /^https?:\/\//.test(place) ? place : null;
}

/**
 * The Sokosumi Task an event's notes link, as an in-app path, and the notes
 * without that link: time blocked for a Task keeps its link there, and Open
 * task shows it. Only a full Sokosumi Task URL counts.
 */
export function taskLinkIn(
  text: string | null,
): { path: string; notes: string } | null {
  for (const word of text?.split(/\s+/) ?? []) {
    const ref = /^https:\/\//.test(word) ? taskRef(word) : null;
    if (!ref || !text) continue;
    const notes = text
      .replace(word, "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .join("\n");
    return { path: `/tasks/${encodeURIComponent(ref)}`, notes };
  }
  return null;
}

export function entryEnd(entry: WorkspaceCalendarEntry): Date {
  if (entry.kind === "meeting" && entry.endsAt) return entry.endsAt;
  const length = isRun(entry) ? RUN_MS : PLAN_MS;
  return new Date(entry.scheduledAt.getTime() + length);
}

export function entryTitle(entry: WorkspaceCalendarEntry): string {
  switch (entry.kind) {
    case "RUN":
    case "RUN_AT":
      return entry.taskName;
    case "socialPost":
      return entry.text;
    case "newsletterIssue":
      return entry.subject;
    case "contactFollowUp":
      return entry.name;
    case "marketingPiece":
      return entry.title;
    case "sokoBotRun":
      return entry.name;
    case "companyLeave":
      return entry.personName;
    case "meeting":
      return entry.title ?? "";
  }
}

/** What the entry says under its title: project, source, status. */
export function entryDetail(entry: WorkspaceCalendarEntry): string | null {
  switch (entry.kind) {
    case "socialPost":
      return entry.projectName;
    case "newsletterIssue":
      return entry.projectName;
    case "marketingPiece":
      return [entry.projectName, entry.channel].filter(Boolean).join(" · ");
    case "contactFollowUp":
      return entry.nextStep;
    case "sokoBotRun":
      return [entry.botName, entry.projectName].filter(Boolean).join(" · ");
    case "meeting":
      return entry.location;
    default:
      return null;
  }
}

/** A busy block: a teammate's meeting whose title stays with them. */
export function isBusy(entry: WorkspaceCalendarEntry): boolean {
  return entry.kind === "meeting" && entry.busy;
}

export function entryStatus(entry: WorkspaceCalendarEntry): string | null {
  switch (entry.kind) {
    case "RUN":
    case "RUN_AT":
      return (
        entry.taskStatus ?? (entry.state === "PLANNED" ? "upcoming" : null)
      );
    case "socialPost":
      return entry.status;
    case "newsletterIssue":
      return entry.status;
    case "marketingPiece":
      return entry.status;
    case "sokoBotRun":
      return entry.runState;
    default:
      return null;
  }
}

/** Where the entry is edited; null when it opens nowhere. */
export function entryHref(entry: WorkspaceCalendarEntry): string | null {
  switch (entry.kind) {
    case "RUN":
      return entry.taskId
        ? `/tasks/${entry.taskId}`
        : entry.scheduleId
          ? taskSchedulePath(entry.scheduleId)
          : null;
    case "RUN_AT":
      return `/tasks/${entry.taskId}`;
    case "socialPost":
      return `/social?projectId=${encodeURIComponent(entry.sourceProjectId)}&postId=${encodeURIComponent(entry.postId)}`;
    case "newsletterIssue":
      return newsletterHref(
        `/newsletter/issues/${encodeURIComponent(entry.issueId)}`,
        entry.sourceProjectId,
      );
    case "contactFollowUp":
      return `/contacts?contact=${encodeURIComponent(entry.contactId)}`;
    case "marketingPiece":
      return entry.fileId
        ? `/drive/files/${encodeURIComponent(entry.fileId)}`
        : null;
    case "sokoBotRun":
      return `${sokoBotConsoleRoute(entry.shared ? entry.sokoBotId : null)}?schedule=${encodeURIComponent(entry.scheduleId)}`;
    case "companyLeave":
      return "/company/holidays";
    case "meeting":
      return entry.link;
  }
}

interface Timed {
  start: number;
  end: number;
}

/**
 * Entries that overlap in time share the column side by side: each gets a
 * lane and the number of lanes in its cluster, like Notion Calendar does.
 */
export function lanes<T extends Timed>(
  items: readonly T[],
): (T & { lane: number; lanes: number })[] {
  const sorted = [...items].sort(
    (a, b) => a.start - b.start || b.end - b.start - (a.end - a.start),
  );
  const out: (T & { lane: number; lanes: number })[] = [];
  let cluster: (T & { lane: number; lanes: number })[] = [];
  let clusterEnd = 0;
  const flush = () => {
    const count = Math.max(1, ...cluster.map((item) => item.lane + 1));
    for (const item of cluster) {
      item.lanes = count;
      out.push(item);
    }
    cluster = [];
  };
  for (const item of sorted) {
    if (cluster.length > 0 && item.start >= clusterEnd) flush();
    const taken = new Set(
      cluster
        .filter((other) => other.end > item.start)
        .map((other) => other.lane),
    );
    let lane = 0;
    while (taken.has(lane)) lane += 1;
    cluster.push({ ...item, lane, lanes: 1 });
    clusterEnd = Math.max(clusterEnd, item.end);
  }
  flush();
  return out;
}

/**
 * Core folds a schedule's runs per day within one page; a day that crosses a
 * page boundary comes back as two entries. Sum them here, once the range is
 * whole.
 */
export function stitchCollapsed(
  entries: readonly WorkspaceCalendarEntry[],
  timeZone: string,
): WorkspaceCalendarEntry[] {
  const seen = new Map<string, WorkspaceCalendarEntry & { count?: number }>();
  const out: WorkspaceCalendarEntry[] = [];
  for (const entry of entries) {
    if (!isRun(entry) || entry.count === undefined) {
      out.push(entry);
      continue;
    }
    const key = `${entry.kind}:${entry.scheduleId}:${dayKeyOf(entry.scheduledAt, timeZone)}`;
    const first = seen.get(key);
    if (first) {
      first.count = (first.count ?? 1) + entry.count;
      continue;
    }
    const copy = { ...entry };
    seen.set(key, copy);
    out.push(copy);
  }
  return out;
}

export function leaveOn(
  entries: readonly WorkspaceCalendarEntry[],
  dayKey: string,
): CompanyLeaveCalendarItem[] {
  return entries.filter(
    (entry): entry is WorkspaceCalendarEntry & CompanyLeaveCalendarItem =>
      entry.kind === "companyLeave" && entry.date === dayKey,
  );
}

export function personOf(entry: WorkspaceCalendarEntry): CalendarPerson | null {
  return entry.person ?? null;
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

export function initials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

/** Entries by layer, for the rail's counts; loops count as one. */
export function countByLayer(
  entries: readonly WorkspaceCalendarEntry[],
): Partial<Record<CalendarType, number>> {
  const counts: Partial<Record<CalendarType, number>> = {};
  for (const entry of entries) {
    const type = calendarTypeOf(entry);
    counts[type] = (counts[type] ?? 0) + 1;
  }
  return counts;
}

/** The month most of `days` fall in, `yyyy-MM`; a tie goes to the later one. */
export function majorityMonth(days: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const day of days) {
    const month = day.slice(0, 7);
    counts.set(month, (counts.get(month) ?? 0) + 1);
  }
  return [...counts].reduce((best, next) =>
    next[1] >= best[1] ? next : best,
  )[0];
}

/** Titled meetings that repeat at the same time of day at least `min` times: a standup, not an event. */
export function recurringMeetingIds(
  entries: readonly WorkspaceCalendarEntry[],
  timeZone: string,
  min = 4,
): Set<string> {
  const groups = new Map<string, string[]>();
  for (const entry of entries) {
    if (entry.kind !== "meeting" || !entry.title || entry.allDay) continue;
    const at = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(entry.scheduledAt);
    const key = `${entry.title}|${at}`;
    groups.set(key, [...(groups.get(key) ?? []), entry.id]);
  }
  return new Set(
    [...groups.values()].filter((ids) => ids.length >= min).flat(),
  );
}
