import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { requireMasumiPaymentWrites } from "@/helpers/mainnet-masumi-payment";
import { coreLogEvents, expectCoreLog } from "@/test/core-log";
import { logMasumiPaymentRuntime } from "./masumi-payment-runtime";

vi.unmock("@/config/masumi-payment-writes");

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
  ["production", "production", undefined, true, true, true, true, "info"],
  ["production", undefined, undefined, false, true, true, true, "error"],
  ["production", "", undefined, false, true, false, true, "info"],
  ["development", undefined, undefined, false, false, true, true, "info"],
  ["development", "production", undefined, false, false, true, true, "info"],
  ["production", "preview", undefined, false, true, false, true, "info"],
  ["production", "production", "false", false, true, true, false, "info"],
  ["production", undefined, "", false, true, true, false, "info"],
  [
    "node-sentinel",
    "platform-sentinel",
    "ci-sentinel",
    false,
    false,
    false,
    false,
    "info",
  ],
] as const)(
  "logs only the payment runtime booleans for runtime row %#",
  async (nodeEnv, platformEnv, ci, production, node, platform, ciAbsent, level) => {
    vi.stubEnv("NODE_ENV", nodeEnv);
    vi.stubEnv("VERCEL_ENV", platformEnv);
    vi.stubEnv("CI", ci);

    if (level === "error") expectCoreLog("error", "");
    logMasumiPaymentRuntime();
    logMasumiPaymentRuntime();
    await Promise.resolve();

    expect(coreLogEvents()).toHaveLength(1);
    const event = coreLogEvents()[0];
    expect(event.level).toBe(level);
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

it("keeps the existing CI refusal diagnostic for production-like settings", async () => {
  const operation = "masumi_mainnet_payment_refused";
  const message = "Mainnet payment writes require production";
  const ciValues = [undefined, "", "0", "false", "true", "ci-sentinel"];
  const loggedRows = [];
  expectCoreLog("error", message, 2 * (ciValues.length - 1));
  for (const node of [
    "production",
    "development",
    "test",
    "staging",
    undefined,
  ]) {
    vi.stubEnv("NODE_ENV", node);
    for (const platform of [
      "production",
      undefined,
      "preview",
      "development",
      "unknown",
    ]) {
      vi.stubEnv("VERCEL_ENV", platform);
      for (const ci of ciValues) {
        vi.stubEnv("CI", ci);
        const before = coreLogEvents().length;
        requireMasumiPaymentWrites({ network: "preprod" });
        expect(coreLogEvents()).toHaveLength(before);
        const admit = () => requireMasumiPaymentWrites({ network: "mainnet" });
        if (
          node === "production" &&
          platform === "production" &&
          ci === undefined
        ) {
          expect(admit).not.toThrow();
        } else {
          expect(admit).toThrow(message);
        }
        await Promise.resolve();
        const events = coreLogEvents().slice(before);
        if (events.length) {
          expect(events).toHaveLength(1);
          expect(events[0]).toMatchObject({
            level: "error",
            operation,
            productionPaymentRuntime: false,
            nodeEnvIsProduction: true,
            platformEnvAbsentOrProduction: true,
            ciAbsent: false,
          });
          expect(JSON.stringify(events[0])).not.toContain("ci-sentinel");
          loggedRows.push([node, platform, ci]);
        }
      }
    }
  }
  expect(loggedRows).toStrictEqual(
    ["production", undefined].flatMap((platform) =>
      ciValues.slice(1).map((ci) => ["production", platform, ci]),
    ),
  );
});
