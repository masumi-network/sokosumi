import { z } from "@hono/zod-openapi";
import {
  Channel,
  TaskPriority,
  TaskStatus,
  TaskVisibility,
} from "@sokosumi/database";
import { calendarDateSchema, isDesignMdBlobUrl } from "@sokosumi/utils";
import { dateTimeSchema } from "@/helpers/datetime.js";
import { taskTagIdSchema, taskTagsSchema } from "@/helpers/task-tags";
import { coworkerSummarySchema } from "@/schemas/coworker.schema";
import {
  taskPaymentClaimSummarySchema,
  taskSpendApprovalSummarySchema,
} from "@/schemas/coworker-grant.schema";
import {
  channelSchema,
  taskEventStatusSchema,
  taskPrioritySchema,
  taskStatusSchema,
  taskVisibilitySchema,
} from "@/schemas/domain-enums.schema";
import {
  createJobRequestSchema,
  jobSummariesSchema,
} from "@/schemas/job.schema";
import { organizationSummarySchema } from "@/schemas/organization.schema";
import { projectSummarySchema } from "@/schemas/project.schema";
import { seoAnalysisOutputKindSchema } from "@/schemas/seo-analysis-enums.schema";
import { taskShareSchema } from "@/schemas/share.schema";
import { sokoBotSummarySchema } from "@/schemas/soko-bot.schema";
import { workspaceTagColorFields } from "@/schemas/tag-color.schema";
import { taskFileSchema } from "@/schemas/task-file.schema";
import { taskLinksSchema } from "@/schemas/task-link.schema";
import { userSummarySchema } from "@/schemas/user.schema";
import {
  deprecatedWorkUserIdSchema,
  deprecatedWorkUserSchema,
  workCreatorField,
  workOwnerIdSchema,
  workOwnerSchema,
} from "@/schemas/work-creator.schema";
import { workspaceSummarySchema } from "@/schemas/workspace.schema";

const customBrandSchema = z.object({
  url: z
    .string()
    .url()
    .refine(isDesignMdBlobUrl, "Brand URL must reference a DESIGN.md blob"),
});

export const createTaskContextSchema = z
  .object({
    brand: z.union([z.boolean(), customBrandSchema]).optional(),
    brandSource: z.enum(["project", "workspace"]).optional(),
    briefing: z.boolean().optional(),
    memory: z.boolean().optional(),
  })
  .openapi("CreateTaskContext");

export type CreateTaskContext = z.infer<typeof createTaskContextSchema>;

const deprecatedOriginField = channelSchema.openapi({
  deprecated: true,
  example: Channel.SLACK,
  description: "Deprecated. Use channel instead.",
});

export const taskEventChannelField = channelSchema.openapi({
  example: Channel.SLACK,
  description:
    "Channel of the task event. Defaults to SOKOSUMI when neither channel nor deprecated origin is set.",
});

export const taskEventDeprecatedOriginField = deprecatedOriginField;

const taskEventActorUserSchema = z
  .object({
    type: z.literal("user"),
    id: z.string().openapi({ example: "user_123" }),
    user: userSummarySchema,
  })
  .openapi("TaskEventActorUser");

const taskEventActorCoworkerSchema = z
  .object({
    type: z.literal("coworker"),
    id: z.string().openapi({ example: "cow_123" }),
    coworker: coworkerSummarySchema,
  })
  .openapi("TaskEventActorCoworker");

const taskEventActorSokoBotSchema = z
  .object({
    type: z.literal("sokoBot"),
    id: z.string().uuid().openapi({
      example: "01960001-0001-7001-8001-000000000099",
    }),
    sokoBot: sokoBotSummarySchema,
  })
  .openapi("TaskEventActorSokoBot");

export const taskParticipantSchema = z
  .object({
    user: userSummarySchema,
    addedAt: dateTimeSchema.openapi({
      description:
        "When this person joined the Task (via @ mention or self-subscribe).",
      example: "2026-09-24T12:00:00.000Z",
    }),
  })
  .openapi("TaskParticipant");

