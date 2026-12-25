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
  folderUpdated: vi.fn(),
  draftEvent: vi.fn(),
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
vi.mock("@/services/mailbox-draft-sync.service", () => ({
  recordMailboxDraftEvent: m.draftEvent,
}));
vi.mock("@/services/mailbox-folder.service", () => ({
  followMailboxThreadFolder: m.folderUpdated,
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
  m.inboxUpdated.mockReset().mockResolvedValue("followed");
  m.draftEvent.mockReset().mockResolvedValue(undefined);
  m.folderUpdated.mockReset().mockResolvedValue(undefined);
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

  it("answers 503 for a Mailbox delivery whose earlier attempt still runs (T15)", async () => {
    m.dispatch.mockResolvedValue("running");
    const response = await app().request(
      URL,
      signedRequest(inboxEmailReceivedEvent({ inbox_id: MAILBOX_INBOX_ID })),
    );
    expect(response.status).toBe(503);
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
  const updated = (inboxId = MAILBOX_INBOX_ID, inbox: object | null = {}) => ({
    type: "inbox.updated",
    created_at: "2026-12-23T10:00:00.000Z",
    data: {
      source: "dashboard",
      inbox_id: inboxId,
      inbox: inbox && {
        object: "inbox",
        id: inboxId,
        name: "Customer Support",
        email_address: "support@cmo.test",
        receiving_address: null,
        from_name: "Ada from Support",
        updated_at: "2026-12-23T10:00:00.000Z",
        ...inbox,
      },
    },
  });
  const deliver = (body: object) => app().request(URL, signedRequest(body));

  it.each([
    ["as documented", {}],
    ["with an inbox of an unknown shape", { id: 7, name: 7 }],
    ["without the inbox", null],
  ])("passes on only the inbox id, %s", async (_, inbox) => {
    const body = updated(MAILBOX_INBOX_ID, inbox);
    expect((await deliver(body)).status).toBe(200);
    expect(m.inboxUpdated).toHaveBeenCalledExactlyOnceWith(MAILBOX_INBOX_ID);
    expect(m.dispatch).not.toHaveBeenCalled();
    expect(m.inboxDeleted).not.toHaveBeenCalled();
  });

  it("is ignored for Cuso's inbox", async () => {
    expect((await deliver(updated(CUSO_INBOX_ID))).status).toBe(200);
    expect(m.inboxUpdated).not.toHaveBeenCalled();
    expect(m.handle).not.toHaveBeenCalled();
  });

  it("is asked for again when the name could not be read or saved", async () => {
    expectCoreLog("warn", "Could not handle an inbox.updated event yet");
    m.inboxUpdated.mockRejectedValue(new Error("Resend inbox get failed"));
    expect((await deliver(updated())).status).toBe(503);
  });

  it("answers 200 and changes nothing when it names no inbox", async () => {
    expectCoreLog(
      "error",
      "Ignored an inbox.updated event that does not parse",
    );
    expect((await deliver(updated(""))).status).toBe(200);
    expect(m.inboxUpdated).not.toHaveBeenCalled();
  });
});

describe("a thread moved in Resend", () => {
  // As documented at resend.com/docs/webhooks/inboxes/threads/folder-updated.
  const moved = (data: object = {}) => ({
    type: "inbox.thread.folder.updated",
    created_at: "2026-12-25T10:00:00.000Z",
    data: {
      source: "api",
      inbox_id: MAILBOX_INBOX_ID,
      thread_id: "thread-1",
      from: "inbox",
      to: "archive",
      ...data,
    },
  });
  const deliver = (body: object) => app().request(URL, signedRequest(body));

  it.each(["inbox", "sent", "archive", "spam", "trash"])(
    "passes on that it is in %s now",
    async (folder) => {
      expect((await deliver(moved({ to: folder }))).status).toBe(200);
      expect(m.folderUpdated).toHaveBeenCalledExactlyOnceWith({
        inboxId: MAILBOX_INBOX_ID,
        threadId: "thread-1",
        folder,
        createdAt: new Date("2026-12-25T10:00:00.000Z"),
      });
      expect(m.dispatch).not.toHaveBeenCalled();
      expect(m.handle).not.toHaveBeenCalled();
    },
  );

  it("is ignored for Cuso's inbox", async () => {
    expect((await deliver(moved({ inbox_id: CUSO_INBOX_ID }))).status).toBe(
      200,
    );
    expect(m.folderUpdated).not.toHaveBeenCalled();
    expect(m.handle).not.toHaveBeenCalled();
  });

  it("is asked for again when the database does not answer", async () => {
    expectCoreLog("warn", "Could not record a Mailbox thread's folder yet");
    m.folderUpdated.mockRejectedValue(new Error("connection refused"));
    expect((await deliver(moved())).status).toBe(503);
  });

  it("answers 200 for a folder Core does not know", async () => {
    expectCoreLog("error", "Ignored a thread folder event that does not parse");
    expect((await deliver(moved({ to: "attic" }))).status).toBe(200);
    expect(m.folderUpdated).not.toHaveBeenCalled();
  });

  it.each([
    ["the thread only", { email: { folder: "trash" } }, null],
    ["the thread", { thread: { folder: "spam" } }, "spam"],
    ["nowhere", {}, null],
    ["an unknown name", { thread: { folder: "attic" } }, null],
  ])("reads a received email's folder from %s", async (_, data, folder) => {
    const event = inboxEmailReceivedEvent({ inbox_id: MAILBOX_INBOX_ID });
    const body = { ...event, data: { ...event.data, ...data } };
    expect((await deliver(body)).status).toBe(200);
    expect(m.dispatch).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ folder }),
    );
  });
});

