import { createHmac } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import type { EnvVariables } from "@/lib/hono";
import router from "./index";

const SECRET = "composio-webhook-test-secret";
const URL = "http://localhost/v1/webhooks/composio";

const m = vi.hoisted(() => ({
  env: {} as Record<string, string | undefined>,
  noteChange: vi.fn(async () => true),
}));

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return { ...actual, getEnv: () => ({ ...actual.getEnv(), ...m.env }) };
});
vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: vi.fn(), verifyApiKey: vi.fn() } },
}));
vi.mock("@/services/connected-calendar-events", () => ({
  connectedCalendarEvents: { noteChange: m.noteChange },
}));

/** A V3 trigger event as Composio posts it. */
function triggerEvent(triggerSlug: string, connectedAccountId = "ca_owner") {
  return {
    id: "msg_1",
    timestamp: new Date().toISOString(),
    type: "composio.trigger.message",
    metadata: {
      log_id: "log_1",
      trigger_slug: triggerSlug,
      trigger_id: "ti_1",
      connected_account_id: connectedAccountId,
      auth_config_id: "ac_1",
      user_id: "sokobot:bot",
    },
    data: { event_id: "evt", summary: "Private title" },
  };
}

function signed(
  body: unknown,
  { secret = SECRET, timestamp = Math.floor(Date.now() / 1000) } = {},
): RequestInit {
  const text = JSON.stringify(body);
  const signature = createHmac("sha256", secret)
    .update(`msg_1.${timestamp}.${text}`)
    .digest("base64");
  return {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "webhook-id": "msg_1",
      "webhook-timestamp": String(timestamp),
      "webhook-signature": `v1,${signature}`,
    },
    body: text,
  };
}

function app() {
  const app = new OpenAPIHono<EnvVariables>();
  app.use("*", async (c, next) => {
    c.set("requestId", "composio_webhook_test");
    await next();
  });
  app.onError(errorHandler);
  app.route("/v1/webhooks", router);
  return app;
}

beforeEach(() => {
  m.env = { COMPOSIO_API_KEY: "ak_test", COMPOSIO_WEBHOOK_SECRET: SECRET };
  m.noteChange.mockClear();
});

describe("POST /v1/webhooks/composio", () => {
  it("marks the calendar of a signed change event, by its account only", async () => {
    const response = await app().request(
      URL,
      signed(triggerEvent("OUTLOOK_EVENT_CHANGE_TRIGGER")),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { received: true } });
    const timestamp = Math.floor(Date.now() / 1000);
    expect(m.noteChange).toHaveBeenCalledExactlyOnceWith({
      composioAccountId: "ca_owner",
      provider: "outlook",
      deliveryId: "msg_1",
      // Remembered past the signature window, so a replay inside it is known.
      deliveryExpiresAt: expect.any(Date),
    });
    const [[change]] = m.noteChange.mock.calls as unknown as [
      [{ deliveryExpiresAt: Date }],
    ];
    expect(change.deliveryExpiresAt.getTime()).toBeGreaterThanOrEqual(
      (timestamp + 300) * 1000,
    );
  });

  it("refuses a body over 256 KB sent without Content-Length before reading it whole", async () => {
    let sent = 0;
    const chunk = new Uint8Array(64 * 1024).fill(32);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        // 1 MB at most: the limit must stop it long before.
        if (sent >= 16) return controller.close();
        sent++;
        controller.enqueue(chunk);
      },
    });
    const request = new Request(URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "webhook-id": "msg_1",
        "webhook-timestamp": String(Math.floor(Date.now() / 1000)),
        "webhook-signature": "v1,AAAA",
      },
      body,
      duplex: "half",
    } as RequestInit);
    expect(request.headers.get("content-length")).toBeNull();
    const response = await app().request(request);
    expect(response.status).toBe(413);
    expect(sent).toBeLessThan(16);
    expect(m.noteChange).not.toHaveBeenCalled();
  });

  it("answers a signed event that is not a trigger's without work", async () => {
    const response = await app().request(
      URL,
      signed({
        id: "msg_1",
        timestamp: new Date().toISOString(),
        type: "composio.connected_account.expired",
        metadata: {},
        data: {},
      }),
    );
    expect(response.status).toBe(200);
    expect(m.noteChange).not.toHaveBeenCalled();
  });

  it.each([
    [
      "another secret",
      signed(triggerEvent("OUTLOOK_EVENT_CHANGE_TRIGGER"), {
        secret: "forged",
      }),
    ],
    [
      "an old timestamp",
      signed(triggerEvent("OUTLOOK_EVENT_CHANGE_TRIGGER"), {
        timestamp: Math.floor(Date.now() / 1000) - 3600,
      }),
    ],
    [
      "no signature",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(triggerEvent("OUTLOOK_EVENT_CHANGE_TRIGGER")),
      },
    ],
  ])("refuses an event with %s and does no work", async (_, request) => {
    const response = await app().request(URL, request);
    expect(response.status).toBe(401);
    expect(m.noteChange).not.toHaveBeenCalled();
  });

  it("ignores other signed events", async () => {
    const response = await app().request(
      URL,
      signed(triggerEvent("GMAIL_NEW_GMAIL_MESSAGE")),
    );
    expect(response.status).toBe(200);
    expect(m.noteChange).not.toHaveBeenCalled();
  });

  it("does nothing while the secret is unset", async () => {
    m.env = { COMPOSIO_API_KEY: "ak_test", COMPOSIO_WEBHOOK_SECRET: undefined };
    const response = await app().request(
      URL,
      signed(triggerEvent("OUTLOOK_EVENT_CHANGE_TRIGGER")),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { received: false } });
    expect(m.noteChange).not.toHaveBeenCalled();
  });
});
