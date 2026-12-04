import "dotenv/config";

import { serve } from "@hono/node-server";
import api from "@/api";
import { getEnv } from "@/config/env";

serve(
  {
    fetch: async (request, bindings) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/sync" || pathname.startsWith("/sync/")) {
        const { fetchSync } = await import("@/sync");
        return fetchSync(request, bindings);
      }
      return api.fetch(request, bindings);
    },
    port: getEnv().PORT,
    ...(getEnv().HOST ? { hostname: getEnv().HOST } : {}),
  },
  (info) => {
    const host = getEnv().HOST || "localhost";
    // biome-ignore lint/suspicious/noConsole: the local development banner, printed once at startup before any request; evlog is for request and background events.
    console.log(`Server is running on http://${host}:${info.port}`);
  },
);
