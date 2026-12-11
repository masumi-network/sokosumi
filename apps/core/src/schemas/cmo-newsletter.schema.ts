import { z } from "@hono/zod-openapi";
import { dateTimeSchema } from "@/helpers/datetime";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import {
  addNewsletterSubscriberRequestSchema,
  importNewsletterSubscribersRequestSchema,
  newsletterBrandSchema,
  newsletterEmailSchema,
  newsletterImportResultSchema,
  newsletterIssueSchema,
  newsletterSchema,
  newsletterSubscriberSchema,
  newsletterSubscriberStatusSchema,
} from "@/schemas/newsletter.schema";
import {
  newsletterSendingDomainStateSchema,
  putNewsletterSendingDomainRequestSchema,
} from "@/schemas/newsletter-sending-domain.schema";

export const cmoNewsletterIssueParamsSchema = cmoProjectParamsSchema.extend({
  issueId: z.uuid(),
});

export const cmoNewsletterSubscriberSummarySchema = z
  .object({
    id: z.uuid(),
    email: z.email(),
    name: z.string().nullable(),
    status: newsletterSubscriberStatusSchema,
    source: newsletterSubscriberSchema.shape.source,
    createdAt: dateTimeSchema,
  })
  .openapi("CmoNewsletterSubscriberSummary");

export const cmoNewsletterDraftPieceSchema = z
  .object({
    entryId: z.string(),
    title: z.string(),
    date: z.string().nullable(),
    preview: z.string(),
  })
  .openapi("CmoNewsletterDraftPiece");

export const cmoNewsletterAnalyticsSummarySchema = z
  .object({
    sent: z.int().nonnegative(),
    delivered: z.int().nonnegative(),
    uniqueOpens: z.int().nonnegative(),
    uniqueClicks: z.int().nonnegative(),
    openRate: z.number().min(0).max(1),
    clickRate: z.number().min(0).max(1),
    unsubscribes: z.int().nonnegative(),
    bounces: z.int().nonnegative(),
  })
  .openapi("CmoNewsletterAnalyticsSummary");

export const cmoNewsletterStateSchema = z
  .object({
    newsletter: z.union([newsletterSchema, z.null()]),
    defaultName: z.string(),
    defaultSenderName: z.string(),
    defaultReplyTo: z.string().nullable(),
    subscriberCounts: z.object({
      PENDING: z.int().nonnegative(),
      ACTIVE: z.int().nonnegative(),
      UNSUBSCRIBED: z.int().nonnegative(),
      BOUNCED: z.int().nonnegative(),
    }),
    subscribers: z.array(cmoNewsletterSubscriberSummarySchema),
    sendingDomain: newsletterSendingDomainStateSchema,
    issues: z.array(newsletterIssueSchema),
    draftPieces: z.array(cmoNewsletterDraftPieceSchema),
    analytics: z.union([cmoNewsletterAnalyticsSummarySchema, z.null()]),
    viewerCanManage: z.boolean(),
    isTestCopy: z.boolean(),
    timeZone: z.string(),
  })
  .openapi("CmoNewsletterState");

export type CmoNewsletterState = z.infer<typeof cmoNewsletterStateSchema>;

export const putCmoNewsletterRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    senderName: z.string().trim().min(1).max(200),
    replyTo: newsletterEmailSchema,
    brand: newsletterBrandSchema.optional(),
    welcomeEmailEnabled: z.boolean().optional(),
    welcomeSubject: z.string().max(200).nullable().optional(),
    welcomeBody: z.string().max(100_000).nullable().optional(),
  })
  .openapi("PutCmoNewsletterRequest");

export type PutCmoNewsletterRequest = z.infer<
  typeof putCmoNewsletterRequestSchema
>;

export const addCmoNewsletterSubscriberRequestSchema =
  addNewsletterSubscriberRequestSchema.openapi(
    "AddCmoNewsletterSubscriberRequest",
  );

export const importCmoNewsletterSubscribersRequestSchema =
  importNewsletterSubscribersRequestSchema.openapi(
    "ImportCmoNewsletterSubscribersRequest",
  );

export const cmoNewsletterImportResponseSchema = z
  .object({
    result: newsletterImportResultSchema,
    state: cmoNewsletterStateSchema,
  })
  .openapi("CmoNewsletterImportResponse");

export const createCmoNewsletterIssueRequestSchema = z
  .object({
    subject: z.string().trim().min(1).max(200),
    previewText: z.string().max(500).nullable().optional(),
    body: z.string().max(100_000).optional(),
    entryId: z.string().trim().min(1).max(200).optional(),
  })
  .refine(
    (input) =>
      Boolean(input.entryId) || Boolean(input.body && input.body.trim()),
    { message: "Write issue text or choose a drafted calendar piece" },
  )
  .openapi("CreateCmoNewsletterIssueRequest");

export type CreateCmoNewsletterIssueRequest = z.infer<
  typeof createCmoNewsletterIssueRequestSchema
>;

export const updateCmoNewsletterIssueRequestSchema = z
  .object({
    revision: z.int().nonnegative(),
    subject: z.string().trim().min(1).max(200).optional(),
    previewText: z.string().max(500).nullable().optional(),
    body: z.string().max(100_000).optional(),
  })
  .refine(
    ({ revision: _revision, ...rest }) =>
      Object.values(rest).some((value) => value !== undefined),
    { message: "Provide issue fields to update" },
  )
  .openapi("UpdateCmoNewsletterIssueRequest");

export type UpdateCmoNewsletterIssueRequest = z.infer<
  typeof updateCmoNewsletterIssueRequestSchema
>;

export const sendCmoNewsletterIssueRequestSchema = z
  .object({
    revision: z.int().nonnegative(),
    scheduledAt: z.iso.datetime().optional(),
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
      }, "Use a valid IANA time zone")
      .optional(),
  })
  .openapi("SendCmoNewsletterIssueRequest");

export type SendCmoNewsletterIssueRequest = z.infer<
  typeof sendCmoNewsletterIssueRequestSchema
>;

export const cancelCmoNewsletterIssueRequestSchema = z
  .object({
    revision: z.int().nonnegative(),
  })
  .openapi("CancelCmoNewsletterIssueRequest");

export const cmoNewsletterTestSendResponseSchema = z
  .object({
    sentTo: z.email(),
  })
  .openapi("CmoNewsletterTestSendResponse");

export const putCmoNewsletterSendingDomainRequestSchema =
  putNewsletterSendingDomainRequestSchema.openapi(
    "PutCmoNewsletterSendingDomainRequest",
  );
