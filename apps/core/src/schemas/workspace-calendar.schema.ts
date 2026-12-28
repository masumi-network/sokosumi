import { z } from "@hono/zod-openapi";
import {
  CalendarSourceType,
  CalendarVisibility,
  NewsletterIssueStatus,
  SocialPostStatus,
  TaskScheduleRunState,
  TaskStatus,
} from "@sokosumi/database";
import { CMO_CALENDAR_STATUSES } from "@sokosumi/soko-bot";
import { CALENDAR_MAX_PAGE_LIMIT, isValidTimezone } from "@sokosumi/utils";

import { LIMITS } from "@/config/constants";
import { dateTimeSchema } from "@/helpers/datetime";
import { taskStatusSchema } from "@/schemas/domain-enums.schema";
import { cursorPaginationMetaSchema } from "@/schemas/pagination.schema";
import { projectSocialConnectionSchema } from "@/schemas/project-social-connection.schema";
import {
  socialPostProviderSchema,
  socialPostQuoteSummaryShape,
  socialPostThreadSummaryShape,
} from "@/schemas/social-post.schema";

export const CALENDAR_CURSOR_LIMIT = 4_096;

export const CALENDAR_TYPES = [
  "tasks",
  "social",
  "newsletter",
  "contacts",
  "marketing",
  "sokoBot",
  "leave",
  "meetings",
] as const;
export type CalendarType = (typeof CALENDAR_TYPES)[number];

export const isCalendarType = (value: string): value is CalendarType =>
  (CALENDAR_TYPES as readonly string[]).includes(value);

export const calendarTypeSchema = z.enum(CALENDAR_TYPES).openapi({
  description: "A Calendar feature the Show filter can include",
});

const workspaceCalendarQueryObjectSchema = z.object({
  from: z.iso.datetime().openapi({
    param: { name: "from", in: "query" },
    description: "Inclusive start of the calendar range",
    example: "2026-06-01T00:00:00.000Z",
  }),
  to: z.iso.datetime().openapi({
    param: { name: "to", in: "query" },
    description:
      "Exclusive end of the calendar range, at most 90 days after from",
    example: "2026-07-01T00:00:00.000Z",
  }),
  includeSocialPosts: z.enum(["true", "false"]).optional().openapi({
    description:
      "Deprecated: use `types`. Include Social post entries. Omit for the existing task-only contract. Ignored when `types` is set. Requires an interactive user session.",
  }),
  types: z
    .string()
    .transform((value) => [
      ...new Set(value.split(",").map((entry) => entry.trim())),
    ])
    .optional()
    .openapi({
      param: { name: "types", in: "query" },
      description:
        "Comma-separated features to include. Omit for Tasks, plus Social posts when `includeSocialPosts` is true. Any type other than `tasks` requires an interactive user session. An unknown type is a 400.",
      example: "tasks,social,newsletter",
    }),
  timeZone: z
    .string()
    .refine((value) => isValidTimezone(value), "timeZone must be an IANA name")
    .optional()
    .openapi({
      param: { name: "timeZone", in: "query" },
      description:
        "IANA time zone that places all-day Contact follow-ups on their day. Defaults to UTC.",
      example: "Europe/Berlin",
    }),
  agendaOnly: z.enum(["true", "false"]).optional().openapi({
    description:
      "Agenda view: only future NEEDS_APPROVAL/SCHEDULED/PUBLISHING Social posts are returned. Omit for the week/month contract.",
  }),
  scope: z.enum(["owned", "workspace"]).default("workspace").openapi({
    description: "Whether to show only the caller's tasks or the workspace",
    example: "workspace",
  }),
  assigneeId: z.uuid().optional().openapi({
    description: "Only items whose Task Schedule or Task has this coworker",
    example: "22222222-2222-7222-8222-222222222222",
  }),
  assigneeUserId: z.string().optional().openapi({
    description:
      "Only items whose Task Schedule or Task is assigned to this workspace member",
  }),
  projectId: z.uuid().optional().openapi({
    description: "Only items with this Project as their Calendar source",
    example: "22222222-2222-7222-8222-222222222222",
  }),
  sourceId: z.string().max(64).optional().openapi({
    description:
      "Only items with this non-Project Calendar source in the current workspace",
    example: "workspace:11111111-1111-7111-8111-111111111111",
  }),
  status: taskStatusSchema.optional().openapi({
    description:
      "Only items whose Task has this status. Planned Runs have no Task yet, so they drop out; RUN_AT Tasks are QUEUED.",
    example: TaskStatus.READY,
  }),
  collapse: z
    .enum(["day"])
    .optional()
    .openapi({
      param: { name: "collapse", in: "query" },
      description:
        "`day`: the runs of one Task Schedule or Soko Bot schedule on one day (in `timeZone`) become one entry at the first run's time with `count`. For Month, Team and Agenda views.",
    }),
  viewAs: z
    .string()
    .optional()
    .openapi({
      param: { name: "viewAs", in: "query" },
      description:
        "Owner or admin only: read connected-calendar meetings as this organization member sees them. Shows less, never more.",
    }),
  // The cursor carries the last entry's id for each unfinished Layer. A
  // meeting's id holds the provider's event id: up to 1024 characters for
  // Google Calendar.
  cursor: z
    .string()
    .max(CALENDAR_CURSOR_LIMIT)
    .optional()
    .openapi({
      param: { name: "cursor", in: "query" },
      description: "Opaque cursor for the next merged calendar page",
    }),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(CALENDAR_MAX_PAGE_LIMIT)
    .default(LIMITS.DEFAULT_PAGINATION_LIMIT)
    .openapi({
      param: { name: "limit", in: "query" },
      description: `Number of Calendar entries after folding (max ${CALENDAR_MAX_PAGE_LIMIT}). The response may stop earlier at the byte limit.`,
      example: LIMITS.DEFAULT_PAGINATION_LIMIT,
    }),
});

