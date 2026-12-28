import type { NextRequest } from "next/server";

import { coreClientNoRedirect } from "@/lib/clients/core.client";
import { respondToBackgroundChatRead } from "../../../../../background-read";

/** Full words of a CMO chat work item (file, run, SEO check, or coworker answer). */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ projectId: string; workId: string }> },
) {
  const { projectId, workId } = await context.params;
  return respondToBackgroundChatRead("Chat work unavailable", async () => ({
    data: (
      await coreClientNoRedirect.getCmoChatWorkTextForProject(projectId, workId)
    ).data,
  }));
}
