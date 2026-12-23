import { createHmac } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import type { EnvVariables } from "@/lib/hono";
import { expectCoreLog } from "@/test/core-log";
import {
  CUSO_INBOX_ID,
  inboxEmailReceivedEvent,
  RECEIVED_EMAIL_ID,
  RESEND_THREAD_ID,
} from "@/test/cuso-email";
import router from "../index";

const SECRET = "whsec_aW5ib3VuZC13ZWJob29rLXRlc3Qtc2VjcmV0";
const URL = "http://localhost/v1/webhooks/resend/inbound";

const m = vi.hoisted(() => ({
  env: {} as Record<string, string | undefined>,
  deliveries: new Map<string, string>(),
  redisDown: false,
  handle: vi.fn(),
  dispatch: vi.fn(),
  sent: vi.fn(),
  inboxDeleted: vi.fn(),
  inboxUpdated: vi.fn(),
  delivery: vi.fn(),
}));

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return { ...actual, getEnv: () => ({ ...actual.getEnv(), ...m.env }) };
});
vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: vi.fn(), verifyApiKey: vi.fn() } },
}));
vi.mock("@/lib/cuso-email/redis", () => ({
  claimDelivery: vi.fn(async (id: string) => {
    if (m.redisDown) throw new Error("Redis did not answer");
    const state = m.deliveries.get(id);
    if (state) return state;
    m.deliveries.set(id, "running");
    return "claimed";
  }),
  finishDelivery: vi.fn(async (id: string) => {
    m.deliveries.set(id, "done");
  }),
  releaseDelivery: vi.fn(async (id: string) => {
    m.deliveries.delete(id);
  }),
}));
vi.mock("@/services/cuso-email-inbound.service", () => ({
  handleCusoInboundEmail: m.handle,
}));
vi.mock("@/services/mailbox-inbound.service", () => ({
  dispatchMailboxInboundEmail: m.dispatch,
  recordMailboxSentEmail: m.sent,
  reportDeletedMailboxInbox: m.inboxDeleted,
  followMailboxInbox: m.inboxUpdated,
}));
vi.mock("@/services/mailbox-delivery.service", () => ({
  recordMailboxDeliveryProblem: m.delivery,
}));

const MAILBOX_INBOX_ID = "7c1e2f3a-4b5c-4d6e-8f90-a1b2c3d4e5f6";

function signedRequest(
  body: unknown,
  options: { secret?: string; id?: string } = {},
): RequestInit {
  const text = JSON.stringify(body);
  const id = options.id ?? "msg_inbound";
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac(
    "sha256",
    Buffer.from((options.secret ?? SECRET).slice("whsec_".length), "base64"),
  )
    .update(`${id}.${timestamp}.${text}`)
    .digest("base64");
  return {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "svix-id": id,
      "svix-timestamp": timestamp,
      "svix-signature": `v1,${signature}`,
    },
    body: text,
  };
}

function app() {
  const app = new OpenAPIHono<EnvVariables>();
  app.use("*", async (c, next) => {
    c.set("requestId", "inbound_webhook_test");
    await next();
  });
  app.onError(errorHandler);
  app.route("/v1/webhooks", router);
  return app;
}

beforeEach(() => {
  m.env = {
    RESEND_INBOUND_WEBHOOK_SECRET: SECRET,
    CUSO_EMAIL_FROM: "cuso@sandbox.cmo.xyz",
    CUSO_EMAIL_INBOX_ID: CUSO_INBOX_ID,
  };
  m.deliveries.clear();
  m.redisDown = false;
  m.handle.mockReset().mockResolvedValue("done");
  m.dispatch.mockReset().mockResolvedValue("not_mailbox");
  m.sent.mockReset().mockResolvedValue("recorded");
  m.inboxDeleted.mockReset().mockResolvedValue("reported");
  m.delivery.mockReset().mockResolvedValue("not_mailbox");
});

