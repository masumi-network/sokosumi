import "server-only";

import type { SokosumiNetwork } from "@sokosumi/core-client";
import { cacheLife } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { connection } from "next/server";

import {
  loadSokoBotsManagement,
  type SokoBotsManagement,
} from "@/app/soko-bots/managed-bots";
import { getAllCoreAgents } from "@/lib/agents/core-loaders";
import { PREFETCHED_CONTENT_STALE_SECONDS } from "@/lib/navigation/prefetched-content-stale-time";
import { PREPROD } from "@/lib/network/network-choice";
import { getRequestNetwork } from "@/lib/network/request-network.server";
import { coworkerService } from "@/lib/services/coworker.service";

import { loadBotDirectory } from "./soko-bot-directory";

function logAgentsCatalogFetchFailure(scope: string, error: unknown): void {
  console.warn(`[agents] ${scope} fetch failed`, {
    message: error instanceof Error ? error.message : String(error),
  });
}

function readCoworkers() {
  return coworkerService.listCoworkers("tasks");
}

async function readPrivateCachedCoworkers() {
  "use cache: private";
  cacheLife({ stale: PREFETCHED_CONTENT_STALE_SECONDS });
  return readCoworkers();
}

/**
 * The coworkers the gallery offers, cached for the browser only, so a link
 * prefetch carries them. A failed read is never kept: the click reads Core
 * again, and a second failure shows an empty gallery, as before.
 */
export function loadAgentsCoworkers() {
  return readPrivateCachedCoworkers().catch(async (error: unknown) => {
    unstable_rethrow(error);
    await connection();
    return readCoworkers().catch((cause: unknown) => {
      unstable_rethrow(cause);
      return [];
    });
  });
}

function readCatalog(network: SokosumiNetwork) {
  return getAllCoreAgents(network);
}

// The catalog reads are shared across users. This browser-only layer runs
// only for a request or a prefetch, never at build time, so a build with Core
// unreachable cannot bake an empty catalog into the page.
// Mainnet keeps the shared catalog; Preprod fills stay within this request.
async function readPrivateCachedCatalog(network: SokosumiNetwork) {
  "use cache: private";
  cacheLife({ stale: PREFETCHED_CONTENT_STALE_SECONDS });
  return readCatalog(network);
}

/**
 * The agent catalog, cached for the browser only, so a
 * link prefetch carries them. A failed read is never kept: the click reads
 * Core again, and a second failure renders an empty marketplace.
 */
export async function loadAgentsCatalog() {
  const { network } = await getRequestNetwork();
  return readPrivateCachedCatalog(network).catch(async (error: unknown) => {
    unstable_rethrow(error);
    await connection();
    return getAllCoreAgents(network).catch((cause: unknown) => {
      unstable_rethrow(cause);
      logAgentsCatalogFetchFailure("agent catalog", cause);
      if (network === PREPROD) throw cause;
      return [];
    });
  });
}

async function readPrivateCachedBotDirectory() {
  "use cache: private";
  cacheLife({ stale: PREFETCHED_CONTENT_STALE_SECONDS });
  return loadBotDirectory();
}

/**
 * The workspace's Soko Bots, cached for the browser only like the coworkers.
 * A failed read is never kept, and a second failure shows the section's
 * unavailable state.
 */
export function loadAgentsBotDirectory() {
  return readPrivateCachedBotDirectory().catch(async (error: unknown) => {
    unstable_rethrow(error);
    await connection();
    return loadBotDirectory().catch((cause: unknown) => {
      unstable_rethrow(cause);
      return null;
    });
  });
}

const EMPTY_BOT_MANAGEMENT: SokoBotsManagement = {
  team: null,
  bots: [],
  projects: null,
};

async function readPrivateCachedBotManagement() {
  "use cache: private";
  cacheLife({ stale: PREFETCHED_CONTENT_STALE_SECONDS });
  return loadSokoBotsManagement();
}

/**
 * The viewer's manageable Soko Bots, cached for the browser only alongside
 * `loadAgentsBotDirectory`. Keeps runtime prefetches of `/agents` inside
 * `"use cache: private"` instead of invoking uncached Core reads while
 * prerendering.
 */
export function loadAgentsBotManagement() {
  return readPrivateCachedBotManagement().catch(async (error: unknown) => {
    unstable_rethrow(error);
    await connection();
    return loadSokoBotsManagement().catch((cause: unknown) => {
      unstable_rethrow(cause);
      return EMPTY_BOT_MANAGEMENT;
    });
  });
}
