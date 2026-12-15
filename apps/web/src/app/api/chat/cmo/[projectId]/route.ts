import type { NextRequest } from "next/server";

import { coreClientNoRedirect } from "@/lib/clients/core.client";
import { respondToBackgroundChatRead } from "../../background-read";

/** Reads CMO overview and recent chat work for a Cuso room in one round trip. */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await context.params;
  return respondToBackgroundChatRead("CMO context unavailable", async () => {
    const [overview, work] = await Promise.all([
      coreClientNoRedirect.getCmoOverviewForProject(projectId),
      coreClientNoRedirect
        .getCmoChatWorkForProject(projectId, "slim")
        .catch(() => ({ data: { items: [] } })),
    ]);
    return {
      data: {
        overview: overview.data,
        work: work.data.items,
      },
    };
  });
}
