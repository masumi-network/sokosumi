import "server-only";

import type {
  CalendarConnection,
  CalendarTeamPerson,
  ConnectedCalendarRef,
  Project,
  WorkspaceCalendarEntry,
  WorkspaceCalendarSource,
} from "@sokosumi/core-client";
import {
  CALENDAR_MAX_PAGE_LIMIT,
  isValidTimezone,
  type Session,
} from "@sokosumi/utils";
import { cacheLife } from "next/cache";
import { notFound, unstable_rethrow } from "next/navigation";
import { connection } from "next/server";
import { getTimeZone } from "next-intl/server";
import { Temporal } from "temporal-polyfill";
import { awayByUser } from "@/app/tasks/utils/assignee-away";
import { getUserOptions } from "@/app/tasks/utils/coworker-options";
import {
  ASSIGNEE_LEAVE_LIMIT,
  listAwayOn,
  listTaskAssigneeOptions,
  readerToday,
} from "@/app/tasks/utils/task-assignee-options";
import type { ProjectFilterOption } from "@/app/tasks/utils/tasks-filters";
import { getSession, getSessionResult } from "@/lib/auth/auth.server";
import { CoreAuthUnavailableError } from "@/lib/auth/errors";
import { coreClient } from "@/lib/clients/core.client";
import { getProjectFilterOptions } from "@/lib/helpers/project-filter-options";
import { PREFETCHED_CONTENT_STALE_SECONDS } from "@/lib/navigation/prefetched-content-stale-time";
import { isNewsletterEnabled } from "@/lib/newsletter-access.server";
import { zonedDateTimeLocalToUtc } from "@/lib/schedules/zoned-datetime";
import { reportCalendarConnectionsError } from "@/lib/sentry/report-calendar-connections-error";
import { projectService } from "@/lib/services/project.service";
import { taskService } from "@/lib/services/task.service";
import type { CoworkerOption } from "@/lib/types/coworker";
import { collectCursorPages } from "@/lib/utils/collect-cursor-pages";
import { AGENDA_DAYS, addDays, dayKeyOf, weekStartOf } from "./calendar-model";
import {
  availableCalendarTypes,
  CALENDAR_VIEWS,
  type CalendarType,
  type CalendarView,
  calendarTypesQuery,
} from "./calendar-types";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Core refuses a range further out than this; the month arrows stop there. */
const HORIZON_DAYS = 90;

export interface CalendarPageSearchParams {
  date?: string;
  projectId?: string;
  /** The layers shown: comma-separated `CalendarType`s. */
  types?: string;
  /** The people shown: comma-separated ids. */
  people?: string;
  viewAs?: string;
  postStatus?: string;
  view?: string;
  timezone?: string;
  preset?: string;
  fold?: string;
  auto?: string;
  hideCal?: string;
  /** An entry whose details open on arrival. */
  entry?: string;
}

export interface LoadedWorkspaceCalendarPage {
  activeOrganizationId: string | null;
  currentUserId: string | null;
  workspaceId: string;
  calendarKey: string;
  /** The server's clock when it began to read this page. */
  loadedAt: number;
  coworkerOptions: CoworkerOption[];
  /** The day the view is on, `yyyy-MM-dd` in `renderedTimezone`. */
  initialDate: string;
  /** Today, `yyyy-MM-dd` in `renderedTimezone`, so the server and browser agree. */
  todayKey: string;
  /** The view the range was read for; the component may still default a phone to Agenda. */
  view: CalendarView | null;
  items: WorkspaceCalendarEntry[];
  /** The last `yyyy-MM-dd` the month arrows may reach. */
  latestDate: string;
  newsletterEnabled: boolean;
  project: Project | null;
  projectOptions: ProjectFilterOption[];
  /** The `yyyy-MM-dd` days the read covers, first and one past the last. */
  range: { fromDay: string; toDay: string };
  /**
   * The days Find a time may suggest in: the read's, up to the day Core's
   * horizon cuts. Null when the read leaves out meetings or leave, misses a
   * connected calendar, or is someone else's: missing data would look free.
   */
  freeTimeRange: { fromDay: string; toDay: string } | null;
  renderedTimezone: string;
  sources: WorkspaceCalendarSource[];
  people: CalendarTeamPerson[];
  canViewAs: boolean;
  /** The viewer's own connected calendars; empty for an embed. */
  connections: CalendarConnection[];
  /** Connected calendars whose meetings the read is missing: still loading, or unreadable. */
  missingCalendars: MissingCalendars;
}

