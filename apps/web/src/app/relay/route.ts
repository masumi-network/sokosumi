import * as Sentry from "@sentry/nextjs";

/**
 * Sentry tunnel (`SENTRY_TUNNEL_PATH`). Forwards only envelopes for this
 * server's own DSN. A real route rather than `serveTunnelIntegration()`, which
 * needs the request to reach a server that already loaded the SDK.
 */
export function POST(request: Request): Promise<Response> {
  return Sentry.handleTunnelRequest(request);
}
