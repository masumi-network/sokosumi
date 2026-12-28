import { z } from "@hono/zod-openapi";
import { NotificationKind } from "@sokosumi/database";

import { dateTimeSchema } from "@/helpers/datetime";
import { NETWORKS } from "@/lib/network";

export const notificationKindSchema = z
  .enum([
    NotificationKind.JOB,
    NotificationKind.TASK,
    NotificationKind.BILLING,
    NotificationKind.SYSTEM,
    NotificationKind.CHAT,
    NotificationKind.PROJECT,
    NotificationKind.MAILBOX,
  ])
  .openapi("NotificationKind");

export const notificationItemSchema = z
  .object({
    id: z.string().openapi({
      description: "Unique identifier for the notification",
      example: "cm123456789abcdefghij",
    }),
    userId: z.string().openapi({
      description: "User ID of the notification owner",
      example: "cm123456789abcdefghij",
    }),
    kind: notificationKindSchema.openapi({
      description: "Notification source domain",
      example: NotificationKind.TASK,
    }),
    referenceId: z.string().openapi({
      description: "ID of the related entity (job id, task id, etc.)",
      example: "cm123456789abcdefghij",
    }),
    eventId: z.string().openapi({
      description:
        "ID of the source event (jobEvent or taskEvent, depending on kind)",
      example: "cm123456789abcdefghij",
    }),
    messageKey: z.string().openapi({
      description:
        "i18n message key for translation (e.g. Notifications.Task.completed)",
      example: "Notifications.Task.completed",
    }),
    messageParams: z.record(z.string(), z.unknown()).openapi({
      description: "ICU interpolation parameters for the message",
      example: { coworkerName: "Ada", taskName: "Market Analysis" },
    }),
    metadata: z
      .record(z.string(), z.unknown())
      .nullable()
      .openapi({
        description: "Optional metadata for deep-linking or context",
        example: { agentId: "agent_123", projectId: "proj_456" },
      }),
    isRead: z.boolean().openapi({
      description: "Whether the notification has been read",
      example: false,
    }),
    readAt: dateTimeSchema.nullable().openapi({
      description: "When the notification was marked as read",
      example: null,
    }),
    createdAt: dateTimeSchema.openapi({
      description: "When the notification was created",
      example: "2026-06-16T15:00:00.000Z",
    }),
    network: z.enum(NETWORKS).nullable().openapi({
      description:
        "Network of the Job the notification points at; null when it points at none",
      example: null,
    }),
  })
  .openapi("NotificationItem");

export const notificationListSchema = z
  .array(notificationItemSchema)
  .openapi("NotificationList");

export const notificationCountsSchema = z
  .object({
    unread: z.number().int().min(0).openapi({
      description: "Number of unread notifications in the feed",
      example: 5,
    }),
    needsAction: z.number().int().min(0).openapi({
      description:
        "Number of feed notifications whose request still waits on the reader, not counting a Task's ask for a Task the active workspace's GET /tasks/summary already counts",
      example: 2,
    }),
    mentions: z.number().int().min(0).openapi({
      description:
        "Number of unread feed notifications where someone named the reader",
      example: 1,
    }),
  })
  .openapi("NotificationCounts");
