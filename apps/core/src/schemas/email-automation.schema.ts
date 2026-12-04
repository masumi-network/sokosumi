import { z } from "@hono/zod-openapi";
import {
  EmailDeliveryKind,
  EmailDeliveryStatus,
  EmailEnrollmentStatus,
  EmailSequenceStatus,
  EmailTemplateCategory,
  EmailTemplateStatus,
  EmailTriggerType,
} from "@sokosumi/database";
import { emailTemplateContentSchema } from "@sokosumi/utils";

import { dateTimeSchema } from "@/helpers/datetime";
import {
  newsletterBrandSchema,
  newsletterEmailSchema,
  newsletterProjectParamsSchema,
  newsletterTemplateSchema,
} from "@/schemas/newsletter.schema";
import { cursorPaginationQuerySchema } from "@/schemas/pagination.schema";

export const emailProjectParamsSchema = newsletterProjectParamsSchema;
export const emailTemplateParamsSchema = emailProjectParamsSchema.extend({
  templateId: z.uuid(),
});
export const emailSequenceParamsSchema = emailProjectParamsSchema.extend({
  sequenceId: z.uuid(),
});
export const emailEnrollmentParamsSchema = emailSequenceParamsSchema.extend({
  enrollmentId: z.uuid(),
});

const templateContentSchema = emailTemplateContentSchema
  .clone()
  .openapi("EmailTemplateContent");

export const emailTemplateCategorySchema = z
  .enum(EmailTemplateCategory)
  .openapi("EmailTemplateCategory");

export const emailTemplateStatusSchema = z
  .enum(EmailTemplateStatus)
  .openapi("EmailTemplateStatus");

export const emailSequenceStatusSchema = z
  .enum(EmailSequenceStatus)
  .openapi("EmailSequenceStatus");

export const emailTriggerTypeSchema = z
  .enum(EmailTriggerType)
  .openapi("EmailTriggerType");

export const emailEnrollmentStatusSchema = z
  .enum(EmailEnrollmentStatus)
  .openapi("EmailEnrollmentStatus");

export const emailDeliveryKindSchema = z
  .enum(EmailDeliveryKind)
  .openapi("EmailDeliveryKind");

export const emailDeliveryStatusSchema = z
  .enum(EmailDeliveryStatus)
  .openapi("EmailDeliveryStatus");

const automationKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(
    /^[a-z0-9][a-z0-9._-]*$/i,
    "Key must start with a letter or digit and contain only letters, digits, dots, hyphens, or underscores",
  );

const eventNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(
    /^[a-z0-9][a-z0-9._:-]*$/i,
    "Event name may contain letters, digits, dots, colons, hyphens, and underscores",
  );

export const emailVariablesRecordSchema = z
  .record(z.string().min(1).max(100), z.unknown())
  .openapi("EmailVariablesRecord");

export const emailTemplateSchema = z
  .object({
    id: z.uuid(),
    newsletterId: z.uuid(),
    projectId: z.uuid(),
    workspaceId: z.uuid(),
    key: z.string(),
    name: z.string(),
    category: emailTemplateCategorySchema,
    triggerEvent: z.string().nullable(),
    subjectTemplate: z.string(),
    previewTextTemplate: z.string().nullable(),
    template: newsletterTemplateSchema,
    content: templateContentSchema,
    status: emailTemplateStatusSchema,
    approvedByUserId: z.string().nullable(),
    approvedAt: dateTimeSchema.nullable(),
    revision: z.int().nonnegative(),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  })
  .openapi("EmailTemplate");

export const createEmailTemplateRequestSchema = z
  .object({
    key: automationKeySchema,
    name: z.string().trim().min(1).max(200),
    category: emailTemplateCategorySchema.default("TRANSACTIONAL"),
    triggerEvent: eventNameSchema.nullable().optional(),
    subjectTemplate: z.string().trim().min(1).max(300),
    previewTextTemplate: z.string().max(500).nullable().optional(),
    template: newsletterTemplateSchema.default("TEXT"),
    content: templateContentSchema,
    status: emailTemplateStatusSchema.default("APPROVED"),
  })
  .openapi("CreateEmailTemplateRequest");

export const patchEmailTemplateRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    category: emailTemplateCategorySchema.optional(),
    triggerEvent: eventNameSchema.nullable().optional(),
    subjectTemplate: z.string().trim().min(1).max(300).optional(),
    previewTextTemplate: z.string().max(500).nullable().optional(),
    template: newsletterTemplateSchema.optional(),
    content: templateContentSchema.optional(),
    status: emailTemplateStatusSchema.optional(),
    revision: z.int().nonnegative().optional(),
  })
  .refine(
    ({ revision: _revision, ...fields }) =>
      Object.values(fields).some((value) => value !== undefined),
    { message: "Provide at least one template field to update" },
  )
  .openapi("PatchEmailTemplateRequest");