export interface MissingCalendars {
  loading: ConnectedCalendarRef[];
  unreadable: ConnectedCalendarRef[];
}

export function parseCalendarView(
  value: string | undefined,
): CalendarView | null {
  return CALENDAR_VIEWS.find((view) => view === value) ?? null;
}

/**
 * The days a view shows around its day: Week its Monday to Sunday, Month the
 * six weeks of its grid, Team two weeks from its Monday, Agenda two weeks
 * from today. Without a view, the week: a phone then asks for Agenda.
 */
export function calendarRangeDays(
  view: CalendarView | null,
  date: string,
  today: string,
): { fromDay: string; toDay: string } {
  switch (view) {
    case "month": {
      const first = `${date.slice(0, 7)}-01`;
      const fromDay = weekStartOf(first);
      return { fromDay, toDay: addDays(fromDay, 42) };
    }
    case "team": {
      const fromDay = weekStartOf(date);
      return { fromDay, toDay: addDays(fromDay, AGENDA_DAYS) };
    }
    case "agenda":
      return { fromDay: today, toDay: addDays(today, AGENDA_DAYS) };
    case "day":
      return { fromDay: date, toDay: addDays(date, 1) };
    default: {
      const fromDay = weekStartOf(date);
      return { fromDay, toDay: addDays(fromDay, 7) };
    }
  }
}

function isDayKey(value: string | undefined): value is string {
  return Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value));
}

function projectOptionFromProject(project: Project): ProjectFilterOption {
  return {
    id: project.id,
    name: project.name,
    logo: project.logo,
    designMd: project.designMd,
    briefingUrl: project.briefingUrl,
    contextMd: project.contextMd,
  };
}

export interface WorkspaceCalendarPageInput {
  projectId?: string;
  requested: CalendarPageSearchParams;
  /** An embed's fixed layers; otherwise every layer the workspace offers, and the URL's `types` filters in the browser. */
  types?: readonly CalendarType[];
  /** The view an embed opens on when the URL names none. */
  defaultView?: CalendarView;
  /** The zone the calendar renders in, resolved from the request. */
  timezone: string;
}

/**
 * The calendar's Core reads for one session: the whole range of the view in
 * one call, paged until done, so no view ever loads a day at a time. `null`
 * means the route's Project is not there: the caller answers 404 outside any
 * cache.
 */
