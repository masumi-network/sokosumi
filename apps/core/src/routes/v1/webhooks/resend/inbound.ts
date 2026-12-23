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
import type { MailboxDeliveryProblem } from "@/lib/mailbox/config";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { handleCusoInboundEmail } from "@/services/cuso-email-inbound.service";
import { recordMailboxDeliveryProblem } from "@/services/mailbox-delivery.service";
import {
  dispatchMailboxInboundEmail,
  recordMailboxSentEmail,
  recordMailboxThreadMove,
  reportDeletedMailboxInbox,
} from "@/services/mailbox-inbound.service";

const folderSchema = z.enum(["inbox", "archive", "spam", "sent", "trash"]);
/** No list shows a thread in these. */
const isHiddenFolder = (folder?: z.infer<typeof folderSchema>) =>
  folder === "spam" || folder === "trash";

const eventSchema = z.object({
  type: z.enum(["inbox.email.received", "inbox.email.sent"]),
  created_at: z.iso.datetime({ offset: true }),
  data: z.object({
    inbox_id: z.string().min(1),
    thread_id: z.string().min(1),
    email_id: z.string().min(1),
    email: z
      .object({
        direction: z.enum(["inbound", "outbound"]),
        // Documented, not yet seen live: a value that does not parse is
        // kept as absent, so the handler reads it from the email instead.
        from: z.string().nullish().catch(null),
      })
      .partial()
      .nullish(),
    // Not yet seen live: without a known folder the mail counts as usual.
    thread: z.object({ folder: folderSchema }).nullish().catch(null),
  }),
});

/** What became of an email anyone on the Resend account sent. */
const deliveryEventSchema = z.object({
  type: z.enum([
    "email.bounced",
    "email.complained",
    "email.failed",
    "email.suppressed",
  ]),
  created_at: z.iso.datetime({ offset: true }),
  data: z.object({
    email_id: z.string().min(1),
    from: z.string(),
    // The app writes to one address at a time; an email sent in Resend to
    // several counts under its first.
    to: z.array(z.string()).min(1),
    bounce: z.object({ type: z.string(), subType: z.string() }).optional(),
  }),
});
type DeliveryEvent = z.infer<typeof deliveryEventSchema>;

const inboxDeletedEventSchema = z.object({
  type: z.literal("inbox.deleted"),
  data: z.object({ inbox_id: z.string().min(1) }),
});

const threadMovedEventSchema = z.object({
  type: z.literal("inbox.thread.folder.updated"),
  data: z.object({
    inbox_id: z.string().min(1),
    thread_id: z.string().min(1),
    to: folderSchema,
    /** As it is when Resend sends this, so newer than `to`; absent once deleted. */
    thread: z.object({ folder: folderSchema }).nullish(),
  }),
});

const INBOX_EMAIL_EVENTS = new Set<string>(eventSchema.shape.type.options);
const DELIVERY_EVENTS = new Set<string>(deliveryEventSchema.shape.type.options);