export const workspaceCalendarQuerySchema = workspaceCalendarQueryObjectSchema
  .refine((query) => !(query.projectId && query.sourceId), {
    message: "projectId and sourceId cannot be combined",
    path: ["sourceId"],
  })
  .openapi("WorkspaceCalendarQuery");

export const projectCalendarQuerySchema = workspaceCalendarQueryObjectSchema
  .omit({ projectId: true, sourceId: true })
  .strict()
  .openapi("ProjectCalendarQuery");

export const workspaceCalendarSourcesQuerySchema =
  workspaceCalendarQueryObjectSchema
    .pick({ includeSocialPosts: true, scope: true })
    .extend({
      includeSocialPosts:
        workspaceCalendarQueryObjectSchema.shape.includeSocialPosts.openapi({
          description:
            "Include Social post entries. Omit for the existing task-only contract. Requires an interactive user session.",
        }),
    })
    .openapi("WorkspaceCalendarSourcesQuery");

/** Who an entry is about: who scheduled, owns or runs it, or whose day away it is. */
export const calendarPersonSchema = z
  .object({
    id: z.string().openapi({
      description:
        "The member's user id, or `person:<id>` for a Company team row without an account",
    }),
    name: z.string(),
    image: z.string().nullable(),
  })
  .openapi("CalendarPerson");

/** A team row with the address the Calendar invites them at, for guest chips on a new event. */
export const calendarTeamPersonSchema = calendarPersonSchema
  .extend({
    email: z.string().nullable().openapi({
      description:
        "The member's e-mail, for inviting them to an event; null for a team row without an account",
    }),
  })
  .openapi("CalendarTeamPerson");

// A union, not `.nullable()`, which would mark the registered component itself nullable.
const personField = z.union([calendarPersonSchema, z.null()]).openapi({
  description: "The person behind the entry; null when nobody is",
});

/** How many runs of the same schedule on the same day this entry stands for, with `collapse=day`. */
const countField = z.number().int().min(1).optional().openapi({
  description:
    "Runs of this schedule on this day folded into this entry; present with `collapse=day`",
});

/** True for work a schedule, a Soko Bot or a post feed fires on its own; a plan a person made leaves it out. */
const automationField = z.boolean().optional().openapi({
  description:
    "Fired by a schedule, a Soko Bot run or a post feed rather than planned by a person",
});

