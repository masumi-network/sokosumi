import { describe, expect, it, vi } from "vitest";

import {
  DEFAULT_CIRCUIT_COOLDOWN_MS,
  TrendProviderCircuitBreaker,
} from "./circuit-breaker.js";

describe("TrendProviderCircuitBreaker", () => {
  it("opens after 5 consecutive failures, emits one open event, and closes after 6 hours", () => {
    let clock = Date.UTC(2026, 0, 1, 12, 0, 0);
    const onOpen = vi.fn();
    const breaker = new TrendProviderCircuitBreaker({
      now: () => clock,
      onOpen,
    });

    for (let i = 1; i <= 4; i += 1) {
      const outcome = breaker.recordFailure("scrapecreators", "tiktok");
      expect(outcome.opened).toBe(false);
      expect(outcome.consecutiveErrors).toBe(i);
      expect(breaker.isOpen("scrapecreators", "tiktok")).toBe(false);
    }
    expect(onOpen).not.toHaveBeenCalled();

    const fifth = breaker.recordFailure(
      "scrapecreators",
      "tiktok",
      new Error("upstream 503"),
    );
    expect(fifth.opened).toBe(true);
    expect(fifth.consecutiveErrors).toBe(5);
    expect(fifth.openUntil?.getTime()).toBe(
      clock + DEFAULT_CIRCUIT_COOLDOWN_MS,
    );
    expect(breaker.isOpen("scrapecreators", "tiktok")).toBe(true);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "scrapecreators",
        platform: "tiktok",
        consecutiveErrors: 5,
      }),
    );

    // Still open 1 ms before cooldown elapses.
    clock += DEFAULT_CIRCUIT_COOLDOWN_MS - 1;
    expect(breaker.isOpen("scrapecreators", "tiktok")).toBe(true);

    // Automatically closes once cooldown expires and resets consecutive count.
    clock += 1;
    expect(breaker.isOpen("scrapecreators", "tiktok")).toBe(false);
    expect(breaker.getState("scrapecreators", "tiktok")).toEqual({
      isOpen: false,
      consecutiveErrors: 0,
      openUntil: null,
    });
  });

  it("isolates state per (provider, platform) pair and resets on success", () => {
    const onOpen = vi.fn();
    const breaker = new TrendProviderCircuitBreaker({
      failureThreshold: 2,
      onOpen,
    });

    breaker.recordFailure("scrapecreators", "tiktok");
    breaker.recordFailure("scrapecreators", "tiktok");
    expect(breaker.isOpen("scrapecreators", "tiktok")).toBe(true);
    expect(breaker.isOpen("scrapecreators", "instagram")).toBe(false);
    expect(breaker.isOpen("apify", "tiktok")).toBe(false);

    // Recording a success clears the failure streak.
    breaker.recordFailure("scrapecreators", "instagram");
    breaker.recordSuccess("scrapecreators", "instagram");
    breaker.recordFailure("scrapecreators", "instagram");
    expect(breaker.isOpen("scrapecreators", "instagram")).toBe(false);
    expect(
      breaker.getState("scrapecreators", "instagram").consecutiveErrors,
    ).toBe(1);
  });

  it("falls back to safe defaults when failureThreshold or cooldownMs is non-finite", () => {
    const clock = Date.UTC(2026, 0, 1, 12, 0, 0);
    const onOpen = vi.fn();
    const breaker = new TrendProviderCircuitBreaker({
      failureThreshold: Number.NaN,
      cooldownMs: Number.POSITIVE_INFINITY,
      now: () => clock,
      onOpen,
    });

    for (let i = 0; i < 4; i += 1) {
      expect(breaker.recordFailure("scrapecreators", "x").opened).toBe(false);
    }
    const fifth = breaker.recordFailure("scrapecreators", "x");
    expect(fifth.opened).toBe(true);
    expect(fifth.openUntil?.getTime()).toBe(
      clock + DEFAULT_CIRCUIT_COOLDOWN_MS,
    );
  });
});
