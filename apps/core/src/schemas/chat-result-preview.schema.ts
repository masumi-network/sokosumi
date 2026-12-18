import { z } from "@hono/zod-openapi";
import { chatResultReferenceSchema } from "@sokosumi/soko-bot";
import { dateTimeSchema } from "@/helpers/datetime";
import { taskTagsSchema } from "@/helpers/task-tags";
import {
  taskPrioritySchema,
  taskStatusSchema,
  taskVisibilitySchema,
} from "@/schemas/domain-enums.schema";
import {
  socialPostMediaRefSchema,
  socialPostProviderSchema,
} from "@/schemas/social-post.schema";
import { sokoBotPendingDecisionSchema } from "@/schemas/soko-bot-pending-decision.schema";

const localHref = z
  .string()
  .max(2000)
  .regex(/^\/(?![\/\\])[^\\\r\n]*$/);
const outputSchema = z
  .object({
    name: z.string().max(500),
    contentType: z.string().max(255).nullable(),
    sizeBytes: z.number().nonnegative().nullable(),
    openHref: localHref,
    previewHref: localHref.nullable(),
    downloadHref: localHref.nullable().default(null),
    transformation: socialPostMediaRefSchema.shape.transformation,
  })
  .openapi("ChatResultOutput");

const actorSchema = z.object({
  id: z.string().max(200),
  name: z.string().max(500),
  image: z.string().max(2000).nullable().default(null),
  kind: z.enum(["user", "coworker", "sokoBot"]),
  slug: z.string().max(200).optional(),
  avatarSeed: z.string().max(200).nullable().default(null),
});
const projectSchema = z.object({
  id: z.string().max(200),
  name: z.string().max(500),
  identifier: z.string().nullable(),
  logo: z.string().max(2000).nullable(),
});
const taskPreviewSchema = z.object({
  id: z.string().max(200),
  name: z.string().max(500),
  identifier: z.string().max(200).nullable(),
  status: taskStatusSchema,
  priority: taskPrioritySchema,
  visibility: taskVisibilitySchema,
  createdAt: dateTimeSchema.nullable(),
  runAt: dateTimeSchema.nullable(),
  project: z.union([projectSchema, z.null()]),
  assignee: actorSchema.nullable(),
  participants: z.array(actorSchema).max(6),
  commentsCount: z.number().int().nonnegative(),
  tags: taskTagsSchema,
});
const socialPreviewSchema = z.object({
  provider: socialPostProviderSchema,
  account: z
    .object({
      handle: z.string().max(500).nullable(),
      displayName: z.string().max(500).nullable(),
      avatarUrl: z.string().max(2000).nullable(),
    })
    .nullable(),
  timestamp: dateTimeSchema.nullable(),
  // Approve or reject from the chat card. Defaults keep snapshots stored before these
  // fields parseable; such cards simply link out to Project Social.
  projectId: z.string().max(200).nullable().default(null),
  postId: z.string().max(200).nullable().default(null),
  revision: z.number().int().nonnegative().nullable().default(null),
  // Chat is human UI; agents never approve or reject, so no agent reads these flags.
  canApprove: z.boolean().default(false),
  canReject: z.boolean().default(false),
});

const cmoReportPreviewSchema = z.object({
  projectId: z.string().max(200),
  kind: z.enum([
    "daily",
    "weekly",
    "monthly",
    "brand",
    "request",
    "production",
  ]),
  headline: z.string().max(500),
  results: z.string().max(4000).nullable().default(null),
  done: z.array(z.string().max(500)).max(12).default([]),
  upNext: z.array(z.string().max(500)).max(12).default([]),
  changes: z.array(z.string().max(500)).max(12).default([]),
  awaitsApproval: z.boolean().default(false),
  revertedAt: dateTimeSchema.nullable().default(null),
});