export const workspaceCalendarItemSchema = z
  .object({
    id: z.string().openapi({
      description:
        "The Task Schedule Run this item shows, or the Task for a RUN_AT item",
      example: "00000000-0000-7000-8000-000000000001",
    }),
    kind: z.enum(["RUN", "RUN_AT"]).openapi({
      description:
        "RUN is a Task Schedule Run; RUN_AT is a Queued Task that starts at its Run at",
      example: "RUN",
    }),
    scheduleId: z.string().uuid().nullable().openapi({
      description: "Task Schedule the Run belongs to; null for RUN_AT",
      example: "33333333-3333-7333-8333-333333333333",
    }),
    scheduleRevision: z.number().int().min(0).nullable().openapi({
      description:
        "Task Schedule revision observed with this Run; the expectedRevision for changing it. Null for RUN_AT.",
      example: 3,
    }),
    canChangeRun: z.boolean().openapi({
      description:
        "Whether the caller may skip, move, or restore this Run through PATCH /v1/tasks/schedules/{id}/runs/{runId}",
      example: true,
    }),
    taskId: z.string().nullable().openapi({
      description:
        "Task the Run created (null while planned), or the RUN_AT Task itself",
      example: "tsk_123",
    }),
    taskName: z.string().openapi({
      description: "Name of the Task the Run created, or of the one it creates",
      example: "Prepare release notes",
    }),
    taskStatus: z.union([taskStatusSchema, z.null()]).openapi({
      description:
        "Status of the Task the Run created, or QUEUED for RUN_AT; null while a Run is planned",
      example: "READY",
    }),
    taskAssigneeId: z.string().nullable().openapi({ example: "coworker_123" }),
    taskAssigneeUserId: z
      .string()
      .nullable()
      .optional()
      .openapi({ example: "user_123" }),
    taskOwnerId: z.union([z.string(), z.null()]).openapi({
      description:
        "Owner of the Task Schedule and the Tasks it creates; null when it has none",
      example: "user_123",
    }),
    scheduledAt: dateTimeSchema.openapi({
      description: "Effective time at which the item appears in the Calendar",
    }),
    originalScheduledAt: dateTimeSchema.nullable().openapi({
      description:
        "The rule's time for this Run; differs from scheduledAt when the Run was moved",
    }),
    state: z
      .enum([TaskScheduleRunState.PLANNED, TaskScheduleRunState.RELEASED])
      .openapi({
        description:
          "PLANNED is still to come (moved Runs and RUN_AT Tasks too); RELEASED created its Task. Skipped Runs are not on the Calendar.",
        example: "PLANNED",
      }),
    sourceId: z.string().openapi({
      description: "Canonical Calendar source identity",
      example: "project:22222222-2222-7222-8222-222222222222",
    }),
    sourceWorkspaceId: z.string().uuid().openapi({
      description: "Workspace captured as the Calendar source",
    }),
    sourceType: z.enum(CalendarSourceType).openapi({ example: "WORKSPACE" }),
    sourceProjectId: z.string().uuid().nullable().openapi({
      description: "Project captured as the Calendar source, when applicable",
    }),
    person: personField,
    count: countField,
    automation: automationField,
  })
  .openapi("WorkspaceCalendarItem");

export const workspaceCalendarSourceSchema = z
  .object({
    sourceId: z.string().openapi({
      example: "project:22222222-2222-7222-8222-222222222222",
    }),
    sourceType: z.enum(CalendarSourceType).openapi({ example: "PROJECT" }),
    displayName: z.string().openapi({ example: "Q1 research" }),
    logoUrl: z.url().nullable().openapi({ example: null }),
    paletteToken: z.enum(["blue", "violet"]).openapi({
      description: "Bounded visual marker for Calendar source displays",
      example: "violet",
    }),
    isSchedulable: z.boolean().openapi({
      description:
        "Whether this source may be selected as the project of a Task Schedule created through POST /v1/tasks/schedules. Unschedulable sources remain available for Calendar event display and filtering.",
      example: true,
    }),
    latestScheduledSocialPostAt: dateTimeSchema.nullable().optional().openapi({
      description:
        "Latest SCHEDULED or PUBLISHING Social post in this Project and requested scope. Present only when Social posts are included.",
    }),
    latestScheduledNewsletterIssueAt: dateTimeSchema
      .nullable()
      .optional()
      .openapi({
        description:
          "Latest SCHEDULED or SENDING Newsletter issue in this Project and requested scope. Present only when Social posts are included (interactive Calendar).",
      }),
  })
  .openapi("WorkspaceCalendarSource");