describe("POST /v1/webhooks/resend/inbound", () => {
  it("handles the email before it answers", async () => {
    const response = await app().request(
      URL,
      signedRequest(inboxEmailReceivedEvent()),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { received: true } });
    expect(m.handle).toHaveBeenCalledExactlyOnceWith(
      {
        inboxId: CUSO_INBOX_ID,
        threadId: RESEND_THREAD_ID,
        emailId: RECEIVED_EMAIL_ID,
        lastAttempt: false,
      },
      expect.objectContaining({ inboxId: CUSO_INBOX_ID }),
    );
    expect(m.deliveries.get("msg_inbound")).toBe("done");
  });

  it("does nothing for a retry of an event it finished", async () => {
    await app().request(URL, signedRequest(inboxEmailReceivedEvent()));
    const repeat = await app().request(
      URL,
      signedRequest(inboxEmailReceivedEvent()),
    );

    expect(repeat.status).toBe(200);
    expect(m.handle).toHaveBeenCalledTimes(1);
  });

  it("answers 503 for a retry while the first delivery still runs", async () => {
    expectCoreLog("warn", "An email to Cuso is still being handled");
    m.deliveries.set("msg_inbound", "running");

    const response = await app().request(
      URL,
      signedRequest(inboxEmailReceivedEvent()),
    );

    expect(response.status).toBe(503);
    expect(m.handle).not.toHaveBeenCalled();
  });

  it("answers 503 and lets the retry run again after a temporary failure", async () => {
    m.handle.mockResolvedValue("retry");

    const response = await app().request(
      URL,
      signedRequest(inboxEmailReceivedEvent()),
    );

    expect(response.status).toBe(503);
    expect(m.deliveries.has("msg_inbound")).toBe(false);
  });

  it("answers 200 after giving up and keeps the event replayable", async () => {
    m.handle.mockResolvedValue("gave_up");

    const response = await app().request(
      URL,
      signedRequest(inboxEmailReceivedEvent()),
    );

    expect(response.status).toBe(200);
    expect(m.deliveries.has("msg_inbound")).toBe(false);
  });

  it("answers 503 when Redis cannot claim the event", async () => {
    expectCoreLog("warn", "Could not handle an email to Cuso yet");
    m.redisDown = true;

    const response = await app().request(
      URL,
      signedRequest(inboxEmailReceivedEvent()),
    );

    expect(response.status).toBe(503);
    expect(m.handle).not.toHaveBeenCalled();
  });

  it("handles the last attempt without a claim when Redis cannot answer", async () => {
    m.redisDown = true;

    const response = await app().request(
      URL,
      signedRequest(
        inboxEmailReceivedEvent(
          {},
          new Date(Date.now() - 25 * 3_600_000).toISOString(),
        ),
      ),
    );

    expect(response.status).toBe(200);
    expect(m.handle).toHaveBeenCalledWith(
      expect.objectContaining({ lastAttempt: true }),
      expect.anything(),
    );
  });

  it("leaves the last attempt to a delivery still running", async () => {
    m.deliveries.set("msg_inbound", "running");

    const response = await app().request(
      URL,
      signedRequest(
        inboxEmailReceivedEvent(
          {},
          new Date(Date.now() - 25 * 3_600_000).toISOString(),
        ),
      ),
    );

    expect(response.status).toBe(200);
    expect(m.handle).not.toHaveBeenCalled();
  });

  it("marks an event over a day old as Resend's last attempt", async () => {
    await app().request(
      URL,
      signedRequest(
        inboxEmailReceivedEvent(
          {},
          new Date(Date.now() - 25 * 3_600_000).toISOString(),
        ),
      ),
    );

    expect(m.handle).toHaveBeenCalledWith(
      expect.objectContaining({ lastAttempt: true }),
      expect.anything(),
    );
  });

  it("rejects a bad signature", async () => {
    const response = await app().request(
      URL,
      signedRequest(inboxEmailReceivedEvent(), {
        secret: "whsec_d3Jvbmctc2VjcmV0",
      }),
    );

    expect(response.status).toBe(401);
    expect(m.handle).not.toHaveBeenCalled();
    expect(m.dispatch).not.toHaveBeenCalled();
  });

  it("acknowledges and reads nothing while RESEND_INBOUND_WEBHOOK_SECRET is unset", async () => {
    m.env.RESEND_INBOUND_WEBHOOK_SECRET = undefined;
    const logs = expectCoreLog(
      "warn",
      "Ignored an inbound Cuso email: Cuso email is off",
    );

    const response = await app().request(
      URL,
      signedRequest(inboxEmailReceivedEvent()),
    );

    // Resend disables a webhook that keeps failing (SOKOSUMI-CORE-63).
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: { received: false },
    });
    expect(m.handle).not.toHaveBeenCalled();
    expect(m.dispatch).not.toHaveBeenCalled();
    expect(JSON.stringify(logs)).not.toContain(RECEIVED_EMAIL_ID);
  });

  it("keeps Cuso's inbox from a Mailbox while CUSO_EMAIL_FROM is unset", async () => {
    m.env.CUSO_EMAIL_FROM = undefined;
    const logs = expectCoreLog(
      "warn",
      "Ignored an inbound Cuso email: Cuso email is off",
    );

    const response = await app().request(
      URL,
      signedRequest(inboxEmailReceivedEvent()),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: { received: false },
    });
    expect(m.handle).not.toHaveBeenCalled();
    expect(m.dispatch).not.toHaveBeenCalled();
    expect(m.deliveries.size).toBe(0);
    expect(JSON.stringify(logs)).not.toContain(RECEIVED_EMAIL_ID);
  });

  it("verifies first while CUSO_EMAIL_FROM is unset", async () => {
    m.env.CUSO_EMAIL_FROM = undefined;

    const response = await app().request(
      URL,
      signedRequest(inboxEmailReceivedEvent(), {
        secret: "whsec_d3Jvbmctc2VjcmV0",
      }),
    );

    expect(response.status).toBe(401);
  });

  it("hands every inbox to the Mailbox dispatcher while CUSO_EMAIL_INBOX_ID is unset", async () => {
    m.env.CUSO_EMAIL_INBOX_ID = undefined;

    const response = await app().request(
      URL,
      signedRequest(inboxEmailReceivedEvent()),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: { received: true },
    });
    expect(m.dispatch).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        inboxId: CUSO_INBOX_ID,
        threadId: RESEND_THREAD_ID,
        emailId: RECEIVED_EMAIL_ID,
      }),
    );
    expect(m.handle).not.toHaveBeenCalled();
    expect(m.deliveries.size).toBe(0);
  });

  it("verifies first while CUSO_EMAIL_INBOX_ID is unset", async () => {
    m.env.CUSO_EMAIL_INBOX_ID = undefined;

    const response = await app().request(
      URL,
      signedRequest(inboxEmailReceivedEvent(), {
        secret: "whsec_d3Jvbmctc2VjcmV0",
      }),
    );

    expect(response.status).toBe(401);
    expect(m.dispatch).not.toHaveBeenCalled();
    expect(m.handle).not.toHaveBeenCalled();
  });

  it("hands another inbox to the Mailbox dispatcher and never to Cuso", async () => {
    const response = await app().request(
      URL,
      signedRequest(inboxEmailReceivedEvent({ inbox_id: MAILBOX_INBOX_ID })),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: { received: true },
    });
    expect(m.dispatch).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        inboxId: MAILBOX_INBOX_ID,
        threadId: RESEND_THREAD_ID,
        emailId: RECEIVED_EMAIL_ID,
      }),
    );
    expect(m.handle).not.toHaveBeenCalled();
    expect(m.deliveries.size).toBe(0);
  });

  it("answers 503 when the Mailbox handler cannot reach the database", async () => {
    expectCoreLog("warn", "Could not record a Mailbox email yet");
    m.dispatch.mockRejectedValue(new Error("connection refused"));
    const response = await app().request(
      URL,
      signedRequest(inboxEmailReceivedEvent({ inbox_id: MAILBOX_INBOX_ID })),
    );
    expect(response.status).toBe(503);
  });

  it("answers 200 for a Mailbox delivery whose earlier attempt still runs (T15)", async () => {
    m.dispatch.mockResolvedValue("running");
    const response = await app().request(
      URL,
      signedRequest(inboxEmailReceivedEvent({ inbox_id: MAILBOX_INBOX_ID })),
    );
    expect(response.status).toBe(200);
  });

  it("hands Cuso's inbox to Cuso and never to the Mailbox dispatcher", async () => {
    await app().request(URL, signedRequest(inboxEmailReceivedEvent()));

    expect(m.handle).toHaveBeenCalledOnce();
    expect(m.dispatch).not.toHaveBeenCalled();
  });

  it("routes an email to Cuso and another address by inbox id only", async () => {
    const email = {
      id: RECEIVED_EMAIL_ID,
      direction: "inbound",
      from: "Ada Lovelace <ada@acme.com>",
      to: ["cuso@sandbox.cmo.xyz", "team@mail.example.com"],
      subject: "Next week's posts",
    };

    await app().request(
      URL,
      signedRequest(inboxEmailReceivedEvent({ email }), { id: "msg_cuso" }),
    );
    expect(m.handle).toHaveBeenCalledOnce();
    expect(m.dispatch).not.toHaveBeenCalled();

    // Resend's event for the same email in a Mailbox's inbox.
    await app().request(
      URL,
      signedRequest(
        inboxEmailReceivedEvent({ inbox_id: MAILBOX_INBOX_ID, email }),
        { id: "msg_mailbox" },
      ),
    );
    expect(m.dispatch).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ inboxId: MAILBOX_INBOX_ID }),
    );
    expect(m.handle).toHaveBeenCalledOnce();
  });

  it("drops another inbox, an outbound email and other events", async () => {
    for (const [index, body] of [
      inboxEmailReceivedEvent({ inbox_id: "another-inbox" }),
      inboxEmailReceivedEvent({
        email: { id: RECEIVED_EMAIL_ID, direction: "outbound" },
      }),
      inboxEmailReceivedEvent({
        inbox_id: MAILBOX_INBOX_ID,
        email: { id: RECEIVED_EMAIL_ID, direction: "outbound" },
      }),
      { type: "email.received", created_at: "x", data: {} },
    ].entries()) {
      const response = await app().request(
        URL,
        signedRequest(body, { id: `msg_ignored_${index}` }),
      );
      expect(response.status).toBe(200);
    }
    expect(m.handle).not.toHaveBeenCalled();
    expect(m.dispatch).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ inboxId: "another-inbox" }),
    );
  });

  it("answers 200 and logs an error for an event that does not parse", async () => {
    expectCoreLog("error", "Ignored an inbox email event that does not parse");

    const response = await app().request(
      URL,
      signedRequest({ type: "inbox.email.received", data: { email_id: "" } }),
    );

    expect(response.status).toBe(200);
    expect(m.handle).not.toHaveBeenCalled();
    expect(m.dispatch).not.toHaveBeenCalled();
  });

  it.each([
    ["a missing", { inbox_id: undefined }],
    ["an empty", { inbox_id: "" }],
    ["a numeric", { inbox_id: 42 }],
  ])(
    "acknowledges an otherwise valid event with %s inbox id and routes it nowhere",
    async (_, data) => {
      expectCoreLog(
        "error",
        "Ignored an inbox email event that does not parse",
      );

      const response = await app().request(
        URL,
        signedRequest(inboxEmailReceivedEvent(data)),
      );

      expect(response.status).toBe(200);
      expect(m.handle).not.toHaveBeenCalled();
      expect(m.dispatch).not.toHaveBeenCalled();
      expect(m.deliveries.size).toBe(0);
    },
  );
});

