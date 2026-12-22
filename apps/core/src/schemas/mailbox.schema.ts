import { z } from "@hono/zod-openapi";

import { MAILBOX_ACCESS } from "@/lib/mailbox/config";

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
    sharedWithEveryone: z
      .boolean()
      .describe(
        "Every organization member with a verified email reads and replies, on the roster or not.",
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
        "Some recorded inbound email of the thread failed its sender check (mismatch or unverified). No response says a sender is verified.",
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

export const mailboxMemberSchema = z
  .object({
    userId: z.string(),
    name: z.string(),
    email: z.string(),
    image: z.string().nullable(),
    access: z.enum(MAILBOX_ACCESS),
    gateOpen: z
      .boolean()
      .describe(
        "This person's roster entry counts. While false they read the Mailbox only while it is shared with everyone.",
      ),
  })
  .openapi("MailboxMember");

export const mailboxMembersSchema = z.array(mailboxMemberSchema);

export const putMailboxMemberSchema = z
  .strictObject({ access: z.enum(MAILBOX_ACCESS) })
  .openapi("PutMailboxMember");

export const patchMailboxSchema = z
  .strictObject({ sharedWithEveryone: z.boolean() })
  .openapi("PatchMailbox");

export const mailboxMemberParamsSchema = mailboxIdParamsSchema.extend({
  userId: z
    .string()
    .min(1)
    .max(200)
    .openapi({ param: { name: "userId", in: "path" } }),
});

export const mailboxThreadParamsSchema = mailboxIdParamsSchema.extend({
  // Resend's SDK puts it into the request path unencoded: one plain segment.
  threadId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,200}$/)
    .openapi({ param: { name: "threadId", in: "path" } }),
});

export const mailboxCursorQuerySchema = z.object({
  cursor: z.string().min(1).max(200).optional(),
});

const operatorReasonSchema = z.string().trim().min(1).max(500);

export const adminMailboxInboxListSchema = z
  .array(z.object({ id: z.string(), address: z.string(), name: z.string() }))
  .openapi("AdminMailboxInboxList");

export const adminMailboxCheckBodySchema = z
  .object({
    // Resend's SDK puts it into the request path unencoded: one plain segment.
    inboxId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/),
    organizationId: z.string().min(1),
    memberUserId: z.string().min(1),
    memberAccess: z.enum(MAILBOX_ACCESS),
    reason: operatorReasonSchema.describe("Why the inbox is connected."),
    allowReserved: operatorReasonSchema
      .optional()
      .describe("Why a reserved address may be used, if it is one."),
    historyAuthorized: operatorReasonSchema
      .optional()
      .describe("Why this team may see the inbox's earlier mail, if any."),
  })
  .openapi("AdminMailboxCheckBody");

export const adminMailboxConnectBodySchema = adminMailboxCheckBodySchema
  .extend({
    confirmation: z
      .string()
      .min(1)
      .describe("From the check of the same fields, at most ten minutes ago."),
  })
  .openapi("AdminMailboxConnectBody");

export const adminMailboxCheckSchema = z
  .object({
    address: z.string(),
    displayName: z.string(),
    organizationName: z.string(),
    organizationSlug: z.string(),
    memberName: z.string(),
    memberEmail: z.string(),
    hasHistory: z
      .boolean()
      .describe("The inbox already holds mail, which the Mailbox will show."),
    isReserved: z.boolean(),
    memberCanOpen: z
      .boolean()
      .describe("False while Mailboxes are not switched on for the member."),
    confirmation: z
      .string()
      .describe("Connects exactly what this check found."),
  })
  .openapi("AdminMailboxCheck");

export const adminMailboxConnectedSchema = z
  .object({ id: z.uuid() })
  .openapi("AdminMailboxConnected");

export const adminMailboxListSchema = z
  .array(
    z.object({
      id: z.uuid(),
      address: z.string(),
      displayName: z.string(),
      organizationName: z
        .string()
        .nullable()
        .describe("Null once the Organization is deleted."),
    }),
  )
  .openapi("AdminMailboxList");

export const adminMailboxDisconnectBodySchema = z
  .strictObject({
    reason: operatorReasonSchema.describe("Why the Mailbox is disconnected."),
  })
  .openapi("AdminMailboxDisconnectBody");
