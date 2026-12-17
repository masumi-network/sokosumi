import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { asks, welcome, recovery, signUps, acquire, release, pending, env } =
  vi.hoisted(() => ({
    asks: vi.fn(),
    welcome: vi.fn(),
    recovery: vi.fn(),
    signUps: vi.fn(),
    acquire: vi.fn(),
    release: vi.fn(),
    pending: [] as Promise<unknown>[],
    env: {
      CRON_SECRET: "test-secret",
      LOCK_TIMEOUT: 5000,
      LOCK_TIMEOUT_BUFFER: 1000,
    },
  }));
vi.mock("@/config/env", () => ({ getEnv: () => env }));
vi.mock("@/services/cuso-email-asks.service", () => ({
  sendCusoEmailAsks: asks,
  sendCusoRecoveryEmails: recovery,
  sendCmoSignupRecoveryEmails: signUps,
}));
vi.mock("@/services/cmo-welcome-email.service", () => ({
  sendCmoWelcomeEmails: welcome,
}));
vi.mock("@/services/sync-lock.service", () => ({
  syncLockService: { acquireLock: acquire, releaseLock: release },
}));
vi.mock("@vercel/functions", () => ({
  waitUntil: vi.fn((work: Promise<unknown>) => pending.push(work)),
}));

import mount from "./get";

beforeEach(() => {
  vi.resetAllMocks();
  pending.length = 0;
  acquire.mockResolvedValue({
    key: "cuso-email-inbound-sync",
    ownerToken: "o",
  });
  release.mockResolvedValue(true);
});

describe("Cuso email sync", () => {
  it("sends the welcome, then email A, before the hirer pass, which can bear the deadline", async () => {
    const order: string[] = [];
    asks.mockImplementation(async () => order.push("asks"));
    welcome.mockImplementation(async () => order.push("welcome"));
    signUps.mockImplementation(async () => order.push("a"));
    recovery.mockImplementation(async () => order.push("hirers"));
    const app = new Hono();
    mount(app);
    const response = await app.request("/cuso-email-inbound", {
      headers: { authorization: "Bearer test-secret" },
    });
    expect(response.status).toBe(200);
    await Promise.all(pending);
    expect(order).toEqual(["asks", "welcome", "a", "hirers"]);
  });
});