export const taskFollowerSchema = z
  .object({
    user: userSummarySchema,
    followedAt: dateTimeSchema.openapi({
      description: "When this person started following the Task.",
      example: "2026-09-24T12:00:00.000Z",
    }),
  })
  .openapi("TaskFollower");

export const taskFollowersResponseSchema = z
  .object({ followers: z.array(taskFollowerSchema) })
  .openapi("TaskFollowers");

const taskEventActorSchema = z
  .discriminatedUnion("type", [
    taskEventActorUserSchema,
    taskEventActorCoworkerSchema,
    taskEventActorSokoBotSchema,
  ])
  .openapi("TaskEventActor");

export const taskEventSchema = z
  .object({
    id: z.string().openapi({ example: "evt_123" }),
    taskId: z.string().openapi({ example: "tsk_123" }),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
    agentName: z.string().nullish().openapi({
      description: "Self-reported display name of the agent used by the actor.",
      example: "Claude Code",
    }),
    actor: z.union([taskEventActorSchema, z.null()]).openapi({
      description:
        "Actor that produced the event. Null when no actor FK is set.",
    }),
    /** @deprecated Use `actor` when `actor.type === "user"`. */
    userId: z.string().nullish().openapi({
      example: "user_123",
      deprecated: true,
      description: "Deprecated. Use actor when type is user.",
    }),
    /** @deprecated Use `actor` when `actor.type === "user"`. */
    user: z.union([userSummarySchema, z.null()]).optional().openapi({
      deprecated: true,
      description:
        "Deprecated. Prefer actor. Emitted only when the preferred actor is user (prefer order: sokoBot → coworker → user). Legacy multi-FK rows may still set other actor FKs without this summary.",
    }),
    /** @deprecated Use `actor` when `actor.type === "coworker"`. */
    coworkerId: z.string().nullish().openapi({
      example: "cow_123",
      deprecated: true,
      description: "Deprecated. Use actor when type is coworker.",
    }),
    /** @deprecated Use `actor` when `actor.type === "coworker"`. */
    coworker: z.union([coworkerSummarySchema, z.null()]).optional().openapi({
      deprecated: true,
      description:
        "Deprecated. Prefer actor. Emitted only when the preferred actor is coworker (prefer order: sokoBot → coworker → user). Legacy multi-FK rows may still set other actor FKs without this summary.",
    }),
    /** @deprecated Use `actor` when `actor.type === "sokoBot"`. */
    sokoBotId: z.string().uuid().nullish().openapi({
      example: "01960001-0001-7001-8001-000000000099",
      deprecated: true,
      description: "Deprecated. Use actor when type is sokoBot.",
    }),
    /** @deprecated Use `actor` when `actor.type === "sokoBot"`. */
    sokoBot: z.union([sokoBotSummarySchema, z.null()]).optional().openapi({
      deprecated: true,
      description:
        "Deprecated. Prefer actor. Emitted only when the preferred actor is sokoBot (prefer order: sokoBot → coworker → user). Legacy multi-FK rows may still set other actor FKs without this summary.",
    }),
    transactionId: z.string().nullish().openapi({ example: "txn_123" }),
    credits: z.number().nullish().openapi({ example: 2.5 }),
    comment: z.string().nullish().openapi({ example: "Looks good." }),
    authenticationUrl: z
      .string()
      .nullish()
      .openapi({ example: "https://example.com/oauth/authorize" }),
    channel: taskEventChannelField,
    origin: taskEventDeprecatedOriginField,
    status: z
      .union([taskEventStatusSchema, z.null()])
      .optional()
      .openapi({ example: TaskStatus.RUNNING }),
  })
  .openapi("TaskEvent");

const taskAssigneeCoworkerSchema = z
  .object({
    type: z.literal("coworker"),
    id: z.string().openapi({ example: "cow_123" }),
    coworker: coworkerSummarySchema,
  })
  .openapi("TaskAssigneeCoworker");

const taskAssigneeUserSchema = z
  .object({
    type: z.literal("user"),
    id: z.string().openapi({ example: "user_123" }),
    user: userSummarySchema,
  })
  .openapi("TaskAssigneeUser");

