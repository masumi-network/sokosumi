import "server-only";

import type { AgentListItem } from "@sokosumi/core-client";
import { cacheLife, cacheTag } from "next/cache";
import { createCoreCatalogClient } from "@/lib/clients/core.catalog.client";
import { normalizeCoreApiBaseUrl } from "@/lib/clients/utils/core-api-base-url.shared";

const AGENTS_PAGE_SIZE = 100;

// The global Mainnet Agent catalog carries no per-user fields. Fill via the
// cookie-free catalog client inside `'use cache: remote'` so Cache Components can
// share payloads across requests. Invalidate with `updateTag(...)` from Server Actions.
export const AGENTS_CACHE_TAG = "core-agents-catalog";

// Next.js checks this module's full dependency graph for dynamic env reads.
export async function getMainnetCoreAgents(
  coreOrigin: string,
): Promise<AgentListItem[]> {
  "use cache: remote";
  cacheTag(AGENTS_CACHE_TAG);
  cacheLife("minutes");

  return readAllCoreAgents(
    createCoreCatalogClient(normalizeCoreApiBaseUrl(coreOrigin)),
  );
}

export async function readAllCoreAgents(
  client: Pick<ReturnType<typeof createCoreCatalogClient>, "getAgents">,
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
