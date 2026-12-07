import { Hono } from "hono";
import { requestId } from "hono/request-id";
import pTimeout from "p-timeout";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createCoreApp } from "@/lib/server-app";
import { expectCoreLog } from "@/test/core-log";

import healthRouter from "./index.js";

const { readShared, readNetwork } = vi.hoisted(() => ({
  readShared: vi.fn(),
  readNetwork: vi.fn(),
}));

vi.mock("p-timeout", async (load) => {
  const actual = await load<typeof import("p-timeout")>();
  return { ...actual, default: vi.fn(actual.default) };
});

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

describe("readiness reads", () => {
  it("counts a readiness read that does not answer within 2000 ms as not ready", async () => {
    vi.useFakeTimers();
    const held = Promise.withResolvers<null>();
    const started = Promise.withResolvers<void>();
    readShared.mockImplementation(() => {
      started.resolve();
      return held.promise;
    });
    readNetwork.mockRejectedValue(
      new Error("Readiness read after the deadline"),
    );
    const logs = expectCoreLog("warn", "Service is not ready");
    const app = createCoreApp().route("/health", healthRouter);
    let response: Response | undefined;
    const pending = Promise.resolve(
      app.request("http://localhost/health/ready"),
    ).then((value) => {
      response = value;
      return value;
    });
    try {
      await started.promise;
      await vi.advanceTimersByTimeAsync(2_000);
      expect(response?.status).toBe(503);
      expect(await response?.json()).toEqual({
        error: "ServiceUnavailable",
        kind: "service_not_ready",
        message: "Service is not ready",
        meta: {
          timestamp: expect.any(String),
          requestId: expect.any(String),
          path: "/health/ready",
          method: "GET",
        },
      });
      expect(logs[0]?.event).toMatchObject({
        probe: "shared",
        code: "ETIMEDOUT",
      });
    } finally {
      held.resolve(null);
      await pending;
      await vi.advanceTimersByTimeAsync(0);
      vi.useRealTimers();
    }
    expect(readNetwork).not.toHaveBeenCalled();
    await expect(vi.mocked(pTimeout).mock.calls[0][0]).resolves.toBeNull();
    expect(logs).toHaveLength(1);
  });

  it("runs at most 2 readiness checks at once per instance", async () => {
    vi.useFakeTimers();
    const held = Promise.withResolvers<null>();
    const firstStarted = Promise.withResolvers<void>();
    const secondStarted = Promise.withResolvers<void>();
    readShared.mockResolvedValue(null);
    readNetwork.mockResolvedValue(null);
    const app = createCoreApp().route("/health", healthRouter);
    expect((await app.request("http://localhost/health/ready")).status).toBe(
      200,
    );
    readShared
      .mockImplementationOnce(() => {
        firstStarted.resolve();
        return held.promise;
      })
      .mockImplementationOnce(() => {
        secondStarted.resolve();
        return held.promise;
      });
    const logs = expectCoreLog("warn", "Service is not ready", 3);
    const first = app.request("http://localhost/health/ready");
    const second = app.request("http://localhost/health/ready");
    try {
      await Promise.all([firstStarted.promise, secondStarted.promise]);
      await vi.advanceTimersByTimeAsync(2_000);
      expect((await first).status).toBe(503);
      expect((await second).status).toBe(503);
      readShared.mockRejectedValue(
        new Error("At most 2 readiness checks run at once per instance"),
      );
      const third = await app.request("http://localhost/health/ready");
      expect(third.status).toBe(503);
      expect(logs.at(-1)?.event).toMatchObject({
        probe: "in_flight",
      });
    } finally {
      held.resolve(null);
      await Promise.all([first, second]);
      await vi.advanceTimersByTimeAsync(0);
      vi.useRealTimers();
      await Promise.all(vi.mocked(pTimeout).mock.calls.map(([probe]) => probe));
    }
    readShared.mockResolvedValue(null);
    const recovered = await app.request("http://localhost/health/ready");
    expect(recovered.status).toBe(200);
    expect((await recovered.json()).data).toEqual({
      status: "ready",
      checks: { shared: "ok", mainnet: "ok", preprod: "off" },
    });
  });
});
