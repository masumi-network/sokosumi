import { z } from "@hono/zod-openapi";
import {
  CalendarSourceType,
  type Prisma,
  type TaskStatus,
} from "@sokosumi/database";

import type { PrismaRaw } from "@sokosumi/database/client";

import { getCalendarSourceId } from "@/helpers/calendar-source";
import { toLocalDateKey } from "@/helpers/task-schedule";
import prisma from "@/lib/db/prisma";
import type {
  CalendarType,
  calendarPersonSchema,
  workspaceCalendarEntrySchema,
} from "@/schemas/workspace-calendar.schema";
import type { TaskScheduleReader } from "@/services/task-schedule-read.service";

export interface CalendarCursor {
  id: string;
  scheduledAt: string;
}

export interface WorkspaceCalendarReadQuery {
  includeSocialPosts?: boolean;
  types?: CalendarType[];
  timeZone?: string;
  agendaOnly?: boolean;
  assigneeId?: string;
  assigneeUserId?: string;
  from: Date;
  to: Date;
  requestedCursor: string | null;
  limit: number;
  scope: "owned" | "workspace";
  status?: TaskStatus;
  collapse?: "day";
  /** The member whose view of connected calendars to read; the caller otherwise. */
  viewAs?: string;
}

/**
 * What the caller may read: the Tasks that released Runs created, and, as
 * `scheduleReader`, whose Task Schedules' planned Runs it sees and changes
 * (by the Task Schedule rules). A null reader sees no planned Runs.
 */
export interface CalendarAccessWhere {
  scheduleReader: TaskScheduleReader | null;
  task: Prisma.TaskWhereInput;
  taskSql: PrismaRaw.Sql;
}

export interface WorkspaceCalendarReadOptions {
  projectId?: string;
  sourceId?: string;
  access?: CalendarAccessWhere;
  viewerManagesCompany?: boolean;
}

export type CalendarEntry = z.infer<typeof workspaceCalendarEntrySchema>;
export type CalendarPerson = z.infer<typeof calendarPersonSchema>;

interface PersonAccount {
  id: string;
  name: string;
  image?: string | null;
}

/** The person an entry carries, from a user row; null when nobody is behind it. */
export function calendarPerson(
  user: PersonAccount | null | undefined,
): CalendarPerson | null {
  return user
    ? { id: user.id, name: user.name, image: user.image ?? null }
    : null;
}

/** The users behind ids a row keeps without a relation, in one query. */
export async function usersById(
  ids: readonly (string | null | undefined)[],
): Promise<Map<string, CalendarPerson>> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (wanted.length === 0) return new Map();
  const users = await prisma.user.findMany({
    where: { id: { in: wanted } },
    select: { id: true, name: true, image: true },
  });
  return new Map(users.map((user) => [user.id, calendarPerson(user)!]));
}

/**
 * `collapse=day`: the runs of one schedule on one day become the day's first
 * run with `count`. Only Task Schedule Runs and Soko Bot runs fold; every
 * other kind is one plan a person made. Order is kept.
 */
export function collapseRunsByDay(
  entries: readonly CalendarEntry[],
  timeZone: string,
): CalendarEntry[] {
  const seen = new Map<string, CalendarEntry & { count?: number }>();
  const out: CalendarEntry[] = [];
  for (const entry of entries) {
    const scheduleId =
      entry.kind === "RUN" || entry.kind === "sokoBotRun"
        ? entry.scheduleId
        : null;
    if (!scheduleId) {
      out.push(entry);
      continue;
    }
    const key = `${entry.kind}:${scheduleId}:${toLocalDateKey(new Date(entry.scheduledAt), timeZone)}`;
    const count = "count" in entry ? (entry.count ?? 1) : 1;
    const first = seen.get(key);
    if (first) {
      first.count = (first.count ?? 1) + count;
      continue;
    }
    const copy = { ...entry, count };
    seen.set(key, copy);
    out.push(copy);
  }
  return out;
}

export interface CalendarReadContext {
  workspaceId: string;
  userId: string;
  query: WorkspaceCalendarReadQuery & { cursor: CalendarCursor | null };
  options: WorkspaceCalendarReadOptions;
  countTotal?: boolean;
  legacyFoldFrom?: CalendarCursor;
}

/** One Layer’s ordered entries, with more after them and its first-page total. */
export interface CalendarReaderResult {
  items: CalendarEntry[];
  hasMore: boolean;
  total: number;
}

export type CalendarReader = (
  ctx: CalendarReadContext,
) => Promise<CalendarReaderResult>;

export const NO_ENTRIES: CalendarReaderResult = {
  items: [],
  hasMore: false,
  total: 0,
};

/** A first page below its candidate cap already contains every matching row. */
export async function readWithCalendarTotal<T>(
  read: readonly T[] | PromiseLike<readonly T[]>,
  count: () => number | PromiseLike<number>,
  { query: { cursor, limit }, countTotal }: CalendarReadContext,
) {
  if (countTotal === false) return [await read, 0] as const;
  if (cursor) return Promise.all([read, count()]);
  const rows = await read;
  const total = rows.length <= limit ? rows.length : await count();
  return [rows, total] as const;
}

/** The four source fields every Calendar entry carries. */
export function calendarEntrySource(args: {
  workspaceId: string;
  projectId: string | null;
}) {
  const sourceType = args.projectId
    ? CalendarSourceType.PROJECT
    : CalendarSourceType.WORKSPACE;
  const fields = {
    sourceWorkspaceId: args.workspaceId,
    sourceType,
    sourceProjectId: args.projectId,
  };
  return {
    sourceId: getCalendarSourceId(fields),
    ...fields,
  };
}

/**
 * Entries sort by (scheduledAt, id). Run and Run at ids are lowercase UUIDs;
 * every other id starts with a prefix above any UUID ("followup:",
 * "marketing:", "newsletter:", "social:", "sokobot:"). So after a non-UUID cursor no Run
 * is left at the cursor's time, and a prefixed kind tells from the cursor
 * alone which of its entries follow.
 */
export function compareEntries(a: CalendarCursor, b: CalendarCursor): number {
  return (
    a.scheduledAt.localeCompare(b.scheduledAt) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/**
 * The id filter for a prefixed kind's entries at the cursor's own time: the
 * ones after the cursor when it is one of them, all when its id sorts below
 * the prefix, none otherwise.
 */
export function idFilterAtCursorTime(
  prefix: string,
  cursor: CalendarCursor,
): { id?: { gt: string } } | null {
  if (cursor.id.startsWith(prefix)) {
    const id = z.uuid().safeParse(cursor.id.slice(prefix.length).split(":")[0]);
    return id.success ? { id: { gt: id.data } } : null;
  }
  return prefix > cursor.id ? {} : null;
}

/** For readers that filter in memory: their entries after the cursor, in order. */
export function layerPage(
  items: CalendarEntry[],
  limit: number,
  total: number,
): CalendarReaderResult {
  return { items: items.slice(0, limit), hasMore: items.length > limit, total };
}

export function pageInMemory(
  entries: CalendarEntry[],
  { query, countTotal }: CalendarReadContext,
): CalendarReaderResult {
  const { cursor } = query;
  return layerPage(
    entries
      .filter((entry) => !cursor || compareEntries(entry, cursor) > 0)
      .sort(compareEntries),
    query.limit,
    countTotal === false ? 0 : entries.length,
  );
}