describe("an email sent from an inbox", () => {
  const sentAt = "2026-12-23T10:00:00.000Z";
  const sent = (data: object = {}) => ({
    ...inboxEmailReceivedEvent(
      {
        inbox_id: MAILBOX_INBOX_ID,
        email: { id: RECEIVED_EMAIL_ID, direction: "outbound" },
        ...data,
      },
      sentAt,
    ),
    type: "inbox.email.sent",
  });
  const deliver = (body: object) => app().request(URL, signedRequest(body));

  it("records it for the Mailbox, as sent and not as received", async () => {
    expect((await deliver(sent())).status).toBe(200);
    expect(m.sent).toHaveBeenCalledExactlyOnceWith({
      inboxId: MAILBOX_INBOX_ID,
      threadId: RESEND_THREAD_ID,
      emailId: RECEIVED_EMAIL_ID,
      createdAt: new Date(sentAt),
    });
    expect(m.dispatch).not.toHaveBeenCalled();
    expect(m.handle).not.toHaveBeenCalled();
  });

  it("ignores Cuso's own emails, also while his email is off", async () => {
    expect((await deliver(sent({ inbox_id: CUSO_INBOX_ID }))).status).toBe(200);
    m.env.CUSO_EMAIL_FROM = undefined;
    expect((await deliver(sent({ inbox_id: CUSO_INBOX_ID }))).status).toBe(200);
    expect(m.sent).not.toHaveBeenCalled();
    expect(m.handle).not.toHaveBeenCalled();
    expect(m.deliveries.size).toBe(0);
  });

  it("answers 503 while it cannot be saved, so Resend asks again", async () => {
    expectCoreLog("warn", "Could not record a Mailbox email yet");
    m.sent.mockRejectedValue(new Error("lock timeout"));
    expect((await deliver(sent())).status).toBe(503);
  });

  it("answers 200 for one that does not parse", async () => {
    expectCoreLog("error", "Ignored an inbox email event that does not parse");
    expect((await deliver(sent({ email_id: "" }))).status).toBe(200);
    expect(m.sent).not.toHaveBeenCalled();
  });
});

