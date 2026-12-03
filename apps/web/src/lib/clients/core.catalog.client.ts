import "server-only";

import { createClient } from "@sokosumi/core-client/client";
import { buildCalendarClientVersionHeaders } from "@/lib/clients/utils/calendar-client-version-headers";

import { createCoreClient } from "./core.shared";

/**
 * Cookie-free Core client for global catalog reads only.
 *
 * Safe inside `'use cache: remote'` because the caller resolves the URL and the client never reads request headers or cookies.
 * Do not add authenticated methods here; use session `coreClient` instead.
 */
export function createCoreCatalogClient(baseUrl: string) {
  const { getAgents, getCategories } = createCoreClient(() =>
    createClient({
      baseUrl,
      headers: buildCalendarClientVersionHeaders(),
    }),
  );
  return { getAgents, getCategories };
}
