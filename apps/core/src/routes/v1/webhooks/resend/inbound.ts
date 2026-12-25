import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";

import { verifyEmailWebhook } from "@/clients/email.client";
import { getEnv } from "@/config/env";
import { serviceUnavailable, unauthorized } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { cusoEmailConfig } from "@/lib/cuso-email/config";
import {
  claimDelivery,
  finishDelivery,
  releaseDelivery,
} from "@/lib/cuso-email/redis";
import { recordCoreError, recordCoreWarning } from "@/lib/evlog";
import { defaultValidationHook } from "@/lib/hono";
import {
  MAILBOX_THREAD_FOLDERS,
  type MailboxDeliveryProblem,
} from "@/lib/mailbox/config";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { handleCusoInboundEmail } from "@/services/cuso-email-inbound.service";
import { recordMailboxDeliveryProblem } from "@/services/mailbox-delivery.service";
import { recordMailboxDraftEvent } from "@/services/mailbox-draft-sync.service";
import { followMailboxThreadFolder } from "@/services/mailbox-folder.service";
import {
  dispatchMailboxInboundEmail,
  followMailboxInbox,
  recordMailboxSentEmail,
  reportDeletedMailboxInbox,
} from "@/services/mailbox-inbound.service";

/** PostgreSQL text holds no NUL, so such an id would fail on every retry. */
const resendId = z
  .string()
  .min(1)
  .refine((id) => !id.includes("\0"));

const resendFolder = z.enum(["inbox", "sent", ...MAILBOX_THREAD_FOLDERS]);
/** Absent when missing or unknown: Core then asks Resend. */
const folderSchema = z
  .object({ folder: resendFolder.nullish().catch(null) })
  .nullish()
  .catch(null);

const DRAFT_EVENTS = {
  "inbox.draft.created": "created",
  "inbox.draft.updated": "updated",
  "inbox.draft.sent": "sent",
  "inbox.draft.deleted": "deleted",
} as const;
const draftEventSchema = z.object({
  type: z.enum(
    Object.keys(DRAFT_EVENTS) as [
      keyof typeof DRAFT_EVENTS,
      ...(keyof typeof DRAFT_EVENTS)[],
    ],
  ),
  created_at: z.iso.datetime({ offset: true }),
  data: z.object({
    inbox_id: resendId,
    draft_id: resendId,
    source: z.string().nullish().catch(null),
  }),
});

const eventSchema = z.object({
  type: z.enum(["inbox.email.received", "inbox.email.sent"]),
  created_at: z.iso.datetime({ offset: true }),
  data: z.object({
    inbox_id: resendId,
    thread_id: resendId,
    email_id: resendId,
    email: z
      .object({
        direction: z.enum(["inbound", "outbound"]),
        // Documented, not yet seen live: a value that does not parse is
        // kept as absent, so the handler reads it from the email instead.
        from: z.string().nullish().catch(null),
      })
      .partial()
      .nullish(),
    thread: folderSchema,
  }),
});

/** What became of an email anyone on the Resend account sent. */
const deliveryEventSchema = z.object({
  type: z.enum([
    "email.bounced",
    "email.complained",
    "email.delivered",
    "email.failed",
    "email.suppressed",
  ]),
  created_at: z.iso.datetime({ offset: true }),
  data: z.object({
    email_id: resendId,
    from: z.string(),
    // Resend documents one recipient per event; one that names several is noted for none.
    to: z.array(z.string()).min(1),
    bounce: z.object({ type: z.string(), subType: z.string() }).optional(),
  }),
});
type DeliveryEvent = z.infer<typeof deliveryEventSchema>;

/** What happened to an inbox itself, not to its mail. */
const inboxEventSchema = z.object({
  type: z.enum(["inbox.deleted", "inbox.updated"]),
  data: z.object({ inbox_id: resendId }),
});

/** A thread moved, by Core, a person or an agent in Resend. */
const folderEventSchema = z.object({
  type: z.literal("inbox.thread.folder.updated"),
  created_at: z.iso.datetime({ offset: true }),
  data: z.object({
    inbox_id: resendId,
    thread_id: resendId,
    to: resendFolder,
  }),
});

const INBOX_EMAIL_EVENTS = new Set<string>(eventSchema.shape.type.options);
const DELIVERY_EVENTS = new Set<string>(deliveryEventSchema.shape.type.options);

function deliveryProblem({
  type,
  data,
}: DeliveryEvent): MailboxDeliveryProblem | "delivered" {
  if (type === "email.delivered") return "delivered";
  if (type === "email.complained") return "complained";
  if (type === "email.failed") return "failed";
  if (type === "email.suppressed" || data.bounce?.subType === "Suppressed")
    return "suppressed";
  // Only this type says the address is bad. A full inbox or an unknown cause
  // did not arrive either, but must not pause a Mailbox.
  return data.bounce?.type === "Permanent" ? "bounced" : "failed";
}