describe("an inbox deleted in Resend", () => {
  // As documented at resend.com/docs/webhooks/inboxes/deleted.
  const deleted = (inboxId: unknown = MAILBOX_INBOX_ID) => ({
    type: "inbox.deleted",
    created_at: "2026-12-23T10:00:00.000Z",
    data: { source: "dashboard", inbox_id: inboxId },
  });
  const deliver = (body: object) => app().request(URL, signedRequest(body));

  it("is reported for its Mailbox and handled as no email", async () => {
    expect((await deliver(deleted())).status).toBe(200);
    expect(m.inboxDeleted).toHaveBeenCalledExactlyOnceWith(MAILBOX_INBOX_ID);
    expect(m.dispatch).not.toHaveBeenCalled();
    expect(m.sent).not.toHaveBeenCalled();
    expect(m.handle).not.toHaveBeenCalled();
  });

  it("is ignored for Cuso's inbox", async () => {
    expect((await deliver(deleted(CUSO_INBOX_ID))).status).toBe(200);
    expect(m.inboxDeleted).not.toHaveBeenCalled();
    expect(m.handle).not.toHaveBeenCalled();
  });

  it("is asked for again when the database does not answer", async () => {
    expectCoreLog("warn", "Could not handle an inbox.deleted event yet");
    m.inboxDeleted.mockRejectedValue(new Error("connection refused"));
    expect((await deliver(deleted())).status).toBe(503);
  });

  it("answers 200 for an event that does not parse", async () => {
    expectCoreLog(
      "error",
      "Ignored an inbox.deleted event that does not parse",
    );
    expect((await deliver(deleted(""))).status).toBe(200);
    expect(m.inboxDeleted).not.toHaveBeenCalled();
  });
});

