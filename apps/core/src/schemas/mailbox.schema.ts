import { z } from "@hono/zod-openapi";

import { errorResponseWithExtensionsSchema } from "@/helpers/error";
import {
  MAILBOX_ACCESS,
  MAILBOX_COMPOSE_PAUSE_REASONS,
  MAILBOX_DELIVERY_PROBLEMS,
  MAILBOX_MAX_RECIPIENTS,
  MAILBOX_THREAD_FOLDERS,
} from "@/lib/mailbox/config";

export const mailboxAvailabilitySchema = z
  .object({
    enabled: z
      .boolean()
      .describe(
        "The caller reads or manages a Mailbox in the active Workspace.",
      ),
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
    canCompose: z
      .boolean()
      .describe(
        "The caller may write new emails from it, once composePause is null.",
      ),
    canAttach: z
      .boolean()
      .describe("The caller may add files to a reply or a new email."),
    composePause: z
      .object({
        reason: z.enum(MAILBOX_COMPOSE_PAUSE_REASONS),
        until: z.date().describe("When it ends by itself."),
      })
      .nullable()
      .describe(
        "New emails are paused after 1 spam report (complained) or 3 different failed addresses (bounced) in 7 days; replies go on. Null for those who may not write them.",
      ),
    unreadThreadCount: z
      .number()
      .int()
      .nullable()
      .describe(
        "Threads with incoming mail the caller has not read since they got access, automatic mail aside; counting stops at 100; null when they cannot read the Mailbox.",
      ),
    newMailAlerts: z
      .boolean()
      .describe(
        "The caller is alerted about new mail in threads assigned to nobody. The assignee is alerted either way.",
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

export const mailboxAssigneeSchema = z
  .object({ id: z.string(), name: z.string(), image: z.string().nullable() })
  .openapi("MailboxAssignee");

export const mailboxAssigneesSchema = z.array(mailboxAssigneeSchema);

/** The same for everyone who reads the Mailbox. */
const threadStateShape = {
  assignee: mailboxAssigneeSchema
    .nullable()
    .describe(
      "Who the thread is assigned to; null for nobody, and once that person may no longer reply from the Mailbox.",
    ),
  done: z
    .boolean()
    .describe("Marked done, and no mail was received since; else it is open."),
  folder: z
    .enum(MAILBOX_THREAD_FOLDERS)
    .nullable()
    .describe(
      "Where the thread was moved; null in the inbox and for one with sent mail only.",
    ),
};

export const mailboxSavedDraftSchema = z
  .object({
    id: z.uuid(),
    emailId: z
      .string()
      .nullable()
      .describe("The email it answers; null for a new one."),
    editor: z
      .object({ id: z.string(), name: z.string() })
      .nullable()
      .describe(
        "The only person who may save or send it, until someone takes it over; null for one written in Resend, and once that person's account is deleted.",
      ),
    revision: z
      .number()
      .int()
      .describe("Goes up with each save; send the last one seen back."),
    savedAt: z.iso.datetime(),
  })
  .openapi("MailboxSavedDraft");

export const mailboxThreadSummarySchema = z
  .object({
    id: z.string(),
    subject: z.string(),
    from: z.string(),
    to: z
      .array(z.string())
      .describe("The recipients of the thread's newest email."),
    receivedAt: z.string(),
    emailCount: z.number().int(),
    caution: z
      .boolean()
      .describe(
        "Some recorded inbound email of the thread failed its sender check (mismatch or unverified). No response says a sender is verified.",
      ),
    unread: z
      .boolean()
      .describe("The thread has incoming mail the caller has not read."),
    draft: z
      .union([mailboxSavedDraftSchema, z.null()])
      .optional()
      .describe("The thread's newest saved reply draft; null for none."),
    ...threadStateShape,
  })
  .openapi("MailboxThreadSummary");

export const mailboxThreadPageSchema = z
  .object({
    threads: z.array(mailboxThreadSummarySchema),
    nextCursor: z.string().nullable(),
    inboxDeleted: z
      .literal(true)
      .optional()
      .describe(
        "Set when the Mailbox's inbox was deleted in Resend: there is no mail to list until an admin disconnects or closes the Mailbox",
      ),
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
    bcc: z.array(z.string()).describe("Only on emails sent from the Mailbox."),
    subject: z.string(),
    text: z.string(),
    receivedAt: z.string(),
    guard: z.string().nullable(),
    sentByName: z
      .string()
      .nullable()
      .describe(
        "Who sent this reply from the app; null for any other email, or once that person's account is deleted.",
      ),
    deliveryProblem: z
      .enum(MAILBOX_DELIVERY_PROBLEMS)
      .nullable()
      .describe(
        "Why an email sent from the Mailbox failed: failed, suppressed (the address is blocked after an earlier failure), bounced (refused for good) or complained (reported as spam). Null when no failure is known.",
      ),
    failedRecipients: z
      .array(
        z.object({
          address: z.string(),
          problem: z.enum(MAILBOX_DELIVERY_PROBLEMS),
        }),
      )
      .describe(
        "Which of its recipients it did not reach. Empty with a deliveryProblem: Core does not know which.",
      ),
    delivered: z
      .boolean()
      .describe(
        "Every recipient's mail server accepted an email sent from the Mailbox, and no failure is known. Says nothing about it being read.",
      ),
    sentByUserId: z
      .string()
      .nullable()
      .describe(
        "That person's user id, when the caller may start a direct chat with them; null for the caller, and once that person left the Organization.",
      ),
    unread: z.boolean().describe("Incoming mail the caller has not read."),
    hasHtml: z
      .boolean()
      .describe("The email has a formatted version, read on its own."),
    attachments: z
      .array(
        z.object({
          id: z.string(),
          filename: z.string().describe("The name it is saved under."),
          size: z.number().int().nullable(),
          contentType: z.string(),
        }),
      )
      .describe("Files that can be downloaded, inline images included."),
    attachmentsLeftOut: z
      .array(z.string())
      .describe("Names of the files that cannot be downloaded."),
    forwardFiles: z
      .array(z.object({ filename: z.string(), allowed: z.boolean() }))
      .describe(
        "Every file a forward of this email sends, the ones that cannot be downloaded included. One that is not allowed stops the forward. Empty on an email the Mailbox sent, which cannot be forwarded.",
      ),
    truncated: z
      .boolean()
      .describe("Some field of the email was too long and is cut."),
  })
  .openapi("MailboxThreadEmail");

export const mailboxEmailHtmlSchema = z
  .object({
    html: z
      .string()
      .describe(
        "As the sender wrote it. Untrusted: clean it and render it only in a sandboxed frame.",
      ),
    truncated: z.boolean().describe("The HTML was too long and is cut."),
  })
  .openapi("MailboxEmailHtml");

export const mailboxThreadNoteSchema = z
  .object({
    id: z.string(),
    // Not `.nullable()`: the generated type would leave null out.
    author: z
      .union([mailboxAssigneeSchema, z.null()])
      .describe("Null once their account is deleted."),
    text: z.string().describe("Plain text."),
    createdAt: z.iso.datetime(),
    mine: z.boolean().describe("The caller wrote it."),
  })
  .openapi("MailboxThreadNote");

export const mailboxThreadSchema = z
  .object({
    emails: z.array(mailboxThreadEmailSchema),
    unlisted: z
      .array(
        z.object({
          id: z.string(),
          sentByName: z.string(),
          sentAt: z.string(),
          confirmed: z
            .boolean()
            .describe("False: the reply may or may not be out."),
          forward: z
            .boolean()
            .describe("It is a forward, which answers no one in the thread."),
        }),
      )
      .describe(
        "Replies and forwards sent from the app that the thread does not list yet; on the last page only.",
      ),
    nextCursor: z
      .string()
      .nullable()
      .describe("Reads the newer emails after this page; null on the last."),
    unreadThrough: z.iso
      .datetime()
      .nullable()
      .describe(
        "Up to where the caller has unread mail in this thread, no later than the newest email shown, or the newest email shown when only an alert about the thread is unread; post it to the read route once the page is shown. On the last page only; null on any other, and when nothing is unread.",
      ),
    doneThrough: z
      .string()
      .nullable()
      .describe(
        "The id of the newest received email shown; send it back to mark the thread done. On the last page only; null on any other, and when the thread has no received mail.",
      ),
    canMarkUnread: z
      .boolean()
      .describe(
        "The unread route has an effect: the thread is neither done nor moved to another folder, and has received mail from after the caller's access began.",
      ),
    notes: z
      .array(mailboxThreadNoteSchema)
      .optional()
      .describe(
        "Internal notes, oldest first, never sent to anyone. Each is on one page: the one whose emails it falls between, the first when it is older than all, the last when it is newer.",
      ),
    drafts: z
      .array(mailboxSavedDraftSchema)
      .optional()
      .describe(
        "Saved reply drafts to the thread's emails, newest first, without their content.",
      ),
    ...threadStateShape,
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
  })
  .openapi("MailboxMember");

export const mailboxMembersSchema = z.array(mailboxMemberSchema);

export const putMailboxMemberSchema = z
  .strictObject({ access: z.enum(MAILBOX_ACCESS) })
  .openapi("PutMailboxMember");

export const patchMailboxSchema = z
  .strictObject({ sharedWithEveryone: z.boolean() })
  .openapi("PatchMailbox");

export const putMailboxNotificationsSchema = z
  .strictObject({ newMailAlerts: z.boolean() })
  .openapi("PutMailboxNotifications");

export const mailboxMemberParamsSchema = mailboxIdParamsSchema.extend({
  userId: z
    .string()
    .min(1)
    .max(200)
    .openapi({ param: { name: "userId", in: "path" } }),
});

/** Resend's SDK puts it into the request path unencoded: one plain segment. */
const resendIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/);

export const mailboxThreadParamsSchema = mailboxIdParamsSchema.extend({
  threadId: resendIdSchema.openapi({
    param: { name: "threadId", in: "path" },
  }),
});

export const postMailboxThreadReadSchema = z
  .strictObject({
    through: z.iso
      .datetime()
      .describe("The unreadThrough of the thread as it was shown."),
  })
  .openapi("PostMailboxThreadRead");

export const mailboxThreadNoteParamsSchema = mailboxThreadParamsSchema.extend({
  noteId: z.uuid().openapi({ param: { name: "noteId", in: "path" } }),
});

export const postMailboxThreadNoteSchema = z
  .strictObject({
    id: z
      .uuid()
      .describe("One per draft: repeating the request saves it once."),
    text: z
      .string()
      .trim()
      .min(1)
      .max(2_000)
      // PostgreSQL cannot store it.
      .refine((text) => !text.includes("\0"), "No null characters"),
  })
  .openapi("PostMailboxThreadNote");

const userIdSchema = z.string().min(1).max(200);

export const patchMailboxThreadSchema = z
  .union([
    z.strictObject({
      assigneeUserId: userIdSchema
        .nullable()
        .describe("Who to assign the thread to; null for nobody."),
      expectedAssigneeUserId: userIdSchema
        .nullable()
        .describe("The assignee the caller was shown; null for nobody."),
    }),
    z.strictObject({
      doneThrough: resendIdSchema
        .nullable()
        .describe(
          "The doneThrough of the thread as it was shown, to mark it done; null opens it again.",
        ),
    }),
    z.strictObject({
      folder: z
        .enum(["inbox", ...MAILBOX_THREAD_FOLDERS])
        .describe(
          "Where to move the thread; inbox brings it back, one with sent mail only to the sent folder.",
        ),
    }),
  ])
  .openapi("PatchMailboxThread");

export const mailboxThreadMovedSchema = z
  .object({
    from: z
      .enum(["inbox", ...MAILBOX_THREAD_FOLDERS])
      .nullable()
      .describe(
        "Where the thread was right before the move, to undo it; inbox for sent mail only, null when Resend did not say.",
      ),
  })
  .openapi("MailboxThreadMoved");

export const mailboxAssigneeConflictSchema = errorResponseWithExtensionsSchema(
  {
    assignee: mailboxAssigneeSchema
      .nullable()
      .optional()
      .describe(
        "With kind mailbox_assignee_changed: who the thread is assigned to now.",
      ),
  },
  "MailboxAssigneeConflict",
);

export const mailboxThreadEmailParamsSchema = mailboxThreadParamsSchema.extend({
  emailId: resendIdSchema.openapi({ param: { name: "emailId", in: "path" } }),
});

export const mailboxAttachmentParamsSchema =
  mailboxThreadEmailParamsSchema.extend({
    attachmentId: resendIdSchema.openapi({
      param: { name: "attachmentId", in: "path" },
    }),
  });

export const mailboxReplyTargetSchema = z
  .object({
    recipients: z
      .array(z.string())
      .describe(
        "Every address a reply to this email reaches. Empty: it takes no reply.",
      ),
    replyAll: z
      .array(z.string())
      .describe(
        "Everyone else in To and Cc, without the Mailbox: send them as cc to answer all.",
      ),
    leftOff: z
      .array(z.string())
      .describe(
        "Who in To and Cc replyAll leaves off: an address that cannot be read, Cuso's, or one over the limit.",
      ),
    from: z
      .string()
      .nullable()
      .describe(
        "The From address, to warn when the reply goes to another one. It is not verified.",
      ),
    draft: z
      .union([mailboxSavedDraftSchema, z.null()])
      .optional()
      .describe("The email's saved reply draft; null for none."),
  })
  .openapi("MailboxReplyTarget");

const recipientsSchema = z
  .array(z.string().trim().min(1).max(320))
  .max(MAILBOX_MAX_RECIPIENTS)
  .describe(
    "Plain addresses, without a name; at most 10 across to, cc and bcc.",
  );
const TOO_MANY_RECIPIENTS = `At most ${MAILBOX_MAX_RECIPIENTS} recipients`;

const savedDraftToSendSchema = z
  .strictObject({
    id: z.uuid(),
    revision: z.int32().min(1).describe("The last one the sender saw."),
    replaceFiles: z
      .boolean()
      .optional()
      .describe(
        "true: the email has exactly the files of this request. Otherwise it has the draft's, and the request takes none.",
      ),
  })
  .describe("The saved draft this sends; it is gone once the email is out.");

export const mailboxDraftParamsSchema = mailboxIdParamsSchema.extend({
  draftId: z.uuid().openapi({ param: { name: "draftId", in: "path" } }),
});

export const mailboxDraftRevisionQuerySchema = z.object({
  revision: z.coerce
    .number()
    .int()
    .min(1)
    .max(2_147_483_647)
    .describe("The last one the caller saw."),
});

export const putMailboxDraftSchema = z
  .strictObject({
    revision: z
      .int32()
      .min(0)
      .describe("The last one the caller saw; 0 before the first save."),
    reply: z
      .strictObject({ threadId: resendIdSchema, emailId: resendIdSchema })
      .optional()
      .describe(
        "The email it answers, on every save; unset for a new email. Core picks its recipient and subject.",
      ),
    to: recipientsSchema.optional(),
    cc: recipientsSchema.optional(),
    bcc: recipientsSchema.optional(),
    subject: z
      .string()
      .trim()
      .max(2_000)
      .regex(/^[^\p{Cc}\u2028\u2029]*$/u)
      .optional(),
    text: z.string().max(50_000),
    replaceFiles: z
      .boolean()
      .optional()
      .describe(
        "true: the draft has exactly the files of this request afterwards. Otherwise it keeps its own, and the request takes none.",
      ),
  })
  .refine(
    ({ reply, to, subject }) => !reply || (!to && subject === undefined),
    "A reply takes no to and no subject",
  )
  .refine(
    ({ reply, to = [], cc = [], bcc = [] }) =>
      (reply ? 1 : to.length) + cc.length + bcc.length <=
      MAILBOX_MAX_RECIPIENTS,
    TOO_MANY_RECIPIENTS,
  )
  .openapi("PutMailboxDraft");

export const mailboxDraftContentSchema = mailboxSavedDraftSchema
  .extend({
    threadId: z.string().nullable(),
    to: z.array(z.string()),
    cc: z.array(z.string()),
    bcc: z.array(z.string()),
    subject: z.string(),
    text: z.string(),
    truncated: z
      .boolean()
      .describe("The text goes on; such a draft cannot be taken over."),
    formatted: z
      .boolean()
      .describe("It was formatted in Resend; saving it makes it plain text."),
    files: z.array(z.object({ name: z.string(), size: z.number().int() })),
  })
  .openapi("MailboxDraftContent");

export const mailboxDraftListSchema = z
  .object({
    drafts: z.array(
      mailboxSavedDraftSchema
        .extend({
          threadId: z.string().nullable(),
          to: z.array(z.string()),
          subject: z.string(),
          snippet: z.string().describe("The start of its text."),
        })
        .openapi("MailboxDraftSummary"),
    ),
    hasMore: z.boolean().describe("Resend has more drafts than are listed."),
    inboxDeleted: z
      .literal(true)
      .optional()
      .describe("Set when the Mailbox's inbox was deleted in Resend."),
  })
  .openapi("MailboxDraftList");

export const postMailboxReplySchema = z
  .strictObject({
    inReplyToEmailId: resendIdSchema,
    expectedRecipients: z
      .array(z.string().min(1).max(320))
      .min(1)
      .max(10)
      .describe("The recipients the sender saw, from the reply target."),
    cc: recipientsSchema.optional(),
    bcc: recipientsSchema.optional(),
    text: z.string().trim().min(1).max(50_000),
    draftId: z
      .uuid()
      .describe("One per draft: repeating the request sends it once."),
    unresolvedReplyId: z
      .uuid()
      .optional()
      .describe(
        "From a mailbox_reply_unresolved conflict: the person checked the thread and sends this reply anyway.",
      ),
    shownIds: z
      .array(resendIdSchema)
      .max(1_000)
      .optional()
      .describe(
        "The ids of the emails and unlisted replies the sender was shown. Without it, nothing warns of another answer.",
      ),
    answersKey: z
      .string()
      .max(64)
      .optional()
      .describe(
        "From a mailbox_thread_answered conflict: the person checked the thread and sends past exactly those answers.",
      ),
    savedDraft: savedDraftToSendSchema.optional(),
  })
  .refine(
    ({ cc = [], bcc = [] }) =>
      1 + cc.length + bcc.length <= MAILBOX_MAX_RECIPIENTS,
    TOO_MANY_RECIPIENTS,
  )
  .openapi("PostMailboxReply");

export const postMailboxEmailSchema = z
  .strictObject({
    to: recipientsSchema.min(1),
    cc: recipientsSchema.optional(),
    bcc: recipientsSchema.optional(),
    subject: z
      .string()
      .trim()
      .min(1)
      .max(2_000)
      // It becomes a header: one line, no control characters.
      .regex(/^[^\p{Cc}\u2028\u2029]+$/u),
    text: z.string().trim().min(1).max(50_000),
    draftId: z
      .uuid()
      .describe("One per email: repeating the request sends it once."),
    unresolvedReplyId: z
      .uuid()
      .optional()
      .describe(
        "From a mailbox_reply_unresolved conflict: the person sends this email although an earlier one may be out.",
      ),
    savedDraft: savedDraftToSendSchema.optional(),
  })
  .refine(
    ({ to, cc = [], bcc = [] }) =>
      to.length + cc.length + bcc.length <= MAILBOX_MAX_RECIPIENTS,
    TOO_MANY_RECIPIENTS,
  )
  .openapi("PostMailboxEmail");

export const postMailboxForwardSchema = z
  .strictObject({
    to: recipientsSchema.min(1),
    cc: recipientsSchema.optional(),
    bcc: recipientsSchema.optional(),
    text: z
      .string()
      .trim()
      .max(50_000)
      .optional()
      .describe("A note above the quoted email."),
    draftId: z
      .uuid()
      .describe("One per forward: repeating the request sends it once."),
    unresolvedReplyId: z
      .uuid()
      .optional()
      .describe(
        "From a mailbox_reply_unresolved conflict: the person checked the thread and forwards the email anyway.",
      ),
  })
  .refine(
    ({ to, cc = [], bcc = [] }) =>
      to.length + cc.length + bcc.length <= MAILBOX_MAX_RECIPIENTS,
    TOO_MANY_RECIPIENTS,
  )
  .openapi("PostMailboxForward");

export const mailboxReplySentSchema = z
  .object({ emailId: z.string() })
  .openapi("MailboxReplySent");

export const mailboxReplyConflictSchema = errorResponseWithExtensionsSchema(
  {
    recipients: z
      .array(z.string())
      .optional()
      .describe(
        "With kind mailbox_recipients_changed: who the reply would reach now. With mailbox_compose_paused on a reply: the added people it cannot go to.",
      ),
    unresolvedReplyId: z
      .string()
      .optional()
      .describe(
        "With kind mailbox_reply_unresolved: the earlier reply that may be out.",
      ),
    unresolvedKind: z
      .enum(["forward"])
      .optional()
      .describe(
        "With kind mailbox_reply_unresolved: set when that earlier email is a forward.",
      ),
    answersKey: z
      .string()
      .optional()
      .describe(
        "With kind mailbox_thread_answered: stands for the answers of others that shownIds did not name.",
      ),
    draft: mailboxSavedDraftSchema
      .optional()
      .describe(
        "With kind mailbox_saved_draft_changed: the saved draft as it is now.",
      ),
  },
  "MailboxReplyConflict",
);

export const mailboxCursorQuerySchema = z.object({
  cursor: z.string().min(1).max(200).optional(),
});

export const mailboxThreadsQuerySchema = mailboxCursorQuerySchema.extend({
  folder: z
    .enum(["inbox", "sent", ...MAILBOX_THREAD_FOLDERS])
    .default("inbox")
    .describe(
      "sent: the threads nobody has answered yet. Resend destroys a thread 30 days after it went to trash.",
    ),
  view: z
    .enum(["open", "mine", "done"])
    .optional()
    .describe(
      "Only the threads that are open and in the inbox, or, archived ones included, assigned to the caller (done ones too) or done. Not with another folder. An answer may be short or empty and still have a nextCursor.",
    ),
  q: z
    .string()
    .trim()
    .min(1)
    .max(256)
    .refine((q) => q.split(/\s+/).length <= 32, "At most 32 words")
    .optional()
    .describe(
      'Only threads with an email that holds every word, at most 32. "exact phrase" and -word work. Not with another folder or a view.',
    ),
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
    confirmation: z
      .string()
      .describe("Connects exactly what this check found."),
  })
  .openapi("AdminMailboxCheck");

export const adminMailboxConnectedSchema = z
  .object({ id: z.uuid() })
  .openapi("AdminMailboxConnected");

export const adminMailboxCreateBodySchema = z
  .strictObject({
    localPart: z
      .string()
      .trim()
      .max(64)
      // Before lower-casing, which turns the Kelvin sign into a plain k.
      .regex(/^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$/)
      .toLowerCase()
      .describe("The address before the @; Core adds MAILBOX_DOMAIN."),
    displayName: z
      .string()
      .trim()
      .min(1)
      .max(64)
      // Resend's rules for a sender name, and no address in it.
      .regex(/^[^\p{C}:<>@]+$/u)
      .describe("The sender name of replies."),
    organizationId: z.string().min(1),
    memberUserId: z.string().min(1),
    memberAccess: z.enum(MAILBOX_ACCESS),
    reason: operatorReasonSchema.describe("Why the Mailbox is created."),
    allowReserved: operatorReasonSchema
      .optional()
      .describe("Why a reserved address may be used, if it is one."),
  })
  .openapi("AdminMailboxCreateBody");

export const adminMailboxCreatedSchema = z
  .object({ id: z.uuid(), address: z.string() })
  .openapi("AdminMailboxCreated");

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
      closing: z
        .boolean()
        .describe(
          "Its closing did not finish: nobody reads it, and it can only be closed again.",
        ),
    }),
  )
  .openapi("AdminMailboxList");

export const adminMailboxDisconnectBodySchema = z
  .strictObject({
    reason: operatorReasonSchema.describe("Why the Mailbox is disconnected."),
  })
  .openapi("AdminMailboxDisconnectBody");

export const adminMailboxCloseBodySchema = z
  .strictObject({
    reason: operatorReasonSchema.describe("Why the Mailbox is closed."),
  })
  .openapi("AdminMailboxCloseBody");

export const adminMailboxClosedSchema = z
  .object({
    closed: z
      .boolean()
      .describe("False: the deletion did not finish; close it again."),
  })
  .openapi("AdminMailboxClosed");
