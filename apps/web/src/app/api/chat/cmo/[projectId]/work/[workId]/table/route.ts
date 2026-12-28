import type { NextRequest } from "next/server";

import { coreClientNoRedirect } from "@/lib/clients/core.client";
import { respondToBackgroundChatRead } from "../../../../../background-read";

/** All rows of a table Cuso created or wrote into, opened inside Sokosumi Chat. */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ projectId: string; workId: string }> },
) {
  const { projectId, workId } = await context.params;
  return respondToBackgroundChatRead("Table unavailable", async () => ({
    data: (
      await coreClientNoRedirect.getCmoChatWorkTableForProject(
        projectId,
        workId,
      )
    ).data,
  }));
}