export const listEmailTemplatesQuerySchema = cursorPaginationQuerySchema.extend(
  {
    cursor: z.uuid().optional(),
    category: emailTemplateCategorySchema.optional(),
    status: emailTemplateStatusSchema.optional(),
    search: z.string().trim().min(1).max(200).optional(),
  },
);

export const previewEmailTemplateRequestSchema = z
  .object({
    templateId: z.uuid().optional(),
    subjectTemplate: z.string().trim().min(1).max(300).optional(),
    previewTextTemplate: z.string().max(500).nullable().optional(),
    template: newsletterTemplateSchema.optional(),
    content: templateContentSchema.optional(),
    category: emailTemplateCategorySchema.optional(),
    brand: newsletterBrandSchema.optional(),
    variables: emailVariablesRecordSchema.default({}),
  })
  .refine(
    (input) =>
      input.templateId !== undefined ||
      (input.subjectTemplate !== undefined && input.content !== undefined),
    {
      message:
        "Provide templateId or both subjectTemplate and content to preview",
    },
  )
  .openapi("PreviewEmailTemplateRequest");

export const previewEmailTemplateResponseSchema = z
  .object({
    subject: z.string(),
    previewText: z.string().nullable(),
    html: z.string(),
    text: z.string(),
    variables: z.array(z.string()),
  })
  .openapi("PreviewEmailTemplateResponse");

export const testSendEmailTemplateRequestSchema = z
  .object({
    to: z.union([
      newsletterEmailSchema,
      z.array(newsletterEmailSchema).min(1).max(5),
    ]),
    variables: emailVariablesRecordSchema.default({}),
  })
  .openapi("TestSendEmailTemplateRequest");

export const testSendEmailTemplateResponseSchema = z
  .object({
    sent: z.int().nonnegative(),
    recipients: z.array(z.email()),
    providerMessageIds: z.array(z.string()),
    subject: z.string(),
  })
  .openapi("TestSendEmailTemplateResponse");

export const emailSequenceTriggerConfigSchema = z
  .object({
    event: eventNameSchema.optional(),
    tableId: z.uuid().optional(),
    column: z.string().trim().min(1).max(200).optional(),
    equals: z.union([z.string(), z.number(), z.boolean()]).optional(),
  })
  .passthrough()
  .openapi("EmailSequenceTriggerConfig");

export const emailSequenceStopConditionSchema = z
  .object({
    event: eventNameSchema.optional(),
    events: z.array(eventNameSchema).min(1).max(20).optional(),
    tableColumn: z.string().trim().min(1).max(200).optional(),
    in: z.array(z.union([z.string(), z.number(), z.boolean()])).optional(),
  })
  .passthrough()
  .openapi("EmailSequenceStopCondition");

export const emailSequenceQuietHoursSchema = z
  .object({
    startHour: z.int().min(0).max(23),
    endHour: z.int().min(0).max(23),
    timezone: z
      .string()
      .min(1)
      .max(100)
      .refine((timezone) => {
        try {
          new Intl.DateTimeFormat("en", { timeZone: timezone });
          return true;
        } catch {
          return false;
        }
      }, "Use a valid IANA time zone"),
  })
  .openapi("EmailSequenceQuietHours");

export const emailSequenceStepConditionSchema = z
  .object({
    ifNotClickedStep: z.int().nonnegative().optional(),
    ifNotOpenedStep: z.int().nonnegative().optional(),
    ifFieldEmpty: z.string().trim().min(1).max(200).optional(),
    ifFieldEquals: z
      .object({
        field: z.string().trim().min(1).max(200),
        value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
      })
      .optional(),
  })
  .passthrough()
  .openapi("EmailSequenceStepCondition");

export const emailSequenceStepInputSchema = z
  .object({
    delayMinutes: z.int().min(0).max(525_600).default(0),
    templateId: z.uuid(),
    condition: emailSequenceStepConditionSchema.nullable().optional(),
  })
  .openapi("EmailSequenceStepInput");

export const emailSequenceStepSchema = z
  .object({
    id: z.uuid(),
    sequenceId: z.uuid(),
    position: z.int().nonnegative(),
    delayMinutes: z.int().nonnegative(),
    templateId: z.uuid(),
    templateKey: z.string().optional(),
    templateName: z.string().optional(),
    templateStatus: emailTemplateStatusSchema.optional(),
    condition: emailSequenceStepConditionSchema.nullable(),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  })
  .openapi("EmailSequenceStep");