const taskAssigneeSokoBotSchema = z
  .object({
    type: z.literal("sokoBot"),
    id: z.string().uuid().openapi({
      example: "01960001-0001-7001-8001-000000000099",
    }),
    sokoBot: sokoBotSummarySchema,
  })
  .openapi("TaskAssigneeSokoBot");

const taskAssigneeSchema = z
  .discriminatedUnion("type", [
    taskAssigneeCoworkerSchema,
    taskAssigneeUserSchema,
    taskAssigneeSokoBotSchema,
  ])
  .openapi("TaskAssignee");

const workspaceTaskTag = z.object({
  id: z.uuid(),
  displayName: z.string(),
  ...workspaceTagColorFields,
});

export const dismissedTopicIdsSchema = z
  .array(taskTagIdSchema)
  .optional()
  .openapi({
    description:
      "Built-in topics to remove from this Task and suppress in future classifications. Previous dismissals are preserved.",
  });

export const dismissedWorkspaceTagIdsSchema = z
  .array(z.uuid())
  .optional()
  .openapi({
    description:
      "Workspace tags that Jev should stop suggesting or adding to this Task.",
  });

export const taskWorkspaceTagIdsSchema = z.array(z.uuid()).optional().openapi({
  description:
    "Workspace tag IDs to assign. An empty array clears all workspace tags.",
});

