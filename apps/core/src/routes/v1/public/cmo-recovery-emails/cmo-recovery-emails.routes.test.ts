import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";

/** A recovery email's unsubscribe link, one-click header and undo. */

const m = vi.hoisted(() => ({ setByToken: vi.fn() }));
vi.mock("@/services/cuso-email-asks.service", () => ({
  setCmoRecoveryEmailsByToken: m.setByToken,
}));

const { default: router } = await import("./index");

let app: OpenAPIHono;
beforeAll(() => {
  app = new OpenAPIHono();
  app.route("/", router);
  app.onError(errorHandler);
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("/public/cmo-recovery-emails", () => {
  it("turns them off on a one-click POST, with no session and a form body", async () => {
    m.setByToken.mockResolvedValue({ enabled: false });
    const response = await app.request("/unsubscribe?token=t-1", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: { enabled: false },
    });
    expect(m.setByToken).toHaveBeenCalledWith("t-1", false);
  });

  it("turns them back on: the page's undo", async () => {
    m.setByToken.mockResolvedValue({ enabled: true });
    const response = await app.request("/resubscribe?token=t-1", {
      method: "POST",
    });
    expect(response.status).toBe(200);
    expect(m.setByToken).toHaveBeenCalledWith("t-1", true);
  });

  it("answers 400 for a token Core did not sign", async () => {
    m.setByToken.mockResolvedValue(null);
    const response = await app.request("/unsubscribe?token=forged", {
      method: "POST",
    });
    expect(response.status).toBe(400);
  });

  it("sends a GET to CMO's page and changes nothing", async () => {
    const response = await app.request("/unsubscribe?token=t%201");
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/unsubscribe");
    expect(location.searchParams.get("token")).toBe("t 1");
    expect(m.setByToken).not.toHaveBeenCalled();
  });
});