export const workspaceCalendarSourcesResponseSchema = z
  .object({
    sources: z.array(workspaceCalendarSourceSchema),
    features: z.array(calendarTypeSchema).openapi({
      description:
        "Calendar features this viewer may show. Web offers only these in the Show filter.",
    }),
    people: z.array(calendarTeamPersonSchema).openapi({
      description:
        "The team: the organization's members and the Company team rows without an account. Present for an interactive session in an organization workspace.",
    }),
    canViewAs: z.boolean().openapi({
      description:
        "The caller owns or administers the organization and may read the Calendar as another member sees it",
    }),
  })
  .openapi("WorkspaceCalendarSourcesResponse");

export const calendarIdentityLabelsRequestSchema = z
  .object({
    refs: z.array(z.string().min(1).max(255)).max(50),
  })
  .strict()
  .openapi("CalendarIdentityLabelsRequest");

export const calendarIdentityLabelSchema = z
  .object({
    ref: z.string(),
    state: z.enum(["current_member", "former_member", "unknown"]),
    label: z.string().optional(),
  })
  .openapi("CalendarIdentityLabel");

export const calendarIdentityLabelsSchema = z
  .array(calendarIdentityLabelSchema)
  .openapi("CalendarIdentityLabels");

export const socialPostCalendarItemSchema = z
  .object({
    kind: z.literal("socialPost"),
    id: z.string(),
    postId: z.uuid(),
    quotedPostId: socialPostQuoteSummaryShape.quotedPostId,
    waitingForQuotedPost: socialPostQuoteSummaryShape.waitingForQuotedPost,
    needsAttentionReason: socialPostQuoteSummaryShape.needsAttentionReason,
    ...socialPostThreadSummaryShape,
    provider: socialPostProviderSchema,
    text: z.string(),
    status: z.enum(SocialPostStatus),
    revision: z.number().int().nonnegative(),
    externalHandle: z.string().nullable(),
    avatarUrl: projectSocialConnectionSchema.shape.avatarUrl,
    projectName: z.string(),
    scheduledByName: z.string().nullable(),
    scheduledByImage: z.string().nullable(),
    attachmentCount: z.number().int().nonnegative(),
    previewMedia: z
      .object({
        fileUrl: z.string(),
        kind: z.enum(["image", "gif", "video"]),
      })
      .nullable()
      .openapi({
        description: "The post's first attachment, for a thumbnail.",
      }),
    scheduledAt: dateTimeSchema,
    lastAttempt: z
      .object({
        outcome: z.string().nullable(),
        errorKind: z.string().nullable(),
      })
      .nullable()
      .openapi({
        description:
          "Latest publish attempt outcome and error kind for Failed and Missed chips. Never the raw provider error.",
      }),
    sourceId: z.string(),
    sourceProjectId: z.uuid(),
    sourceWorkspaceId: z.uuid(),
    sourceType: z.literal("PROJECT"),
    person: personField,
    automation: automationField,
  })
  .openapi("SocialPostCalendarItem");

export const newsletterIssueCalendarItemSchema = z
  .object({
    kind: z.literal("newsletterIssue"),
    id: z.string(),
    scheduledAt: dateTimeSchema,
    issueId: z.uuid(),
    subject: z.string(),
    status: z.enum(NewsletterIssueStatus),
    projectName: z.string(),
    sourceId: z.string(),
    sourceProjectId: z.uuid(),
    sourceWorkspaceId: z.uuid(),
    sourceType: z.literal("PROJECT"),
    person: personField,
  })
  .openapi("NewsletterIssueCalendarItem");

