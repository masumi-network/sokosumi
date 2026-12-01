import "server-only";

import { createClient } from "@sokosumi/core-client/client";
import { headers } from "next/headers";
import { withUnauthorizedCoreRedirect } from "@/lib/auth/handle-unauthorized-core-error";
import { buildCalendarClientVersionHeaders } from "@/lib/clients/utils/calendar-client-version-headers";
import { getServerCoreApiBaseUrl } from "@/lib/clients/utils/core-api-base-url";
import { NETWORK_HEADER, PREPROD } from "@/lib/network/network-choice";
import { getRequestNetwork } from "@/lib/network/request-network.server";
import { createCoreClient } from "./core.shared";

export {
  CoreApiRequestError,
  mapCoreApiStatusToCommonErrorCode,
  toCoreApiActionError,
} from "./core.request";

export {
  type CoreApiMeta,
  type CoreApiPagination,
  type CoreApiResponse,
} from "./core.shared";

export function buildAuthHeaders(requestHeaders: Headers): HeadersInit {
  const authHeaders: Record<string, string> = {};
  const cookie = requestHeaders.get("cookie");

  if (cookie) {
    authHeaders.cookie = cookie;
  }

  return authHeaders;
}

async function createServerCoreClient(networkHeaders: Record<string, string>) {
  return createClient({
    baseUrl: getServerCoreApiBaseUrl(),
    headers: {
      ...buildAuthHeaders(await headers()),
      ...buildCalendarClientVersionHeaders(),
      ...networkHeaders,
    },
  });
}

/**
 * The generated client without the Network header: the one the Network
 * decision itself reads the person's Workspaces through.
 */
export async function createCoreGeneratedClientWithoutNetwork() {
  return createServerCoreClient({});
}

/**
 * Sends `X-Sokosumi-Network: preprod` only when this request's decision says
 * Preprod (`getRequestNetwork`); every other request is built as before.
 */
export async function createCoreGeneratedClient() {
  // `headers()` first, as before: a prerender bails out here, not inside the
  // Network decision.
  await headers();
  const { network } = await getRequestNetwork();
  return createServerCoreClient(
    network === PREPROD ? { [NETWORK_HEADER]: network } : {},
  );
}

const rawCoreClient = createCoreClient(createCoreGeneratedClient);

export const coreClient = withUnauthorizedCoreRedirect(rawCoreClient);

/**
 * Unwrapped Core client — bypasses the session-401 → signin redirect proxy.
 *
 * Prefer the redirecting `coreClient` for normal server reads. Use this when a
 * caller must handle 401 itself (for example an action that maps auth failure
 * to a toast) or when the surrounding RSC already proved the session via
 * `coreClient`. Business 403s no longer redirect through the proxy.
 */
export const coreClientNoRedirect = rawCoreClient;
