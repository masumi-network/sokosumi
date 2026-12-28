import { z } from "@hono/zod-openapi";
import { TaskStatus } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedType } from "@sokosumi/database/sql-tables";
import pLimit from "p-limit";

import { requireCoworkerCapability } from "@/helpers/access-control";
import { isRestrictedThirdPartyCoworker } from "@/helpers/coworker-credit-safety";
import { badRequest, notFound } from "@/helpers/error";
import { requireAssignedOrganizationSeat } from "@/helpers/organization-assigned-seat";
import {
  buildCoworkerTaskAccessSql,
  buildHumanTaskVisibilitySql,
  buildHumanTaskVisibilityWhere,
  buildSokoBotOwnerTaskVisibilityWhere,
} from "@/helpers/task-visibility";
import {
  buildCoworkerTaskListAccessFilter,
  hasGrantedWorkspaceAccess,
} from "@/helpers/vendor-grants";
import prisma from "@/lib/db/prisma";
import {
  type AuthenticationContext,
  requirePersonalSokoBotAuthContext,
  resolveUserContext,
} from "@/middleware/auth";
import {
  CALENDAR_CURSOR_LIMIT,
  CALENDAR_TYPES,
  type CalendarType,
  isCalendarType,
  workspaceCalendarQuerySchema,
} from "@/schemas/workspace-calendar.schema";
import { RUN_HORIZON_MS } from "@/services/task-schedule-runs.service";
import { readContacts } from "./read-contacts.js";
import {
  type CalendarRangeCursor,
  calendarQueryFingerprint,
  decodeCalendarCursor,
  encodeCalendarCursor,
} from "./read-cursor.js";
import { readLeave } from "./read-leave.js";
import { readMarketing } from "./read-marketing.js";
import { readMeetings } from "./read-meetings.js";
import { readNewsletter } from "./read-newsletter.js";
import {
  type CalendarAccessWhere,
  type CalendarCursor,
  type CalendarEntry,
  type CalendarReader,
  compareEntries,
  type WorkspaceCalendarReadOptions,
  type WorkspaceCalendarReadQuery,
} from "./read-shared.js";
import { readSocial } from "./read-social.js";
import { readSokoBot } from "./read-soko-bot.js";
import { readTasks } from "./read-tasks.js";
import {
  getCalendarBrowseEnd,
  laterScheduledAt,
  scheduledNewsletterIssueWhere,
  scheduledSocialPostWhere,
} from "./social-post-range.js";

/** Max Calendar layers read at once per request, to keep pool.max=10 uncrowded under concurrent opens. */
const CALENDAR_LAYER_CONCURRENCY = 4;

/** Longest-pole layers start first so smaller 1-query layers fill freed slots behind them. */
const LAYER_PRIORITY: Record<CalendarType, number> = {
  social: 0,
  marketing: 1,
  sokoBot: 2,
  meetings: 3,
  tasks: 4,
  newsletter: 5,
  leave: 6,
  contacts: 7,
};

const READERS: Record<CalendarType, CalendarReader> = {
  tasks: readTasks,
  social: readSocial,
  newsletter: readNewsletter,
  contacts: readContacts,
  marketing: readMarketing,
  sokoBot: readSokoBot,
  leave: readLeave,
  meetings: readMeetings,
};

export async function getCalendarAccessWhere(
  authContext: AuthenticationContext,
  workspaceId: string,
): Promise<CalendarAccessWhere | undefined> {
  const userContext = resolveUserContext(authContext);
  if (userContext) {
    await requireAssignedOrganizationSeat(
      userContext.userId,
      userContext.organizationId,
    );
  }
  // Soko Bots do not work with Task Schedules; they see the Tasks created.
  if (authContext.actor === "sokoBot") {
    const { userId: ownerId } = requirePersonalSokoBotAuthContext(authContext);
    return {
      taskSql: PrismaRaw.sql`
        AND t."workspaceId" = ${workspaceId}::uuid
        AND t."assigneeSokoBotId" = ${authContext.sokoBotId}::uuid
        AND t.status != 'DRAFT'::${sharedType("TaskStatus")}
        ${buildHumanTaskVisibilitySql(ownerId)}
      `,
      scheduleReader: null,
      task: {
        archivedAt: null,
        workspaceId,
        assigneeSokoBotId: authContext.sokoBotId,
        status: { not: TaskStatus.DRAFT },
        AND: [buildSokoBotOwnerTaskVisibilityWhere(ownerId)],
      },
    };
  }

  if (authContext.actor !== "coworker") {
    if (authContext.actor === "user") {
      return {
        taskSql: buildHumanTaskVisibilitySql(authContext.userId),
        scheduleReader: { kind: "user", userId: authContext.userId },
        task: buildHumanTaskVisibilityWhere(authContext.userId),
      };
    }
    return undefined;
  }

  await requireCoworkerCapability(authContext.coworkerId, "tasks");
  const hasWorkspaceGrant = authContext.context
    ? await hasGrantedWorkspaceAccess({
        vendorId: authContext.vendorId,
        workspaceId,
      })
    : false;

  const allowVendorSiblings = !isRestrictedThirdPartyCoworker(authContext);

  return {
    taskSql: buildCoworkerTaskAccessSql({
      coworkerId: authContext.coworkerId,
      vendorId: authContext.vendorId,
      hasWorkspaceGrant,
      allowVendorSiblings,
    }),
    // A Coworker reads Task Schedules only with a GRANTED workspace grant.
    scheduleReader:
      hasWorkspaceGrant && authContext.context
        ? {
            kind: "coworker",
            coworkerId: authContext.coworkerId,
            vendorId: authContext.vendorId,
            userId: authContext.context.userId,
            allowVendorSiblings,
          }
        : null,
    task: {
      archivedAt: null,
      ...buildCoworkerTaskListAccessFilter({
        coworkerId: authContext.coworkerId,
        vendorId: authContext.vendorId,
        hasWorkspaceGrant,
        allowVendorSiblings,
      }),
    },
  };
}

