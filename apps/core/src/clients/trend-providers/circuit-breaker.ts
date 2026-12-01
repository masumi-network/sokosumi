import { recordCoreWarning } from "@/lib/evlog";

import type { TrendPlatform, TrendProviderId } from "./types.js";

export const DEFAULT_CIRCUIT_FAILURE_THRESHOLD = 5;
export const DEFAULT_CIRCUIT_COOLDOWN_MS = 6 * 60 * 60 * 1_000;

interface CircuitEntry {
  consecutiveErrors: number;
  openUntilMs: number | null;
}

export interface TrendCircuitState {
  isOpen: boolean;
  consecutiveErrors: number;
  openUntil: Date | null;
}

export interface TrendCircuitOpenEvent {
  provider: TrendProviderId;
  platform: TrendPlatform;
  consecutiveErrors: number;
  openUntil: Date;
  cause?: unknown;
}

export interface TrendProviderCircuitBreakerOptions {
  failureThreshold?: number;
  cooldownMs?: number;
  now?: () => number;
  onOpen?: (event: TrendCircuitOpenEvent) => void;
}

function defaultOnOpen(event: TrendCircuitOpenEvent): void {
  recordCoreWarning(
    {
      operation: "trend.provider.circuit_open",
      provider: event.provider,
      platform: event.platform,
    },
    {
      message: "Trend provider circuit breaker opened",
      why: "Provider hit consecutive failures on this platform and entered cooldown.",
      fix: "Check upstream provider status or credentials; fallback provider is used when configured.",
      details: {
        provider: event.provider,
        platform: event.platform,
        consecutiveErrors: event.consecutiveErrors,
        openUntil: event.openUntil.toISOString(),
      },
      cause: event.cause,
    },
  );
}

/**
 * In-memory circuit breaker scoped per `(provider, platform)`.
 *
 * After `failureThreshold` (default 5) consecutive provider failures, the
 * circuit opens for `cooldownMs` (default 6 hours) and emits one structured
 * warning. Once cooldown expires, the circuit closes automatically so the next
 * call probes the provider again. Any success resets the failure counter.
 */
export class TrendProviderCircuitBreaker {
  private readonly entries = new Map<string, CircuitEntry>();
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private readonly onOpen: (event: TrendCircuitOpenEvent) => void;

  constructor(options: TrendProviderCircuitBreakerOptions = {}) {
    this.failureThreshold = Math.max(
      1,
      Math.trunc(options.failureThreshold ?? DEFAULT_CIRCUIT_FAILURE_THRESHOLD),
    );
    this.cooldownMs = Math.max(
      1,
      Math.trunc(options.cooldownMs ?? DEFAULT_CIRCUIT_COOLDOWN_MS),
    );
    this.now = options.now ?? (() => Date.now());
    this.onOpen = options.onOpen ?? defaultOnOpen;
  }

  private key(provider: TrendProviderId, platform: TrendPlatform): string {
    return `${provider}:${platform}`;
  }

  private clearIfExpired(key: string, entry: CircuitEntry): CircuitEntry {
    if (entry.openUntilMs !== null && this.now() >= entry.openUntilMs) {
      const resetEntry: CircuitEntry = {
        consecutiveErrors: 0,
        openUntilMs: null,
      };
      this.entries.set(key, resetEntry);
      return resetEntry;
    }
    return entry;
  }

  isOpen(provider: TrendProviderId, platform: TrendPlatform): boolean {
    return this.getState(provider, platform).isOpen;
  }

  getState(
    provider: TrendProviderId,
    platform: TrendPlatform,
  ): TrendCircuitState {
    const key = this.key(provider, platform);
    const existing = this.entries.get(key);
    if (!existing) {
      return { isOpen: false, consecutiveErrors: 0, openUntil: null };
    }
    const current = this.clearIfExpired(key, existing);
    const isOpen =
      current.openUntilMs !== null && this.now() < current.openUntilMs;
    return {
      isOpen,
      consecutiveErrors: current.consecutiveErrors,
      openUntil:
        isOpen && current.openUntilMs !== null
          ? new Date(current.openUntilMs)
          : null,
    };
  }

  recordSuccess(provider: TrendProviderId, platform: TrendPlatform): void {
    this.entries.delete(this.key(provider, platform));
  }

  recordFailure(
    provider: TrendProviderId,
    platform: TrendPlatform,
    cause?: unknown,
  ): {
    opened: boolean;
    consecutiveErrors: number;
    openUntil: Date | null;
  } {
    const key = this.key(provider, platform);
    const existing = this.entries.get(key) ?? {
      consecutiveErrors: 0,
      openUntilMs: null,
    };
    const current = this.clearIfExpired(key, existing);
    const wasOpen =
      current.openUntilMs !== null && this.now() < current.openUntilMs;
    const consecutiveErrors = current.consecutiveErrors + 1;

    if (!wasOpen && consecutiveErrors >= this.failureThreshold) {
      const openUntilMs = this.now() + this.cooldownMs;
      const openUntil = new Date(openUntilMs);
      this.entries.set(key, { consecutiveErrors, openUntilMs });
      this.onOpen({
        provider,
        platform,
        consecutiveErrors,
        openUntil,
        cause,
      });
      return { opened: true, consecutiveErrors, openUntil };
    }

    this.entries.set(key, {
      consecutiveErrors,
      openUntilMs: current.openUntilMs,
    });
    return {
      opened: false,
      consecutiveErrors,
      openUntil:
        current.openUntilMs !== null ? new Date(current.openUntilMs) : null,
    };
  }

  reset(provider?: TrendProviderId, platform?: TrendPlatform): void {
    if (provider && platform) {
      this.entries.delete(this.key(provider, platform));
      return;
    }
    this.entries.clear();
  }
}