export const contactFollowUpCalendarItemSchema = z
  .object({
    kind: z.literal("contactFollowUp"),
    id: z.string(),
    scheduledAt: dateTimeSchema,
    contactId: z.uuid(),
    name: z.string(),
    organization: z.string().nullable(),
    avatarUrl: z.string().nullable(),
    nextStep: z.string().nullable(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    allDay: z.literal(true),
    sourceId: z.string(),
    sourceProjectId: z.null(),
    sourceWorkspaceId: z.uuid(),
    sourceType: z.literal("WORKSPACE"),
    person: personField,
  })
  .openapi("ContactFollowUpCalendarItem");

export const marketingPieceCalendarItemSchema = z
  .object({
    kind: z.literal("marketingPiece"),
    id: z.string(),
    scheduledAt: dateTimeSchema,
    strategyId: z.uuid(),
    entryId: z.string(),
    title: z.string(),
    channel: z.string(),
    format: z.string(),
    status: z.enum(CMO_CALENDAR_STATUSES),
    fileId: z.string().nullable().openapi({
      description: "The Project file the piece was written to, once it exists",
    }),
    projectName: z.string(),
    sourceId: z.string(),
    sourceProjectId: z.uuid(),
    sourceWorkspaceId: z.uuid(),
    sourceType: z.literal("PROJECT"),
    person: personField,
  })
  .openapi("MarketingPieceCalendarItem");

export const sokoBotRunCalendarItemSchema = z
  .object({
    kind: z.literal("sokoBotRun"),
    id: z.string(),
    scheduledAt: dateTimeSchema,
    scheduleId: z.uuid().openapi({
      description: "The Soko Bot schedule that runs, or ran, at this time",
    }),
    name: z.string(),
    sokoBotId: z.uuid(),
    botName: z.string().nullable(),
    shared: z.boolean().openapi({
      description:
        "A Project or workspace bot every member sees; false for the caller's own personal bot",
    }),
    projectName: z.string().nullable(),
    runState: z.enum(["upcoming", "running", "done", "failed"]).openapi({
      description:
        "upcoming: still to come. running, done, failed: a run that started, from the bot's run history",
    }),
    originalAt: dateTimeSchema.openapi({
      description:
        "The cron time this run belongs to; differs from scheduledAt once moved",
    }),
    canChange: z.boolean().openapi({
      description:
        "A run still to come, in the next 90 days, that the caller may move, skip or restore with the schedule's `run`",
    }),
    sourceId: z.string(),
    sourceProjectId: z.uuid().nullable(),
    sourceWorkspaceId: z.uuid(),
    sourceType: z.enum(["WORKSPACE", "PROJECT"]),
    person: personField,
    count: countField,
    automation: automationField,
  })
  .openapi("SokoBotRunCalendarItem");

/** A day of someone's holiday, sick leave or other time away, from the Company tab. */
export const companyLeaveCalendarItemSchema = z
  .object({
    kind: z.literal("companyLeave"),
    id: z.string(),
    scheduledAt: dateTimeSchema,
    leaveId: z.uuid(),
    personId: z.uuid(),
    personName: z.string(),
    /** The person's Sokosumi account, a member; null for someone without one. */
    userId: z.string().nullable(),
    /** Null on a teammate's leave read by a member: they see dates only. */
    leaveKind: z.enum(["HOLIDAY", "SICK", "OTHER"]).nullable(),
    /** This day. */
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    /** The whole stretch of leave the day belongs to. */
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    allDay: z.literal(true),
    sourceId: z.string(),
    sourceProjectId: z.null(),
    sourceWorkspaceId: z.uuid(),
    sourceType: z.literal("WORKSPACE"),
    person: personField,
  })
  .openapi("CompanyLeaveCalendarItem");

export const calendarVisibilitySchema = z.enum(CalendarVisibility).openapi({
  description:
    "What teammates see of a connected calendar: PRIVATE nothing, BUSY a busy block with the time, SHARED the title too",
  example: "BUSY",
});

/** The person's own Sokosumi calendar: always there, no connection behind it. */
export const SOKOSUMI_CALENDAR_ID = "00000000-0000-4000-8000-000000000000";

export const calendarProviderSchema = z.enum([
  "googlecalendar",
  "outlook",
  "sokosumi",
]);

/** A connected calendar whose meetings a Calendar page is missing. */
export const connectedCalendarRefSchema = z
  .object({
    connectionId: z.string(),
    provider: z.enum(["googlecalendar", "outlook"]),
    person: calendarPersonSchema,
  })
  .openapi("ConnectedCalendarRef");
export type ConnectedCalendarRef = z.infer<typeof connectedCalendarRefSchema>;

/** The workspace Calendar's pagination, with what the Meetings layer could not show. */
export const workspaceCalendarPaginationSchema = cursorPaginationMetaSchema
  .extend({
    connectedCalendars: z
      .object({
        loading: z.array(connectedCalendarRefSchema).openapi({
          description:
            "Calendars still being read: their meetings are not in this answer. Ask again in a few seconds; an open Calendar is told on its realtime channel when they arrive.",
        }),
        unreadable: z.array(connectedCalendarRefSchema).openapi({
          description:
            "Calendars the provider would not read, with nothing saved to show. Their time is unknown, never free.",
        }),
      })
      .optional()
      .openapi({
        description:
          "Present when the answer includes the Meetings layer. The read never waits on Google or Outlook: it serves what was read in the last day and reads again in the background.",
      }),
  })
  .openapi("WorkspaceCalendarPagination");

/**
 * An event from a member's connected Google or Outlook calendar, as the
 * caller may see it. Core applies the owner's visibility before the
 * response leaves: a teammate gets a busy block (`busy`, no title) or the
 * title too; guests, notes, location and link reach the owner only.
 */
export const meetingCalendarItemSchema = z
  .object({
    kind: z.literal("meeting"),
    id: z.string(),
    scheduledAt: dateTimeSchema,
    endsAt: dateTimeSchema.nullable(),
    allDay: z.boolean(),
    connectionId: z.uuid().openapi({
      description: "The connected calendar the event comes from",
    }),
    provider: calendarProviderSchema,
    eventId: z.string(),
    busy: z.boolean().openapi({
      description: "A busy block: the owner shares the time, not the title",
    }),
    eventType: z.enum(["meeting", "workingLocation", "outOfOffice"]).openapi({
      description:
        "A plain meeting, Google's working-location marker (a chip beside the day), or out of office (an away strip)",
    }),
    workingLocation: z.string().nullable().openapi({
      description:
        "`home`, `office` or a custom label when `eventType` is `workingLocation`",
    }),
    title: z.string().nullable(),
    own: z.boolean().openapi({
      description: "The caller's own calendar; the fields below are filled",
    }),
    visibility: calendarVisibilitySchema.nullable().openapi({
      description: "The calendar's setting; the owner sees it, others null",
    }),
    location: z.string().nullable(),
    guests: z.array(z.string()),
    description: z.string().nullable(),
    link: z.string().nullable(),
    joinUrl: z.string().nullable().openapi({
      description: "The Meet or Teams link, for the owner only",
    }),
    person: personField,
    sourceId: z.string(),
    sourceProjectId: z.null(),
    sourceWorkspaceId: z.uuid(),
    sourceType: z.literal("WORKSPACE"),
  })
  .openapi("MeetingCalendarItem");

export type MeetingCalendarItem = z.infer<typeof meetingCalendarItemSchema>;

/** Search for the caller's own Calendar events by title. */
export const calendarEventSearchQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(200).openapi({
      description: "Words in the event title, matched case-insensitively",
      example: "board",
    }),
    limit: z.coerce.number().int().min(1).max(20).default(5).openapi({
      description: "Most events to return",
    }),
  })
  .openapi("CalendarEventSearchQuery");