/** Resend retries for about 28 hours; an event older than a day is on its last. */
const LAST_ATTEMPT_AFTER_MS = 24 * 3_600_000;

const route = createRoute({
  method: "post",
  path: "/inbound",
  tags: ["Webhooks"],
  security: [],
  description:
    "Receive an email to a Resend Inbox: Cuso's (ADR 0094) or, later, a Mailbox's. Without RESEND_INBOUND_WEBHOOK_SECRET it answers 200 received: false and reads nothing, so Resend keeps the webhook enabled. Otherwise it first verifies the raw body with the secret and the svix-id, svix-timestamp and svix-signature headers (401 on failure), and answers 200 for other events and outbound emails. It then routes `inbox.email.received` by inbox id, first match terminal: CUSO_EMAIL_INBOX_ID always goes to Cuso, handled before answering, or answered received: false while CUSO_EMAIL_FROM is unset; no Mailbox lookup runs for it. Every other inbox goes to the Mailbox handler (ADR 0098): a live Mailbox's email is capped, checked and recorded, any other inbox is dropped, and a limit, or a Resend or Redis failure while checking the sender, still answers 200; a delivery whose earlier attempt still runs answers 503. Its thread must then not be in the trash: Core asks Resend where it is when the event names the trash or no folder, or when Core knows the thread there, moves it back to the inbox from the trash, and answers 503 when that fails. `inbox.email.sent` records the email for the live Mailbox that owns the inbox, whether the app or someone in Resend sent it, and is ignored for every other inbox, Cuso's included. `inbox.thread.folder.updated` notes the folder of a live Mailbox's thread, unless Core knows of something later or of newer mail. `inbox.draft.created` and `inbox.draft.updated` give a draft written in Resend a row, or a new version nobody here has seen, for the live Mailbox that owns the inbox, and are ignored when their source is `api` or missing; `inbox.draft.sent` and `inbox.draft.deleted` drop its row; all four are ignored while MAILBOX_COMPOSE_ENABLED is off. `inbox.deleted` drops the cached mail of the live Mailbox that owns the inbox and logs a warning for the admins; it never closes the Mailbox. `inbox.updated` reads the inbox from Resend and gives that Mailbox the name it has now, and logs a warning when the inbox forwards its mail. `email.delivered`, `email.bounced`, `email.complained`, `email.suppressed` and `email.failed` are noted on the email a live Mailbox sent and ignored for all other mail; one under two minutes old that names no email Core knows yet answers 503. Answers 503 only for a temporary failure, so Resend retries it; every other outcome answers 200.",
  responses: {
    200: jsonSuccessResponse(z.object({ received: z.boolean() }), "Received"),
    401: jsonErrorResponse("Invalid webhook signature"),
    500: jsonErrorResponse("Internal Server Error"),
    503: jsonErrorResponse("A temporary failure: Resend retries the event"),
  },
});

const app = new OpenAPIHono({ defaultHook: defaultValidationHook });

/** 5xx so Resend retries; never a Sentry error (ADR 0094). */
function retryLater(): never {
  throw serviceUnavailable("The email will be handled on Resend's retry", {
    reportToSentry: false,
  });
}

/** Today's warning while Cuso email is off; it names no email. */
function warnCusoEmailOff() {
  recordCoreWarning(
    { operation: "cuso_email_inbound" },
    {
      message: "Ignored an inbound Cuso email: Cuso email is off",
      why: "RESEND_INBOUND_WEBHOOK_SECRET, CUSO_EMAIL_FROM or CUSO_EMAIL_INBOX_ID is unset",
      fix: "Set all three to turn Cuso email on (docs/agents/core-environment.md).",
    },
  );
}