describe("an inbox renamed in Resend", () => {
  // As documented at resend.com/docs/webhooks/inboxes/updated.
  const updated = (inbox: object = {}, inboxId = MAILBOX_INBOX_ID) => ({
    type: "inbox.updated",
    created_at: "2026-12-23T10:00:00.000Z",
    data: {
      source: "dashboard",
      inbox_id: inboxId,
      inbox: {
        object: "inbox",
        id: inboxId,
        name: "Customer Support",
        email_address: "support@cmo.test",
        domain_id: "d91cd9bd-1176-453e-8fc1-35364d380206",
        receiving_address: null,
        from_name: "Ada from Support",
        unread: 3,
        drafts: 2,
        last_received: null,
        created_at: "2026-09-01T09:30:00.000Z",
        updated_at: "2026-12-23T10:00:00.000Z",
        ...inbox,
      },
    },
  });
  const deliver = (body: object) => app().request(URL, signedRequest(body));

  it.each([
    ["the sender name", {}, "Ada from Support", false],
    [
      "the inbox name without one",
      { from_name: null },
      "Customer Support",
      false,
    ],
    [
      "the inbox name for a blank one",
      { from_name: " " },
      "Customer Support",
      false,
    ],
    [
      "forwarding",
      { receiving_address: "x@in.test" },
      "Ada from Support",
      true,
    ],
    ["no odd forwarding", { receiving_address: 7 }, "Ada from Support", false],
  ])("passes on %s", async (_, inbox, displayName, forwarding) => {
    expect((await deliver(updated(inbox))).status).toBe(200);
    expect(m.inboxUpdated).toHaveBeenCalledExactlyOnceWith({
      inboxId: MAILBOX_INBOX_ID,
      displayName,
      forwarding,
    });
    expect(m.dispatch).not.toHaveBeenCalled();
    expect(m.inboxDeleted).not.toHaveBeenCalled();
  });

  it("is ignored for Cuso's inbox and for one that no longer exists", async () => {
    expect((await deliver(updated({}, CUSO_INBOX_ID))).status).toBe(200);
    const gone = { inbox_id: MAILBOX_INBOX_ID, source: "api" };
    expect((await deliver({ ...updated(), data: gone })).status).toBe(200);
    expect(m.inboxUpdated).not.toHaveBeenCalled();
    expect(m.handle).not.toHaveBeenCalled();
  });

  it("is asked for again when the database does not answer", async () => {
    expectCoreLog("warn", "Could not handle an inbox.updated event yet");
    m.inboxUpdated.mockRejectedValue(new Error("connection refused"));
    expect((await deliver(updated())).status).toBe(503);
  });

  it.each([
    ["no name", { name: undefined }],
    ["a blank name", { name: " " }],
    ["no from_name", { from_name: undefined }],
    // PostgreSQL refuses it, so Resend would retry for a day.
    ["a NUL in the name", { from_name: "Ada\u0000" }],
  ])("answers 200 and keeps the old name for %s", async (_, inbox) => {
    expectCoreLog(
      "error",
      "Ignored an inbox.updated event that does not parse",
    );
    expect((await deliver(updated(inbox))).status).toBe(200);
    expect(m.inboxUpdated).not.toHaveBeenCalled();
  });
});

