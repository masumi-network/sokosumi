import {
  NETWORK_COOKIE_NAME,
  NETWORK_HEADER,
  PREPROD,
  parseNetworkChoice,
} from "@/lib/network/network-choice";
import { readCookieValue } from "@/lib/ui-preferences/cookie-header";

interface RequestInterceptable {
  interceptors?: {
    request?: {
      use?: (fn: (options: { headers: Headers }) => void) => unknown;
    };
  };
}

/** The Workspace the server decided is on Preprod; null until hydrated. */
let hydratedPreprodWorkspaceId: string | null = null;

const instrumentedClients = new WeakSet<object>();

/** Repeats the server's decision (`getRequestNetwork`); null means Mainnet. */
export function setHydratedPreprodWorkspaceId(workspaceId: string | null) {
  hydratedPreprodWorkspaceId = workspaceId;
}

/**
 * Preprod only when the server said so for a Workspace and the cookie still
 * names that Workspace right now. Read on every request, so a Mainnet choice
 * in another tab takes effect at once.
 */
export function isBrowserPreprod(): boolean {
  if (hydratedPreprodWorkspaceId === null || typeof document === "undefined") {
    return false;
  }
  const choice = parseNetworkChoice(
    readCookieValue(document.cookie, NETWORK_COOKIE_NAME),
  );
  return choice?.workspaceId === hydratedPreprodWorkspaceId;
}

export function attachBrowserNetworkInterceptor<T extends object>(
  client: T,
): T {
  const requestInterceptors = (client as RequestInterceptable).interceptors
    ?.request;
  if (
    !requestInterceptors ||
    typeof requestInterceptors.use !== "function" ||
    instrumentedClients.has(client)
  ) {
    return client;
  }

  instrumentedClients.add(client);
  requestInterceptors.use((options) => {
    if (isBrowserPreprod()) {
      options.headers.set(NETWORK_HEADER, PREPROD);
    }
  });

  return client;
}