export async function readWorkspaceCalendarPage(
  {
    projectId: routeProjectId,
    requested,
    types,
    defaultView,
    timezone,
  }: WorkspaceCalendarPageInput,
  session: Session | null,
): Promise<LoadedWorkspaceCalendarPage | null> {
  const loadedAt = Date.now();
  const activeOrganizationId = session?.session?.activeOrganizationId ?? null;
  const calendarTimezone = isValidTimezone(timezone) ? timezone : "UTC";
  const todayKey = Temporal.Now.plainDateISO(calendarTimezone).toString();
  const view = parseCalendarView(requested.view) ?? defaultView ?? null;
  const latestDate = addDays(todayKey, HORIZON_DAYS);
  const requestedDate = isDayKey(requested.date) ? requested.date : todayKey;
  const initialDate = requestedDate > latestDate ? latestDate : requestedDate;
  const range = calendarRangeDays(view, initialDate, todayKey);
  const from = zonedDateTimeLocalToUtc(
    `${range.fromDay}T00:00`,
    calendarTimezone,
  );
  const to = zonedDateTimeLocalToUtc(`${range.toDay}T00:00`, calendarTimezone);
  if (!from || !to)
    throw new Error("Calendar range could not be placed in its zone");
  // Core allows at most 90 days from now; the grid's trailing days past that are cut.
  const horizon = new Date(Date.now() + HORIZON_DAYS * DAY_MS);
  // Day and Week draw every run; the others fold a schedule's day to one entry.
  const collapse =
    view === null || view === "week" || view === "day"
      ? undefined
      : ("day" as const);
  // Started once the range is known, so a bad date throws before any read is
  // left without a handler.
  const catalogRead = taskService.getWorkspaceCalendarSources({
    includeSocialPosts: "true",
  });
  const projectRead = routeProjectId
    ? projectService.getProjectById(routeProjectId)
    : Promise.resolve(null);
  // The entries need only the Project and the layers, so they are read beside
  // the sources and the team, not after them; `viewAs` alone waits for
  // whether the viewer may use it.
  const entriesRead = Promise.all([
    projectRead,
    isNewsletterEnabled(),
    requested.viewAs ? catalogRead.then((catalog) => catalog.canViewAs) : false,
  ]).then(async ([project, newsletterEnabled, canViewAs]) => {
    if (routeProjectId && !project) return null;
    const availableTypes = availableCalendarTypes(newsletterEnabled, {
      projectId: routeProjectId ?? requested.projectId ?? null,
    });
    // Every layer is read, so switching one on in the rail is instant.
    const selectedTypes: readonly CalendarType[] = types ?? availableTypes;
    const typesQuery = calendarTypesQuery(selectedTypes);
    const calendarQuery = {
      from,
      to: to > horizon ? horizon : to,
      types: typesQuery,
      timeZone: calendarTimezone,
      collapse,
      limit: CALENDAR_MAX_PAGE_LIMIT,
      viewAs: canViewAs && requested.viewAs ? requested.viewAs : undefined,
    };
    const read = (cursor?: string) => {
      const query = { ...calendarQuery, ...(cursor && { cursor }) };
      return project
        ? projectService.getProjectCalendar(project.id, query)
        : taskService.getWorkspaceCalendar({
            ...query,
            projectId: requested.projectId,
          });
    };
    // Only the workspace Calendar reads meetings. Each page answers for itself:
    // a calendar can start loading between pages, so every page's gaps count.
    const missingCalendars: MissingCalendars = { loading: [], unreadable: [] };
    const note = (page: Awaited<ReturnType<typeof read>>) => {
      const missing =
        page.pagination && "connectedCalendars" in page.pagination
          ? page.pagination.connectedCalendars
          : undefined;
      for (const state of ["loading", "unreadable"] as const)
        for (const calendar of missing?.[state] ?? [])
          if (
            !missingCalendars[state].some(
              (seen) => seen.connectionId === calendar.connectionId,
            )
          )
            missingCalendars[state].push(calendar);
      return page;
    };
    const firstPage = note(await read());
    const items = await collectCursorPages(
      firstPage.items,
      firstPage.pagination?.nextCursor,
      async (cursor) => {
        const page = note(await read(cursor));
        return { items: page.items, nextCursor: page.pagination?.nextCursor };
      },
    );
    return {
      newsletterEnabled,
      selectedTypes,
      typesQuery,
      viewAs: calendarQuery.viewAs,
      items,
      missingCalendars,
    };
  });
  const coworkerOptionsRead = listTaskAssigneeOptions(activeOrganizationId, {
    // The catalog also has Company people without accounts, who cannot be assignees.
    members: catalogRead.then(({ people }) => {
      const members = people.filter((person) => person.email !== null);
      return getUserOptions(
        members.length
          ? members.map((user) => ({ user }))
          : [{ user: session?.user }],
      );
    }),
    // The picker marks today's leave in the reader's time zone, even on a
    // calendar for a different date or Project.
    away:
      activeOrganizationId &&
      !routeProjectId &&
      !requested.projectId &&
      (!types || types.includes("leave"))
        ? readerToday().then(async (day) => {
            if (day < range.fromDay || day >= range.toDay) {
              return listAwayOn(day);
            }
            const entries = await entriesRead;
            return awayByUser(
              entries?.items
                .filter(
                  (entry) =>
                    entry.kind === "companyLeave" && entry.date === day,
                )
                .slice(0, ASSIGNEE_LEAVE_LIMIT) ?? [],
            );
          })
        : undefined,
  });
  const [
    catalog,
    project,
    connections,
    entries,
    allProjectOptions,
    coworkerOptions,
  ] = await Promise.all([
    catalogRead,
    projectRead,
    types
      ? Promise.resolve([] as CalendarConnection[])
      : coreClient
          .getWorkspaceCalendarConnections()
          .then((result) => result.data)
          .catch((error: unknown) => {
            unstable_rethrow(error);
            reportCalendarConnectionsError(error);
            return [] as CalendarConnection[];
          }),
    entriesRead,
    routeProjectId ? [] : getProjectFilterOptions(requested.projectId),
    coworkerOptionsRead,
  ]);
  if (!entries) return null;
  const { sources, people, canViewAs } = catalog;
  const {
    newsletterEnabled,
    selectedTypes,
    typesQuery,
    items,
    missingCalendars,
  } = entries;
  const horizonDay = dayKeyOf(horizon, calendarTimezone);
  const freeTimeRange =
    !project &&
    !requested.projectId &&
    !entries.viewAs &&
    missingCalendars.loading.length === 0 &&
    missingCalendars.unreadable.length === 0 &&
    selectedTypes.includes("meetings") &&
    selectedTypes.includes("leave")
      ? {
          fromDay: range.fromDay,
          toDay: range.toDay < horizonDay ? range.toDay : horizonDay,
        }
      : null;
  // A phone opens with no view, then asks for Agenda. Both keep one key: a new
  // key remounts the calendar and closes a form the person already opened.
  // The loaded range, not the picked day, so a refresh after a pick inside it
  // keeps the view; a different range still remounts.
  const calendarKey = [
    project?.id ?? requested.projectId ?? "all",
    calendarRangeDays(view === "agenda" ? null : view, initialDate, todayKey)
      .fromDay,
    view === "agenda" ? "default" : (view ?? "default"),
    typesQuery,
    requested.viewAs ?? "me",
  ].join("-");
  const shared = {
    activeOrganizationId,
    currentUserId: session?.user?.id ?? null,
    calendarKey,
    loadedAt,
    coworkerOptions,
    initialDate,
    todayKey,
    view,
    items,
    latestDate,
    newsletterEnabled,
    range,
    freeTimeRange,
    renderedTimezone: calendarTimezone,
    people,
    canViewAs,
    connections,
    missingCalendars,
  };

  if (project) {
    const projectSource = sources.find(
      (source) => source.sourceId === `project:${project.id}`,
    );
    return {
      ...shared,
      workspaceId: project.workspaceId,
      project,
      projectOptions: [projectOptionFromProject(project)],
      sources: projectSource ? [projectSource] : [],
    };
  }

  const workspaceSource = sources.find(
    (source) => source.sourceType === "WORKSPACE",
  );
  if (!workspaceSource)
    throw new Error("Calendar workspace source unavailable");
  const schedulableProjectIds = new Set(
    sources
      .filter(
        (source) => source.sourceType === "PROJECT" && source.isSchedulable,
      )
      .map((source) => source.sourceId.replace(/^project:/, "")),
  );
  return {
    ...shared,
    workspaceId: workspaceSource.sourceId.replace(/^workspace:/, ""),
    project: null,
    projectOptions: allProjectOptions.filter((option) =>
      schedulableProjectIds.has(option.id),
    ),
    sources,
  };
}

