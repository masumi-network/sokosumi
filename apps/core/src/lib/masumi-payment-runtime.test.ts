import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { coreLogEvents } from "@/test/core-log";
import { logMasumiPaymentRuntime } from "./masumi-payment-runtime";

const LOGGED = Symbol.for("sokosumi.core.masumi-payment-runtime-logged");
const scope = globalThis as { [LOGGED]?: true };
const loggedBefore = scope[LOGGED];

beforeEach(() => {
  delete scope[LOGGED];
});

afterEach(() => {
  vi.unstubAllEnvs();
  if (loggedBefore) scope[LOGGED] = loggedBefore;
  else delete scope[LOGGED];
});

it.each([
  ["production", "production", undefined, true, true, true, true],
  ["production", undefined, undefined, true, true, true, true],
  ["development", "production", undefined, false, false, true, true],
  ["production", "preview", undefined, false, true, false, true],
  ["production", "production", "false", false, true, true, false],
  [
    "node-sentinel",
    "platform-sentinel",
    "ci-sentinel",
    false,
    false,
    false,
    false,
  ],
])(
  "logs only the payment runtime booleans for runtime row %#",
  async (nodeEnv, platformEnv, ci, production, node, platform, ciAbsent) => {
    vi.stubEnv("NODE_ENV", nodeEnv);
    vi.stubEnv("VERCEL_ENV", platformEnv);
    vi.stubEnv("CI", ci);

    logMasumiPaymentRuntime();
    await Promise.resolve();

    expect(coreLogEvents()).toHaveLength(1);
    const event = coreLogEvents()[0];
    expect(event.level).toBe("info");
    const {
      timestamp: _timestamp,
      level: _level,
      service: _service,
      environment: _environment,
      durationMs: _durationMs,
      duration: _duration,
      version: _version,
      commitHash: _commitHash,
      region: _region,
      ...payload
    } = event;
    expect(payload).toStrictEqual({
      operation: "masumi_payment_runtime",
      productionPaymentRuntime: production,
      nodeEnvIsProduction: node,
      platformEnvAbsentOrProduction: platform,
      ciAbsent,
    });
  },
);

it("logs once per process across repeated calls and module loads", async () => {
  logMasumiPaymentRuntime();
  logMasumiPaymentRuntime();
  vi.resetModules();
  const reloaded = await import("./masumi-payment-runtime");
  reloaded.logMasumiPaymentRuntime();
  await Promise.resolve();

  expect(coreLogEvents()).toHaveLength(1);
  expect(coreLogEvents()[0].operation).toBe("masumi_payment_runtime");
});
