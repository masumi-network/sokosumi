import { patchAdminAgent as corePatchAdminAgent } from "@sokosumi/core-client";
import { executeCoreOperation, type GetCoreClient } from "./core.request";

/** Admin writes on an Agent row itself (not its metadata override). */
export function createAdminAgentsClient(getClient: GetCoreClient) {
  return {
    setAdminAgentShown(agentId: string, isShown: boolean) {
      return executeCoreOperation(
        getClient,
        (client) =>
          corePatchAdminAgent({
            client,
            path: { id: agentId },
            body: { isShown },
            cache: "no-store",
          }),
        "Failed to update agent visibility",
      );
    },
  };
}
