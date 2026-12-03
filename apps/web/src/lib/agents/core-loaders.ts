import "server-only";

import type {
  AgentListItem,
  AgentDetail as CoreAgentDetail,
  SokosumiNetwork,
} from "@sokosumi/core-client";
import { cache } from "react";
import { withUnauthorizedCoreRedirect } from "@/lib/auth/handle-unauthorized-core-error";
import {
  CoreApiRequestError,
  coreClient,
  createCoreGeneratedClient,
} from "@/lib/clients/core.client";
import { createCoreClient } from "@/lib/clients/core.shared";
import { getServerCoreApiBaseUrl } from "@/lib/clients/utils/core-api-base-url";
import { normalizeCoreApiBaseUrl } from "@/lib/clients/utils/core-api-base-url.shared";
import { MAINNET, NETWORK_HEADER } from "@/lib/network/network-choice";
import { getRequestNetwork } from "@/lib/network/request-network.server";

import { getMainnetCoreAgents, readAllCoreAgents } from "./mainnet-catalog";

export const getCoreAgentById = cache(
  async (agentId: string): Promise<CoreAgentDetail | null> => {
    try {
      const response = await coreClient.getAgentById(agentId);
      return response.data;
    } catch (error) {
      if (error instanceof CoreApiRequestError && error.status === 404) {
        return null;
      }

      throw error;
    }
  },
);

const getPreprodCoreAgents = cache(async (network: SokosumiNetwork) => {
  const generated = await createCoreGeneratedClient();
  const headers = generated.getConfig().headers;
  if (
    !(headers instanceof Headers) ||
    headers.get(NETWORK_HEADER) !== network
  ) {
    throw new Error("Catalog Network changed");
  }
  return readAllCoreAgents(
    withUnauthorizedCoreRedirect(createCoreClient(() => generated)),
  );
});

export async function getAllCoreAgents(
  expectedNetwork?: SokosumiNetwork,
): Promise<AgentListItem[]> {
  const { network } = await getRequestNetwork();
  if (expectedNetwork !== undefined && network !== expectedNetwork) {
    throw new Error("Catalog Network changed");
  }
  if (network !== MAINNET) {
    return getPreprodCoreAgents(network);
  }

  // Resolve the deployment-specific environment outside the shared cache.
  const coreUrl = new URL(getServerCoreApiBaseUrl());
  const { origin, protocol } = coreUrl;
  if (
    (protocol !== "http:" && protocol !== "https:") ||
    coreUrl.href !== normalizeCoreApiBaseUrl(origin)
  ) {
    throw new Error("Invalid Core catalog origin");
  }
  return getMainnetCoreAgents(origin);
}