describe("a draft written, sent or deleted in Resend", () => {
  // As documented at resend.com/docs/webhooks/inboxes/drafts.
  const draft = (type: string, data: object = {}) => ({
    type: `inbox.draft.${type}`,
    created_at: "2026-12-25T10:00:00.000Z",
    data: {
      source: "dashboard",
      inbox_id: MAILBOX_INBOX_ID,
      draft_id: "draft-1",
      ...data,
    },
  });
  const deliver = (body: object) => app().request(URL, signedRequest(body));

  it.each(["created", "updated", "sent", "deleted"])(
    "passes on that it was %s",
    async (type) => {
      expect((await deliver(draft(type))).status).toBe(200);
      expect(m.draftEvent).toHaveBeenCalledExactlyOnceWith({
        type,
        inboxId: MAILBOX_INBOX_ID,
        draftId: "draft-1",
        source: "dashboard",
        createdAt: new Date("2026-12-25T10:00:00.000Z"),
      });
      expect(m.dispatch).not.toHaveBeenCalled();
    },
  );

  it("is ignored for Cuso's inbox", async () => {
    const body = draft("created", { inbox_id: CUSO_INBOX_ID });
    expect((await deliver(body)).status).toBe(200);
    expect(m.draftEvent).not.toHaveBeenCalled();
  });

  it("is asked for again when it could not be followed", async () => {
    expectCoreLog("warn", "Could not follow a Mailbox draft event yet");
    m.draftEvent.mockRejectedValue(new Error("connection refused"));
    expect((await deliver(draft("updated"))).status).toBe(503);
  });

  it("answers 200 when it names no draft", async () => {
    expectCoreLog("error", "Ignored a draft event that does not parse");
    expect((await deliver(draft("created", { draft_id: "" }))).status).toBe(
      200,
    );
    expect(m.draftEvent).not.toHaveBeenCalled();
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
      to: ["ann@customer.test", "bob@customer.test"],
      subject: "Hello",
      ...data,
    },
  });
  const bounce = (type: string, subType = "General") => ({
    bounce: { type, subType, message: "canary" },
  });
  const deliver = (body: object) => app().request(URL, signedRequest(body));

  it.each([
    ["delivered", event("email.delivered")],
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
      to: ["ann@customer.test", "bob@customer.test"],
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
    expectCoreLog("warn", "Could not record a Mailbox delivery event yet");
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

  it("answers 200 for an id the database cannot hold", async () => {
    expectCoreLog(
      "error",
      "Ignored an email delivery event that does not parse",
    );
    const response = await deliver(
      event("email.delivered", { email_id: "sent\u0000" }),
    );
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