const taskBaseSchema = z.object({
  id: z.string().openapi({ example: "tsk_123" }),
  createdAt: dateTimeSchema,
  updatedAt: dateTimeSchema,
  workspaceId: z.uuid().openapi({
    description:
      "Current Task placement. Moving a Task does not change its billing organization.",
  }),
  ownerId: workOwnerIdSchema,
  owner: workOwnerSchema,
  /** @deprecated Use `ownerId`. */
  userId: deprecatedWorkUserIdSchema,
  /** @deprecated Use `owner`. */
  user: deprecatedWorkUserSchema,
  organizationId: z.string().nullable().openapi({ example: "org_123" }),
  organization: z.union([organizationSummarySchema, z.null()]),
  projectId: z.string().uuid().nullable().openapi({
    example: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
  }),
  project: z.union([projectSummarySchema, z.null()]).openapi({
    example: null,
    description:
      "Linked project name and logo. Null when the task has no project.",
  }),
  assigneeId: z.string().nullable().openapi({
    example: "cow_123",
    description:
      "Marketplace coworker assignee. Null when assigned to a user, a Soko Bot, or unset. Prefer `assignee`.",
  }),
  assigneeSokoBotId: z.string().uuid().nullable().openapi({
    example: "01960001-0001-7001-8001-000000000099",
    description:
      "Soko Bot assignee. Null when assigned to a coworker, a user, or unset. Prefer `assignee`.",
  }),
  assigneeUserId: z.string().nullable().openapi({
    example: "user_123",
    description:
      "Workspace-member assignee id. Null when assigned to a coworker, a Soko Bot, or unset. Prefer `assignee`.",
  }),
  assignee: z.union([taskAssigneeSchema, z.null()]).openapi({
    description:
      "Discriminated assignee: coworker, workspace member, Soko Bot, or unassigned.",
    example: null,
  }),
  participants: z.array(taskParticipantSchema).openapi({
    description:
      "Workspace members on the Task (via @ mention or self-subscribe), in join order. Owner and assignee are omitted unless they also joined. Empty until someone joins.",
    example: [],
  }),
  /** @deprecated Marketplace-only. Use `assigneeId` or `assignee`. */
  coworkerId: z.string().nullable().openapi({
    example: "cow_123",
    deprecated: true,
    description:
      "Deprecated marketplace coworker assignee. Null when the assignee is a Soko Bot.",
  }),
  /** @deprecated Marketplace-only. Use `assignee` when type is coworker. */
  coworker: z.union([coworkerSummarySchema, z.null()]).openapi({
    deprecated: true,
    description:
      "Deprecated marketplace coworker summary. Null when the assignee is a Soko Bot.",
  }),
  ...workCreatorField,
  /** @deprecated Use `creator` when `creator.type === "sokoBot"`. */
  sokoBotId: z.string().uuid().nullable().openapi({
    example: "01960001-0001-7001-8001-000000000099",
    deprecated: true,
    description:
      "Deprecated. Use creator when type is sokoBot. Only set when a Soko Bot created the task.",
  }),
  /** @deprecated Use `creator` when `creator.type === "sokoBot"`. */
  sokoBot: z.union([sokoBotSummarySchema, z.null()]).openapi({
    deprecated: true,
    description:
      "Deprecated. Use creator when type is sokoBot. Only set when a Soko Bot created the task.",
  }),
  tags: taskTagsSchema.optional(),
  workspaceTags: z
    .array(
      workspaceTaskTag.extend({
        source: z.enum(["manual", "jev"]).optional(),
        taskTopicId: taskTagIdSchema.optional(),
      }),
    )
    .optional(),
  workspaceTagSuggestions: z.array(workspaceTaskTag).optional(),
  number: z.number().int().positive().nullable().openapi({
    example: 123,
    description:
      "Sequence number within the project. Null when the task has no project.",
  }),
  identifier: z.string().nullable().openapi({
    example: "SOK-123",
    description:
      "Project identifier and number, e.g. SOK-123. Null when the task has no project.",
  }),
  name: z.string().openapi({ example: "Review onboarding" }),
  description: z.string().nullable().openapi({ example: "Notes go here" }),
  status: taskStatusSchema.openapi({
    example: TaskStatus.READY,
    description:
      "GRANT_PENDING: blocked until vendor workspace access is granted.",
  }),
  visibility: taskVisibilitySchema.openapi({
    example: TaskVisibility.PUBLIC,
    description:
      "PUBLIC (default) or PRIVATE. Private Tasks are visible only to the owner, that owner's Soko Bot, and the assigned coworker's vendor family. Set at create; immutable.",
  }),
  priority: taskPrioritySchema.openapi({
    example: TaskPriority.NONE,
    description: "URGENT, HIGH, MEDIUM, LOW, or NONE (default).",
  }),
  grantResumeStatus: z.enum(["DRAFT", "READY"]).nullable().openapi({
    description:
      "Target status after vendor workspace grant approval. Exposed on the task API only while status is GRANT_PENDING; null otherwise.",
    example: null,
  }),
  pendingVendorGrantId: z.string().uuid().nullable().openapi({
    description:
      "Vendor grant blocking this task. Exposed on the task API only while status is GRANT_PENDING so integrators can correlate the parked task with the grant; null otherwise.",
    example: null,
  }),
  runAt: dateTimeSchema.nullable().openapi({
    description:
      "The one time a Queued Task moves to Ready. Set only while the Task is Queued; it never repeats.",
    example: "2026-06-24T09:00:00.000Z",
  }),
  dueOn: calendarDateSchema.nullable().openapi({
    description:
      "The day the Task should be done by (YYYY-MM-DD), with no time or timezone. Null when no due date is set.",
    example: "2026-11-20",
  }),
  parentTaskId: z.string().nullable().openapi({
    description:
      "The Task this one is a sub-task of. Null for a Task on the board. Not a Task link: PARENT links are separate.",
    example: null,
  }),
  position: z.number().nullable().openapi({
    description:
      "Order among the parent's sub-tasks, ascending. Null when parentTaskId is null.",
    example: null,
  }),
  subtaskProgress: z
    .object({
      completed: z.number().int().nonnegative(),
      total: z.number().int().nonnegative(),
    })
    .openapi("TaskSubtaskProgress", {
      description:
        "Direct, non-archived sub-tasks: how many are COMPLETED, and how many there are.",
      example: { completed: 3, total: 5 },
    }),
  scheduleId: z.string().uuid().nullable().openapi({
    description:
      "Task Schedule whose Run created this Task. Read-only; null when it was created by hand or its schedule was deleted.",
    example: null,
  }),
  archivedAt: dateTimeSchema.nullable().openapi({
    description:
      "When the Task was archived. Null unless it is archived; only archived reads (archived=true) return archived Tasks.",
    example: null,
  }),
  credits: z.number().openapi({ example: 5 }),
  events: z.array(taskEventSchema).openapi({ example: [] }),
  jobs: jobSummariesSchema.openapi({ example: [] }),
  workspace: workspaceSummarySchema,
});

