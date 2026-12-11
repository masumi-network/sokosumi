import { Rest } from "ably";

import { getEnv } from "@/config/env";
import { serviceUnavailable } from "@/helpers/error";
import { evalAblyStandIn, evalAblyStandInOn } from "@/lib/evals/ably-stand-in";

/**
 * Ably's defaults let one stalled publish hold its caller for 15 s
 * (httpMaxRetryDuration; 10 s per request). Every publish here is best-effort
 * fan-out behind a saved write. ably@2.30.0 checks the budget between
 * attempts, not as a hard stop, so a stall gives up after about 8 s: the
 * attempt that crosses 6 s still runs to its 4 s timeout (SOKOSUMI-CORE-60).
 */
export const ABLY_REST_TIMEOUTS = {
  httpRequestTimeout: 4_000,
  httpMaxRetryDuration: 6_000,
} as const;

function createRest(key: string): Rest {
  // A local eval run with the stand-in on never reaches the real Ably app.
  if (evalAblyStandInOn()) return evalAblyStandIn();
  return new Rest({
    key,
    // Node defaults to msgpack. A JSON or padded REST body then throws
    // `${n} trailing bytes` from Ably's decoder (SOKOSUMI-CORE-3T).
    useBinaryProtocol: false,
    ...ABLY_REST_TIMEOUTS,
  });
}

let restClient: Rest | null = null;

export function getRestClient() {
  if (!restClient) {
    restClient = createRest(getEnv().ABLY_PUBLISH_ONLY_KEY);
  }
  return restClient;
}

let subscribeRestClient: Rest | null = null;

/**
 * The client signing key: token requests for browsers, and channel occupancy.
 * Despite its legacy env name, it also needs publish + subscribe on
 * chat_typing:* in the dashboard; tokens cannot exceed their signing key.
 *
 * The occupancy read (`channel-occupancy.ts`) needs the `channel-metadata`
 * capability on this key, which the dashboard grants rather than this code.
 */
export function getSubscribeRestClient(): Rest {
  if (!subscribeRestClient) {
    subscribeRestClient = createRest(getEnv().ABLY_SUBSCRIBE_ONLY_KEY);
  }
  return subscribeRestClient;
}

let pushAdminRestClient: Rest | null = null;

/** Separate from the key that signs browser tokens; never granted to browsers. */
export function getPushAdminRestClient(): Rest {
  const key = getEnv().ABLY_PUSH_ADMIN_KEY;
  if (!key) {
    throw serviceUnavailable("Push device listing is not configured");
  }
  pushAdminRestClient ??= createRest(key);
  return pushAdminRestClient;
}
