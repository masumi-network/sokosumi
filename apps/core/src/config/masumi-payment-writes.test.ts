import { afterEach, expect, it, vi } from "vitest";
import { isProductionPaymentRuntime } from "./masumi-payment-writes";

vi.unmock("@/config/masumi-payment-writes");

afterEach(() => vi.unstubAllEnvs());

it("requires every runtime signal to agree on production", () => {
  const otherValues = [
    undefined,
    "",
    "Production",
    " production ",
    "unexpected",
  ];
  const nodeValues = [
    "production",
    "development",
    "staging",
    "test",
    ...otherValues,
  ];
  const vercelValues = ["production", "preview", "development", ...otherValues];
  const ciValues = [
    undefined,
    "",
    " ",
    "true",
    "1",
    "on",
    "yes",
    "TRUE",
    "false",
    "0",
    "no",
    "off",
    "production",
    "unexpected",
  ];

  const productionRows = [];
  for (const node of nodeValues) {
    vi.stubEnv("NODE_ENV", node);
    for (const vercel of vercelValues) {
      vi.stubEnv("VERCEL_ENV", vercel);
      for (const ci of ciValues) {
        vi.stubEnv("CI", ci);
        if (isProductionPaymentRuntime())
          productionRows.push([node, vercel, ci]);
      }
    }
  }

  expect(productionRows).toStrictEqual([
    ["production", "production", undefined],
    ["production", undefined, undefined],
  ]);
});
