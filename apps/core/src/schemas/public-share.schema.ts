import { z } from "@hono/zod-openapi";
import { TaskStatus } from "@sokosumi/database";
import { calendarDateSchema, SokosumiJobStatus } from "@sokosumi/utils";

import { dateTimeSchema } from "@/helpers/datetime.js";
import {
  sokosumiJobStatusSchema,
  taskStatusSchema,
} from "@/schemas/domain-enums.schema";
import { jobSchema } from "@/schemas/job.schema.js";
import {
  jobShareSchema,
  projectShareSchema,
  taskShareSchema,
} from "@/schemas/share.schema.js";
import {
  taskEventChannelField,
  taskEventDeprecatedOriginField,
} from "@/schemas/task.schema";

export const putJobShareRequestSchema = z.object({
  allowSearchIndexing: z.boolean().openapi({ example: true }),
});

export const putTaskShareRequestSchema = putJobShareRequestSchema;

const publicSharedTaskAssigneeSchema = z
  .object({
    id: z.string().openapi({ example: "cow_123" }),
    name: z.string().openapi({ example: "Ops Agent" }),
    slug: z.string().nullable().openapi({ example: "ops-agent" }),
    image: z.string().nullish().openapi({
      example: "https://example.com/coworker.png",
    }),
  })
  .openapi("PublicSharedTaskAssignee");

const publicSharedTaskJobSchema = z
  .object({
    id: z.string().openapi({ example: "job_123" }),
    createdAt: dateTimeSchema,
    completedAt: dateTimeSchema.nullish(),
    name: z.string().nullish().openapi({ example: "Draft answer" }),
    status: sokosumiJobStatusSchema.openapi({
      example: SokosumiJobStatus.PROCESSING,
    }),
    agentName: z.string().openapi({ example: "Research Agent" }),
    shareToken: z.string().nullish().openapi({ example: "public-share-token" }),
  })
  .openapi("PublicSharedTaskJob");

const publicSharedTaskMilestoneSchema = z
  .object({
    id: z.string().openapi({ example: "evt_123" }),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
    channel: taskEventChannelField,
    origin: taskEventDeprecatedOriginField,
    status: z
      .union([taskStatusSchema, z.null()])
      .openapi({ example: TaskStatus.RUNNING }),
    comment: z
      .string()
      .nullable()
      .openapi({ example: "Please review the draft" }),
    credits: z.number().nullable().openapi({ example: 1.5 }),
    transactionId: z.string().nullable().openapi({ example: "txn_123" }),
    agentName: z.string().nullish(),
    actorName: z.string().nullable().openapi({ example: "Ada Lovelace" }),
    actorImage: z.string().nullable().openapi({
      example: "https://example.com/avatar.png",
    }),
  })
  .openapi("PublicSharedTaskMilestone");

export const publicSharedTaskSchema = z
  .object({
    id: z.string().openapi({ example: "tsk_123" }),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
    name: z.string().openapi({ example: "Review onboarding" }),
    description: z.string().nullish().openapi({ example: "Notes go here" }),
    status: taskStatusSchema.openapi({ example: TaskStatus.READY }),
    assignee: z.union([publicSharedTaskAssigneeSchema, z.null()]).optional(),
    /** @deprecated Use `assignee`. */
    coworker: z
      .union([publicSharedTaskAssigneeSchema, z.null()])
      .optional()
      .openapi({
        deprecated: true,
        description: "Deprecated. Use assignee instead.",
      }),
    jobs: z.array(publicSharedTaskJobSchema).openapi({ example: [] }),
    events: z.array(publicSharedTaskMilestoneSchema).openapi({ example: [] }),
    files: z
      .array(
        z
          .object({
            id: z.string().openapi({ example: "tfile_123" }),
            name: z.string().openapi({ example: "report.pdf" }),
            fileUrl: z.string().url().openapi({
              example: "https://blob.vercel.app/tasks/tsk_123/report.pdf",
            }),
            mimeType: z
              .string()
              .nullable()
              .openapi({ example: "application/pdf" }),
            size: z
              .number()
              .int()
              .nonnegative()
              .nullable()
              .openapi({ example: 2048000 }),
            createdAt: dateTimeSchema,
          })
          .openapi("PublicSharedTaskFile"),
      )
      .openapi({ example: [] }),
  })
  .openapi("PublicSharedTask");

const publicSharedJobResourceSchema = z
  .object({
    kind: z.literal("job"),
    job: jobSchema,
    share: jobShareSchema,
  })
  .openapi("PublicSharedJobResource");

const publicSharedTaskResourceSchema = z
  .object({
    kind: z.literal("task"),
    task: publicSharedTaskSchema,
    share: taskShareSchema,
  })
  .openapi("PublicSharedTaskResource");

/** A client's view of one Project Task: no brief, result, files or people. */
const publicSharedProjectTaskSchema = z
  .object({
    id: z.string().openapi({ example: "tsk_123" }),
    name: z.string().openapi({ example: "Homepage copy" }),
    status: taskStatusSchema.openapi({ example: TaskStatus.RUNNING }),
    dueOn: calendarDateSchema.nullable().openapi({ example: "2026-12-04" }),
    updatedAt: dateTimeSchema,
  })
  .openapi("PublicSharedProjectTask");

const publicSharedProjectResourceSchema = z
  .object({
    kind: z.literal("project"),
    project: z
      .object({
        name: z.string().openapi({ example: "Spring launch" }),
        taskCount: z.number().int().nonnegative().openapi({
          description:
            "Every public, unarchived Task in the Project. `tasks` lists at most the first 500.",
          example: 12,
        }),
        doneTaskCount: z.number().int().nonnegative().openapi({
          description: "Of those, the Completed and Canceled ones.",
          example: 5,
        }),
        tasks: z.array(publicSharedProjectTaskSchema),
      })
      .openapi("PublicSharedProject"),
    share: projectShareSchema,
  })
  .openapi("PublicSharedProjectResource");

export const publicSharedResourceResponseSchema = z
  .discriminatedUnion("kind", [
    publicSharedJobResourceSchema,
    publicSharedTaskResourceSchema,
    publicSharedProjectResourceSchema,
  ])
  .openapi("PublicSharedResourceResponse");