const taskListItemSchema = taskBaseSchema
  .omit({ credits: true, events: true, jobs: true })
  .extend({
    jobsCount: z.number().int().nonnegative().openapi({ example: 2 }),
    commentsCount: z.number().int().nonnegative().openapi({ example: 4 }),
    statusSince: dateTimeSchema.openapi({
      description:
        "When the Task last changed status, or its creation time if it never did.",
    }),
    // Optional on the wire: only a person has mentions, and a Web build
    // that reaches a Core without the field (deploy order) reads none.
    hasUnansweredMention: z.boolean().optional().openapi({
      example: false,
      description:
        "True when a comment on the Task mentions the caller and the caller has not commented on the Task since. Sent only to people.",
    }),
    resultMatch: z.string().optional().openapi({
      example: "…The 50% launch plan costs 20 credits a month…",
      description:
        "With `search`, text around the first match in the Task's latest matching result (a done comment): plain text, or the raw Markdown when the match sits in a link target or code. Sent only when nothing but the result matched.",
    }),
    // Optional on the wire for the same deploy-order reason, and because
    // only people get it.
    openSubtasks: z
      .array(
        z
          .object({
            id: z.string(),
            identifier: z.string().nullable(),
            name: z.string(),
            status: taskStatusSchema,
          })
          .openapi("TaskOpenSubtask"),
      )
      .optional()
      .openapi({
        example: [],
        description:
          "The first three direct, non-archived sub-tasks that are not COMPLETED, in sub-task order. `subtaskProgress` counts all of them. Sent only to people.",
      }),
  })
  .openapi("TaskListItem");

export const taskSchema = taskBaseSchema
  .extend({
    // Union-with-null instead of `z.union([taskShareSchema, z.null()])`: `.nullable()` on a
    // named `.openapi(...)` schema both leaks `| null` into the generated
    // `TaskShare` type and makes the generated response transformer call the
    // share date-converter unconditionally (crashing on a null share). The union
    // form keeps `TaskShare` non-null and emits an `if (data.share)` guard.
    // Mirrors `jobSchema.share`.
    share: z.union([taskShareSchema, z.null()]).openapi({ example: null }),
    links: taskLinksSchema.openapi({ example: [] }),
    // Optional on the wire: a Web build that reaches a Core without it
    // (deploy order) reads no followers instead of failing the page.
    followers: z.array(taskFollowerSchema).optional().openapi({
      example: [],
      description:
        "People whose personal Soko Bot follows the Task for them, in follow order. Separate from `participants`: following never adds a participant. Always sent; optional only for older servers.",
    }),
    files: z.array(taskFileSchema).openapi({
      example: [],
      description: "Files uploaded to this task (newest first).",
    }),
    ancestors: z
      .array(
        z
          .object({
            id: z.string(),
            identifier: z.string().nullable(),
            name: z.string(),
            status: taskStatusSchema,
          })
          .openapi("TaskAncestor"),
      )
      .optional()
      .openapi({
        example: [],
        description:
          "For a sub-task, the Tasks above it, root first. Sent only by GET /tasks/{id}, and empty for coworker viewers.",
      }),
    seoAudit: z
      .union([
        z
          .object({
            auditId: z.string().uuid().nullable(),
            projectId: z.string().uuid().nullable(),
            resultAvailable: z.boolean().optional(),
            kind: seoAnalysisOutputKindSchema.optional(),
          })
          .openapi("TaskSeoAudit"),
        z.null(),
      ])
      .optional()
      .openapi({
        example: null,
        description:
          "The SEO page of an SEO analysis Task: its audit (auditId, with the audit's Project or null), or the Project SEO workspace (auditId null). Null when the Task has no SEO analysis or the caller cannot open that SEO page in the active workspace. Sent only by GET /tasks/{id}.",
      }),
    selectableStatuses: z.array(taskStatusSchema).openapi({
      example: [TaskStatus.DRAFT, TaskStatus.RUNNING, TaskStatus.COMPLETED],
      description:
        "Statuses the requesting actor may move this task to right now, in display order and excluding the current one. Computed per actor: a user never sees coworker-set statuses such as INPUT_REQUIRED or APPROVAL_REQUIRED. POST /tasks/{id}/events rejects a user status outside this list.",
    }),
    maxCredits: z.number().nullable().optional().openapi({
      example: 10,
      description: "Optional per-Task credit budget cap.",
    }),
    autoApproveSpendWithinCap: z.boolean().optional().openapi({
      example: false,
      description:
        "Whether third-party coworker charges within active caps are auto-approved on this Task.",
    }),
    ownerLastViewedAt: dateTimeSchema.nullable().optional(),
    pendingSpendApproval: z
      .union([taskSpendApprovalSummarySchema, z.null()])
      .optional(),
    paymentClaims: z.array(taskPaymentClaimSummarySchema).optional(),
  })
  .openapi("Task");