/**
 * The most JSON one calendar page may carry. Vercel refuses a buffered
 * response over 4.5 MB, and an entry may hold a long event description, so a
 * page ends early when it would pass this and the cursor continues from there.
 */
export const CALENDAR_PAGE_BYTES = 3_000_000;

// A response can contain both the 4,096-character input and output cursors.
const CALENDAR_RESPONSE_OVERHEAD = 2 * CALENDAR_CURSOR_LIMIT + 1_024;

/** The first entries, at most `limit` and `bytes` of JSON; never none while one is left. */
export function takeWithinBytes(
  entries: readonly CalendarEntry[],
  limit: number,
  bytes: number,
): CalendarEntry[] {
  const page: CalendarEntry[] = [];
  let used = 0;
  for (const entry of entries) {
    if (page.length >= limit) break;
    used += Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (used > bytes && page.length > 0) break;
    page.push(entry);
  }
  return page;
}

function validateRange(from: string, to: string): { from: Date; to: Date } {
  const fromDate = new Date(from);
  const toDate = new Date(to);
  if (
    Number.isNaN(fromDate.getTime()) ||
    Number.isNaN(toDate.getTime()) ||
    toDate <= fromDate
  ) {
    throw badRequest("to must be after from");
  }
  if (toDate.getTime() - fromDate.getTime() > RUN_HORIZON_MS) {
    throw badRequest("Calendar range cannot exceed 90 days");
  }
  return { from: fromDate, to: toDate };
}

export function parseWorkspaceCalendarQuery(
  query: z.infer<typeof workspaceCalendarQuerySchema>,
): WorkspaceCalendarReadQuery {
  const { from, to } = validateRange(query.from, query.to);
  let types: CalendarType[] | undefined;
  if (query.types) {
    if (query.types.length === 0 || !query.types.every(isCalendarType)) {
      throw badRequest(
        `types must be a comma-separated list of ${CALENDAR_TYPES.join(", ")}`,
      );
    }
    types = query.types;
  }
  return {
    includeSocialPosts: query.includeSocialPosts === "true",
    types,
    timeZone: query.timeZone,
    agendaOnly: query.agendaOnly === "true",
    assigneeId: query.assigneeId,
    assigneeUserId: query.assigneeUserId,
    from,
    to,
    requestedCursor: query.cursor ?? null,
    limit: query.limit,
    scope: query.scope,
    status: query.status,
    collapse: query.collapse,
    viewAs: query.viewAs,
  };
}

/** Without `types` the answer is today's: Tasks, plus Social posts when asked. */
function requestedTypes(query: WorkspaceCalendarReadQuery): CalendarType[] {
  return (
    query.types ?? [
      "tasks",
      ...(query.includeSocialPosts ? ["social" as const] : []),
    ]
  );
}

/** Whether the request needs more than Tasks, which only a person may read. */
export function requestsFeatures(
  query: Pick<
    z.infer<typeof workspaceCalendarQuerySchema>,
    "types" | "includeSocialPosts"
  >,
): boolean {
  return query.types
    ? query.types.some((type) => type !== "tasks")
    : query.includeSocialPosts === "true";
}

/**
 * The Calendar reads one feature at a time (Tasks, Social posts, Newsletter
 * issues, Contact follow-ups, the Marketing plan, Soko Bot runs) and pages
 * their entries together by time, then id. Task-only filters leave out every
 * other feature, and so does a workspace source except for Contacts and Soko
 * Bot runs.
 */