export const chatResultAvailableSchema = z
  .object({
    id: z.string().uuid(),
    state: z.literal("available"),
    capturedAt: dateTimeSchema,
    kind: z.enum([
      "task",
      "task_schedule",
      "bot_schedule",
      "social_post",
      "studio_job",
      "job",
      "file",
      "decision",
      "project_selection",
      "cmo_report",
    ]),
    title: z.string().max(500),
    // Each resource retains its native state; Core reads it, never the model.
    status: z.string().max(100).nullable(),
    summary: z.string().max(4000).nullable().default(null),
    sourceHref: localHref,
    assignee: z.string().max(500).nullable().default(null),
    project: z.string().max(500).nullable().default(null),
    destination: z.string().max(500).nullable().default(null),
    scheduledAt: dateTimeSchema.nullable().default(null),
    timezone: z.string().max(100).nullable().default(null),
    recurrence: z.string().max(200).nullable().default(null),
    question: z.string().max(4000).nullable().default(null),
    // Labelled values, such as the input an Agent was hired with.
    details: z
      .array(
        z.object({ label: z.string().max(200), value: z.string().max(500) }),
      )
      .max(8)
      .default([]),
    outputs: z.array(outputSchema).max(12).default([]),
    // Nullable objects stay inline (`type: ["object", "null"]`): the Apple
    // client's swift-openapi-generator drops any property whose schema has a
    // `null` subschema, which `anyOf [$ref, null]` always has.
    task: taskPreviewSchema.nullable().default(null),
    social: socialPreviewSchema.nullable().default(null),
    actor: actorSchema.nullable().default(null),
    agent: z
      .object({
        name: z.string().max(500),
        icon: z.string().max(2000).nullable(),
      })
      .nullable()
      .default(null),
    projectOptions: z.array(projectSchema).max(12).default([]),
    projectInfo: z.union([projectSchema, z.null()]).default(null),
    // Unnamed copy: `.nullable()` on the named schema emits `allOf`, which
    // drops `| null` from the web client.
    decision: z
      .object(sokoBotPendingDecisionSchema.shape)
      .nullable()
      .default(null),
    cmoReport: cmoReportPreviewSchema.optional(),
  })
  .openapi("ChatResultAvailable");

export const chatResultPreviewSchema = z
  .discriminatedUnion("state", [
    chatResultAvailableSchema,
    z
      .object({ id: z.string().uuid(), state: z.literal("unavailable") })
      .openapi("ChatResultUnavailable"),
  ])
  .openapi("ChatResultPreview");

/**
 * A resource this turn removed. Reads try again, and stay unavailable while
 * the row is archived or deleted.
 */
const chatResultRemovedRecordSchema = z.object({
  id: z.string().uuid(),
  state: z.literal("unavailable"),
  capturedAt: dateTimeSchema,
  kind: chatResultAvailableSchema.shape.kind,
});

const chatResultSnapshotFields = z.object({
  workspaceId: z.string(),
  reference: chatResultReferenceSchema,
  data: z.discriminatedUnion("state", [
    chatResultAvailableSchema,
    chatResultRemovedRecordSchema,
  ]),
});

/** Private persisted JSON. Only the protected result endpoints expose its data. */
export type ChatResultSnapshot = z.infer<typeof chatResultSnapshotFields> & {
  /** Set by a Preprod turn only; a snapshot without it is Mainnet's. */
  network?: "preprod";
  /**
   * A Preprod Job card's parent Task when it was captured, null for none:
   * shown saved only while that Task exists and is visible to the viewer.
   */
  parentTaskId?: string | null;
};

/**
 * Only the exact Preprod marker on a Job card is kept, with the Job's parent
 * Task at capture: a Job is the one card kind whose row lives on a Network,
 * every other kind is a shared row read as on Mainnet. Any other `network`
 * value is dropped, as before the tag existed, so a snapshot that read before
 * still reads.
 */
export const chatResultSnapshotSchema = chatResultSnapshotFields
  .extend({
    network: z.unknown().optional(),
    parentTaskId: z.unknown().optional(),
  })
  .transform(
    ({ network, parentTaskId, ...snapshot }): ChatResultSnapshot =>
      network === "preprod" && snapshot.reference.kind === "job"
        ? {
            ...snapshot,
            network,
            ...(typeof parentTaskId === "string" || parentTaskId === null
              ? { parentTaskId }
              : {}),
          }
        : snapshot,
  );

export type ChatResultAvailable = z.infer<typeof chatResultAvailableSchema>;
export type ChatResultPreview = z.infer<typeof chatResultPreviewSchema>;