export const taskListSchema = z.array(taskListItemSchema);

export const createTaskJobRequestSchema = createJobRequestSchema.extend({
  agentId: z.string().openapi({ example: "agent_123" }),
  approvalId: z.string().uuid().optional().openapi({
    example: "0198b2f4-1111-7000-8000-000000000001",
    description:
      "Optional single-use TaskSpendApproval voucher id issued after human approval.",
  }),
});

export const taskWorkspaceSchema = z
  .object({
    name: z.string().openapi({
      description: "Task title",
      example: "Research competitor pricing",
    }),
    workspaceId: z.string().uuid().openapi({
      description: "Workspace id for the task",
      example: "11111111-1111-7111-8111-111111111111",
    }),
    organizationId: z.string().nullable().openapi({
      description:
        "Organization id for the workspace, or null for a personal workspace",
      example: "org_123",
    }),
  })
  .openapi("TaskWorkspace");

/**
 * Statuses that block on the human rather than on the coworker.
 *
 * Mirrors the web taskboard's `input-required` column so the /chat summary and
 * the board never disagree about what "waiting on you" means.
 */
export const TASK_AWAITING_INPUT_STATUSES = [
  "GRANT_PENDING",
  "INPUT_REQUIRED",
  "APPROVAL_REQUIRED",
  "AUTHENTICATION_REQUIRED",
  "OUT_OF_CREDITS",
] as const;

export const taskSummaryResponseSchema = z
  .object({
    since: dateTimeSchema.openapi({
      description:
        "Start of the reporting window (now minus 24h), echoed back.",
      example: "2026-08-10T12:00:00.000Z",
    }),
    completed: z.number().int().nonnegative().openapi({
      description:
        "Tasks that reached COMPLETED within the window. Approximated by updatedAt because Task has no completedAt column.",
      example: 4,
    }),
    awaitingInput: z.number().int().nonnegative().openapi({
      description:
        "Tasks currently blocked on the user. Point-in-time, so it ignores the window.",
      example: 2,
    }),
    createdByOtherHumans: z.number().int().nonnegative().openapi({
      description:
        "Tasks created within the window by a different human in the same workspace, narrowed by `scope` like the other counters. Always 0 in a personal workspace.",
      example: 3,
    }),
    workedMinutes: z.number().int().nonnegative().openapi({
      description:
        "Minutes tasks spent in RUNNING inside the window, summed from status-transition events and clipped to the window bounds. Wall-clock time in progress, not billed compute.",
      example: 47,
    }),
    previous: z
      .object({
        completed: z.number().int().nonnegative(),
        createdByOtherHumans: z.number().int().nonnegative(),
        workedMinutes: z.number().int().nonnegative(),
      })
      .openapi({
        description:
          "Same counters for the 24h before the window (48h to 24h ago), for trend arrows. `awaitingInput` is point-in-time and has no previous value.",
      }),
  })
  .openapi("TaskActivitySummary");