/** One of the caller's connected Google or Outlook calendars and its visibility. */
export const calendarSyncSchema = z
  .object({
    state: z.enum(["read", "loading", "unreadable"]).openapi({
      description:
        "read: the stored copy is current; loading: never synced yet; unreadable: the provider failed and there is no copy under a day old",
    }),
    syncedAt: dateTimeSchema.nullable().openapi({
      description: 'The last complete sync ("Last synced"); null when never',
    }),
    refreshAvailableAt: dateTimeSchema.nullable().openapi({
      description:
        "Refresh is refused before this; null when it can be pressed now",
    }),
  })
  .openapi("CalendarSync");

export const calendarConnectionSchema = z
  .object({
    id: z.uuid(),
    provider: calendarProviderSchema,
    name: z.string().openapi({ example: "Google Calendar" }),
    calendarVisibility: calendarVisibilitySchema,
    hiddenEventCount: z.number().int().min(0),
    status: z.enum(["CONNECTED", "NEEDS_RECONNECT"]).openapi({
      description:
        "CONNECTED reads and writes; NEEDS_RECONNECT lost access and shows no events until the owner signs in again",
    }),
    connectedAt: dateTimeSchema.nullable().openapi({
      description: "When the account was last connected",
    }),
    sync: z.union([calendarSyncSchema, z.null()]).openapi({
      description:
        "The stored copy's sync, for the owner's connected calendars; null while calendar sync is off, for the Sokosumi calendar and for one that needs reconnecting",
    }),
  })
  .openapi("CalendarConnection");

