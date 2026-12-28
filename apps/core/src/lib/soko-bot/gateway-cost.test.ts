import { expect, it } from "vitest";
import { gatewayCallUsage } from "./gateway-cost";

it("ignores non-finite cache and reasoning details without losing valid totals", () => {
  expect(
    gatewayCallUsage({
      usage: {
        inputTokens: 20,
        outputTokens: 10,
        inputTokenDetails: { cacheReadTokens: Infinity, cacheWriteTokens: NaN },
        outputTokenDetails: { reasoningTokens: Infinity },
      },
    }),
  ).toEqual({
    inputTokens: 20,
    outputTokens: 10,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
  });
});

it("reads nested usage while preserving explicit zero counts", () => {
  expect(
    gatewayCallUsage({
      usage: {
        inputTokens: { total: 20, cacheRead: 8, cacheWrite: 3 },
        inputTokenDetails: { cacheReadTokens: 0 },
        outputTokens: { total: 10, reasoning: 4 },
      },
    }),
  ).toMatchObject({
    cacheReadTokens: 0,
    cacheWriteTokens: 3,
    reasoningTokens: 4,
  });
});