/** Reads the request, so a cached read takes the result as an input. */
export async function requestCalendarTimezone(
  requested: CalendarPageSearchParams,
): Promise<string> {
  // A URL without a valid zone renders in the zone from the
  // `sokosumi.timezone` cookie, which the browser reported (UTC until it
  // has). When the browser still reports that zone, the calendar has no
  // reason to ask again with it.
  return isValidTimezone(requested.timezone)
    ? requested.timezone
    : await getTimeZone();
}

async function readPrivateCachedWorkspaceCalendarPage(
  input: WorkspaceCalendarPageInput,
): Promise<LoadedWorkspaceCalendarPage | null> {
  "use cache: private";
  cacheLife({ stale: PREFETCHED_CONTENT_STALE_SECONDS });
  const sessionResult = await getSessionResult();
  // Thrown, never cached: an outage must not be kept as "signed out".
  if (sessionResult.isErr()) {
    throw new CoreAuthUnavailableError(sessionResult.error.reason);
  }
  return readWorkspaceCalendarPage(input, sessionResult.value);
}

/**
 * The calendar's Core reads, cached for the browser only, so a link prefetch
 * carries the page. A read that throws is never kept: the page then renders
 * fresh on the click, with the same reads uncached. "Today" can be one stale
 * window old.
 */
export async function loadWorkspaceCalendarPage({
  projectId,
  searchParams,
  types,
  defaultView,
}: {
  projectId?: string;
  searchParams: Promise<CalendarPageSearchParams>;
  /** An embed's fixed layers; otherwise every layer the workspace offers. */
  types?: readonly CalendarType[];
  defaultView?: CalendarView;
}): Promise<LoadedWorkspaceCalendarPage> {
  const requested = await searchParams;
  const input: WorkspaceCalendarPageInput = {
    projectId,
    requested,
    types,
    defaultView,
    timezone: await requestCalendarTimezone(requested),
  };
  const page = await readPrivateCachedWorkspaceCalendarPage(input).catch(
    async (error: unknown) => {
      unstable_rethrow(error);
      await connection();
      return readWorkspaceCalendarPage(input, await getSession());
    },
  );
  if (!page) notFound();
  return page;
}