describe("an email that failed", () => {
  const failedAt = "2026-12-23T10:00:00.000Z";
  const event = (type: string, data: object = {}) => ({
    type,
    created_at: failedAt,
    data: {
      created_at: failedAt,
      email_id: "sent-1",
      from: "Sales <sales@cmo.test>",
      to: ["ann@customer.test"],
      subject: "Hello",
      ...data,
    },
  });
  const bounce = (type: string, subType = "General") => ({
    bounce: { type, subType, message: "canary" },
  });
  const deliver = (body: object) => app().request(URL, signedRequest(body));

  it.each([
    ["complained", event("email.complained")],
    ["failed", event("email.failed", { failed: { reason: "x" } })],
    ["suppressed", event("email.suppressed")],
    ["bounced", event("email.bounced", bounce("Permanent"))],
    ["failed", event("email.bounced", bounce("Undetermined"))],
    ["failed", event("email.bounced", bounce("Unheard of"))],
    ["failed", event("email.bounced")],
    ["suppressed", event("email.bounced", bounce("Permanent", "Suppressed"))],
    ["failed", event("email.bounced", bounce("Transient", "MailboxFull"))],
    ["failed", event("email.bounced", bounce("Temporary"))],
  ])("is noted as %s", async (problem, body) => {
    expect((await deliver(body)).status).toBe(200);
    expect(m.delivery).toHaveBeenCalledExactlyOnceWith({
      emailId: "sent-1",
      from: "Sales <sales@cmo.test>",
      to: "ann@customer.test",
      problem,
      createdAt: new Date(failedAt),
    });
    expect(m.handle).not.toHaveBeenCalled();
    expect(m.dispatch).not.toHaveBeenCalled();
  });

  it("is asked for again while Core may not know the email yet", async () => {
    m.delivery.mockResolvedValue("early");
    expect((await deliver(event("email.bounced"))).status).toBe(503);
  });

  it("is asked for again when the database does not answer", async () => {
    expectCoreLog("warn", "Could not record a Mailbox delivery problem yet");
    m.delivery.mockRejectedValue(new Error("connection refused"));
    expect((await deliver(event("email.bounced"))).status).toBe(503);
  });

  it("answers 200 for an event that does not parse", async () => {
    expectCoreLog(
      "error",
      "Ignored an email delivery event that does not parse",
    );
    const response = await deliver(event("email.bounced", { from: null }));
    expect(response.status).toBe(200);
    expect(m.delivery).not.toHaveBeenCalled();
  });

  it("is not believed without a valid signature", async () => {
    const response = await app().request(
      URL,
      signedRequest(event("email.complained"), {
        secret: "whsec_d3Jvbmctc2VjcmV0",
      }),
    );
    expect(response.status).toBe(401);
    expect(m.delivery).not.toHaveBeenCalled();
  });
});
