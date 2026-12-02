import type { SokosumiNetwork } from "@sokosumi/core-client";
import { createClient } from "@sokosumi/core-client/client";
import type { QueryFunctionContext } from "@tanstack/react-query";
import { attachBrowserNetworkInterceptor } from "@/lib/clients/browser-network";
import { buildCalendarClientVersionHeaders } from "@/lib/clients/utils/calendar-client-version-headers";
import { getBrowserCoreApiBaseUrl } from "@/lib/clients/utils/core-api-base-url.browser";
import { attachCoreRequestIdInterceptor } from "@/lib/clients/utils/core-request-id";
import { MAINNET, NETWORK_HEADER } from "@/lib/network/network-choice";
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

let browserGeneratedClient: ReturnType<typeof createClient> | undefined;

function getBrowserGeneratedClient() {
  browserGeneratedClient ??= attachBrowserNetworkInterceptor(
    attachCoreRequestIdInterceptor(
      createClient({
        baseUrl: getBrowserCoreApiBaseUrl(),
        credentials: "include",
        headers: buildCalendarClientVersionHeaders(),
      }),
    ),
  );

  return browserGeneratedClient;
}

/**
 * Raw generated Core API client (browser).
 * Use for calling generated SDK functions that aren't wrapped in coreClient.
 */
export function getBrowserCoreClient() {
  return getBrowserGeneratedClient();
}

export const coreClient = createCoreClient(getBrowserGeneratedClient);

export function getNetworkCoreClient(
  network: SokosumiNetwork,
  context: Pick<QueryFunctionContext, "client" | "queryKey">,
) {
  const config = getBrowserGeneratedClient().getConfig();
  // shortcut: validate cache reads at dispatch, move capture into transport in 34-2.
  const client = attachBrowserNetworkInterceptor(
    createClient({
      ...config,
      fetch: (input, init) => {
        const sent = new Headers(init?.headers).get(NETWORK_HEADER) ?? MAINNET;
        if (sent !== network) {
          void context.client.cancelQueries({
            queryKey: context.queryKey,
            exact: true,
          });
          throw new Error("Query Network changed");
        }
        return (config.fetch ?? globalThis.fetch)(input, init);
      },
    }),
  );
  return createCoreClient(() => client);
}
