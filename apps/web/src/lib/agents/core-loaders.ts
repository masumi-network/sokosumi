import "server-only";

import type {
  AgentListItem,
  AgentDetail as CoreAgentDetail,
  SokosumiNetwork,
} from "@sokosumi/core-client";
import { cacheLife, cacheTag } from "next/cache";
import { cache } from "react";
import { withUnauthorizedCoreRedirect } from "@/lib/auth/handle-unauthorized-core-error";
import { coreCatalogClient } from "@/lib/clients/core.catalog.client";
import {
  CoreApiRequestError,
  coreClient,
  createCoreGeneratedClient,
} from "@/lib/clients/core.client";
import { createCoreClient } from "@/lib/clients/core.shared";
import { MAINNET, NETWORK_HEADER } from "@/lib/network/network-choice";
import { getRequestNetwork } from "@/lib/network/request-network.server";

const AGENTS_PAGE_SIZE = 100;

// The global agent catalog carry no per-user fields. Fill via the
// cookie-free catalog client inside `'use cache'` so Cache Components can share
// payloads across requests. Invalidate with `updateTag(...)` from Server Actions.
export const AGENTS_CACHE_TAG = "core-agents-catalog";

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

async function getMainnetCoreAgents(): Promise<AgentListItem[]> {
  "use cache";
  cacheTag(AGENTS_CACHE_TAG);
  cacheLife("minutes");

  return readAllCoreAgents(coreCatalogClient);
}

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
  return network === MAINNET
    ? getMainnetCoreAgents()
    : getPreprodCoreAgents(network);
}

async function readAllCoreAgents(
  client: Pick<typeof coreCatalogClient, "getAgents">,
): Promise<AgentListItem[]> {
  const agents: AgentListItem[] = [];
  let cursor: string | undefined;

  // TODO(core-api): replace all-page loading after Core supports gallery search
  // and a pagination strategy that preserves the current filter UX.
  do {
    const response = await client.getAgents({
      cursor,
      kind: ["cardano", "x402"],
      limit: AGENTS_PAGE_SIZE,
    });

    agents.push(...response.data);
    cursor = response.meta?.pagination?.nextCursor ?? undefined;
  } while (cursor);

  return agents;
}
