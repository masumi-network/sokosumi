import "server-only";

import { unstable_rethrow } from "next/navigation";
import { getSession } from "@/lib/auth/auth.server";
import { sokoBotService } from "@/lib/services/soko-bot.service";

/** Who the GitHub suggestion is for; null when it must not show. */
export type SeoGithubOffer = { viewer: string } | null;

/**
 * Offers GitHub while the member's own Soko Bot in this workspace, the one
 * CMO spot checks read through, has no active connection. Any failed read
 * offers nothing: without a Soko Bot the connect flow cannot run either.
 */
export async function loadSeoGithubOffer(): Promise<SeoGithubOffer> {
  try {
    const session = await getSession();
    if (!session?.user) return null;
    const { configured, integrations, githubApps, githubManagedAvailable } =
      await sokoBotService.listIntegrations();
    const connected = integrations.some(
      (row) => row.provider === "github" && row.status === "ACTIVE",
    );
    if (
      !configured ||
      (!githubApps?.length && !githubManagedAvailable) ||
      connected
    )
      return null;
    const workspace = session.session.activeOrganizationId ?? "personal";
    return { viewer: `${session.user.id}:${workspace}` };
  } catch (error) {
    unstable_rethrow(error);
    return null;
  }
}