export const emailSequenceSchema = z
  .object({
    id: z.uuid(),
    newsletterId: z.uuid(),
    projectId: z.uuid(),
    workspaceId: z.uuid(),
    key: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    status: emailSequenceStatusSchema,
    triggerType: emailTriggerTypeSchema,
    triggerConfig: emailSequenceTriggerConfigSchema,
    stopConditions: z.array(emailSequenceStopConditionSchema),
    quietHours: emailSequenceQuietHoursSchema.nullable(),
    approvedByUserId: z.string().nullable(),
    approvedAt: dateTimeSchema.nullable(),
    revision: z.int().nonnegative(),
    stepCount: z.int().nonnegative().optional(),
    activeEnrollmentCount: z.int().nonnegative().optional(),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  })
  .openapi("EmailSequence");

export const emailSequenceDetailSchema = emailSequenceSchema
  .extend({
    steps: z.array(emailSequenceStepSchema),
    enrollmentCounts: z.object({
      ACTIVE: z.int().nonnegative(),
      COMPLETED: z.int().nonnegative(),
      EXITED: z.int().nonnegative(),
      PAUSED: z.int().nonnegative(),
      FAILED: z.int().nonnegative(),
    }),
  })
  .openapi("EmailSequenceDetail");

export const createEmailSequenceRequestSchema = z
  .object({
    key: automationKeySchema,
    name: z.string().trim().min(1).max(200),
    description: z.string().max(2000).nullable().optional(),
    triggerType: emailTriggerTypeSchema.default("EVENT"),
    triggerConfig: emailSequenceTriggerConfigSchema.default({}),
    stopConditions: z.array(emailSequenceStopConditionSchema).default([]),
    quietHours: emailSequenceQuietHoursSchema.nullable().optional(),
    status: emailSequenceStatusSchema.default("DRAFT"),
    steps: z.array(emailSequenceStepInputSchema).max(50).optional(),
  })
  .openapi("CreateEmailSequenceRequest");

export const patchEmailSequenceRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(2000).nullable().optional(),
    triggerType: emailTriggerTypeSchema.optional(),
    triggerConfig: emailSequenceTriggerConfigSchema.optional(),
    stopConditions: z.array(emailSequenceStopConditionSchema).optional(),
    quietHours: emailSequenceQuietHoursSchema.nullable().optional(),
    status: emailSequenceStatusSchema.optional(),
    revision: z.int().nonnegative().optional(),
  })
  .refine(
    ({ revision: _revision, ...fields }) =>
      Object.values(fields).some((value) => value !== undefined),
    { message: "Provide at least one sequence field to update" },
  )
  .openapi("PatchEmailSequenceRequest");

export const setEmailSequenceStepsRequestSchema = z
  .object({
    steps: z.array(emailSequenceStepInputSchema).max(50),
  })
  .openapi("SetEmailSequenceStepsRequest");

export const listEmailSequencesQuerySchema = cursorPaginationQuerySchema.extend(
  {
    cursor: z.uuid().optional(),
    status: emailSequenceStatusSchema.optional(),
    triggerType: emailTriggerTypeSchema.optional(),
    search: z.string().trim().min(1).max(200).optional(),
  },
);

export const emailEnrollmentSchema = z
  .object({
    id: z.uuid(),
    sequenceId: z.uuid(),
    subscriberId: z.uuid(),
    subscriberEmail: z.email(),
    subscriberName: z.string().nullable(),
    status: emailEnrollmentStatusSchema,
    currentStepPosition: z.int().nonnegative(),
    nextRunAt: dateTimeSchema.nullable(),
    contextData: emailVariablesRecordSchema,
    exitReason: z.string().nullable(),
    completedAt: dateTimeSchema.nullable(),
    exitedAt: dateTimeSchema.nullable(),
    lastError: z.string().nullable(),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  })
  .openapi("EmailEnrollment");

export const listEmailEnrollmentsQuerySchema =
  cursorPaginationQuerySchema.extend({
    cursor: z.uuid().optional(),
    status: emailEnrollmentStatusSchema.optional(),
  });

export const createEmailEnrollmentRequestSchema = z
  .object({
    email: newsletterEmailSchema,
    name: z.string().trim().max(200).nullable().optional(),
    contextData: emailVariablesRecordSchema.default({}),
  })
  .openapi("CreateEmailEnrollmentRequest");

export const exitEmailEnrollmentRequestSchema = z
  .object({
    reason: z.string().trim().min(1).max(300).default("manual_exit"),
  })
  .openapi("ExitEmailEnrollmentRequest");

