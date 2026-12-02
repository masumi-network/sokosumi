import { afterEach, expect, it, vi } from "vitest";

vi.unmock("@/config/masumi-payment-writes");

afterEach(() => vi.unstubAllEnvs());

it.each([
  ["test", undefined, undefined, false],
  ["production", "production", "true", false],
  ["production", "preview", undefined, false],
  ["production", "development", undefined, false],
  ["development", undefined, undefined, false],
  ["production", "production", undefined, true],
  ["production", undefined, undefined, true],
] as const)(
  "classifies Node %s, Vercel %s and CI %s",
  async (node, vercel, ci, expected) => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", node);
    vi.stubEnv("VERCEL_ENV", vercel);
    vi.stubEnv("CI", ci);
    vi.stubEnv("SOKO_BOT_RUNTIME_ADAPTER", "in-process");
    const { isProductionPaymentRuntime } = await import(
      "./masumi-payment-writes"
    );
    expect(isProductionPaymentRuntime()).toBe(expected);
  },
);
