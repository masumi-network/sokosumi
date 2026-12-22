import { z } from "@hono/zod-openapi";

import { MAILBOX_ACCESS, MAILBOX_SENDER_CHECKS } from "@/lib/mailbox/config";

export const mailboxAvailabilitySchema = z
  .object({
    enabled: z
      .boolean()
      .describe("The caller may use Mailboxes in the active Workspace."),
    canManage: z
      .boolean()
      .describe(
        "The caller is an owner or admin there; managing never grants reading.",
      ),
  })
  .openapi("MailboxAvailability");

export const mailboxSchema = z
  .object({
    id: z.uuid(),
    address: z.string(),
    displayName: z.string(),
    access: z
      .enum(MAILBOX_ACCESS)
      .nullable()
      .describe(
        "The caller's level; null for a manager not on the roster, who cannot read it.",
      ),
  })
  .openapi("Mailbox");

export const mailboxListSchema = z
  .object({
    mailboxes: z.array(mailboxSchema),
    cap: z
      .number()
      .int()
      .optional()
      .describe("Managers only: Mailboxes the Workspace may have."),
    count: z
      .number()
      .int()
      .optional()
      .describe(
        "Managers only: Mailboxes the Workspace has, closing ones included.",
      ),
  })
  .openapi("MailboxList");

const senderCheckSchema = z
  .enum(MAILBOX_SENDER_CHECKS)
  .describe(
    "verified: aligned DKIM signed exactly the From address shown here. mismatch: DKIM signed another address than this From. unverified: DKIM failed or the From is not one address. unchecked: Core did not check it.",
  );

export const mailboxThreadSummarySchema = z
  .object({
    id: z.string(),
    subject: z.string(),
    from: z.string(),
    receivedAt: z.string(),
    emailCount: z.number().int(),
    caution: z
      .boolean()
      .describe(
        "Some recorded inbound email of the thread failed its sender check (mismatch or unverified). The list never marks a sender verified; the thread view marks each email.",
      ),
  })
  .openapi("MailboxThreadSummary");

export const mailboxThreadPageSchema = z
  .object({
    threads: z.array(mailboxThreadSummarySchema),
    nextCursor: z.string().nullable(),
  })
  .openapi("MailboxThreadPage");

export const mailboxThreadEmailSchema = z
  .object({
    id: z.string(),
    direction: z.enum(["inbound", "outbound"]),
    from: z.string(),
    replyTo: z.array(z.string()),
    to: z.array(z.string()),
    cc: z.array(z.string()),
    subject: z.string(),
    text: z.string(),
    receivedAt: z.string(),
    senderCheck: senderCheckSchema.nullable(),
    guard: z.string().nullable(),
    truncated: z
      .boolean()
      .describe("Some field of the email was too long and is cut."),
  })
  .openapi("MailboxThreadEmail");

export const mailboxThreadSchema = z
  .object({
    emails: z.array(mailboxThreadEmailSchema),
    nextCursor: z
      .string()
      .nullable()
      .describe("Reads the newer emails after this page; null on the last."),
  })
  .openapi("MailboxThread");

export const mailboxIdParamsSchema = z.object({
  id: z.uuid().openapi({ param: { name: "id", in: "path" } }),
});

export const mailboxThreadParamsSchema = mailboxIdParamsSchema.extend({
  threadId: z
    .string()
    .min(1)
    .max(200)
    .openapi({ param: { name: "threadId", in: "path" } }),
});

export const mailboxCursorQuerySchema = z.object({
  cursor: z.string().min(1).max(200).optional(),
});