app.openapi(route, async (c) => {
  const env = getEnv();
  const webhookSecret = env.RESEND_INBOUND_WEBHOOK_SECRET;
  if (!webhookSecret) {
    // Without the secret nothing can be verified, so nothing is trusted or
    // read. A failure here would make Resend retry and then disable the
    // webhook (SOKOSUMI-CORE-63).
    warnCusoEmailOff();
    return ok(c, { received: false });
  }

  const svixId = c.req.header("svix-id") ?? "";
  let payload: ReturnType<typeof verifyEmailWebhook>;
  try {
    payload = verifyEmailWebhook({
      payload: await c.req.text(),
      headers: {
        id: svixId,
        timestamp: c.req.header("svix-timestamp") ?? "",
        signature: c.req.header("svix-signature") ?? "",
      },
      webhookSecret,
    });
  } catch {
    throw unauthorized("Invalid inbound email webhook signature");
  }

  if (payload && DELIVERY_EVENTS.has(payload.type)) {
    const event = deliveryEventSchema.safeParse(payload);
    if (!event.success) {
      // A retry cannot fix it, so Resend gets its 200.
      recordCoreError(
        { operation: "mailbox_delivery" },
        {
          message: "Ignored an email delivery event that does not parse",
          why: `Resend sent an ${payload.type} payload Core does not know`,
          fix: "Compare the event in Resend's webhook log with deliveryEventSchema in this route.",
        },
      );
      return ok(c, { received: true });
    }
    const outcome = await recordMailboxDeliveryProblem({
      emailId: event.data.data.email_id,
      from: event.data.data.from,
      to: event.data.data.to,
      problem: deliveryProblem(event.data),
      createdAt: new Date(event.data.created_at),
    }).catch((error: unknown) => {
      recordCoreWarning(
        { operation: "mailbox_delivery" },
        {
          message: "Could not record a Mailbox delivery event yet",
          why: "The database did not answer, or a send held the Mailbox",
          fix: "None needed: Resend retries the webhook for about a day.",
        },
        { failure: messageSafeErrorFields(error) },
      );
      return retryLater();
    });
    if (outcome === "early") retryLater();
    return ok(c, { received: true });
  }
  if (payload?.type === "inbox.deleted" || payload?.type === "inbox.updated") {
    const operation =
      payload.type === "inbox.deleted"
        ? "mailbox_inbox_deleted"
        : "mailbox_inbox_updated";
    const event = inboxEventSchema.safeParse(payload);
    if (!event.success) {
      // A retry cannot fix it, so Resend gets its 200.
      recordCoreError(
        { operation },
        {
          message: `Ignored an ${payload.type} event that does not parse`,
          why: "Resend sent a payload Core does not know",
          fix: "Compare the event in Resend's webhook log with inboxEventSchema in this route.",
        },
      );
      return ok(c, { received: true });
    }
    const inboxId = event.data.data.inbox_id;
    const handle =
      event.data.type === "inbox.deleted"
        ? reportDeletedMailboxInbox
        : followMailboxInbox;
    if (inboxId !== env.CUSO_EMAIL_INBOX_ID)
      await handle(inboxId).catch((error: unknown) => {
        recordCoreWarning(
          { operation },
          {
            message: `Could not handle an ${payload.type} event yet`,
            why: "The database or Resend did not answer, or a send held the Mailbox",
            fix: "None needed: Resend retries the webhook for about a day.",
          },
          { failure: messageSafeErrorFields(error) },
        );
        return retryLater();
      });
    return ok(c, { received: true });
  }
  if (payload?.type === "inbox.thread.folder.updated") {
    const event = folderEventSchema.safeParse(payload);
    if (!event.success) {
      // A retry cannot fix it, so Resend gets its 200.
      recordCoreError(
        { operation: "mailbox_folder" },
        {
          message: "Ignored a thread folder event that does not parse",
          why: `Resend sent an ${payload.type} payload Core does not know`,
          fix: "Compare the event in Resend's webhook log with folderEventSchema in this route.",
        },
      );
      return ok(c, { received: true });
    }
    const { data, created_at: createdAt } = event.data;
    if (data.inbox_id !== env.CUSO_EMAIL_INBOX_ID)
      await followMailboxThreadFolder({
        inboxId: data.inbox_id,
        threadId: data.thread_id,
        folder: data.to,
        createdAt: new Date(createdAt),
      }).catch((error: unknown) => {
        recordCoreWarning(
          { operation: "mailbox_folder" },
          {
            message: "Could not record a Mailbox thread's folder yet",
            why: "The database did not answer, or a send held the Mailbox",
            fix: "None needed: Resend retries the webhook for about a day.",
          },
          { failure: messageSafeErrorFields(error) },
        );
        return retryLater();
      });
    return ok(c, { received: true });
  }
  if (payload && payload.type in DRAFT_EVENTS) {
    const event = draftEventSchema.safeParse(payload);
    if (!event.success) {
      // A retry cannot fix it, so Resend gets its 200.
      recordCoreError(
        { operation: "mailbox_draft_event" },
        {
          message: "Ignored a draft event that does not parse",
          why: `Resend sent an ${payload.type} payload Core does not know`,
          fix: "Compare the event in Resend's webhook log with draftEventSchema in this route.",
        },
      );
      return ok(c, { received: true });
    }
    const { type, data, created_at: createdAt } = event.data;
    if (data.inbox_id !== env.CUSO_EMAIL_INBOX_ID)
      await recordMailboxDraftEvent({
        type: DRAFT_EVENTS[type],
        inboxId: data.inbox_id,
        draftId: data.draft_id,
        source: data.source ?? null,
        createdAt: new Date(createdAt),
      }).catch((error: unknown) => {
        recordCoreWarning(
          { operation: "mailbox_draft_event" },
          {
            message: "Could not follow a Mailbox draft event yet",
            why: "The database or Resend did not answer, or a send held the Mailbox",
            fix: "None needed: Resend retries the webhook for about a day.",
          },
          { failure: messageSafeErrorFields(error) },
        );
        return retryLater();
      });
    return ok(c, { received: true });
  }
  if (!payload || !INBOX_EMAIL_EVENTS.has(payload.type))
    return ok(c, { received: true });
  const parsed = eventSchema.safeParse(payload);
  if (!parsed.success) {
    // A retry cannot fix it, so Resend gets its 200.
    recordCoreError(
      { operation: "cuso_email_inbound" },
      {
        message: "Ignored an inbox email event that does not parse",
        why: `Resend sent an ${payload.type} payload Core does not know`,
        fix: "Compare the event in Resend's webhook log with eventSchema in this route.",
      },
    );
    return ok(c, { received: true });
  }
  const { type, data, created_at: createdAt } = parsed.data;
  const sent = type === "inbox.email.sent";
  if (!sent && data.email?.direction === "outbound")
    return ok(c, { received: true });

  // Cuso's inbox id is reserved even while his email is off, so it never
  // reaches a Mailbox.
  if (!env.CUSO_EMAIL_INBOX_ID || data.inbox_id !== env.CUSO_EMAIL_INBOX_ID) {
    // Postgres failed, or its thread was not settled; Resend retries it.
    const email = {
      inboxId: data.inbox_id,
      threadId: data.thread_id,
      emailId: data.email_id,
      createdAt: new Date(createdAt),
    };
    const outcome = await (sent
      ? recordMailboxSentEmail(email)
      : dispatchMailboxInboundEmail({
          ...email,
          from: data.email?.from ?? null,
          folder: data.thread?.folder ?? null,
          svixId,
        })
    ).catch((error: unknown) => {
      recordCoreWarning(
        { operation: "mailbox_inbound" },
        {
          message: "Could not record a Mailbox email yet",
          why: "The database did not answer, a send held the Mailbox, or Resend did not say where its thread is or move it out of the trash",
          fix: "None needed: Resend retries the webhook for about a day.",
        },
        { failure: messageSafeErrorFields(error) },
      );
      return retryLater();
    });
    // The attempt that runs may still fail or have died.
    if (outcome === "running") retryLater();
    return ok(c, { received: true });
  }
  if (sent) return ok(c, { received: true });
  const config = cusoEmailConfig(env);
  if (!config) {
    warnCusoEmailOff();
    return ok(c, { received: false });
  }

  const context = {
    operation: "cuso_email_inbound",
    cusoEmail: { emailId: data.email_id, resendThreadId: data.thread_id },
  };
  const lastAttempt =
    Date.now() - Date.parse(createdAt) > LAST_ATTEMPT_AFTER_MS;
  const claim = await claimDelivery(svixId).catch((error: unknown) => {
    // The last attempt goes on without a claim: it ends labelled gave-up
    // at worst, never silent (ADR 0094).
    if (lastAttempt) return "unclaimed" as const;
    recordCoreWarning(
      context,
      {
        message: "Could not handle an email to Cuso yet",
        why: "Redis did not answer, so Core cannot tell a retry from a new event",
        fix: "None needed: Resend retries the webhook for about a day.",
      },
      { failure: messageSafeErrorFields(error) },
    );
    return retryLater();
  });
  if (claim === "done") return ok(c, { received: true });
  if (claim === "running") {
    // The running delivery settles the email; Resend stops after this one.
    if (lastAttempt) return ok(c, { received: true });
    recordCoreWarning(context, {
      message: "An email to Cuso is still being handled",
      why: "Resend retried the event while an earlier delivery still runs",
      fix: "None needed: Resend tries again later.",
    });
    retryLater();
  }

  const result = await handleCusoInboundEmail(
    {
      inboxId: data.inbox_id,
      threadId: data.thread_id,
      emailId: data.email_id,
      lastAttempt,
    },
    config,
  );
  // Done for 48 hours; a retry or a give-up lets the event run again.
  const settle = result === "done" ? finishDelivery : releaseDelivery;
  if (claim === "claimed")
    await settle(svixId).catch((error: unknown) =>
      recordCoreWarning(
        context,
        {
          message: "Could not record how an email to Cuso ended",
          why: "Redis did not answer",
          fix: "None needed: the claim expires in minutes, and handling an email again posts and replies once.",
        },
        { failure: messageSafeErrorFields(error) },
      ),
    );
  if (result === "retry") retryLater();
  return ok(c, { received: true });
});

export default app;
