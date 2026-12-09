import { listMySokoBotDecisions } from "@sokosumi/core-client";
import { queryOptions } from "@tanstack/react-query";
import { getBrowserCoreClient } from "@/lib/clients/core.browser.client";
import { NEEDS_YOU_TASKS_REFRESH_MS } from "@/queries/needs-you-tasks";

/** Every reader's and workspace's waiting-decisions query starts with this. */
export const NEEDS_YOU_SOKO_BOT_DECISIONS_QUERY_KEY = [
  "needs-you-soko-bot-decisions",
] as const;

/**
 * The Soko Bot decisions waiting on the reader in the active workspace,
 * newest first, with the total for the tab count. Keyed by reader and
 * workspace like the waiting Tasks, and read again on the same timer: a bot
 * asks from its own turn, which sends the reader no realtime event.
 */
export function needsYouSokoBotDecisionsQueryOptions(
  userId: string | undefined,
  organizationId: string | null,
) {
  return queryOptions({
    queryKey: [
      ...NEEDS_YOU_SOKO_BOT_DECISIONS_QUERY_KEY,
      userId ?? null,
      organizationId,
    ],
    queryFn: async () => {
      const { data } = await listMySokoBotDecisions({
        client: getBrowserCoreClient(),
        throwOnError: true,
      });
      return data.data;
    },
    enabled: Boolean(userId),
    // An answer given in the bot's chat must take the row away when Needs you opens again.
    staleTime: 0,
    refetchInterval: NEEDS_YOU_TASKS_REFRESH_MS,
  });
}
