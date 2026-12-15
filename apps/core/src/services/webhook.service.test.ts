import { beforeEach, describe, expect, it, vi } from "vitest";
import { coreLogEvents, expectCoreLogWhys } from "@/test/core-log";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

const captureMessageMock = vi.fn();

vi.mock("@/config/env", () => ({
  getEnv: () => ({
    WEBHOOK_USER_CREATED: "https://example.test/user-created",
    WEBHOOK_USER_UPDATED: "https://example.test/user-updated",
    WEBHOOK_ACCOUNT_CREATED: undefined,
  }),
}));

vi.mock("@sentry/node", () => ({
  captureMessage: (...args: unknown[]) => captureMessageMock(...args),
}));

const validUser = {
  id: "user_1",
  email: "alice@example.com",
  name: "Alice",
  marketingOptIn: true,
};

/** A fresh module per test, after the mocks are reset. */
async function loadService() {
  return (await import("./webhook.service")).webhookService;
}

function postedBody(): unknown {
  return JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string);
}

describe("webhookService", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it("does not call fetch when the webhook URL is not configured", async () => {
    const webhooks = await loadService();

    await webhooks.callAccountCreated("user_1", "google");

    expect(fetchMock).not.toHaveBeenCalled();
    expect(captureMessageMock).not.toHaveBeenCalled();
  });

  it.each([
    ["userCreated", "https://example.test/user-created"],
    ["userUpdated", "https://example.test/user-updated"],
  ] as const)(
    "posts a valid %s payload and stays silent on success",
    async (type, url) => {
      fetchMock.mockResolvedValue(new Response("ok", { status: 200 }));
      const webhooks = await loadService();

      await webhooks.callUserWebhook(type, { ...validUser, extra: "dropped" });

      expect(fetchMock).toHaveBeenCalledWith(
        url,
        expect.objectContaining({ method: "POST" }),
      );
      expect(postedBody()).toEqual({
        userId: "user_1",
        email: "alice@example.com",
        name: "Alice",
        marketingOptIn: true,
      });
      expect(captureMessageMock).not.toHaveBeenCalled();
    },
  );

  it("skips the webhook when the user payload is invalid", async () => {
    const errors = expectCoreLogWhys(
      "error",
      "Skipped a user webhook, because the user data is invalid",
      ["The user has no valid id, email, name or marketing opt-in"],
    );
    const webhooks = await loadService();

    await webhooks.callUserWebhook("userCreated", {
      id: "user_1",
      email: "alice@example.com",
      name: 42,
    });

    expect(fetchMock).not.toHaveBeenCalled();
    // Paths and codes only, never the user's values.
    expect(errors[0]?.event).toMatchObject({
      operation: "user_webhook",
      userWebhook: { type: "userCreated" },
      invalidFields: [
        { path: "name", code: "invalid_type" },
        { path: "marketingOptIn", code: "invalid_type" },
      ],
    });
    expect(JSON.stringify(errors[0]?.event)).not.toContain("alice");
  });

  it("reports failures to Sentry as warnings", async () => {
    fetchMock.mockResolvedValue(
      new Response("kaboom", { status: 500, statusText: "Server Error" }),
    );
    const webhooks = await loadService();

    await webhooks.callUserWebhook("userCreated", validUser);

    expect(captureMessageMock).toHaveBeenCalledWith(
      "Failed to call userCreated webhook",
      expect.objectContaining({
        level: "warning",
        extra: expect.objectContaining({
          webhookType: "userCreated",
          responseStatus: 500,
        }),
      }),
    );
  });

  it("skips Sentry reporting on receiver backpressure", async () => {
    const warnings = expectCoreLogWhys(
      "warn",
      "A webhook receiver's queue was full; the call is not reported to Sentry",
      ["The receiver answered that its queue is full"],
    );
    fetchMock.mockResolvedValue(
      new Response("The request queue reached full capacity.", {
        status: 400,
        statusText: "Bad Request",
      }),
    );
    const webhooks = await loadService();

    await webhooks.callUserWebhook("userCreated", validUser);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(captureMessageMock).not.toHaveBeenCalled();
    expect(warnings[0]?.event).toMatchObject({
      operation: "webhook_call",
      webhookType: "userCreated",
      status: 400,
    });
  });

  it("skips Sentry reporting on transient webhook timeouts", async () => {
    const warnings = expectCoreLogWhys(
      "warn",
      "A webhook call failed transiently; it is not reported to Sentry",
      ["The call timed out or lost its connection"],
    );
    fetchMock.mockRejectedValue(
      Object.assign(new Error("The operation was aborted"), {
        name: "AbortError",
      }),
    );
    const webhooks = await loadService();

    await webhooks.callUserWebhook("userCreated", validUser);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(captureMessageMock).not.toHaveBeenCalled();
    expect(warnings[0]?.event).toMatchObject({
      webhookType: "userCreated",
      // `postWebhook` rewraps a timeout as a plain Error.
      failure: { errorName: "Error" },
    });
  });

  it("keeps a transient failure's text out of the log", async () => {
    expectCoreLogWhys(
      "warn",
      "A webhook call failed transiently; it is not reported to Sentry",
      ["The call timed out or lost its connection"],
    );
    fetchMock.mockRejectedValue(
      Object.assign(
        new Error(
          "timed out after 5000ms posting ada@example.com to hook-secret-path",
        ),
        { name: "TimeoutError" },
      ),
    );
    const webhooks = await loadService();

    await webhooks.callUserWebhook("userCreated", {
      ...validUser,
      email: "ada@example.com",
    });

    const drained = JSON.stringify(coreLogEvents());
    expect(drained).not.toContain("hook-secret-path");
    expect(drained).not.toContain("ada@");
  });
});