export async function readWorkspaceCalendar(
  workspaceId: string,
  userId: string,
  query: WorkspaceCalendarReadQuery,
  options: WorkspaceCalendarReadOptions = {},
) {
  if (options.projectId && options.sourceId) {
    throw badRequest("projectId and sourceId cannot be combined");
  }

  const hasTaskOnlyFilter = Boolean(
    query.assigneeId || query.assigneeUserId || query.status,
  );
  const fromProjects = !options.sourceId && !hasTaskOnlyFilter;
  const applies: Record<CalendarType, boolean> = {
    tasks: true,
    social: fromProjects,
    newsletter: fromProjects,
    marketing: fromProjects && query.scope !== "owned",
    contacts: !options.projectId && !hasTaskOnlyFilter,
    sokoBot: !hasTaskOnlyFilter,
    // Leave is the workspace's, like follow-ups.
    leave: !options.projectId && !hasTaskOnlyFilter,
    // So are the team's connected calendars.
    meetings: !options.projectId && !hasTaskOnlyFilter,
  };
  const requested = requestedTypes(query);
  const fingerprint = calendarQueryFingerprint(
    query,
    requested,
    workspaceId,
    userId,
    options,
  );
  const cursor = query.requestedCursor
    ? decodeCalendarCursor(query.requestedCursor)
    : null;
  if (cursor && cursor.fingerprint !== fingerprint) {
    throw badRequest(
      "cursor belongs to a different query. Start over without the cursor.",
    );
  }
  const types = requested.filter((type) => applies[type]);

  if (query.to.getTime() > Date.now() + RUN_HORIZON_MS) {
    const [latestPost, latestIssue] = await Promise.all([
      types.includes("social")
        ? prisma.socialPost.aggregate({
            where: scheduledSocialPostWhere(
              workspaceId,
              userId,
              query.scope,
              options.projectId,
            ),
            _max: { scheduledAt: true },
          })
        : null,
      types.includes("newsletter")
        ? prisma.newsletterIssue.aggregate({
            where: scheduledNewsletterIssueWhere(
              workspaceId,
              userId,
              query.scope,
              options.projectId,
            ),
            _max: { scheduledAt: true },
          })
        : null,
    ]);
    const latestScheduledAt = laterScheduledAt(
      latestPost?._max.scheduledAt,
      latestIssue?._max.scheduledAt,
    );
    if (query.to > getCalendarBrowseEnd(new Date(), latestScheduledAt)) {
      throw badRequest(
        "Calendar browse range cannot extend beyond the next 90 days or the latest scheduled Social post or Newsletter issue's month",
      );
    }
  }

  if (options.sourceId && options.sourceId !== `workspace:${workspaceId}`) {
    throw notFound("Calendar source not found");
  }

  const limitLayer = pLimit(CALENDAR_LAYER_CONCURRENCY);
  const activeTypes = types
    .flatMap((type) => {
      const position = cursor ? cursor.positions[type] : null;
      return position === undefined ? [] : [{ type, position }];
    })
    .sort((a, b) => LAYER_PRIORITY[a.type] - LAYER_PRIORITY[b.type]);
  const results = await Promise.all(
    activeTypes.map(({ type, position }) =>
      limitLayer(() =>
        READERS[type]({
          workspaceId,
          userId,
          query: { ...query, cursor: position },
          options,
          countTotal: !cursor,
        }).then((result) => ({ type, position, ...result })),
      ),
    ),
  );
  const merged = results
    .flatMap(({ type, items }) => items.map((item) => ({ type, item })))
    .sort((a, b) => compareEntries(a.item, b.item));
  const page = takeWithinBytes(
    merged.map(({ item }) => item),
    query.limit,
    CALENDAR_PAGE_BYTES - CALENDAR_RESPONSE_OVERHEAD,
  );
  const consumed = new Map<
    CalendarType,
    { count: number; last: CalendarCursor }
  >();
  for (const { type, item } of merged.slice(0, page.length)) {
    consumed.set(type, {
      count: (consumed.get(type)?.count ?? 0) + 1,
      last: { id: item.id, scheduledAt: item.scheduledAt },
    });
  }
  const resultsByType = new Map(results.map((result) => [result.type, result]));
  const positions: CalendarRangeCursor["positions"] = {};
  for (const type of types) {
    const result = resultsByType.get(type);
    if (!result) continue;
    const read = consumed.get(result.type);
    if (result.hasMore || result.items.length > (read?.count ?? 0)) {
      positions[result.type] = read?.last ?? result.position;
    }
  }
  const total =
    cursor?.total ?? results.reduce((sum, result) => sum + result.total, 0);
  const { connectedCalendars } = resultsByType.get("meetings") ?? {};
  return {
    items: page,
    pagination: {
      cursor: query.requestedCursor,
      limit: query.limit,
      total,
      nextCursor: Object.keys(positions).length
        ? encodeCalendarCursor({
            version: 1,
            fingerprint,
            total,
            positions,
          })
        : null,
      ...(connectedCalendars && { connectedCalendars }),
    },
  };
}
