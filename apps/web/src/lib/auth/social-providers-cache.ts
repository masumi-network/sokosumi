import "server-only";

import { cacheLife } from "next/cache";

import { joinCoreApiPath } from "@/lib/clients/utils/core-api-base-url.shared";

import { CORE_AUTH_REQUEST_TIMEOUT_MS } from "./core-auth-timeout";

export const CORE_SOCIAL_PROVIDERS_PATH = "/auth/social-providers";

/** The optional sign-in buttons Core has credentials for. */
export interface CoreSocialProviders {
  twitter: boolean;
  /** Sign in with Claude, for CMO.xyz's MCP connector (ADR 0097). */
  claude: boolean;
}

export class CoreSocialProvidersFetchError extends Error {
  readonly status?: number;
  readonly causeError?: unknown;

  constructor(
    message: string,
    options?: { status?: number; causeError?: unknown },
  ) {
    super(message);
    this.name = "CoreSocialProvidersFetchError";
    this.status = options?.status;
    this.causeError = options?.causeError;
  }
}

export function isHangingPromiseRejection(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "digest" in error &&
    error.digest === "HANGING_PROMISE_REJECTION"
  );
}

/**
 * Reads Core's public social-provider capability flags across requests with a
 * short shared cache (`"use cache: remote"`). Failures throw so an outage is
 * never cached as disabled; callers resolve `coreBaseUrl` outside this scope.
 */
export async function getCachedCoreSocialProviders(
  coreBaseUrl: string,
): Promise<CoreSocialProviders> {
  "use cache: remote";
  cacheLife("minutes");

  const url = new URL(joinCoreApiPath(coreBaseUrl, CORE_SOCIAL_PROVIDERS_PATH));

  let response: Response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(CORE_AUTH_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    if (isHangingPromiseRejection(error)) {
      throw error;
    }
    throw new CoreSocialProvidersFetchError("Failed to fetch from Core auth", {
      causeError: error,
    });
  }

  if (!response.ok) {
    throw new CoreSocialProvidersFetchError("Failed to fetch from Core auth", {
      status: response.status,
    });
  }

  try {
    const body = (await response.json()) as {
      twitter?: unknown;
      claude?: unknown;
    } | null;
    return { twitter: body?.twitter === true, claude: body?.claude === true };
  } catch (error) {
    if (isHangingPromiseRejection(error)) {
      throw error;
    }
    throw new CoreSocialProvidersFetchError("Failed to fetch from Core auth", {
      causeError: error,
    });
  }
}
