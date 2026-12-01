import "server-only";

import type {
  Agent,
  CardanoAgentListItem,
  SokosumiNetwork,
} from "@sokosumi/core-client";
import { mapCoreMyAgentReview } from "@/lib/agents/core-dto-mappers";
import { getAllCoreAgents } from "@/lib/agents/core-loaders";
import { CoreApiRequestError, coreClient } from "@/lib/clients/core.client";
import { MAINNET, PREPROD } from "@/lib/network/network-choice";
import { getRequestNetwork } from "@/lib/network/request-network.server";

export const agentService = (() => {
  return {
    getAvailableAgentsWithCreditsPrice: async (): Promise<Agent[]> => {
      let network: SokosumiNetwork = MAINNET;
      try {
        network = (await getRequestNetwork()).network;
        const items = await getAllCoreAgents(network);
        return items.filter(
          (item): item is CardanoAgentListItem => item.kind === "cardano",
        );
      } catch (error) {
        if (network === PREPROD) throw error;
        // Outside `'use cache'` so a failed fill is not stored as [].
        console.warn("[agent.service] mention catalog fetch failed", {
          message: error instanceof Error ? error.message : String(error),
        });
        return [];
      }
    },

    async canUserRateAgent(agentId: string): Promise<boolean> {
      try {
        const response = await coreClient.getAgentRatingEligibility(agentId);
        return response.data.eligible;
      } catch (error) {
        if (error instanceof CoreApiRequestError && error.status === 404) {
          return false;
        }
        throw error;
      }
    },

    async getUserRatingForAgent(agentId: string) {
      try {
        const response = await coreClient.getMyAgentReview(agentId);
        return mapCoreMyAgentReview(response.data);
      } catch (error) {
        if (error instanceof CoreApiRequestError && error.status === 404) {
          return null;
        }
        throw error;
      }
    },
  };
})();
