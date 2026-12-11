import { createHmac } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import type { EnvVariables } from "@/lib/hono";
import { expectCoreLog } from "@/test/core-log";
import { RECEIVED_EMAIL_ID, receivedEmailEvent } from "@/test/cuso-email";
import router from "../index";

const SECRET = "whsec_aW5ib3VuZC13ZWJob29rLXRlc3Qtc2VjcmV0";
const URL = "http://localhost/v1/webhooks/resend/inbound";

const m = vi.hoisted(() => ({
  env: {} as Record<string, string | undefined>,
  stored: new Set<string>(),
  createMany: vi.fn(),
  process: vi.fn(),
  waitUntil: vi.fn((_promise: Promise<unknown>) => {}),
}));

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return { ...actual, getEnv: () => ({ ...actual.getEnv(), ...m.env }) };
});
vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: vi.fn(), verifyApiKey: vi.fn() } },
}));
vi.mock("@/lib/db/prisma", () => ({
  default: { cusoEmailMessage: { createMany: m.createMany } },
}));
vi.mock("@vercel/functions", () => ({ waitUntil: m.waitUntil }));
vi.mock("@/services/cuso-email-inbound.service", () => ({
  processCusoInboundEmail: m.process,
}));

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
    CUSO_EMAIL_FROM: "cuso@sokosumi.com",
    CUSO_EMAIL_REPLY_DOMAIN: "reply.sokosumi.com",
    CUSO_EMAIL_REPLY_SECRET: "r".repeat(32),
  };
  m.stored.clear();
  m.createMany.mockImplementation(
    async ({ data }: { data: { providerEmailId: string } }) => {
      if (m.stored.has(data.providerEmailId)) return { count: 0 };
      m.stored.add(data.providerEmailId);
      return { count: 1 };
    },
  );
  m.process.mockResolvedValue(undefined);
});

const event = () =>
  receivedEmailEvent({ received_for: ["cuso@reply.sokosumi.com"] });

describe("POST /v1/webhooks/resend/inbound", () => {
  it("stores the email as received and processes it after answering", async () => {
    const response = await app().request(URL, signedRequest(event()));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { received: true } });
    expect(m.createMany).toHaveBeenCalledWith({
      data: {
        direction: "IN",
        providerEmailId: RECEIVED_EMAIL_ID,
        messageIdHeader: "<CAF=m1@mail.gmail.com>",
        fromAddress: "ada@acme.com",
        status: "RECEIVED",
      },
      skipDuplicates: true,
    });
    expect(m.waitUntil).toHaveBeenCalledTimes(1);
    expect(m.process).toHaveBeenCalledWith(RECEIVED_EMAIL_ID);
  });

  it("keeps one row and one processing run for a repeated event", async () => {
    await app().request(URL, signedRequest(event()));
    const repeat = await app().request(
      URL,
      signedRequest(event(), { id: "msg_inbound_retry" }),
    );

    expect(repeat.status).toBe(200);
    expect(m.stored.size).toBe(1);
    expect(m.process).toHaveBeenCalledTimes(1);
  });

  it("rejects a bad signature", async () => {
    const response = await app().request(
      URL,
      signedRequest(event(), { secret: "whsec_d3Jvbmctc2VjcmV0" }),
    );

    expect(response.status).toBe(401);
    expect(m.createMany).not.toHaveBeenCalled();
  });

  it.each([
    "RESEND_INBOUND_WEBHOOK_SECRET",
    "CUSO_EMAIL_FROM",
    "CUSO_EMAIL_REPLY_DOMAIN",
    "CUSO_EMAIL_REPLY_SECRET",
  ])("acknowledges and stores nothing while %s is unset", async (name) => {
    m.env[name] = undefined;
    const logs = expectCoreLog(
      "warn",
      "Ignored an inbound Cuso email: Cuso email is off",
    );

    const response = await app().request(URL, signedRequest(event()));

    // Resend disables a webhook that keeps failing (SOKOSUMI-CORE-63).
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: { received: false },
    });
    expect(m.createMany).not.toHaveBeenCalled();
    expect(JSON.stringify(logs)).not.toContain(RECEIVED_EMAIL_ID);
  });

  it("ignores mail Resend delivered to another deployment", async () => {
    const response = await app().request(
      URL,
      signedRequest(
        receivedEmailEvent({
          received_for: ["cuso@reply-preview.sokosumi.com"],
          to: ["cuso@sokosumi.com"],
        }),
      ),
    );

    expect(response.status).toBe(200);
    expect(m.createMany).not.toHaveBeenCalled();
  });

  it("ignores other event types and rejects a malformed email event", async () => {
    const other = await app().request(
      URL,
      signedRequest({ type: "email.sent", created_at: "x", data: {} }),
    );
    const malformed = await app().request(
      URL,
      signedRequest({ type: "email.received", data: { email_id: "" } }),
    );

    expect(other.status).toBe(200);
    expect(malformed.status).toBe(422);
    expect(m.createMany).not.toHaveBeenCalled();
  });
});
