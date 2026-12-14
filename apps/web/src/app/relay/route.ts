import * as Sentry from "@sentry/nextjs";

import { getEnvPublicConfig } from "@/config/env.public";

/**
 * Sentry tunnel (`SENTRY_TUNNEL_PATH`). Forwards only envelopes for Web's own
 * DSN, named here so it does not depend on the server SDK having started. A
 * real route rather than `serveTunnelIntegration()`, which needs the request to
 * reach a server that already loaded the SDK.
 */
export function POST(request: Request): Promise<Response> {
  const dsn = getEnvPublicConfig().NEXT_PUBLIC_SENTRY_DSN;
  return Sentry.handleTunnelRequest(request, {
    allowedDsns: dsn ? [dsn] : [],
  });
}