function deliveryProblem({
  type,
  data,
}: DeliveryEvent): MailboxDeliveryProblem {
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
    "Receive an email to a Resend Inbox: Cuso's (ADR 0094) or, later, a Mailbox's. Without RESEND_INBOUND_WEBHOOK_SECRET it answers 200 received: false and reads nothing, so Resend keeps the webhook enabled. Otherwise it first verifies the raw body with the secret and the svix-id, svix-timestamp and svix-signature headers (401 on failure), and answers 200 for other events and outbound emails. It then routes `inbox.email.received` by inbox id, first match terminal: CUSO_EMAIL_INBOX_ID always goes to Cuso, handled before answering, or answered received: false while CUSO_EMAIL_FROM is unset; no Mailbox lookup runs for it. Every other inbox goes to the Mailbox handler (ADR 0098): a live Mailbox's email is capped, checked and recorded, any other inbox is dropped, and a limit, Resend or Redis failure still answers 200. `inbox.email.sent` records the email for the live Mailbox that owns the inbox, whether the app or someone in Resend sent it, and is ignored for every other inbox, Cuso's included. `inbox.deleted` drops the cached mail of the live Mailbox that owns the inbox and logs a warning for the admins; it never closes the Mailbox. `inbox.thread.folder.updated` stops counting the mail of a live Mailbox's thread as unread while the thread is in spam or trash, and counts it again once it is back. `email.bounced`, `email.complained`, `email.suppressed` and `email.failed` are noted on the email a live Mailbox sent and ignored for all other mail; one under two minutes old that names no email Core knows yet answers 503. Answers 503 only for a temporary failure, so Resend retries it; every other outcome answers 200.",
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
      to: event.data.data.to[0] ?? "",
      problem: deliveryProblem(event.data),
      createdAt: new Date(event.data.created_at),
    }).catch((error: unknown) => {
      recordCoreWarning(
        { operation: "mailbox_delivery" },
        {
          message: "Could not record a Mailbox delivery problem yet",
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
  if (payload?.type === "inbox.deleted") {
    const event = inboxDeletedEventSchema.safeParse(payload);
    if (!event.success) {
      // A retry cannot fix it, so Resend gets its 200.
      recordCoreError(
        { operation: "mailbox_inbox_deleted" },
        {
          message: "Ignored an inbox.deleted event that does not parse",
          why: "Resend sent a payload Core does not know",
          fix: "Compare the event in Resend's webhook log with inboxDeletedEventSchema in this route.",
        },
      );
      return ok(c, { received: true });
    }
    const inboxId = event.data.data.inbox_id;
    if (inboxId !== env.CUSO_EMAIL_INBOX_ID)
      await reportDeletedMailboxInbox(inboxId).catch((error: unknown) => {
        recordCoreWarning(
          { operation: "mailbox_inbox_deleted" },
          {
            message: "Could not look up a deleted inbox yet",
            why: "The database did not answer",
            fix: "None needed: Resend retries the webhook for about a day.",
          },
          { failure: messageSafeErrorFields(error) },
        );
        return retryLater();
      });
    return ok(c, { received: true });
  }
  if (payload?.type === "inbox.thread.folder.updated") {
    const event = threadMovedEventSchema.safeParse(payload);
    if (!event.success) {
      // A retry cannot fix it, so Resend gets its 200.
      recordCoreError(
        { operation: "mailbox_thread_moved" },
        {
          message: "Ignored a moved thread event that does not parse",
          why: "Resend sent a payload Core does not know",
          fix: "Compare the event in Resend's webhook log with threadMovedEventSchema in this route.",
        },
      );
      return ok(c, { received: true });
    }
    const {
      inbox_id: inboxId,
      thread_id: threadId,
      to,
      thread,
    } = event.data.data;
    if (inboxId !== env.CUSO_EMAIL_INBOX_ID)
      await recordMailboxThreadMove({
        inboxId,
        threadId,
        hidden: isHiddenFolder(thread?.folder ?? to),
      }).catch((error: unknown) => {
        recordCoreWarning(
          { operation: "mailbox_thread_moved" },
          {
            message: "Could not record a moved Mailbox thread yet",
            why: "The database did not answer",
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
    // Only a Postgres failure gets here as an error; Resend retries it.
    const email = {
      inboxId: data.inbox_id,
      threadId: data.thread_id,
      emailId: data.email_id,
      createdAt: new Date(createdAt),
    };
    await (sent
      ? recordMailboxSentEmail(email)
      : dispatchMailboxInboundEmail({
          ...email,
          from: data.email?.from ?? null,
          hidden: isHiddenFolder(data.thread?.folder),
          svixId,
        })
    ).catch((error: unknown) => {
      recordCoreWarning(
        { operation: "mailbox_inbound" },
        {
          message: "Could not record a Mailbox email yet",
          why: "The database did not answer, or a send held the Mailbox",
          fix: "None needed: Resend retries the webhook for about a day.",
        },
        { failure: messageSafeErrorFields(error) },
      );
      return retryLater();
    });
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