export const emitEmailEventRequestSchema = z
  .object({
    event: eventNameSchema,
    email: newsletterEmailSchema,
    name: z.string().trim().max(200).nullable().optional(),
    idempotencyKey: z.string().trim().min(1).max(255),
    data: emailVariablesRecordSchema.default({}),
    dispatchImmediately: z.boolean().default(true),
  })
  .openapi("EmitEmailEventRequest");

export const emitEmailEventResponseSchema = z
  .object({
    event: z.string(),
    subscriberId: z.uuid(),
    subscriberStatus: z.enum(["PENDING", "ACTIVE", "UNSUBSCRIBED", "BOUNCED"]),
    queuedDeliveries: z.array(
      z.object({
        deliveryId: z.uuid(),
        templateId: z.uuid(),
        templateKey: z.string(),
        status: emailDeliveryStatusSchema,
      }),
    ),
    enrolledSequences: z.array(
      z.object({
        enrollmentId: z.uuid(),
        sequenceId: z.uuid(),
        sequenceKey: z.string(),
        nextRunAt: dateTimeSchema.nullable(),
      }),
    ),
    exitedEnrollments: z.int().nonnegative(),
  })
  .openapi("EmitEmailEventResponse");

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .refine(
    (value) => {
      const date = new Date(`${value}T00:00:00Z`);
      return (
        !Number.isNaN(date.getTime()) &&
        date.toISOString().slice(0, 10) === value
      );
    },
    { message: "Invalid calendar date" },
  );

export const emailAutomationAnalyticsQuerySchema = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  sequenceId: z.uuid().optional(),
  templateId: z.uuid().optional(),
});

const deliveryMetricsSchema = z.object({
  queued: z.int().nonnegative(),
  sent: z.int().nonnegative(),
  skipped: z.int().nonnegative(),
  failed: z.int().nonnegative(),
  delivered: z.int().nonnegative(),
  uniqueOpens: z.int().nonnegative(),
  uniqueClicks: z.int().nonnegative(),
  bounces: z.int().nonnegative(),
  complaints: z.int().nonnegative(),
  openRate: z.number(),
  clickRate: z.number(),
});

export const emailAutomationAnalyticsSchema = z
  .object({
    from: isoDate,
    to: isoDate,
    totals: deliveryMetricsSchema,
    templates: z.array(
      deliveryMetricsSchema.extend({
        templateId: z.uuid(),
        key: z.string(),
        name: z.string(),
        category: emailTemplateCategorySchema,
        status: emailTemplateStatusSchema,
      }),
    ),
    sequences: z.array(
      z.object({
        sequenceId: z.uuid(),
        key: z.string(),
        name: z.string(),
        status: emailSequenceStatusSchema,
        enrollments: z.object({
          total: z.int().nonnegative(),
          active: z.int().nonnegative(),
          completed: z.int().nonnegative(),
          exited: z.int().nonnegative(),
          paused: z.int().nonnegative(),
          failed: z.int().nonnegative(),
        }),
        steps: z.array(
          deliveryMetricsSchema.extend({
            stepId: z.uuid(),
            position: z.int().nonnegative(),
            delayMinutes: z.int().nonnegative(),
            templateId: z.uuid(),
            templateKey: z.string(),
            templateName: z.string(),
          }),
        ),
      }),
    ),
  })
  .openapi("EmailAutomationAnalytics");

export type CreateEmailTemplateRequest = z.infer<
  typeof createEmailTemplateRequestSchema
>;
export type PatchEmailTemplateRequest = z.infer<
  typeof patchEmailTemplateRequestSchema
>;
export type ListEmailTemplatesQuery = z.infer<
  typeof listEmailTemplatesQuerySchema
>;
export type PreviewEmailTemplateRequest = z.infer<
  typeof previewEmailTemplateRequestSchema
>;
export type TestSendEmailTemplateRequest = z.infer<
  typeof testSendEmailTemplateRequestSchema
>;
export type CreateEmailSequenceRequest = z.infer<
  typeof createEmailSequenceRequestSchema
>;
export type PatchEmailSequenceRequest = z.infer<
  typeof patchEmailSequenceRequestSchema
>;
export type SetEmailSequenceStepsRequest = z.infer<
  typeof setEmailSequenceStepsRequestSchema
>;
export type ListEmailSequencesQuery = z.infer<
  typeof listEmailSequencesQuerySchema
>;
export type ListEmailEnrollmentsQuery = z.infer<
  typeof listEmailEnrollmentsQuerySchema
>;
export type CreateEmailEnrollmentRequest = z.infer<
  typeof createEmailEnrollmentRequestSchema
>;
export type EmitEmailEventRequest = z.infer<typeof emitEmailEventRequestSchema>;
export type EmailAutomationAnalyticsQuery = z.infer<
  typeof emailAutomationAnalyticsQuerySchema
>;
