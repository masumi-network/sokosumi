import { Hono } from "hono";
import { requestId } from "hono/request-id";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createCoreApp } from "@/lib/server-app";
import { expectCoreLog } from "@/test/core-log";

import healthRouter from "./index.js";

const { readShared, readNetwork } = vi.hoisted(() => ({
  readShared: vi.fn(),
  readNetwork: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: { syncMetadata: { findFirst: readShared } },
  networkPrisma: () => ({ creditCost: { findFirst: readNetwork } }),
}));

beforeEach(() => {
  readShared.mockRejectedValue(new Error("database unavailable"));
  readNetwork.mockRejectedValue(new Error("database unavailable"));
});

afterEach(() => vi.unstubAllEnvs());

describe("health route", () => {
  it("answers 200 with the success envelope", async () => {
    const app = new Hono();
    app.use(requestId());
    app.route("/health", healthRouter);

    const response = await app.request("http://localhost/health");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: { status: "ok" },
      meta: { requestId: expect.any(String) },
    });
  });
});

describe("health readiness isolation", () => {
  it("keeps liveness independent of a rejecting database", async () => {
    const app = createCoreApp().route("/health", healthRouter);
    const response = await app.request("http://localhost/health");
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ status: "ok" });
    expect(readShared).not.toHaveBeenCalled();
    expect(readNetwork).not.toHaveBeenCalled();
  });

  it("keeps readiness behind maintenance without reading the database", async () => {
    vi.stubEnv("MAINTENANCE_MODE", "true");
    vi.resetModules();
    const { createCoreApp: createApp } = await import("@/lib/server-app");
    const { default: router } = await import("./index.js");
    const app = createApp().route("/health", router);
    for (const path of ["/health", "/health/ready"]) {
      const response = await app.request(`http://localhost${path}`);
      expect(response.status).toBe(503);
      expect((await response.json()).kind).toBe("maintenance-mode");
    }
    expect(readShared).not.toHaveBeenCalled();
    expect(readNetwork).not.toHaveBeenCalled();
  });

  it("redacts probe errors from the response and its own warning", async () => {
    const canaries = [
      "canary-host.invalid",
      "canary-password",
      "canary-database",
      'SELECT * FROM "canary-schema"."canary-table"',
    ];
    readShared.mockRejectedValue(
      Object.assign(new Error(canaries.join(" ")), { code: "P2021" }),
    );
    const logs = expectCoreLog("warn", "Service is not ready");
    const app = createCoreApp().route("/health", healthRouter);
    const response = await app.request("http://localhost/health/ready");
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toMatchObject({
      error: "ServiceUnavailable",
      kind: "service_not_ready",
      message: "Service is not ready",
    });
    const serialized = JSON.stringify({
      body,
      headers: [...response.headers],
      logs,
    });
    for (const canary of canaries) expect(serialized).not.toContain(canary);
    expect(logs[0]?.event).toMatchObject({
      probe: "shared",
      code: "P2021",
    });
  });
});