export const updateCalendarConnectionRequestSchema = z
  .object({
    calendarVisibility: calendarVisibilitySchema.optional(),
    /** Shows a hidden event again. */
    unhideEventId: z.string().min(1).max(512).optional(),
  })
  .strict()
  .openapi("UpdateCalendarConnectionRequest");

export const hideCalendarEventRequestSchema = z
  .object({
    eventId: z.string().min(1).max(512),
  })
  .strict()
  .openapi("HideCalendarEventRequest");

const eventFields = {
  title: z.string().trim().min(1).max(300),
  startsAt: dateTimeSchema.openapi({ description: "Instant the event starts" }),
  endsAt: dateTimeSchema.openapi({
    description: "Instant the event ends; after startsAt",
  }),
  timeZone: z
    .string()
    .refine((value) => isValidTimezone(value), "timeZone must be an IANA name")
    .openapi({ description: "The zone the times are read in by the provider" }),
  guests: z.array(z.string().email()).max(50).default([]),
  location: z.string().max(500).nullable().default(null),
  description: z.string().max(5000).nullable().default(null),
  /** Adds a Meet or Teams link when the provider can. */
  conference: z.boolean().default(true),
  /** Sokosumi calendar only: what teammates see of the event. */
  visibility: calendarVisibilitySchema.optional(),
  /** Sokosumi calendar only: a whole-day event. */
  allDay: z.boolean().optional(),
};

export const createCalendarEventRequestSchema = z
  .object({
    connectionId: z.uuid().openapi({
      description: `One of the caller's own connected calendars, or \`${SOKOSUMI_CALENDAR_ID}\` for their Sokosumi calendar`,
    }),
    ...eventFields,
  })
  .strict()
  .openapi("CreateCalendarEventRequest");

export const updateCalendarEventRequestSchema = z
  .object({
    connectionId: z.uuid(),
    ...eventFields,
    conference: eventFields.conference.optional(),
  })
  .strict()
  .openapi("UpdateCalendarEventRequest");

export const calendarEventWriteResultSchema = z
  .object({
    eventId: z.string(),
    link: z
      .string()
      .nullable()
      .openapi({ description: "Where the provider shows the event" }),
  })
  .openapi("CalendarEventWriteResult");

// Keep dates outside the union so the generated client transforms every entry type.
export const workspaceCalendarEntrySchema = z
  .object({
    scheduledAt: dateTimeSchema,
    originalScheduledAt: dateTimeSchema.nullable().optional(),
    // Soko Bot runs' `originalAt`, repeated here so the client revives it.
    originalAt: dateTimeSchema.optional(),
    // Meetings' `endsAt`, for the same reason.
    endsAt: dateTimeSchema.nullable().optional(),
  })
  .and(
    z.union([
      workspaceCalendarItemSchema,
      socialPostCalendarItemSchema,
      newsletterIssueCalendarItemSchema,
      contactFollowUpCalendarItemSchema,
      marketingPieceCalendarItemSchema,
      sokoBotRunCalendarItemSchema,
      companyLeaveCalendarItemSchema,
      meetingCalendarItemSchema,
    ]),
  )
  .openapi("WorkspaceCalendarEntry");
